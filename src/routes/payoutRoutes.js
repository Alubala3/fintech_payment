/**
 * Payout Routes
 *
 * POST /api/v1/payouts          — initiate a withdrawal
 * GET  /api/v1/payouts/:id      — check payout status
 * GET  /api/v1/payouts          — list merchant payouts
 * GET  /api/v1/payouts/balance  — get available balance
 */

const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { logger }       = require('../utils/logger');
const { supabase }     = require('../config/database');
const {
  createPayout,
  getPayoutStatus,
  getMerchantBalance,
  listPayouts,
  PayoutError,
} = require('../services/payoutService');

const router = express.Router();

// ── Auth helper ────────────────────────────────────────────────────────────
const getMerchantFromApiKey = async (apiKey) => {
  if (!apiKey) return null;
  const { data, error } = await supabase
    .from('merchants')
    .select('*')
    .eq('api_key', apiKey)
    .eq('status', 'active')
    .limit(1);
  if (error || !data || data.length === 0) return null;
  return data[0];
};

const requireApiKey = async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    res.status(401).json({ status: 'error', message: 'API key required' });
    return null;
  }
  const merchant = await getMerchantFromApiKey(apiKey);
  if (!merchant) {
    res.status(401).json({ status: 'error', message: 'Invalid API key' });
    return null;
  }
  return merchant;
};

const handlePayoutError = (err, res) => {
  if (err instanceof PayoutError) {
    return res.status(err.status).json({
      status:  'error',
      message: err.message,
      code:    err.code,
    });
  }
  throw err;
};

// ============================================================================
// GET /balance — Available balance for merchant
// ============================================================================
router.get('/balance', asyncHandler(async (req, res) => {
  const merchant = await requireApiKey(req, res);
  if (!merchant) return;

  const balance = await getMerchantBalance(merchant.id);

  return res.json({
    status: 'success',
    data:   balance,
  });
}));

// ============================================================================
// POST / — Initiate a payout
// ============================================================================
router.post('/', asyncHandler(async (req, res) => {
  const merchant = await requireApiKey(req, res);
  if (!merchant) return;

  const { amount, currency, destinationPhone, reason } = req.body;

  if (!amount || !destinationPhone) {
    return res.status(400).json({
      status:  'error',
      message: 'amount and destinationPhone are required',
    });
  }

  try {
    const result = await createPayout({
      merchantId:       merchant.id,
      amount,
      currency,
      destinationPhone,
      reason,
    });

    logger.info('✅ Payout created via API', {
      payoutId:   result.payoutId,
      merchantId: merchant.id,
      amount:     result.amount,
    });

    return res.status(201).json({
      status:  'success',
      message: 'Payout initiated successfully',
      data:    result,
    });

  } catch (err) {
    return handlePayoutError(err, res);
  }
}));

// ============================================================================
// GET /:payoutId — Check payout status
// ============================================================================
router.get('/:payoutId', asyncHandler(async (req, res) => {
  const merchant = await requireApiKey(req, res);
  if (!merchant) return;

  try {
    const result = await getPayoutStatus(req.params.payoutId, merchant.id);
    return res.json({ status: 'success', data: result });
  } catch (err) {
    return handlePayoutError(err, res);
  }
}));

// ============================================================================
// GET / — List all payouts for merchant
// ============================================================================
router.get('/', asyncHandler(async (req, res) => {
  const merchant = await requireApiKey(req, res);
  if (!merchant) return;

  const limit  = Math.min(parseInt(req.query.limit  || '20', 10), 100);
  const offset = Math.max(parseInt(req.query.offset || '0',  10), 0);

  const payouts = await listPayouts(merchant.id, { limit, offset });

  return res.json({
    status: 'success',
    data:   payouts,
    meta:   { limit, offset, count: payouts.length },
  });
}));

module.exports = router;