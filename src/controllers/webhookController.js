const { logger } = require('../utils/logger');
const { select, update } = require('../config/database');
const { transitionStatus } = require('../services/paymentService');
const { sendWebhookToMerchant } = require('../services/webhookService');
const {
  recordWebhookReceived,
  recordStatusUpdated,
  recordMerchantNotified,
} = require('../services/transactionEventsService');

const webhookMTNController = async (req, res) => {
  try {
    const {
      externalId,
      financialTransactionId,
      status,
      amount,
      currency,
      payer
    } = req.body;

    // 1. Validate payload
    if (!externalId || !status) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid webhook payload — externalId and status required'
      });
    }

    logger.info('📩 MTN Webhook received', { externalId, status, amount, currency });

    // 2. Find transaction
    const transactions = await select('transactions', {
      where: { mtn_reference_id: externalId }
    });

    if (!transactions || transactions.length === 0) {
      logger.warn('⚠️ Transaction not found for webhook', { externalId });
      return res.status(404).json({
        status: 'error',
        message: 'Transaction not found'
      });
    }

    const transaction = transactions[0];

    // 3. Record webhook received event
    await recordWebhookReceived(transaction.id, transaction.merchant_id, {
      mtnStatus:   status,
      externalId,
      amount,
      currency,
      payer,
    });

    // 4. Prevent duplicate processing — terminal states are final
    const terminalStates = ['success', 'failed', 'expired', 'reversed'];
    if (terminalStates.includes(transaction.status)) {
      logger.info('⏭️ Webhook already processed — transaction in terminal state', {
        externalId,
        currentStatus: transaction.status
      });
      return res.json({
        status: 'success',
        message: 'Webhook already processed'
      });
    }

    // 5. Map MTN status → your lifecycle status
    let newStatus = null;

    if (status === 'SUCCESSFUL') {
      newStatus = 'success';
    } else if (status === 'FAILED') {
      newStatus = 'failed';
    } else if (status === 'TIMEOUT' || status === 'EXPIRED') {
      newStatus = 'expired';
    } else if (status === 'REVERSED') {
      newStatus = 'reversed';
    }

    if (!newStatus) {
      logger.warn('⚠️ Unknown MTN status received', { status, externalId });
      return res.status(400).json({
        status: 'error',
        message: `Unknown MTN status: ${status}`
      });
    }

    // 6. Transition status using lifecycle engine
    await transitionStatus(transaction.id, transaction.status, newStatus);

    // 7. Update full transaction record
    await update('transactions', transaction.id, {
      mtn_status:         status,
      mtn_transaction_id: financialTransactionId || externalId,
      metadata: {
        webhookReceived:   true,
        webhookTimestamp:  new Date().toISOString(),
        amount,
        currency,
        payer,
      }
    });

    // 8. Record status updated event
    await recordStatusUpdated(
      transaction.id,
      transaction.merchant_id,
      transaction.status,
      newStatus,
      { mtnStatus: status }
    );

    logger.info(`✅ Webhook processed: ${transaction.status} → ${newStatus}`, {
      externalId,
      transactionId: transaction.id,
      newStatus,
    });

    // 9. Fire merchant webhook (fire and forget — don't block MTN response)
    const event = newStatus === 'success' ? 'payment.success'
                : newStatus === 'failed'  ? 'payment.failed'
                : `payment.${newStatus}`;

    sendWebhookToMerchant({ ...transaction, status: newStatus }, event)
      .then(result => {
        recordMerchantNotified(transaction.id, transaction.merchant_id, {
          event,
          success:    result?.success ?? false,
          deliveryId: result?.deliveryId,
          attempt:    result?.attempt,
        });
      })
      .catch(err => {
        logger.error('❌ Merchant webhook failed', { error: err.message });
        recordMerchantNotified(transaction.id, transaction.merchant_id, {
          event,
          success: false,
          error:   err.message,
        });
      });

    return res.json({
      status: 'success',
      message: `Transaction updated to ${newStatus}`
    });

  } catch (error) {
    if (error.message.includes('Invalid transition')) {
      logger.warn('⚠️ Invalid status transition attempted', { error: error.message });
      return res.status(409).json({
        status: 'error',
        message: error.message
      });
    }

    logger.error('❌ Webhook controller error', error.message);
    return res.status(500).json({
      status: 'error',
      message: 'Webhook processing failed'
    });
  }
};

module.exports = { webhookMTNController };