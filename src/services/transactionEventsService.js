/**
 * Transaction Events Service
 *
 * Records every significant moment in a payment's lifecycle.
 * Uses supabaseAdmin (service_role) to bypass RLS for backend writes.
 */

const { supabaseAdmin } = require('../config/supabase');
const { logger }        = require('../utils/logger');

// ============================================================================
// RECORD A SINGLE EVENT
// ============================================================================
const recordEvent = async (transactionId, merchantId, event, details = {}) => {
  try {
    const { error } = await supabaseAdmin
      .from('transaction_events')
      .insert({
        transaction_id: transactionId,
        merchant_id:    merchantId,
        event,
        details,
      });

    if (error) {
      logger.warn(`⚠️ Failed to record event [${event}]`, {
        transactionId,
        error: error.message,
      });
    } else {
      logger.info(`📋 Event recorded [${event}]`, { transactionId });
    }
  } catch (err) {
    // Never let event logging crash the main payment flow
    logger.warn(`⚠️ Event recording threw an error [${event}]`, {
      transactionId,
      error: err.message,
    });
  }
};

// ============================================================================
// CONVENIENCE METHODS
// ============================================================================

const recordInitiated = (transactionId, merchantId, details) =>
  recordEvent(transactionId, merchantId, 'initiated', details);

const recordProviderRequested = (transactionId, merchantId, details) =>
  recordEvent(transactionId, merchantId, 'provider_requested', details);

const recordWebhookReceived = (transactionId, merchantId, details) =>
  recordEvent(transactionId, merchantId, 'webhook_received', details);

const recordStatusUpdated = (transactionId, merchantId, fromStatus, toStatus, details = {}) =>
  recordEvent(transactionId, merchantId, 'status_updated', {
    from: fromStatus,
    to:   toStatus,
    ...details,
  });

const recordMerchantNotified = (transactionId, merchantId, details) =>
  recordEvent(transactionId, merchantId, 'merchant_notified', details);

// ============================================================================
// FETCH EVENTS FOR A TRANSACTION
// ============================================================================
const getTransactionEvents = async (transactionId) => {
  const { data, error } = await supabaseAdmin
    .from('transaction_events')
    .select('*')
    .eq('transaction_id', transactionId)
    .order('created_at', { ascending: true });

  if (error) {
    logger.error('Failed to fetch transaction events', {
      transactionId,
      error: error.message,
    });
    return [];
  }

  return data;
};

module.exports = {
  recordEvent,
  recordInitiated,
  recordProviderRequested,
  recordWebhookReceived,
  recordStatusUpdated,
  recordMerchantNotified,
  getTransactionEvents,
};