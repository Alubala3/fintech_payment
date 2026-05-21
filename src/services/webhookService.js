/**
 * Webhook Service
 *
 * Sends payment event notifications to merchant backends.
 * Features:
 *  - HMAC-SHA256 signature for security
 *  - Exponential backoff retry logic
 *  - Full delivery attempt logging in DB
 */

const axios   = require('axios');
const crypto  = require('crypto');
const { supabase } = require('../config/database');
const { logger }   = require('../utils/logger');

// ============================================================================
// CONFIG
// ============================================================================
const MAX_ATTEMPTS    = 5;
const RETRY_DELAYS_MS = [30000, 60000, 120000, 300000, 600000]; // 30s, 1m, 2m, 5m, 10m

// ============================================================================
// BUILD WEBHOOK PAYLOAD
// ============================================================================
const buildPayload = (event, transaction) => ({
  event,                          // e.g. 'payment.success'
  timestamp: new Date().toISOString(),
  data: {
    transactionId: transaction.id,
    referenceId:   transaction.mtn_reference_id,
    amount:        transaction.amount,
    currency:      transaction.currency,
    customerPhone: transaction.customer_phone,
    status:        transaction.status,
    provider:      transaction.provider || 'mtn',
    merchantId:    transaction.merchant_id,
    createdAt:     transaction.created_at,
    updatedAt:     transaction.status_updated_at,
  },
});

// ============================================================================
// GENERATE HMAC SIGNATURE
// FIX #2: Accepts a pre-stringified body to ensure signature always matches
//         the exact bytes sent over the wire — no double-stringify risk.
// ============================================================================
const generateSignature = (bodyString, secret) => {
  return 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(bodyString)   // already a string — single source of truth
    .digest('hex');
};

// ============================================================================
// CREATE DELIVERY RECORD
// ============================================================================
const createDeliveryRecord = async (transactionId, merchantId, event, payload) => {
  const { data, error } = await supabase
    .from('webhook_deliveries')
    .insert({
      transaction_id: transactionId,
      merchant_id:    merchantId,
      event,
      payload,
      status:         'pending',
      attempts:       0,
    })
    .select()
    .single();

  if (error) throw new Error(`Failed to create delivery record: ${error.message}`);
  return data;
};

// ============================================================================
// UPDATE DELIVERY RECORD
// ============================================================================
const updateDeliveryRecord = async (deliveryId, updates) => {
  const { error } = await supabase
    .from('webhook_deliveries')
    .update(updates)
    .eq('id', deliveryId);

  if (error) {
    logger.error('Failed to update webhook delivery record', { deliveryId, error: error.message });
  }
};

// ============================================================================
// SEND ONE ATTEMPT
// FIX #2: Stringify once here, pass the same string to both the request body
//         and the signature — guarantees they are always identical.
// ============================================================================
const sendAttempt = async (webhookUrl, payload, secret) => {
  const body      = JSON.stringify(payload);        // single stringify
  const signature = generateSignature(body, secret); // sign the exact bytes we send

  const response = await axios.post(webhookUrl, body, {
    timeout: 10000,
    headers: {
      'Content-Type':       'application/json',
      'X-FinPay-Signature': signature,
      'X-FinPay-Event':     payload.event,
      'X-FinPay-Timestamp': payload.timestamp,
    },
  });

  return response;
};

// ============================================================================
// HELPER — compute next retry timestamp from attempt number
// ============================================================================
const getNextRetryTime = (attempt) => {
  const delay = RETRY_DELAYS_MS[attempt - 1];
  return delay ? new Date(Date.now() + delay).toISOString() : null;
};

// ============================================================================
// MAIN — SEND WEBHOOK WITH RETRY
// ============================================================================
const sendWebhookToMerchant = async (transaction, event = 'payment.success') => {
  // Fetch merchant to get webhook URL and secret
  const { data: merchant, error: merchantError } = await supabase
    .from('merchants')
    .select('id, webhook_url, webhook_secret, business_name')
    .eq('id', transaction.merchant_id)
    .single();

  if (merchantError || !merchant) {
    logger.warn('⚠️ Merchant not found for webhook', { merchantId: transaction.merchant_id });
    return;
  }

  if (!merchant.webhook_url) {
    logger.info('ℹ️ Merchant has no webhook URL configured — skipping', {
      merchantId: merchant.id,
    });
    return;
  }

  // FIX #1: Fail loudly if webhook_secret is missing.
  // A missing secret means we cannot sign the request — delivery would be
  // insecure and unverifiable by the merchant. Do NOT fall back to a default.
  if (!merchant.webhook_secret) {
    logger.warn('⚠️ Merchant has no webhook_secret configured — skipping delivery', {
      merchantId: merchant.id,
    });
    return;
  }

  const payload = buildPayload(event, transaction);

  // Create delivery log record
  let delivery;
  try {
    delivery = await createDeliveryRecord(transaction.id, merchant.id, event, payload);
  } catch (err) {
    logger.error('❌ Failed to create webhook delivery record', { error: err.message });
    return;
  }

  logger.info(`📤 Sending webhook to merchant`, {
    merchantId:  merchant.id,
    webhookUrl:  merchant.webhook_url,
    event,
    deliveryId:  delivery.id,
  });

  // ── Retry loop ─────────────────────────────────────────────────────────────
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await sendAttempt(merchant.webhook_url, payload, merchant.webhook_secret);

      // ✅ Success
      await updateDeliveryRecord(delivery.id, {
        status:          'delivered',
        attempts:        attempt,
        last_attempt_at: new Date().toISOString(),
        delivered_at:    new Date().toISOString(),
        last_error:      null,
      });

      logger.info(`✅ Webhook delivered successfully`, {
        merchantId:   merchant.id,
        deliveryId:   delivery.id,
        attempt,
        statusCode:   response.status,
      });

      return { success: true, attempt, deliveryId: delivery.id };

    } catch (error) {
      const errorMsg    = error.response
        ? `HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`
        : error.message;

      const isLastAttempt = attempt === MAX_ATTEMPTS;
      const nextRetryAt   = isLastAttempt ? null : getNextRetryTime(attempt);

      await updateDeliveryRecord(delivery.id, {
        status:          isLastAttempt ? 'failed' : 'retrying',
        attempts:        attempt,
        last_attempt_at: new Date().toISOString(),
        next_retry_at:   nextRetryAt,
        last_error:      errorMsg,
      });

      logger.warn(`⚠️ Webhook attempt ${attempt}/${MAX_ATTEMPTS} failed`, {
        merchantId:   merchant.id,
        deliveryId:   delivery.id,
        error:        errorMsg,
        nextRetryAt,
      });

      if (isLastAttempt) {
        logger.error(`❌ Webhook delivery failed after ${MAX_ATTEMPTS} attempts`, {
          merchantId:    merchant.id,
          deliveryId:    delivery.id,
          event,
          transactionId: transaction.id,
        });
        return { success: false, attempt, deliveryId: delivery.id };
      }

      // Wait before retrying
      const delay = RETRY_DELAYS_MS[attempt - 1];
      logger.info(`⏳ Retrying webhook in ${delay / 1000}s...`, { deliveryId: delivery.id });
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
};

// ============================================================================
// RETRY FAILED WEBHOOKS — call this on a schedule (e.g. every minute)
//
// FIX #3: No longer calls sendWebhookToMerchant() which would create a new
//         delivery record and reset the attempt counter. Instead updates the
//         *existing* delivery record so the full history is preserved.
// ============================================================================
const retryFailedWebhooks = async () => {
  const { data: pending, error } = await supabase
    .from('webhook_deliveries')
    .select('*, transactions(*)')
    .eq('status', 'retrying')
    .lt('next_retry_at', new Date().toISOString())
    .lt('attempts', MAX_ATTEMPTS)
    .limit(20);

  if (error || !pending || pending.length === 0) return;

  logger.info(`🔄 Retrying ${pending.length} failed webhooks...`);

  for (const delivery of pending) {
    await retrySingleDelivery(delivery);
  }
};

// ============================================================================
// RETRY A SINGLE EXISTING DELIVERY RECORD
// Updates the existing row — does not create a new one.
// ============================================================================
const retrySingleDelivery = async (delivery) => {
  // Fetch fresh merchant data (secret may have rotated)
  const { data: merchant, error } = await supabase
    .from('merchants')
    .select('id, webhook_url, webhook_secret')
    .eq('id', delivery.merchant_id)
    .single();

  if (error || !merchant || !merchant.webhook_url || !merchant.webhook_secret) {
    logger.warn('⚠️ Cannot retry — merchant missing or misconfigured', {
      merchantId: delivery.merchant_id,
      deliveryId: delivery.id,
    });
    await updateDeliveryRecord(delivery.id, {
      status:     'failed',
      last_error: 'Merchant missing webhook_url or webhook_secret',
    });
    return;
  }

  const newAttemptCount = delivery.attempts + 1;
  const isLastAttempt   = newAttemptCount >= MAX_ATTEMPTS;

  try {
    await sendAttempt(merchant.webhook_url, delivery.payload, merchant.webhook_secret);

    await updateDeliveryRecord(delivery.id, {
      status:          'delivered',
      attempts:        newAttemptCount,
      last_attempt_at: new Date().toISOString(),
      delivered_at:    new Date().toISOString(),
      last_error:      null,
      next_retry_at:   null,
    });

    logger.info('✅ Retry delivered successfully', {
      deliveryId: delivery.id,
      attempt:    newAttemptCount,
    });

  } catch (err) {
    const errorMsg  = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
      : err.message;

    const nextRetryAt = isLastAttempt ? null : getNextRetryTime(newAttemptCount);

    await updateDeliveryRecord(delivery.id, {
      status:          isLastAttempt ? 'failed' : 'retrying',
      attempts:        newAttemptCount,
      last_attempt_at: new Date().toISOString(),
      next_retry_at:   nextRetryAt,
      last_error:      errorMsg,
    });

    logger.warn(`⚠️ Retry attempt failed`, {
      deliveryId:   delivery.id,
      attempt:      newAttemptCount,
      error:        errorMsg,
      nextRetryAt,
    });
  }
};

module.exports = { sendWebhookToMerchant, retryFailedWebhooks };