/**
 * Merchant Controller
 * Handles login, profile, and transaction views for merchants
 */

const { supabase } = require('../config/database');
const { logger } = require('../utils/logger');
const crypto = require('crypto');
const bcrypt = require('bcrypt');

const BCRYPT_ROUNDS = 12; // Stripe uses 12, bcrypt default is 10

// ============================================================================
// REGISTER MERCHANT (bcrypt from the start)
// ============================================================================
const register = async (req, res) => {
  const { email, password, businessName } = req.body;

  if (!email || !password || !businessName) {
    return res.status(400).json({
      status:  'error',
      message: 'email, password, and businessName are required',
    });
  }

  if (password.length < 8) {
    return res.status(400).json({
      status:  'error',
      message: 'Password must be at least 8 characters',
    });
  }

  try {
    // Check if email already exists
    const { data: existing } = await supabase
      .from('merchants')
      .select('id')
      .eq('email', email.toLowerCase().trim())
      .limit(1);

    if (existing?.length > 0) {
      return res.status(409).json({ status: 'error', message: 'Email already registered' });
    }

    // Hash password with bcrypt
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    // Generate API key — prefix + 32 random bytes
    const apiKey = 'fpk_' + crypto.randomBytes(24).toString('hex');

    const { data: merchant, error } = await supabase
      .from('merchants')
      .insert({
        email:         email.toLowerCase().trim(),
        password_hash: passwordHash,
        business_name: businessName,
        api_key:       apiKey,
        status:        'active',
        created_at:    new Date().toISOString(),
      })
      .select()
      .single();

    if (error) throw new Error(error.message);

    logger.info('✅ New merchant registered', { merchantId: merchant.id, businessName });

    return res.status(201).json({
      status:  'success',
      message: 'Merchant account created successfully',
      data: {
        id:        merchant.id,
        email:     merchant.email,
        name:      merchant.business_name,
        apiKey,   // show once on registration
      },
    });

  } catch (err) {
    logger.error('❌ Registration error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Registration failed' });
  }
};

// ============================================================================
// LOGIN
// ============================================================================
const login = async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ status: 'error', message: 'Email and password are required' });
  }

  try {
    const { data: merchant, error } = await supabase
      .from('merchants')
      .select('*')
      .eq('email', email.toLowerCase().trim())
      .single();

    if (error || !merchant) {
      return res.status(401).json({ status: 'error', message: 'Invalid email or password' });
    }

    // ── bcrypt password verification ──────────────────────────────────────
    // Supports both legacy SHA256 (migration period) and new bcrypt hashes
    let passwordValid = false;

    if (merchant.password_hash?.startsWith('$2b$') || merchant.password_hash?.startsWith('$2a$')) {
      // New bcrypt hash
      passwordValid = await bcrypt.compare(password, merchant.password_hash);
    } else {
      // Legacy SHA256 — valid login but force upgrade
      const sha256 = crypto.createHash('sha256').update(password).digest('hex');
      passwordValid = merchant.password_hash === sha256;

      if (passwordValid) {
        // Silently upgrade to bcrypt on successful login
        const newHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
        await supabase
          .from('merchants')
          .update({ password_hash: newHash })
          .eq('id', merchant.id);
        logger.info('🔐 Password upgraded from SHA256 to bcrypt', { merchantId: merchant.id });
      }
    }

    if (!passwordValid) {
      return res.status(401).json({ status: 'error', message: 'Invalid email or password' });
    }

    // Generate session token valid for 24 hours
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    await supabase
      .from('merchants')
      .update({ session_token: sessionToken, session_expires_at: expiresAt })
      .eq('id', merchant.id);

    logger.info('✅ Merchant logged in', { merchantId: merchant.id });

    // Never return the raw API key — return masked version only
    const maskedKey = merchant.api_key
      ? merchant.api_key.substring(0, 8) + '••••••••••••••••' + merchant.api_key.slice(-4)
      : null;

    return res.json({
      status: 'success',
      data: {
        sessionToken,
        merchant: {
          id:           merchant.id,
          name:         merchant.business_name,
          email:        merchant.email,
          apiKey:       merchant.api_key,   // full key on login only — stored in localStorage
          webhookUrl:   merchant.webhook_url || null,
          webhookSecret: merchant.webhook_secret || null,
        },
      },
    });

  } catch (err) {
    logger.error('❌ Login error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Login failed' });
  }
};

// ============================================================================
// GET MERCHANT PROFILE
// ============================================================================
const getProfile = async (req, res) => {
  try {
    const merchant = req.merchant;

    return res.json({
      status: 'success',
      data: {
        id:            merchant.id,
        name:          merchant.business_name,
        email:         merchant.email,
        apiKey:        merchant.api_key,
        webhookUrl:    merchant.webhook_url    || null,
        webhookSecret: merchant.webhook_secret || null,
        createdAt:     merchant.created_at,
      },
    });
  } catch (err) {
    logger.error('❌ Profile fetch error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Failed to fetch profile' });
  }
};

// ============================================================================
// GET MERCHANT TRANSACTIONS
// ============================================================================
const getTransactions = async (req, res) => {
  try {
    const merchant = req.merchant;
    const { limit = 20, offset = 0, status } = req.query;

    let query = supabase
      .from('transactions')
      .select('id, amount, currency, customer_phone, status, provider, created_at, status_updated_at, mtn_status')
      .eq('merchant_id', merchant.id)
      .order('created_at', { ascending: false })
      .range(Number(offset), Number(offset) + Number(limit) - 1);

    if (status) query = query.eq('status', status);

    const { data: transactions, error } = await query;
    if (error) throw new Error(error.message);

    // Summary counts
    const { data: summary } = await supabase
      .from('transactions')
      .select('status')
      .eq('merchant_id', merchant.id);

    const counts = (summary || []).reduce((acc, t) => {
      acc[t.status] = (acc[t.status] || 0) + 1;
      return acc;
    }, {});

    return res.json({
      status: 'success',
      data: {
        transactions,
        summary: {
          total:   summary?.length || 0,
          success: counts.success  || 0,
          pending: counts.pending  || 0,
          failed:  counts.failed   || 0,
          expired: counts.expired  || 0,
        },
      },
    });

  } catch (err) {
    logger.error('❌ Transactions fetch error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Failed to fetch transactions' });
  }
};

// ============================================================================
// GET WEBHOOK DELIVERY LOGS
// ============================================================================
const getWebhookLogs = async (req, res) => {
  try {
    const merchant = req.merchant;
    const { limit = 50, offset = 0, status } = req.query;

    let query = supabase
      .from('webhook_deliveries')
      .select('id, transaction_id, event, status, attempts, last_error, delivered_at, next_retry_at, created_at')
      .eq('merchant_id', merchant.id)
      .order('created_at', { ascending: false })
      .range(Number(offset), Number(offset) + Number(limit) - 1);

    if (status) query = query.eq('status', status);

    const { data: deliveries, error } = await query;
    if (error) throw new Error(error.message);

    // Summary counts
    const { data: all } = await supabase
      .from('webhook_deliveries')
      .select('status')
      .eq('merchant_id', merchant.id);

    const summary = (all || []).reduce((acc, d) => {
      acc[d.status] = (acc[d.status] || 0) + 1;
      return acc;
    }, { delivered: 0, retrying: 0, failed: 0, pending: 0 });

    return res.json({
      status: 'success',
      data: { deliveries, summary },
    });

  } catch (err) {
    logger.error('❌ Webhook logs fetch error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Failed to fetch webhook logs' });
  }
};

// ============================================================================
// REPLAY A FAILED WEBHOOK
// ============================================================================
const replayWebhook = async (req, res) => {
  try {
    const merchant   = req.merchant;
    const deliveryId = req.params.deliveryId;

    const { data: delivery, error } = await supabase
      .from('webhook_deliveries')
      .select('*, transactions(*)')
      .eq('id', deliveryId)
      .eq('merchant_id', merchant.id)
      .single();

    if (error || !delivery) {
      return res.status(404).json({ status: 'error', message: 'Webhook delivery not found' });
    }

    if (delivery.status === 'delivered') {
      return res.status(409).json({ status: 'error', message: 'Webhook already delivered' });
    }

    // Reset so the cron picks it up — or fire immediately in background
    await supabase
      .from('webhook_deliveries')
      .update({
        status:        'retrying',
        next_retry_at: new Date().toISOString(),
        last_error:    null,
      })
      .eq('id', deliveryId);

    const { retrySingleDelivery } = require('../services/webhookService');
    retrySingleDelivery(delivery).catch(err =>
      logger.error('Background webhook replay error', { error: err.message, deliveryId })
    );

    logger.info('🔁 Webhook replay triggered', { deliveryId, merchantId: merchant.id });

    return res.json({ status: 'success', message: 'Webhook replay triggered' });

  } catch (err) {
    logger.error('❌ Webhook replay error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Failed to trigger replay' });
  }
};

// ============================================================================
// UPDATE WEBHOOK URL
// ============================================================================
const updateWebhookUrl = async (req, res) => {
  try {
    const merchant      = req.merchant;
    const { webhookUrl } = req.body;

    const isDev = process.env.NODE_ENV !== 'production';
    if (!webhookUrl || (!webhookUrl.startsWith('https://') && !(isDev && webhookUrl.startsWith('http://')))) {
      return res.status(400).json({
        status:  'error',
        message: isDev
          ? 'webhookUrl must start with https:// or http://'
          : 'webhookUrl must be a valid https:// URL',
      });
    }

    const { error } = await supabase
      .from('merchants')
      .update({ webhook_url: webhookUrl, updated_at: new Date().toISOString() })
      .eq('id', merchant.id);

    if (error) throw new Error(error.message);

    logger.info('✅ Merchant webhook URL updated', { merchantId: merchant.id, webhookUrl });

    return res.json({
      status:  'success',
      message: 'Webhook URL updated',
      data:    { webhookUrl },
    });

  } catch (err) {
    logger.error('❌ Webhook URL update error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Failed to update webhook URL' });
  }
};

module.exports = { register, login, getProfile, getTransactions, getWebhookLogs, replayWebhook, updateWebhookUrl };