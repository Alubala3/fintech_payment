/**
 * Reconciliation Routes
 *
 * Endpoints to manually trigger or check reconciliation
 */

const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { logger } = require('../utils/logger');
const { runReconciliation } = require('../services/reconciliationService');

const router = express.Router();

// ============================================================================
// GET /api/reconcile
// Run reconciliation — check MTN vs DB and fix mismatches
// ============================================================================
router.get('/', asyncHandler(async (req, res) => {
  logger.info('🔄 Manual reconciliation triggered');

  const summary = await runReconciliation();

  // Choose response status based on results
  const hasErrors = summary.errors > 0;

  res.status(hasErrors ? 207 : 200).json({
    status:  hasErrors ? 'partial' : 'success',
    message: buildMessage(summary),
    reconciliation: {
      scanned:  summary.scanned,
      fixed:    summary.fixed,
      skipped:  summary.skipped,
      inSync:   summary.inSync,
      errors:   summary.errors,
      duration: summary.duration,
    },
    results: summary.results.map(r => ({
      transactionId: r.transactionId,
      referenceId:   r.referenceId,
      before:        r.before,
      after:         r.after,
      action:        r.action,
      ...(r.error ? { error: r.error } : {}),
    })),
  });
}));

// ============================================================================
// GET /api/reconcile/preview
// Preview what WOULD be reconciled without making any changes
// ============================================================================
router.get('/preview', asyncHandler(async (req, res) => {
  const { supabase } = require('../config/database');

  const cutoffTime = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  const { data: transactions, error } = await supabase
    .from('transactions')
    .select('id, status, created_at, mtn_reference_id, amount, currency, customer_phone')
    .in('status', ['pending', 'initiated'])
    .lt('created_at', cutoffTime)
    .order('created_at', { ascending: true })
    .limit(50);

  if (error) {
    return res.status(500).json({
      status: 'error',
      message: 'Failed to fetch transactions for preview',
    });
  }

  res.json({
    status: 'success',
    message: `${transactions?.length || 0} transactions would be reconciled`,
    preview: {
      count:       transactions?.length || 0,
      cutoffTime,
      transactions: (transactions || []).map(t => ({
        transactionId: t.id,
        status:        t.status,
        amount:        t.amount,
        currency:      t.currency,
        customerPhone: t.customer_phone,
        createdAt:     t.created_at,
        ageMinutes:    Math.floor((Date.now() - new Date(t.created_at)) / 60000),
      })),
    },
  });
}));

// ============================================================================
// HELPER
// ============================================================================
const buildMessage = (summary) => {
  if (summary.scanned === 0) return 'No transactions needed reconciliation';
  if (summary.fixed === 0 && summary.errors === 0) return 'All transactions already in sync';
  return `Reconciled ${summary.scanned} transactions: ${summary.fixed} fixed, ${summary.errors} errors`;
};

module.exports = router;