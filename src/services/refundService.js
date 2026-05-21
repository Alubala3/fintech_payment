/**
 * Refund Service
 *
 * Handles full refund lifecycle for MTN MoMo transactions.
 * Uses MTN Disbursements API to send money back to customer.
 */

const { v4: uuidv4 }   = require('uuid');
const axios            = require('axios');
const { mtnConfig }    = require('../config/mtn');
const { getAccessToken } = require('./mtnAuthService');
const { supabase }     = require('../config/database');
const { insert, update, getById, select } = require('../config/database');
const { transitionStatus } = require('./paymentService');
const { sendWebhookToMerchant } = require('./webhookService');
const { logger }       = require('../utils/logger');

// ============================================================================
// TYPED ERRORS
// ============================================================================
class RefundError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name   = 'RefundError';
    this.code   = code;
    this.status = status;
  }
}

// ============================================================================
// VALID REFUND STATES
// ============================================================================
const refundTransitions = {
  initiated: ['pending', 'failed'],
  pending:   ['success', 'failed'],
  success:   [],
  failed:    [],
};

const transitionRefundStatus = async (refundId, currentStatus, newStatus) => {
  const allowed = refundTransitions[currentStatus] || [];
  if (!allowed.includes(newStatus)) {
    throw new RefundError(
      `Invalid refund transition: ${currentStatus} → ${newStatus}`,
      'INVALID_REFUND_TRANSITION',
      409
    );
  }
  await update('refunds', refundId, {
    status:     newStatus,
    updated_at: new Date().toISOString(),
  });
  logger.info(`🔄 Refund status: ${currentStatus} → ${newStatus}`, { refundId });
};

// ============================================================================
// CREATE REFUND
// ============================================================================
const createRefund = async ({ transactionId, merchantId, reason }) => {

  // ── 1. Fetch original transaction ─────────────────────────────────────────
  const transaction = await getById('transactions', transactionId);

  if (!transaction) {
    throw new RefundError(
      `Transaction "${transactionId}" not found.`,
      'TRANSACTION_NOT_FOUND',
      404
    );
  }

  // ── 2. Must belong to this merchant ───────────────────────────────────────
  if (transaction.merchant_id !== merchantId) {
    throw new RefundError(
      'Transaction does not belong to this merchant.',
      'UNAUTHORIZED_REFUND',
      403
    );
  }

  // ── 3. Only success transactions can be refunded ──────────────────────────
  if (transaction.status !== 'success') {
    throw new RefundError(
      `Cannot refund a transaction with status "${transaction.status}". Only "success" transactions can be refunded.`,
      'INVALID_TRANSACTION_STATUS',
      422
    );
  }

  // ── 4. Check for existing refund (no double refunds) ──────────────────────
  const existing = await select('refunds', {
    where: { transaction_id: transactionId },
  });

  const activeRefund = existing.find(r => ['initiated', 'pending', 'success'].includes(r.status));
  if (activeRefund) {
    throw new RefundError(
      `A refund already exists for this transaction (status: ${activeRefund.status}).`,
      'REFUND_ALREADY_EXISTS',
      409
    );
  }

  const refundId    = uuidv4();
  const externalId  = uuidv4();

  // ── 5. Save refund as initiated ───────────────────────────────────────────
  await insert('refunds', {
    id:             refundId,
    transaction_id: transactionId,
    merchant_id:    merchantId,
    amount:         transaction.amount,
    currency:       transaction.currency,
    customer_phone: transaction.customer_phone,
    provider:       transaction.provider,
    reason:         reason || 'Merchant initiated refund',
    status:         'initiated',
    provider_ref:   externalId,
    created_at:     new Date().toISOString(),
    updated_at:     new Date().toISOString(),
  });

  logger.info('✅ Refund initiated', { refundId, transactionId, amount: transaction.amount });

  // ── 6. Call MTN Disbursements API ─────────────────────────────────────────
  try {
    await sendMtnRefund({
      externalId,
      amount:         transaction.amount,
      currency:       transaction.currency,
      customerPhone:  transaction.customer_phone,
      reason:         reason || 'Refund',
    });

    // ── 7. Transition initiated → pending ──────────────────────────────────
    await transitionRefundStatus(refundId, 'initiated', 'pending');

    // ── 8. Mark original transaction as reversed ───────────────────────────
    await transitionStatus(transactionId, 'success', 'reversed');

    await update('refunds', refundId, {
      status:     'pending',
      updated_at: new Date().toISOString(),
    });

    logger.info('⏳ Refund pending — MTN processing', { refundId, externalId });

    // ── 9. Fire webhook to merchant ────────────────────────────────────────
    sendWebhookToMerchant(
      { ...transaction, status: 'reversed', refundId },
      'payment.refunded'
    ).catch(err => {
      logger.error('Webhook error on refund', { error: err.message });
    });

    return {
      refundId,
      transactionId,
      amount:   transaction.amount,
      currency: transaction.currency,
      status:   'pending',
      message:  'Refund initiated successfully. Funds will be returned within 1-3 minutes.',
    };

  } catch (error) {
    logger.error('❌ MTN refund API failed', { refundId, error: error.message });

    // Mark refund as failed
    await transitionRefundStatus(refundId, 'initiated', 'failed');
    await update('refunds', refundId, {
      error_message: error.message,
      updated_at:    new Date().toISOString(),
    });

    throw new RefundError(
      `Refund failed: ${error.message}`,
      'REFUND_PROVIDER_ERROR',
      502
    );
  }
};

// ============================================================================
// SEND REFUND VIA MTN DISBURSEMENTS API
// ============================================================================
const sendMtnRefund = async ({ externalId, amount, currency, customerPhone, reason }) => {
  const accessToken = await getAccessToken();

  // Format phone to international
  let phone = customerPhone.replace(/\D/g, '');
  if (phone.startsWith('0')) phone = '256' + phone.substring(1);
  if (!phone.startsWith('256')) phone = '256' + phone;
  phone = '+' + phone;

  const url = `${mtnConfig.baseUrl}/disbursement/v1_0/transfer`;

  const headers = {
    'Authorization':               `Bearer ${accessToken}`,
    'X-Reference-Id':              externalId,
    'X-Target-Environment':        mtnConfig.environment || 'sandbox',
    'Ocp-Apim-Subscription-Key':   mtnConfig.primaryKey,
    'Content-Type':                'application/json',
  };

  const body = {
    amount:       amount.toString(),
    currency:     currency.toUpperCase(),
    externalId,
    payee: {
      partyIdType: 'MSISDN',
      partyId:     phone,
    },
    payerMessage: reason || 'Refund',
    payeeNote:    'Refund from merchant',
  };

  logger.info('📡 [MTN] Calling disbursement/transfer API', { url, externalId });

  const response = await axios.post(url, body, { headers, timeout: 15000 });

  return {
    providerRef:    externalId,
    providerStatus: 'PENDING',
    rawResponse:    response.data,
  };
};

// ============================================================================
// GET REFUND STATUS
// ============================================================================
const getRefundStatus = async (refundId, merchantId) => {
  const refund = await getById('refunds', refundId);

  if (!refund) {
    throw new RefundError(`Refund "${refundId}" not found.`, 'REFUND_NOT_FOUND', 404);
  }

  if (refund.merchant_id !== merchantId) {
    throw new RefundError('Refund does not belong to this merchant.', 'UNAUTHORIZED', 403);
  }

  // If still pending, check MTN for latest status
  if (refund.status === 'pending') {
    try {
      const mtnStatus = await checkMtnRefundStatus(refund.provider_ref);

      if (mtnStatus === 'success' && refund.status !== 'success') {
        await transitionRefundStatus(refundId, 'pending', 'success');
        refund.status = 'success';
        logger.info('✅ Refund confirmed by MTN', { refundId });
      } else if (mtnStatus === 'failed' && refund.status !== 'failed') {
        await transitionRefundStatus(refundId, 'pending', 'failed');
        refund.status = 'failed';
        logger.warn('❌ Refund failed at MTN', { refundId });
      }
    } catch (err) {
      logger.warn('Could not check MTN refund status', { refundId, error: err.message });
    }
  }

  return {
    refundId:      refund.id,
    transactionId: refund.transaction_id,
    amount:        refund.amount,
    currency:      refund.currency,
    status:        refund.status,
    reason:        refund.reason,
    createdAt:     refund.created_at,
    updatedAt:     refund.updated_at,
  };
};

// ============================================================================
// CHECK MTN DISBURSEMENT STATUS
// ============================================================================
const checkMtnRefundStatus = async (providerRef) => {
  const accessToken = await getAccessToken();

  const url = `${mtnConfig.baseUrl}/disbursement/v1_0/transfer/${providerRef}`;

  const response = await axios.get(url, {
    headers: {
      'Authorization':               `Bearer ${accessToken}`,
      'X-Target-Environment':        mtnConfig.environment || 'sandbox',
      'Ocp-Apim-Subscription-Key':   mtnConfig.primaryKey,
    },
    timeout: 10000,
  });

  const status = response.data?.status;
  if (status === 'SUCCESSFUL') return 'success';
  if (status === 'FAILED')     return 'failed';
  return 'pending';
};

// ============================================================================
// LIST REFUNDS FOR A MERCHANT
// ============================================================================
const listRefunds = async (merchantId, { limit = 20, offset = 0 } = {}) => {
  const { data, error } = await supabase
    .from('refunds')
    .select('*')
    .eq('merchant_id', merchantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw new Error(`Failed to fetch refunds: ${error.message}`);
  return data || [];
};

module.exports = {
  createRefund,
  getRefundStatus,
  listRefunds,
  RefundError,
};