/**
 * Airtel Money Provider — Uganda
 *
 * All Airtel-specific logic lives here.
 * paymentService.js calls this provider without knowing any Airtel details.
 *
 * Supported phone prefixes: 070, 074, 075
 *
 * Environment variables required:
 *   AIRTEL_CLIENT_ID       — from Airtel Developer Portal
 *   AIRTEL_CLIENT_SECRET   — from Airtel Developer Portal
 *   AIRTEL_ENV             — 'sandbox' or 'production'
 *   AIRTEL_BASE_URL        — https://openapi.airtel.africa (production)
 *                            https://openapiuat.airtel.africa (sandbox)
 */

const axios  = require('axios');
const { logger } = require('../utils/logger');

const SUPPORTED_CURRENCIES = ['UGX'];

// ============================================================================
// CONFIG — reads from .env
// ============================================================================
const airtelConfig = {
  clientId:     process.env.AIRTEL_CLIENT_ID,
  clientSecret: process.env.AIRTEL_CLIENT_SECRET,
  environment:  process.env.AIRTEL_ENV || 'sandbox',
  baseUrl:      process.env.AIRTEL_BASE_URL || 'https://openapiuat.airtel.africa',
  country:      'UG',
  currency:     'UGX',
};

// ============================================================================
// TOKEN CACHE — same pattern as MTN
// ============================================================================
let cachedToken     = null;
let tokenExpiresAt  = null;

const getAccessToken = async () => {
  // Return cached token if still valid (with 60s buffer)
  if (cachedToken && tokenExpiresAt && Date.now() < tokenExpiresAt - 60000) {
    return cachedToken;
  }

  logger.info('[Airtel] Fetching new access token');

  const response = await axios.post(
    `${airtelConfig.baseUrl}/auth/oauth2/token`,
    {
      client_id:     airtelConfig.clientId,
      client_secret: airtelConfig.clientSecret,
      grant_type:    'client_credentials',
    },
    {
      headers: { 'Content-Type': 'application/json' },
      timeout: 10000,
    }
  );

  cachedToken    = response.data.access_token;
  tokenExpiresAt = Date.now() + (response.data.expires_in * 1000);

  logger.info('[Airtel] Access token obtained', {
    expiresIn: response.data.expires_in,
  });

  return cachedToken;
};

// ============================================================================
// FORMAT PHONE NUMBER — Airtel Uganda format (same as MTN)
// ============================================================================
const formatPhoneNumber = (phone) => {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '256' + cleaned.substring(1);
  }
  if (!cleaned.startsWith('256')) {
    cleaned = '256' + cleaned;
  }
  return cleaned; // Airtel uses without + prefix
};

// ============================================================================
// MAP AIRTEL STATUS → YOUR LIFECYCLE STATUS
// ============================================================================
const mapStatus = (airtelStatus) => {
  switch (airtelStatus) {
    case 'TS': return 'success';   // Transaction Successful
    case 'TF': return 'failed';    // Transaction Failed
    case 'TE': return 'expired';   // Transaction Expired
    case 'TI': return 'pending';   // Transaction Initiated
    case 'TP': return 'pending';   // Transaction Pending
    default:   return null;        // still pending
  }
};

// ============================================================================
// CHECK IF CURRENCY IS SUPPORTED
// ============================================================================
const supportsCurrency = (currency) => {
  const normalized = currency?.toUpperCase?.().trim();
  if (!normalized) return false;
  return SUPPORTED_CURRENCIES.includes(normalized);
};

// ============================================================================
// CREATE PAYMENT REQUEST — send to Airtel
// ============================================================================
const createPayment = async ({ externalId, amount, currency, customerPhone }) => {
  const accessToken    = await getAccessToken();
  const formattedPhone = formatPhoneNumber(customerPhone);

  const url = `${airtelConfig.baseUrl}/merchant/v2/payments/`;

  const headers = {
    Authorization:  `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'X-Country':    airtelConfig.country,
    'X-Currency':   airtelConfig.currency,
  };

  const body = {
    reference: externalId,
    subscriber: {
      country:  airtelConfig.country,
      currency: airtelConfig.currency,
      msisdn:   formattedPhone,
    },
    transaction: {
      amount:   amount.toString(),
      country:  airtelConfig.country,
      currency: airtelConfig.currency,
      id:       externalId,
    },
  };

  logger.info('📡 [Airtel] Calling payment API', { url, externalId, phone: formattedPhone });

  const response = await axios.post(url, body, { headers, timeout: 30000 });

  // Airtel returns status in response.data.status.code
  const statusCode    = response.data?.status?.code;
  const statusMessage = response.data?.status?.message;

  if (statusCode !== '200' && statusCode !== 'DP00800001006') {
    throw new Error(`Airtel payment failed: ${statusMessage} (${statusCode})`);
  }

  logger.info('✅ [Airtel] Payment request accepted', { externalId, statusCode });

  return {
    providerTransactionId: response.data?.data?.transaction?.id || externalId,
    providerStatus:        'PENDING',
    rawResponse:           response.data,
  };
};

// ============================================================================
// CHECK PAYMENT STATUS — query Airtel for latest status
// ============================================================================
const checkStatus = async (referenceId) => {
  const accessToken = await getAccessToken();

  const url = `${airtelConfig.baseUrl}/standard/v1/payments/${referenceId}`;

  const headers = {
    Authorization:  `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'X-Country':    airtelConfig.country,
    'X-Currency':   airtelConfig.currency,
  };

  logger.info('🔍 [Airtel] Checking payment status', { referenceId });

  const response = await axios.get(url, { headers, timeout: 10000 });

  const airtelStatus  = response.data?.data?.transaction?.status;
  const statusCode    = response.data?.status?.code;

  // Handle not found
  if (statusCode === 'DP00800003003' || statusCode === '404') {
    return {
      providerStatus: 'NOT_FOUND',
      mappedStatus:   'expired',
      rawResponse:    response.data,
    };
  }

  return {
    providerStatus: airtelStatus,
    mappedStatus:   mapStatus(airtelStatus),
    rawResponse:    response.data,
  };
};

// ============================================================================
// INITIATE DISBURSEMENT — for refunds and payouts
// ============================================================================
const createDisbursement = async ({ externalId, amount, currency, recipientPhone, note }) => {
  const accessToken    = await getAccessToken();
  const formattedPhone = formatPhoneNumber(recipientPhone);

  const url = `${airtelConfig.baseUrl}/standard/v1/disbursements/`;

  const headers = {
    Authorization:  `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'X-Country':    airtelConfig.country,
    'X-Currency':   airtelConfig.currency,
  };

  const body = {
    payee: {
      msisdn: formattedPhone,
    },
    reference:   note || 'FinPay disbursement',
    pin:         process.env.AIRTEL_DISBURSEMENT_PIN || '',
    transaction: {
      amount: amount.toString(),
      id:     externalId,
    },
  };

  logger.info('💸 [Airtel] Initiating disbursement', { externalId, phone: formattedPhone, amount });

  const response = await axios.post(url, body, { headers, timeout: 30000 });

  const statusCode = response.data?.status?.code;
  if (statusCode !== '200') {
    throw new Error(`Airtel disbursement failed: ${response.data?.status?.message}`);
  }

  return {
    providerTransactionId: response.data?.data?.transaction?.id || externalId,
    providerStatus:        'PENDING',
    rawResponse:           response.data,
  };
};

module.exports = {
  name:                'airtel',
  supportedCurrencies: SUPPORTED_CURRENCIES,
  supportsCurrency,
  createPayment,
  checkStatus,
  createDisbursement,
  formatPhoneNumber,
  mapStatus,
  getAccessToken, // exported for testing
};