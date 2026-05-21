/**
 * Airtel Webhook Handler
 * Add this to your webhookController.js or webhookRoutes.js
 *
 * Airtel sends POST to your webhook URL when payment status changes.
 * Register your webhook URL in the Airtel Developer Portal.
 */

// ============================================================================
// ADD THIS ROUTE to webhookRoutes.js or server.js:
// app.post('/api/v1/webhooks/airtel', handleAirtelWebhook);
// ============================================================================

const handleAirtelWebhook = async (req, res) => {
  try {
    const payload = req.body;

    logger.info('[Airtel Webhook] Received', { payload });

    // Airtel webhook payload structure:
    // {
    //   "transaction": {
    //     "id": "AIRTEL_TXN_ID",
    //     "message": "Paid UGX 5000",
    //     "status_code": "TS",
    //     "airtel_money_id": "CI200819.1234.C00001"
    //   }
    // }

    const transaction = payload?.transaction;
    if (!transaction) {
      return res.status(400).json({ status: 'error', message: 'Invalid webhook payload' });
    }

    const airtelStatus  = transaction.status_code;
    const referenceId   = transaction.id;
    const { mapStatus } = require('../providers/airtel');
    const mappedStatus  = mapStatus(airtelStatus);

    if (!mappedStatus || mappedStatus === 'pending') {
      logger.info('[Airtel Webhook] Still pending, ignoring', { referenceId, airtelStatus });
      return res.status(200).json({ status: 'received' });
    }

    // Find transaction by reference_id
    const { supabase } = require('../config/database');
    const { data: tx, error } = await supabase
      .from('transactions')
      .select('*')
      .eq('reference_id', referenceId)
      .eq('provider', 'airtel')
      .single();

    if (error || !tx) {
      logger.warn('[Airtel Webhook] Transaction not found', { referenceId });
      return res.status(200).json({ status: 'not_found' });
    }

    if (['success', 'failed'].includes(tx.status)) {
      logger.info('[Airtel Webhook] Already finalized, skipping', { referenceId, status: tx.status });
      return res.status(200).json({ status: 'already_finalized' });
    }

    // Update transaction status
    const now = new Date().toISOString();
    const updates = {
      status:     mappedStatus,
      updated_at: now,
      provider_ref: transaction.airtel_money_id || referenceId,
      ...(mappedStatus === 'success' && { completed_at: now }),
      ...(mappedStatus === 'failed'  && {
        failed_at:      now,
        failure_reason: transaction.message || 'Airtel payment failed',
      }),
    };

    await supabase
      .from('transactions')
      .update(updates)
      .eq('id', tx.id);

    // Fire webhook to merchant
    const { webhookService } = require('../services/webhookService');
    const eventType = mappedStatus === 'success' ? 'payment.success' : 'payment.failed';
    await webhookService.sendWebhook(tx.merchant_id, eventType, {
      transactionId: tx.id,
      referenceId,
      status:        mappedStatus,
      amount:        tx.amount,
      currency:      tx.currency,
      customerPhone: tx.customer_phone,
      provider:      'airtel',
    });

    logger.info(`✅ [Airtel Webhook] Transaction updated to ${mappedStatus}`, { referenceId });
    return res.status(200).json({ status: 'processed' });

  } catch (err) {
    logger.error('[Airtel Webhook] Error', { error: err.message });
    return res.status(500).json({ status: 'error', message: err.message });
  }
};

module.exports = { handleAirtelWebhook };