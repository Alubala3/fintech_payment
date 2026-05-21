/**
 * Webhook Simulator Service
 * 
 * Simulates MTN webhook events for local development
 * Use this to test webhook flow without real MTN API
 */

const axios = require('axios');
const { logger } = require('../utils/logger');

/**
 * Simulate a successful payment webhook
 */
const simulateSuccessfulPayment = async (transactionId, referenceId, options = {}) => {
  const {
    amount = '100',
    currency = 'EUR',
    phone = '+256701234567',
    webhookUrl = process.env.WEBHOOK_URL || 'http://localhost:3000/api/payments/webhook/mtn',
  } = options;

  const payload = {
    externalId: referenceId,
    financialTransactionId: Math.floor(Math.random() * 9999999999),
    status: 'SUCCESSFUL',
    amount,
    currency,
    payer: {
      partyIdType: 'MSISDN',
      partyId: phone,
    },
  };

  try {
    logger.info('📤 Sending simulated webhook (SUCCESS)', {
      transactionId,
      referenceId,
      webhookUrl,
    });

    const response = await axios.post(webhookUrl, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5000,
    });

    logger.info('✅ Webhook delivered (SUCCESS)', {
      transactionId,
      status: response.status,
      data: response.data,
    });

    return response.data;
  } catch (error) {
    logger.error('❌ Webhook delivery failed (SUCCESS)', {
      transactionId,
      error: error.message,
    });
    throw error;
  }
};

/**
 * Simulate a failed payment webhook
 */
const simulateFailedPayment = async (transactionId, referenceId, options = {}) => {
  const {
    amount = '100',
    currency = 'EUR',
    phone = '+256701234567',
    webhookUrl = process.env.WEBHOOK_URL || 'http://localhost:3000/api/payments/webhook/mtn',
  } = options;

  const payload = {
    externalId: referenceId,
    financialTransactionId: null,
    status: 'FAILED',
    amount,
    currency,
    payer: {
      partyIdType: 'MSISDN',
      partyId: phone,
    },
  };

  try {
    logger.info('📤 Sending simulated webhook (FAILED)', {
      transactionId,
      referenceId,
      webhookUrl,
    });

    const response = await axios.post(webhookUrl, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5000,
    });

    logger.info('✅ Webhook delivered (FAILED)', {
      transactionId,
      status: response.status,
      data: response.data,
    });

    return response.data;
  } catch (error) {
    logger.error('❌ Webhook delivery failed (FAILED)', {
      transactionId,
      error: error.message,
    });
    throw error;
  }
};

/**
 * Simulate a pending payment webhook
 */
const simulatePendingPayment = async (transactionId, referenceId, options = {}) => {
  const {
    amount = '100',
    currency = 'EUR',
    phone = '+256701234567',
    webhookUrl = process.env.WEBHOOK_URL || 'http://localhost:3000/api/payments/webhook/mtn',
  } = options;

  const payload = {
    externalId: referenceId,
    financialTransactionId: null,
    status: 'PENDING',
    amount,
    currency,
    payer: {
      partyIdType: 'MSISDN',
      partyId: phone,
    },
  };

  try {
    logger.info('📤 Sending simulated webhook (PENDING)', {
      transactionId,
      referenceId,
      webhookUrl,
    });

    const response = await axios.post(webhookUrl, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5000,
    });

    logger.info('✅ Webhook delivered (PENDING)', {
      transactionId,
      status: response.status,
      data: response.data,
    });

    return response.data;
  } catch (error) {
    logger.error('❌ Webhook delivery failed (PENDING)', {
      transactionId,
      error: error.message,
    });
    throw error;
  }
};

module.exports = {
  simulateSuccessfulPayment,
  simulateFailedPayment,
  simulatePendingPayment,
};