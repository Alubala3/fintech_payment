/**
 * MTN Mobile Money Provider
 *
 * All MTN-specific logic lives here.
 * paymentService.js calls this provider without knowing any MTN details.
 */

const axios = require('axios');
const { mtnConfig } = require('../config/mtn');
const { getAccessToken } = require('../services/mtnAuthService');
const { logger } = require('../utils/logger');

// FIX: Define supported currencies directly here as the source of truth.
// Previously relied solely on mtnConfig.supportedCurrencies which could be
// undefined/misconfigured, causing supportsCurrency() to always return false
// and throw a 500 even for valid UGX requests.
const SUPPORTED_CURRENCIES = ['UGX'];

// ============================================================================
// FORMAT PHONE NUMBER — MTN Uganda format
// ============================================================================
const formatPhoneNumber = (phone) => {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '256' + cleaned.substring(1);
  }
  if (!cleaned.startsWith('256')) {
    cleaned = '256' + cleaned;
  }
  return '+' + cleaned;
};

// ============================================================================
// MAP MTN STATUS → YOUR LIFECYCLE STATUS
// ============================================================================
const mapStatus = (mtnStatus) => {
  switch (mtnStatus) {
    case 'SUCCESSFUL': return 'success';
    case 'FAILED':     return 'failed';
    case 'TIMEOUT':
    case 'EXPIRED':    return 'expired';
    default:           return null; // still pending
  }
};

// ============================================================================
// CHECK IF CURRENCY IS SUPPORTED
// FIX: Was reading from mtnConfig.supportedCurrencies which may be undefined.
// Now checks local SUPPORTED_CURRENCIES first, falls back to config if present.
// ============================================================================
const supportsCurrency = (currency) => {
  const normalized = currency?.toUpperCase?.().trim();
  if (!normalized) return false;

  // Check local list first (always reliable)
  if (SUPPORTED_CURRENCIES.includes(normalized)) return true;

  // Also honour anything extra defined in mtnConfig (if valid array)
  if (Array.isArray(mtnConfig?.supportedCurrencies)) {
    return mtnConfig.supportedCurrencies
      .map(c => c.toUpperCase().trim())
      .includes(normalized);
  }

  return false;
};

// ============================================================================
// CREATE PAYMENT REQUEST — send to MTN
// ============================================================================
const createPayment = async ({ externalId, amount, currency, customerPhone }) => {
  const accessToken    = await getAccessToken();
  const formattedPhone = formatPhoneNumber(customerPhone);

  const url = `${mtnConfig.baseUrl}/collection/v1_0/requesttopay`;

  const headers = {
    Authorization:               `Bearer ${accessToken}`,
    'X-Reference-Id':            externalId,
    'X-Target-Environment':      mtnConfig.environment || 'sandbox',
    'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
    'Content-Type':              'application/json',
  };

  const body = {
    amount:   amount.toString(),
    currency: currency.toUpperCase().trim(),
    externalId,
    payer: {
      partyIdType: 'MSISDN',
      partyId:     formattedPhone,
    },
    payerMessage: 'Payment request',
    payeeNote:    'Payment received',
  };

  logger.info('📡 [MTN] Calling requesttopay API', { url, externalId });

  const response = await axios.post(url, body, { headers });

  return {
    providerTransactionId: response.headers['x-reference-id'] || externalId,
    providerStatus:        'PENDING',
    rawResponse:           response.data,
  };
};

// ============================================================================
// CHECK PAYMENT STATUS — query MTN for latest status
// ============================================================================
const checkStatus = async (referenceId) => {
  const accessToken = await getAccessToken();

  const url = `${mtnConfig.baseUrl}/collection/v1_0/requesttopay/${referenceId}`;

  const headers = {
    Authorization:               `Bearer ${accessToken}`,
    'X-Target-Environment':      mtnConfig.environment || 'sandbox',
    'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
  };

  logger.info('🔍 [MTN] Checking payment status', { referenceId });

  const response = await axios.get(url, { headers, timeout: 10000 });
  const mtnStatus = response.data.status;

  return {
    providerStatus: mtnStatus,
    mappedStatus:   mapStatus(mtnStatus),
    rawResponse:    response.data,
  };
};

module.exports = {
  name: 'mtn',
  supportedCurrencies: SUPPORTED_CURRENCIES, // expose for paymentService error messages
  supportsCurrency,
  createPayment,
  checkStatus,
  formatPhoneNumber,
  mapStatus,
};