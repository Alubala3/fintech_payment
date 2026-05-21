/**
 * Reconciliation Service
 *
 * Scans pending transactions, checks their real status with MTN,
 * and fixes any mismatches between MTN and your database.
 */

const axios = require('axios');
const { mtnConfig } = require('../config/mtn');
const { getAccessToken } = require('./mtnAuthService');
const { logger } = require('../utils/logger');
const { supabase } = require('../config/database');
const { transitionStatus } = require('./paymentService');
const { update } = require('../config/database');
const { sendWebhookToMerchant } = require('./webhookService');  // ✅ NEW

// How old a transaction must be before we reconcile it (5 minutes)
const MIN_AGE_MINUTES = 5;

// How many transactions to reconcile in one run
const BATCH_SIZE = 50;

// Max consecutive errors before auto-failing a transaction
const MAX_RECONCILIATION_ERRORS = 5;

// ============================================================================
// MAP MTN STATUS → YOUR LIFECYCLE STATUS
// ============================================================================
const mapMtnStatus = (mtnStatus) => {
  switch (mtnStatus) {
    case 'SUCCESSFUL': return 'success';
    case 'FAILED':     return 'failed';
    case 'TIMEOUT':
    case 'EXPIRED':    return 'expired';
    default:           return null;
  }
};

// ============================================================================
// CHECK ONE TRANSACTION AGAINST MTN
// ============================================================================
const reconcileTransaction = async (transaction, accessToken) => {
  const result = {
    transactionId: transaction.id,
    referenceId:   transaction.mtn_reference_id,
    before:        transaction.status,
    after:         transaction.status,
    action:        'NO_CHANGE',
    error:         null,
  };

  // ── Auto-fail transactions that have exceeded max retries ──────────────────
  if ((transaction.reconciliation_errors || 0) >= MAX_RECONCILIATION_ERRORS) {
    logger.warn(`⚠️ Transaction ${transaction.id} exceeded max retries, auto-failing`, {
      transactionId: transaction.id,
      errorCount:    transaction.reconciliation_errors,
    });

    try {
      await transitionStatus(transaction.id, transaction.status, 'failed');
      await supabase
        .from('transactions')
        .update({
          error_message:     'Auto-failed: exceeded max reconciliation retries',
          status_updated_at: new Date().toISOString(),
          metadata: {
            ...transaction.metadata,
            autoFailedAt: new Date().toISOString(),
            reason: 'Max reconciliation retries exceeded',
          },
        })
        .eq('id', transaction.id);

      result.action = 'AUTO_FAILED';
      result.after  = 'failed';

      // Notify merchant of auto-fail
      const updatedTx = { ...transaction, status: 'failed' };
      sendWebhookToMerchant(updatedTx, 'payment.failed').catch(err => {
        logger.error('Webhook error on auto-fail', { error: err.message });
      });

    } catch (autoFailError) {
      logger.error('❌ Failed to auto-fail transaction', {
        transactionId: transaction.id,
        error:         autoFailError.message,
      });
      result.action = 'ERROR';
      result.error  = autoFailError.message;
    }

    return result;
  }

  try {
    const url = `${mtnConfig.baseUrl}/collection/v1_0/requesttopay/${transaction.mtn_reference_id}`;

    const response = await axios.get(url, {
      headers: {
        Authorization:              `Bearer ${accessToken}`,
        'X-Target-Environment':     'sandbox',
        'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
      },
      timeout: 10000,
    });

    const mtnStatus = response.data.status;
    const newStatus = mapMtnStatus(mtnStatus);

    if (!newStatus) {
      result.action = 'SKIPPED — MTN still pending';
      return result;
    }

    if (newStatus === transaction.status) {
      result.action = 'ALREADY_IN_SYNC';
      return result;
    }

    // ✅ MISMATCH FOUND — fix it
    await transitionStatus(transaction.id, transaction.status, newStatus);

    await update('transactions', transaction.id, {
      mtn_status: mtnStatus,
      metadata: {
        ...transaction.metadata,
        reconciledAt:              new Date().toISOString(),
        reconciliationFixed:       true,
        mtnStatusAtReconciliation: mtnStatus,
      },
    });

    result.after  = newStatus;
    result.action = 'FIXED';

    logger.info(`🔧 Reconciliation fixed: ${transaction.status} → ${newStatus}`, {
      transactionId: transaction.id,
    });

    // ✅ Notify merchant backend of status change
    const event         = `payment.${newStatus}`;
    const updatedTx     = { ...transaction, status: newStatus };
    sendWebhookToMerchant(updatedTx, event).catch(err => {
      logger.error('Webhook dispatch error', { transactionId: transaction.id, error: err.message });
    });

  } catch (error) {

    // ── 404: MTN has no record → mark expired ─────────────────────────────
    if (error.response?.status === 404) {
      logger.warn(`⚠️ MTN reference not found (404), marking as expired`, {
        transactionId: transaction.id,
        referenceId:   transaction.mtn_reference_id,
      });

      try {
        await transitionStatus(transaction.id, transaction.status, 'expired');
        await supabase
          .from('transactions')
          .update({
            error_message:     'MTN reference not found during reconciliation (404)',
            status_updated_at: new Date().toISOString(),
            metadata: {
              ...transaction.metadata,
              expiredAt:     new Date().toISOString(),
              expiredReason: 'MTN returned 404 during reconciliation',
            },
          })
          .eq('id', transaction.id);

        result.action = 'EXPIRED';
        result.after  = 'expired';

        logger.info(`✅ Transaction marked expired`, { transactionId: transaction.id });

        // Notify merchant of expiry
        const updatedTx = { ...transaction, status: 'expired' };
        sendWebhookToMerchant(updatedTx, 'payment.expired').catch(err => {
          logger.error('Webhook error on expiry', { error: err.message });
        });

      } catch (expireError) {
        logger.error('❌ Failed to mark transaction as expired', {
          transactionId: transaction.id,
          error:         expireError.message,
        });
        result.action = 'ERROR';
        result.error  = expireError.message;
      }

      return result;
    }

    // ── All other errors: increment retry counter ──────────────────────────
    result.action = 'ERROR';
    result.error  = error.message;

    const newErrorCount = (transaction.reconciliation_errors || 0) + 1;

    try {
      await supabase
        .from('transactions')
        .update({
          reconciliation_errors:       newErrorCount,
          last_reconciliation_error:   error.message,
          last_reconciliation_attempt: new Date().toISOString(),
        })
        .eq('id', transaction.id);
    } catch (updateError) {
      logger.error('❌ Failed to update reconciliation error count', {
        transactionId: transaction.id,
        error:         updateError.message,
      });
    }

    logger.error('❌ Reconciliation error for transaction', {
      transactionId:        transaction.id,
      error:                error.message,
      reconciliationErrors: newErrorCount,
      remainingRetries:     MAX_RECONCILIATION_ERRORS - newErrorCount,
    });
  }

  return result;
};

// ============================================================================
// MAIN RECONCILIATION RUNNER
// ============================================================================
const runReconciliation = async () => {
  logger.info('🔄 Starting reconciliation run...');

  const startTime  = Date.now();
  const cutoffTime = new Date(Date.now() - MIN_AGE_MINUTES * 60 * 1000).toISOString();

  const { data: transactions, error } = await supabase
    .from('transactions')
    .select('*')
    .in('status', ['pending', 'initiated'])
    .lt('created_at', cutoffTime)
    .order('created_at', { ascending: true })
    .limit(BATCH_SIZE);

  if (error) {
    throw new Error(`Failed to fetch transactions for reconciliation: ${error.message}`);
  }

  if (!transactions || transactions.length === 0) {
    logger.info('✅ No transactions need reconciliation');
    return {
      scanned:  0,
      fixed:    0,
      skipped:  0,
      errors:   0,
      duration: `${Date.now() - startTime}ms`,
      results:  [],
    };
  }

  logger.info(`📋 Found ${transactions.length} transactions to reconcile`);

  const accessToken = await getAccessToken();

  const results = [];
  for (const transaction of transactions) {
    const result = await reconcileTransaction(transaction, accessToken);
    results.push(result);
  }

  const summary = {
    scanned:    results.length,
    fixed:      results.filter(r => r.action === 'FIXED').length,
    skipped:    results.filter(r => r.action.startsWith('SKIPPED')).length,
    inSync:     results.filter(r => r.action === 'ALREADY_IN_SYNC').length,
    expired:    results.filter(r => r.action === 'EXPIRED').length,
    autoFailed: results.filter(r => r.action === 'AUTO_FAILED').length,
    errors:     results.filter(r => r.action === 'ERROR').length,
    duration:   `${Date.now() - startTime}ms`,
    results,
  };

  logger.info('✅ Reconciliation complete', {
    scanned:    summary.scanned,
    fixed:      summary.fixed,
    expired:    summary.expired,
    autoFailed: summary.autoFailed,
    errors:     summary.errors,
    duration:   summary.duration,
  });

  return summary;
};

module.exports = { runReconciliation };