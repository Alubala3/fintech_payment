/**
 * Merchant Registration & Auth Routes
 * Place at: src/routes/merchantRoutes.js
 *
 * DB columns confirmed:
 * id, business_name, email, api_key, webhook_url, status, created_at,
 * password_hash, session_token, session_expires_at, webhook_secret,
 * sandbox_api_key, updated_at, payout_phone, kyc_status, kyc_application_id
 *
 * NOT in DB: phone, api_key_hash
 */

const express  = require('express');
const bcrypt   = require('bcrypt');
const { v4: uuidv4 } = require('uuid');
const { supabase }     = require('../config/database');
const { asyncHandler } = require('../utils/asyncHandler');
const { logger }       = require('../utils/logger');
const { validate, schemas } = require('../middleware/validate');

const router = express.Router();

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateApiKey(sandbox = false) {
  const prefix = sandbox ? 'fpk_test_' : 'fpk_live_';
  return prefix + uuidv4().replace(/-/g, '');
}

async function createSession(merchantId) {
  const token     = uuidv4() + uuidv4().replace(/-/g, '');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h
  await supabase
    .from('merchants')
    .update({
      session_token:      token,
      session_expires_at: expiresAt.toISOString(),
    })
    .eq('id', merchantId);
  return { token, expiresAt };
}

// ── Session auth helper ────────────────────────────────────────────────────────
async function getMerchantFromSession(token) {
  if (!token) return null;
  const { data } = await supabase
    .from('merchants')
    .select('*')
    .eq('session_token', token)
    .gt('session_expires_at', new Date().toISOString())
    .single();
  return data || null;
}

// ============================================================================
// POST /api/v1/merchants/register
// ============================================================================
router.post('/register',
  validate(schemas.merchantRegister),
  asyncHandler(async (req, res) => {
    const { business_name, email, password, phone } = req.body;

    const { data: existing } = await supabase
      .from('merchants').select('id').eq('email', email).limit(1);

    if (existing && existing.length > 0) {
      return res.status(409).json({
        status:  'error',
        message: 'An account with this email already exists. Please log in instead.',
        code:    'EMAIL_TAKEN',
      });
    }

    const passwordHash  = await bcrypt.hash(password, 12);
    const liveApiKey    = generateApiKey(false);
    const sandboxApiKey = generateApiKey(true);
    const merchantId    = uuidv4();

    const record = {
      id:              merchantId,
      business_name,
      email,
      password_hash:   passwordHash,
      api_key:         liveApiKey,
      sandbox_api_key: sandboxApiKey,
      status:          'active',
      kyc_status:      'not_started',
      created_at:      new Date().toISOString(),
      updated_at:      new Date().toISOString(),
      ...(phone ? { payout_phone: phone } : {}),
    };

    const { data: merchant, error } = await supabase
      .from('merchants')
      .insert(record)
      .select('id, business_name, email, status, kyc_status, created_at')
      .single();

    if (error) {
      logger.error('❌ Merchant registration DB error', {
        message: error.message, code: error.code, hint: error.hint,
      });
      return res.status(500).json({
        status:  'error',
        message: 'Registration failed. Please try again.',
        debug:   process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }

    const session = await createSession(merchantId);
    logger.info(`✅ New merchant registered: ${email} (${business_name})`);

    return res.status(201).json({
      status:  'success',
      message: 'Account created successfully! Complete KYC to start accepting payments.',
      data: {
        merchant: {
          id:            merchant.id,
          business_name: merchant.business_name,
          email:         merchant.email,
          kyc_status:    merchant.kyc_status,
        },
        sessionToken:  session.token,
        sessionExpiry: session.expiresAt,
        apiKeys: { sandbox: sandboxApiKey, live: liveApiKey },
        nextStep: 'Complete KYC verification to activate live payments',
      },
    });
  })
);

// ============================================================================
// POST /api/v1/merchants/login
// ============================================================================
router.post('/login',
  validate(schemas.merchantLogin),
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;

    const { data: merchants } = await supabase
      .from('merchants').select('*').eq('email', email).limit(1);

    const merchant = merchants?.[0];

    const validPassword = merchant
      ? await bcrypt.compare(password, merchant.password_hash)
      : await bcrypt.hash('dummy', 10);

    if (!merchant || !validPassword) {
      return res.status(401).json({
        status: 'error', message: 'Invalid email or password.', code: 'INVALID_CREDENTIALS',
      });
    }

    if (merchant.status !== 'active') {
      return res.status(403).json({
        status: 'error', message: 'Your account has been suspended.', code: 'ACCOUNT_SUSPENDED',
      });
    }

    const session = await createSession(merchant.id);
    logger.info(`✅ Merchant logged in: ${email}`);

    return res.json({
      status: 'success',
      data: {
        merchant: {
          id:             merchant.id,
          business_name:  merchant.business_name,
          email:          merchant.email,
          kyc_status:     merchant.kyc_status,
          status:         merchant.status,
          api_key:        merchant.api_key,
          sandbox_api_key: merchant.sandbox_api_key,
          webhook_url:    merchant.webhook_url,
          webhook_secret: merchant.webhook_secret,
        },
        sessionToken:  session.token,
        sessionExpiry: session.expiresAt,
      },
    });
  })
);

// ============================================================================
// POST /api/v1/merchants/logout
// ============================================================================
router.post('/logout', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  if (token) {
    await supabase
      .from('merchants')
      .update({ session_token: null, session_expires_at: null })
      .eq('session_token', token);
  }
  return res.json({ status: 'success', message: 'Logged out successfully.' });
}));

// ============================================================================
// GET /api/v1/merchants/profile
// ============================================================================
router.get('/profile', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  if (!token) return res.status(401).json({ status: 'error', message: 'Session token required' });

  const { data: merchant } = await supabase
    .from('merchants')
    .select('id, business_name, email, payout_phone, status, kyc_status, api_key, sandbox_api_key, webhook_url, webhook_secret, created_at')
    .eq('session_token', token)
    .gt('session_expires_at', new Date().toISOString())
    .single();

  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  return res.json({ status: 'success', data: merchant });
}));

// ============================================================================
// GET /api/v1/merchants/transactions
// ============================================================================
router.get('/transactions', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { status, limit = 50 } = req.query;

  let query = supabase
    .from('transactions')
    .select('*')
    .eq('merchant_id', merchant.id)
    .order('created_at', { ascending: false })
    .limit(parseInt(limit));

  if (status) query = query.eq('status', status);

  const { data: transactions, error } = await query;

  if (error) {
    logger.error('❌ Failed to load transactions', error);
    return res.status(500).json({ status: 'error', message: 'Failed to load transactions' });
  }

  const all = transactions || [];
  const summary = {
    total:   all.length,
    success: all.filter(t => t.status === 'success').length,
    pending: all.filter(t => t.status === 'pending').length,
    failed:  all.filter(t => t.status === 'failed').length,
    expired: all.filter(t => t.status === 'expired').length,
  };

  return res.json({ status: 'success', data: { transactions: all, summary } });
}));

// ============================================================================
// GET /api/v1/merchants/webhooks
// ============================================================================
router.get('/webhooks', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { status, limit = 50 } = req.query;

  let query = supabase
    .from('webhook_deliveries')
    .select('*')
    .eq('merchant_id', merchant.id)
    .order('created_at', { ascending: false })
    .limit(parseInt(limit));

  if (status) query = query.eq('status', status);

  const { data: webhooks } = await query;

  return res.json({ status: 'success', data: { webhooks: webhooks || [] } });
}));

// ============================================================================
// POST /api/v1/merchants/webhooks/:id/replay
// ============================================================================
router.post('/webhooks/:deliveryId/replay', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { deliveryId } = req.params;

  const { data: delivery } = await supabase
    .from('webhook_deliveries')
    .select('*')
    .eq('id', deliveryId)
    .eq('merchant_id', merchant.id)
    .single();

  if (!delivery) return res.status(404).json({ status: 'error', message: 'Webhook delivery not found' });

  await supabase
    .from('webhook_deliveries')
    .update({ status: 'pending', retry_count: 0, next_retry_at: new Date().toISOString() })
    .eq('id', deliveryId);

  return res.json({ status: 'success', message: 'Webhook queued for replay' });
}));

// ============================================================================
// PATCH /api/v1/merchants/webhook-url
// ============================================================================
router.patch('/webhook-url', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { webhookUrl } = req.body;
  if (!webhookUrl) return res.status(400).json({ status: 'error', message: 'webhookUrl is required' });

  const { error } = await supabase
    .from('merchants')
    .update({ webhook_url: webhookUrl, updated_at: new Date().toISOString() })
    .eq('id', merchant.id);

  if (error) return res.status(500).json({ status: 'error', message: 'Failed to update webhook URL' });

  logger.info(`✅ Webhook URL updated for merchant ${merchant.id}`);
  return res.json({ status: 'success', message: 'Webhook URL updated successfully' });
}));

// ============================================================================
// POST /api/v1/merchants/verify-admin
// ============================================================================
router.post('/verify-admin', asyncHandler(async (req, res) => {
  const secret   = req.headers['x-admin-secret'] || req.body?.secret;
  const expected = process.env.ADMIN_SECRET || 'finpay-admin-2026-change-this-in-production';

  if (!secret || secret !== expected) {
    return res.status(401).json({ status: 'error', message: 'Invalid admin secret' });
  }

  const { count: merchantCount } = await supabase
    .from('merchants').select('*', { count: 'exact', head: true });

  const { count: kycPending } = await supabase
    .from('kyc_applications').select('*', { count: 'exact', head: true }).eq('status', 'under_review');

  return res.json({
    status: 'success',
    data: { verified: true, merchantCount, kycPending },
  });
}));

// ============================================================================
// POST /api/v1/merchants/webhook-test
// Sends a test webhook event to the merchant's configured webhook URL
// ============================================================================
router.post('/webhook-test', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  if (!merchant.webhook_url) {
    return res.status(400).json({ status: 'error', message: 'No webhook URL configured. Add one in Settings first.' });
  }

  const axios = require('axios');
  const crypto = require('crypto');

  const payload = {
    event: 'payment.test',
    data: {
      id:             'txn_test_' + Math.random().toString(36).substr(2, 12),
      amount:         10000,
      currency:       'UGX',
      status:         'success',
      customer_phone: '0771234567',
      provider:       'mtn',
      created_at:     new Date().toISOString(),
    },
    timestamp: new Date().toISOString(),
  };

  const signature = merchant.webhook_secret
    ? crypto.createHmac('sha256', merchant.webhook_secret).update(JSON.stringify(payload)).digest('hex')
    : 'no-secret-configured';

  const start = Date.now();
  try {
    const response = await axios.post(merchant.webhook_url, payload, {
      headers: {
        'Content-Type':       'application/json',
        'x-finpay-signature': `sha256=${signature}`,
        'x-finpay-event':     'payment.test',
      },
      timeout: 10000,
    });

    const duration = Date.now() - start;
    logger.info('✅ Test webhook delivered', { merchantId: merchant.id, status: response.status, duration });

    return res.json({
      status: 'success',
      data: { responseCode: response.status, duration, message: 'Test webhook delivered successfully' },
    });
  } catch (err) {
    const duration = Date.now() - start;
    logger.warn('⚠️ Test webhook failed', { merchantId: merchant.id, error: err.message });
    return res.status(200).json({
      status: 'success',
      data: { responseCode: err.response?.status || 0, duration, message: `Webhook failed: ${err.message}` },
    });
  }
}));

// ============================================================================
// GET /api/v1/merchants/customers
// Derives unique customers from transactions table
// ============================================================================
router.get('/customers', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { limit = 500, offset = 0, search, provider } = req.query;

  let query = supabase
    .from('transactions')
    .select('customer_phone, provider, amount, status, created_at')
    .eq('merchant_id', merchant.id)
    .order('created_at', { ascending: false });

  if (provider) query = query.eq('provider', provider);

  const { data: txns, error } = await query;
  if (error) return res.status(500).json({ status: 'error', message: 'Failed to load customers' });

  // Aggregate by phone number
  const phoneMap = {};
  (txns || []).forEach(t => {
    const key = t.customer_phone;
    if (!phoneMap[key]) {
      phoneMap[key] = {
        phone:           key,
        provider:        t.provider,
        totalSpent:      0,
        transactionCount: 0,
        lastPaymentAt:   t.created_at,
        firstPaymentAt:  t.created_at,
      };
    }
    if (t.status === 'success') phoneMap[key].totalSpent += Number(t.amount);
    phoneMap[key].transactionCount++;
    if (t.created_at > phoneMap[key].lastPaymentAt) phoneMap[key].lastPaymentAt = t.created_at;
    if (t.created_at < phoneMap[key].firstPaymentAt) phoneMap[key].firstPaymentAt = t.created_at;
  });

  let customers = Object.values(phoneMap).sort((a, b) => b.totalSpent - a.totalSpent);

  // Apply search filter
  if (search) {
    customers = customers.filter(c => c.phone.includes(search));
  }

  const total = customers.length;
  const paged = customers.slice(Number(offset), Number(offset) + Number(limit));

  return res.json({ status: 'success', data: { customers: paged, total } });
}));

// ============================================================================
// POST /api/v1/merchants/rotate-key
// Rotates the live or sandbox API key
// ============================================================================
router.post('/rotate-key', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { type = 'live' } = req.body;
  const { v4: uuidv4 } = require('uuid');

  if (!['live', 'sandbox'].includes(type)) {
    return res.status(400).json({ status: 'error', message: 'type must be live or sandbox' });
  }

  const newKey = type === 'sandbox'
    ? 'fpk_test_' + uuidv4().replace(/-/g, '')
    : 'fpk_live_' + uuidv4().replace(/-/g, '');

  const field = type === 'sandbox' ? 'sandbox_api_key' : 'api_key';

  const { error } = await supabase
    .from('merchants')
    .update({ [field]: newKey, updated_at: new Date().toISOString() })
    .eq('id', merchant.id);

  if (error) return res.status(500).json({ status: 'error', message: 'Failed to rotate key' });

  logger.info(`🔑 ${type} API key rotated`, { merchantId: merchant.id });

  return res.json({
    status:  'success',
    message: `${type === 'sandbox' ? 'Sandbox' : 'Live'} API key rotated successfully`,
    data:    { [type === 'sandbox' ? 'sandboxKey' : 'apiKey']: newKey },
  });
}));

// ============================================================================
// PATCH /api/v1/merchants/profile
// Update business name, email, phone
// ============================================================================
router.patch('/profile', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { business_name, email, payout_phone } = req.body;
  const updates = { updated_at: new Date().toISOString() };

  if (business_name) updates.business_name = business_name;
  if (payout_phone)  updates.payout_phone  = payout_phone;
  if (email && email !== merchant.email) {
    // Check email not taken
    const { data: existing } = await supabase
      .from('merchants').select('id').eq('email', email).neq('id', merchant.id).limit(1);
    if (existing?.length > 0) {
      return res.status(409).json({ status: 'error', message: 'Email already in use' });
    }
    updates.email = email;
  }

  const { error } = await supabase.from('merchants').update(updates).eq('id', merchant.id);
  if (error) return res.status(500).json({ status: 'error', message: 'Failed to update profile' });

  logger.info('✅ Merchant profile updated', { merchantId: merchant.id });
  return res.json({ status: 'success', message: 'Profile updated successfully', data: updates });
}));

// ============================================================================
// POST /api/v1/merchants/change-password
// ============================================================================
router.post('/change-password', asyncHandler(async (req, res) => {
  const token = req.headers['x-session-token'];
  const merchant = await getMerchantFromSession(token);
  if (!merchant) return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });

  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ status: 'error', message: 'currentPassword and newPassword are required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ status: 'error', message: 'New password must be at least 8 characters' });
  }

  const valid = await bcrypt.compare(currentPassword, merchant.password_hash);
  if (!valid) return res.status(401).json({ status: 'error', message: 'Current password is incorrect' });

  const newHash = await bcrypt.hash(newPassword, 12);
  const { error } = await supabase
    .from('merchants')
    .update({ password_hash: newHash, updated_at: new Date().toISOString() })
    .eq('id', merchant.id);

  if (error) return res.status(500).json({ status: 'error', message: 'Failed to update password' });

  logger.info('🔐 Merchant password changed', { merchantId: merchant.id });
  return res.json({ status: 'success', message: 'Password updated successfully' });
}));

module.exports = router;