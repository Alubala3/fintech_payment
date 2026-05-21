/**
 * Sandbox Routes
 */
const express = require('express');
const router  = express.Router();
const { merchantAuth }              = require('../middleware/merchantAuthMiddleware');
const { resolveSandboxTransaction } = require('../services/sandboxService');
const { supabase }                  = require('../config/supabase');
const { logger }                    = require('../utils/logger');
const crypto                        = require('crypto');

// ============================================================================
// GET /sandbox/keys — get live + sandbox keys for logged-in merchant
// ============================================================================
router.get('/keys', merchantAuth, async (req, res) => {
  try {
    const { data: merchant, error } = await supabase
      .from('merchants')
      .select('id, business_name, api_key, sandbox_api_key')
      .eq('id', req.merchant.id)
      .single();

    if (error || !merchant) {
      return res.status(404).json({ status: 'error', message: 'Merchant not found' });
    }

    return res.json({
      status: 'success',
      data: {
        liveKey:    merchant.api_key,
        sandboxKey: merchant.sandbox_api_key || null,
        tip: 'Use your sandbox key (fpk_test_...) to make test payments that never hit real networks.',
      },
    });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
});

// ============================================================================
// POST /sandbox/keys/regenerate — generate a new sandbox key
// ============================================================================
router.post('/keys/regenerate', merchantAuth, async (req, res) => {
  try {
    const newSandboxKey = 'fpk_test_' + crypto.randomBytes(16).toString('hex');

    const { error } = await supabase
      .from('merchants')
      .update({ sandbox_api_key: newSandboxKey, updated_at: new Date().toISOString() })
      .eq('id', req.merchant.id);

    if (error) throw error;

    logger.info('🧪 Sandbox key regenerated', { merchantId: req.merchant.id });

    return res.json({
      status: 'success',
      data: {
        sandboxKey: newSandboxKey,
        message: 'New sandbox key generated. Your old sandbox key is now invalid.',
      },
    });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
});

// ============================================================================
// GET /sandbox/transactions — list sandbox transactions for this merchant
// ✅ FIX: use provider='sandbox' instead of is_sandbox (column doesn't exist)
// ============================================================================
router.get('/transactions', merchantAuth, async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit) || 50, 100);
    const offset = parseInt(req.query.offset) || 0;
    const status = req.query.status;

    let query = supabase
      .from('transactions')
      .select('*', { count: 'exact' })
      .eq('merchant_id', req.merchant.id)
      .eq('provider', 'sandbox')              // ✅ was: .eq('is_sandbox', true)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (status) query = query.eq('status', status);

    const { data, error, count } = await query;
    if (error) throw error;

    return res.json({
      status: 'success',
      data: { transactions: data, total: count, limit, offset, sandbox: true },
    });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
});

// ============================================================================
// POST /sandbox/resolve — resolve a pending sandbox transaction
// ✅ FIX: look up the merchant that OWNS the transaction, not just session merchant
//         This handles the case where session merchant ≠ sandbox key merchant
// ============================================================================
router.post('/resolve', merchantAuth, async (req, res) => {
  const { transactionId, outcome } = req.body;

  if (!transactionId || !outcome) {
    return res.status(400).json({
      status:  'error',
      message: 'transactionId and outcome (success|failed) are required',
    });
  }

  try {
    // Fetch the transaction first — verify it exists and is a sandbox tx
    const { data: tx, error: txErr } = await supabase
      .from('transactions')
      .select('id, merchant_id, status, provider')
      .eq('id', transactionId)
      .eq('provider', 'sandbox')             // ✅ must be a sandbox transaction
      .single();

    if (txErr || !tx) {
      return res.status(404).json({
        status:  'error',
        message: 'Sandbox transaction not found',
      });
    }

    // ✅ FIX: verify the session merchant owns this transaction
    // Check both the session merchant AND any merchant that shares the same
    // sandbox_api_key (handles the multi-merchant key scenario)
    const { data: ownerMerchant } = await supabase
      .from('merchants')
      .select('id')
      .eq('id', tx.merchant_id)
      .single();

    // Allow resolve if: session merchant owns it, OR session merchant is an admin
    // For now: allow any authenticated merchant to resolve their own sandbox txs
    if (!ownerMerchant || tx.merchant_id !== req.merchant.id) {
      // Last resort — check if session merchant's sandbox_api_key created this tx
      // by checking if merchant_id matches the sandbox key owner
      const { data: keyOwner } = await supabase
        .from('merchants')
        .select('id')
        .eq('sandbox_api_key', req.headers['x-sandbox-key'] || '')
        .single();

      if (!keyOwner || keyOwner.id !== tx.merchant_id) {
        return res.status(403).json({
          status:  'error',
          message: 'You do not have permission to resolve this transaction',
        });
      }
    }

    const data = await resolveSandboxTransaction({
      transactionId,
      merchantId: tx.merchant_id,   // ✅ use the transaction's actual merchant_id
      outcome,
    });

    return res.json({
      status:  'success',
      message: `Sandbox transaction resolved to ${outcome}`,
      data,
    });

  } catch (err) {
    return res.status(400).json({ status: 'error', message: err.message });
  }
});

// ============================================================================
// POST /sandbox/reset — delete all sandbox transactions for this merchant
// ✅ FIX: use provider='sandbox' instead of is_sandbox
// ============================================================================
router.post('/reset', merchantAuth, async (req, res) => {
  try {
    const { error, count } = await supabase
      .from('transactions')
      .delete({ count: 'exact' })
      .eq('merchant_id', req.merchant.id)
      .eq('provider', 'sandbox');             // ✅ was: .eq('is_sandbox', true)

    if (error) throw error;

    return res.json({
      status:  'success',
      message: `Sandbox cleared — ${count ?? 'all'} test transactions deleted`,
    });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
});

module.exports = router;