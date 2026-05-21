/**
 * Refund Routes
 *
 * POST /api/v1/payments/refund/:transactionId  — initiate refund
 * GET  /api/v1/payments/refund/:refundId/status — check refund status
 * GET  /api/v1/payments/refunds                 — list merchant refunds
 */

const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { logger }       = require('../utils/logger');
const { supabase }     = require('../config/database');
const { createRefund, getRefundStatus, listRefunds, RefundError } = require('../services/refundService');

const router = express.Router();

// ── Auth helper — validate API key and return merchant ─────────────────────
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

// ============================================================================
// POST /refund/:transactionId — Initiate a refund
// ============================================================================
router.post('/refund/:transactionId', asyncHandler(async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({ status: 'error', message: 'API key required' });
  }

  const merchant = await getMerchantFromApiKey(apiKey);
  if (!merchant) {
    return res.status(401).json({ status: 'error', message: 'Invalid API key' });
  }

  const { transactionId } = req.params;
  const { reason }        = req.body;

  try {
    const result = await createRefund({
      transactionId,
      merchantId: merchant.id,
      reason,
    });

    logger.info('✅ Refund created', {
      refundId:      result.refundId,
      transactionId,
      merchantId:    merchant.id,
    });

    return res.status(201).json({
      status:  'success',
      message: 'Refund initiated successfully',
      data:    result,
    });

  } catch (err) {
    if (err instanceof RefundError) {
      return res.status(err.status).json({
        status:  'error',
        message: err.message,
        code:    err.code,
      });
    }
    throw err; // let errorMiddleware handle unexpected errors
  }
}));

// ============================================================================
// GET /refund/:refundId/status — Check refund status
// ============================================================================
router.get('/refund/:refundId/status', asyncHandler(async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({ status: 'error', message: 'API key required' });
  }

  const merchant = await getMerchantFromApiKey(apiKey);
  if (!merchant) {
    return res.status(401).json({ status: 'error', message: 'Invalid API key' });
  }

  const { refundId } = req.params;

  try {
    const result = await getRefundStatus(refundId, merchant.id);
    return res.json({ status: 'success', data: result });
  } catch (err) {
    if (err instanceof RefundError) {
      return res.status(err.status).json({
        status:  'error',
        message: err.message,
        code:    err.code,
      });
    }
    throw err;
  }
}));

// ============================================================================
// GET /refunds — List all refunds for merchant
// ============================================================================
router.get('/refunds', asyncHandler(async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({ status: 'error', message: 'API key required' });
  }

  const merchant = await getMerchantFromApiKey(apiKey);
  if (!merchant) {
    return res.status(401).json({ status: 'error', message: 'Invalid API key' });
  }

  const limit  = Math.min(parseInt(req.query.limit  || '20', 10), 100);
  const offset = Math.max(parseInt(req.query.offset || '0',  10), 0);

  const refunds = await listRefunds(merchant.id, { limit, offset });

  return res.json({
    status: 'success',
    data:   refunds,
    meta:   { limit, offset, count: refunds.length },
  });
}));

module.exports = router;