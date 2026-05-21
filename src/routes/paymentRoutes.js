/**
 * Payment Routes
 * Handles all payment-related API endpoints
 */
const { supabase } = require('../config/database');
const express = require('express');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');
const { asyncHandler } = require('../utils/asyncHandler');
const { logger } = require('../utils/logger');
const { mtnConfig } = require('../config/mtn');
const { getAccessToken } = require('../services/mtnAuthService');

const {
  createPaymentRequest,
  checkPaymentStatus,
  getTransaction,
  getTransactionsByPhone,
} = require('../services/paymentService');

const {
  simulateSuccessfulPayment,
  simulateFailedPayment,
  simulatePendingPayment,
} = require('../services/webhookSimulator');

const router = express.Router();

// ============================================================================
// COLLECT PAYMENT
// ============================================================================

router.post('/collect-payment', asyncHandler(async (req, res) => {

  const { amount, currency, customerPhone } = req.body;
  const apiKey         = req.headers['x-api-key'];
  const idempotencyKey = req.headers['idempotency-key'];

  // 1. API key present
  if (!apiKey) {
    return res.status(401).json({ status: 'error', message: 'API key required' });
  }

  // 2. Idempotency key required
  if (!idempotencyKey) {
    return res.status(400).json({
      status:  'error',
      message: 'Idempotency-Key header is required',
    });
  }

  // 3. Merchant validation — auth before anything else
  const { data: merchants, error: merchantError } = await supabase
    .from('merchants')
    .select('*')
    .eq('api_key', apiKey)
    .eq('status', 'active')
    .limit(1);

  if (merchantError || !merchants || merchants.length === 0) {
    return res.status(401).json({ status: 'error', message: 'Invalid API key' });
  }

  const merchant = merchants[0];

  // 4. KYC check — merchant must be approved before accepting live payments
  if (merchant.kyc_status !== 'approved') {
    const messages = {
      not_started:  'Your account is not yet verified. Please complete KYC verification in your dashboard.',
      pending:      'Your KYC documents are still being reviewed. You will be notified once approved.',
      under_review: 'Your KYC documents are under review. Please wait for approval before collecting payments.',
      rejected:     'Your KYC application was rejected. Please re-submit your documents in the dashboard.',
    };
    return res.status(403).json({
      status:  'error',
      message: messages[merchant.kyc_status] || 'Account not verified. Please complete KYC.',
      code:    'KYC_NOT_APPROVED',
      kyc_status: merchant.kyc_status,
    });
  }

  // 5. STRESS-TEST MODE — use atomic Postgres function (no race conditions)
  if (process.env.NODE_ENV === 'stress-test') {
    const { getProvider, detectProvider } = require('../providers');

    let provider;
    try {
      provider = detectProvider(customerPhone);
    } catch (e) {
      return res.status(400).json({ status: 'error', message: 'Unsupported phone number' });
    }

    // Check for payload mutation first
    const { data: existingCheck } = await supabase
      .from('transactions')
      .select('amount, currency')
      .eq('idempotency_key', idempotencyKey)
      .eq('merchant_id', merchant.id)
      .limit(1);

    if (existingCheck && existingCheck.length > 0) {
      const orig = existingCheck[0];
      if (
        Number(orig.amount) !== Number(amount) ||
        orig.currency?.toUpperCase() !== currency?.toUpperCase()
      ) {
        return res.status(422).json({
          status:  'error',
          message: 'Idempotency key already used with a different payload.',
          original: { amount: orig.amount, currency: orig.currency },
          received: { amount, currency },
        });
      }
    }

    // Atomic get-or-create — eliminates race condition entirely
    const { data: tx, error: rpcError } = await supabase.rpc('get_or_create_transaction', {
      p_id:              uuidv4(),
      p_idempotency_key: idempotencyKey,
      p_merchant_id:     merchant.id,
      p_amount:          Number(amount),
      p_currency:        currency.toUpperCase(),
      p_phone:           customerPhone,
      p_provider:        provider.name,
      p_reference_id:    uuidv4(),
    });

    if (rpcError) {
      logger.error('❌ get_or_create_transaction failed', rpcError);
      return res.status(500).json({ status: 'error', message: 'Transaction creation failed' });
    }

          

       // Pass created_at back so k6 can detect new vs duplicate reliably
      logger.info('🧪 Mock get-or-create', { idempotencyKey, transactionId: tx.id });

      return res.status(200).json({
        status:  'success',
        message: 'Duplicate request — returning original transaction',
        data: {
          transactionId: tx.id,
          referenceId:   tx.mtn_reference_id,
          provider:      tx.provider,
          amount:        tx.amount,
          currency:      tx.currency,
          customerPhone: tx.customer_phone,
          status:        tx.status,
          createdAt:     tx.created_at,  // ← k6 uses this to detect first vs duplicate
        },
      });
  }

  // 5. PRODUCTION MODE — normal dedup check then create
  const { data: existing } = await supabase
    .from('transactions')
    .select('*')
    .eq('idempotency_key', idempotencyKey)
    .eq('merchant_id', merchant.id)
    .limit(1);

  if (existing && existing.length > 0) {
    const orig = existing[0];

    if (
      Number(orig.amount) !== Number(amount) ||
      orig.currency?.toUpperCase() !== currency?.toUpperCase()
    ) {
      logger.warn('⚠️  Payload mutation detected', { idempotencyKey });
      return res.status(422).json({
        status:  'error',
        message: 'Idempotency key already used with a different payload. ' +
                 'The original amount and currency cannot be changed.',
        original: { amount: orig.amount, currency: orig.currency },
        received: { amount, currency },
      });
    }

    logger.info('♻️  Duplicate request — returning original', { idempotencyKey });
    return res.status(200).json({
      status:  'success',
      message: 'Duplicate request — returning original transaction',
      data: {
        transactionId: orig.id,
        referenceId:   orig.mtn_reference_id,
        provider:      orig.provider,
        amount:        orig.amount,
        currency:      orig.currency,
        customerPhone: orig.customer_phone,
        status:        orig.status,
      },
    });
  }

  // 6. Create new payment (production)
  try {
    const result = await createPaymentRequest({
      amount,
      currency,
      customerPhone,
      merchant,
      idempotencyKey,
    });

    return res.status(201).json({ status: 'success', data: result });

  } catch (err) {
    const msg     = err?.message || '';
    const details = err?.details || '';
    const code    = err?.code || err?.error?.code || '';

    const isDuplicateKeyError =
      code === '23505' ||
      msg.includes('23505') ||
      msg.includes('duplicate key') ||
      msg.includes('unique_idempotency_key') ||
      details.includes('unique_idempotency_key');

    if (isDuplicateKeyError) {
      const { data: raceWinner } = await supabase
        .from('transactions')
        .select('*')
        .eq('idempotency_key', idempotencyKey)
        .eq('merchant_id', merchant.id)
        .limit(1);

      logger.info('⚡ Race condition handled', { idempotencyKey });
      return res.status(200).json({
        status:  'success',
        message: 'Duplicate request — returning original transaction',
        data: {
          transactionId: raceWinner?.[0]?.id,
          referenceId:   raceWinner?.[0]?.mtn_reference_id,
          provider:      raceWinner?.[0]?.provider,
          amount:        raceWinner?.[0]?.amount,
          currency:      raceWinner?.[0]?.currency,
          customerPhone: raceWinner?.[0]?.customer_phone,
          status:        raceWinner?.[0]?.status,
        },
      });
    }

    throw err;
  }

}));

// ============================================================================
// DIAGNOSTIC ENDPOINTS
// ============================================================================

router.get('/check-credentials', asyncHandler(async (req, res) => {
  const apiUserId    = process.env.MTN_API_USER;
  const apiKey       = process.env.MTN_API_KEY;
  const primaryKey   = process.env.MTN_PRIMARY_KEY;
  const secondaryKey = process.env.MTN_SECONDARY_KEY;

  res.json({
    status: 'credentials-check',
    loaded: {
      apiUserId:    !!apiUserId,
      apiKey:       !!apiKey,
      primaryKey:   !!primaryKey,
      secondaryKey: !!secondaryKey,
    },
    values: {
      apiUserId:    apiUserId    ? apiUserId.substring(0, 8)    + '...' : 'NOT SET',
      apiKey:       apiKey       ? apiKey.substring(0, 8)       + '...' : 'NOT SET',
      primaryKey:   primaryKey   ? primaryKey.substring(0, 8)   + '...' : 'NOT SET',
      secondaryKey: secondaryKey ? secondaryKey.substring(0, 8) + '...' : 'NOT SET',
    },
  });
}));

router.post('/get-mtn-token', asyncHandler(async (req, res) => {
  try {
    const apiUserId  = process.env.MTN_API_USER;
    const apiKey     = process.env.MTN_API_KEY;
    const primaryKey = process.env.MTN_PRIMARY_KEY;

    if (!apiUserId || !apiKey || !primaryKey) {
      return res.status(400).json({ status: 'error', message: 'Missing credentials in .env file' });
    }

    const basicAuth = `Basic ${Buffer.from(`${apiUserId}:${apiKey}`).toString('base64')}`;
    const response  = await axios.post(`${mtnConfig.baseUrl}/collection/token/`, {}, {
      headers: {
        'Content-Type':              'application/json',
        'Authorization':             basicAuth,
        'Ocp-Apim-Subscription-Key': primaryKey,
      },
      timeout: 10000, validateStatus: () => true,
    });

    if (response.status === 200 && response.data?.access_token) {
      return res.json({
        status:    'success',
        message:   'Token obtained successfully',
        token:     response.data.access_token.substring(0, 50) + '...',
        expiresIn: response.data.expires_in,
      });
    }
    return res.status(response.status || 400).json({
      status: 'error', message: 'Failed to get token from MTN',
      mtnStatus: response.status, mtnResponse: response.data,
    });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
}));

router.get('/debug-config', asyncHandler(async (req, res) => {
  res.json({
    status: 'debug',
    mtnConfig: {
      baseUrl: mtnConfig.baseUrl, version: mtnConfig.version,
      timeout: mtnConfig.timeout, targetEnvironment: mtnConfig.targetEnvironment,
    },
    environmentVariables: {
      MTN_API_USER:      process.env.MTN_API_USER      ? 'SET' : 'NOT SET',
      MTN_API_KEY:       process.env.MTN_API_KEY       ? 'SET' : 'NOT SET',
      MTN_PRIMARY_KEY:   process.env.MTN_PRIMARY_KEY   ? 'SET' : 'NOT SET',
      MTN_SECONDARY_KEY: process.env.MTN_SECONDARY_KEY ? 'SET' : 'NOT SET',
    },
  });
}));

router.get('/test-mtn', asyncHandler(async (req, res) => {
  try {
    const accessToken = await getAccessToken();
    const externalId  = uuidv4();
    const response = await axios.post(
      `${mtnConfig.baseUrl}/collection/${mtnConfig.version}/requesttopay`,
      {
        amount: '100', currency: 'EUR', externalId,
        payer: { partyIdType: 'MSISDN', partyId: '+256701234567' },
        payerMessage: 'Test payment', payeeNote: 'Test',
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
          'X-Reference-Id': externalId,
          'X-Target-Environment': 'sandbox',
          'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
        },
        timeout: mtnConfig.timeout,
      }
    );
    res.json({ status: 'success', message: 'MTN API connection working!', statusCode: response.status, referenceId: externalId });
  } catch (error) {
    res.status(error.response?.status || 500).json({
      status: 'error', message: 'MTN API test failed',
      error: error.message, mtnStatus: error.response?.status, mtnResponse: error.response?.data,
    });
  }
}));

// ============================================================================
// PAYMENT ENDPOINTS
// ============================================================================

router.get('/transaction/:transactionId', asyncHandler(async (req, res) => {
  const transaction = await getTransaction(req.params.transactionId);
  if (!transaction) return res.status(404).json({ status: 'error', message: 'Transaction not found' });
  res.json({ status: 'success', data: transaction });
}));

router.get('/customer/:customerPhone', asyncHandler(async (req, res) => {
  const { limit = 10, offset = 0 } = req.query;
  const transactions = await getTransactionsByPhone(req.params.customerPhone, {
    limit: Math.min(parseInt(limit, 10), 100),
    offset: Math.max(parseInt(offset, 10), 0),
  });
  res.json({ status: 'success', data: transactions });
}));

router.get('/status/:referenceId', asyncHandler(async (req, res) => {
  const result = await checkPaymentStatus(req.params.referenceId);
  res.json({ status: 'success', data: result });
}));

// ============================================================================
// WEBHOOK ENDPOINTS
// ============================================================================

const fintechSecurityMiddleware = require('../middleware/fintechSecurityMiddleware');
const { webhookMTNController }  = require('../controllers/webhookController');

router.post('/webhook/mtn', fintechSecurityMiddleware, webhookMTNController);

router.get('/webhook/status', asyncHandler(async (req, res) => {
  res.json({ status: 'success', webhook: { endpoint: '/api/payments/webhook/mtn', method: 'POST', status: 'active' } });
}));

// ============================================================================
// WEBHOOK SIMULATOR ENDPOINTS
// ============================================================================

router.post('/webhook/simulate/success', asyncHandler(async (req, res) => {
  const { transactionId, referenceId, amount, currency, phone } = req.body;
  if (!transactionId || !referenceId) return res.status(400).json({ status: 'error', message: 'transactionId and referenceId are required' });
  try {
    const result = await simulateSuccessfulPayment(transactionId, referenceId, { amount: amount || '100', currency: currency || 'EUR', phone: phone || '+256701234567' });
    res.json({ status: 'success', message: 'Webhook simulated successfully', result });
  } catch (error) {
    res.status(500).json({ status: 'error', message: 'Webhook simulation failed', error: error.message });
  }
}));

router.post('/webhook/simulate/failed', asyncHandler(async (req, res) => {
  const { transactionId, referenceId, amount, currency, phone } = req.body;
  if (!transactionId || !referenceId) return res.status(400).json({ status: 'error', message: 'transactionId and referenceId are required' });
  try {
    const result = await simulateFailedPayment(transactionId, referenceId, { amount: amount || '100', currency: currency || 'EUR', phone: phone || '+256701234567' });
    res.json({ status: 'success', message: 'Webhook simulated successfully', result });
  } catch (error) {
    res.status(500).json({ status: 'error', message: 'Webhook simulation failed', error: error.message });
  }
}));

router.post('/webhook/simulate/pending', asyncHandler(async (req, res) => {
  const { transactionId, referenceId, amount, currency, phone } = req.body;
  if (!transactionId || !referenceId) return res.status(400).json({ status: 'error', message: 'transactionId and referenceId are required' });
  try {
    const result = await simulatePendingPayment(transactionId, referenceId, { amount: amount || '100', currency: currency || 'EUR', phone: phone || '+256701234567' });
    res.json({ status: 'success', message: 'Webhook simulated successfully', result });
  } catch (error) {
    res.status(500).json({ status: 'error', message: 'Webhook simulation failed', error: error.message });
  }
}));

router.get('/webhook/simulator', asyncHandler(async (req, res) => {
  res.json({
    status: 'success',
    simulator: {
      enabled: true, description: 'Test webhook flow without MTN API',
      endpoints: { success: 'POST /api/payments/webhook/simulate/success', failed: 'POST /api/payments/webhook/simulate/failed', pending: 'POST /api/payments/webhook/simulate/pending' },
      payload: { transactionId: 'uuid (required)', referenceId: 'uuid (required)', amount: 'string (optional)', currency: 'string (optional)', phone: 'string (optional)' },
      example: { endpoint: 'POST /api/payments/webhook/simulate/success', payload: { transactionId: '6eb35188-d0f8-474b-a182-e90942566989', referenceId: 'a1ea239f-9ef7-49cb-b5d9-ef0a2354ad98', amount: '100', currency: 'EUR', phone: '+256705555555' } },
    },
  });
}));

module.exports = router;