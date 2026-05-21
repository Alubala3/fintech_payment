/**
 * Admin Routes
 * Place at: src/routes/adminRoutes.js
 *
 * Auth: email + password → session token (like Stripe / Flutterwave)
 *
 * POST  /api/v1/admin/login           — sign in
 * POST  /api/v1/admin/logout          — sign out
 * GET   /api/v1/admin/me              — current admin info
 * GET   /api/v1/admin/merchants       — all merchants
 * GET   /api/v1/admin/merchants/:id   — single merchant
 * PATCH /api/v1/admin/merchants/:id   — suspend / activate
 * GET   /api/v1/admin/transactions    — all transactions
 * GET   /api/v1/admin/stats           — overview numbers
 *
 * Set in .env:
 *   ADMIN_EMAIL=admin@finpay.ug
 *   ADMIN_PASSWORD=FinPay@Admin2026!
 */

const express  = require('express');
const { v4: uuidv4 } = require('uuid');
const { supabase } = require('../config/database');
const { logger }   = require('../utils/logger');

const router = express.Router();

// ── Credentials from .env ─────────────────────────────────────────────────────
const ADMIN_EMAIL    = process.env.ADMIN_EMAIL    || 'admin@finpay.ug';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'FinPay@Admin2026!';

// ── In-memory session store ───────────────────────────────────────────────────
const sessions = new Map(); // token → { email, createdAt }
const SESSION_TTL = 8 * 60 * 60 * 1000; // 8 hours

function createSession(email) {
  const token = uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, '');
  sessions.set(token, { email, createdAt: Date.now() });
  if (sessions.size > 100) {
    // Remove oldest session
    const oldest = [...sessions.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    sessions.delete(oldest[0]);
  }
  return token;
}

// ── Auth middleware ───────────────────────────────────────────────────────────
function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'];
  if (!token) {
    return res.status(401).json({ status: 'error', message: 'Not signed in. Please log in.', code: 'UNAUTHORIZED' });
  }
  const session = sessions.get(token);
  if (!session) {
    return res.status(401).json({ status: 'error', message: 'Session not found. Please log in again.', code: 'INVALID_TOKEN' });
  }
  if (Date.now() - session.createdAt > SESSION_TTL) {
    sessions.delete(token);
    return res.status(401).json({ status: 'error', message: 'Session expired. Please log in again.', code: 'SESSION_EXPIRED' });
  }
  req.admin = session;
  next();
}

// Also export for use in kycRoutes if needed
const requireAdminSecret = (req, res, next) => {
  const secret   = req.headers['x-admin-secret'];
  const expected = process.env.ADMIN_SECRET || 'finpay-admin-2026-change-this-in-production';
  if (!secret || secret !== expected) {
    return res.status(401).json({ status: 'error', message: 'Admin access required' });
  }
  next();
};

// ============================================================================
// POST /api/v1/admin/login
// Body: { email, password }
// ============================================================================
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ status: 'error', message: 'Email and password are required' });
    }

    const emailOk    = email.toLowerCase().trim() === ADMIN_EMAIL.toLowerCase().trim();
    const passwordOk = password === ADMIN_PASSWORD;

    if (!emailOk || !passwordOk) {
      logger.warn(`❌ Failed admin login: ${email}`);
      // Intentionally vague message to not leak which field was wrong
      return res.status(401).json({ status: 'error', message: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    const token = createSession(ADMIN_EMAIL);
    logger.info(`✅ Admin signed in: ${ADMIN_EMAIL}`);

    return res.json({
      status: 'success',
      data: {
        token,
        email:     ADMIN_EMAIL,
        role:      'super_admin',
        expiresIn: '8h',
      },
    });
  } catch (err) {
    logger.error('Admin login error', err);
    return res.status(500).json({ status: 'error', message: 'Login failed. Please try again.' });
  }
});

// ============================================================================
// POST /api/v1/admin/logout
// ============================================================================
router.post('/logout', (req, res) => {
  const token = req.headers['x-admin-token'];
  if (token) sessions.delete(token);
  return res.json({ status: 'success', message: 'Signed out successfully' });
});

// ============================================================================
// GET /api/v1/admin/me
// ============================================================================
router.get('/me', requireAdmin, (req, res) => {
  return res.json({ status: 'success', data: { email: req.admin.email, role: 'super_admin' } });
});

// ============================================================================
// GET /api/v1/admin/merchants
// ============================================================================
router.get('/merchants', requireAdmin, async (req, res) => {
  try {
    const { status, limit = 50, search } = req.query;

    let query = supabase
      .from('merchants')
      .select('id, business_name, email, status, kyc_status, created_at, payout_phone, api_key, sandbox_api_key, webhook_url')
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit), 200));

    if (status) query = query.eq('status', status);
    if (search) query = query.or(`business_name.ilike.%${search}%,email.ilike.%${search}%`);

    const { data: merchants, error } = await query;
    if (error) throw error;

    const ids = (merchants || []).map(m => m.id);
    let txCounts = {};
    if (ids.length > 0) {
      const { data: txData } = await supabase
        .from('transactions').select('merchant_id, amount, status').in('merchant_id', ids);
      (txData || []).forEach(t => {
        if (!txCounts[t.merchant_id]) txCounts[t.merchant_id] = { count: 0, revenue: 0 };
        txCounts[t.merchant_id].count++;
        if (t.status === 'success') txCounts[t.merchant_id].revenue += Number(t.amount) || 0;
      });
    }

    const enriched = (merchants || []).map(m => ({
      ...m,
      transaction_count: txCounts[m.id]?.count  || 0,
      total_revenue:     txCounts[m.id]?.revenue || 0,
      currency: 'UGX',
    }));

    return res.json({ status: 'success', data: enriched, meta: { count: enriched.length } });
  } catch (err) {
    logger.error('Admin merchants error', err);
    return res.status(500).json({ status: 'error', message: 'Failed to fetch merchants' });
  }
});

// ============================================================================
// GET /api/v1/admin/merchants/:id
// ============================================================================
router.get('/merchants/:id', requireAdmin, async (req, res) => {
  try {
    const { data: merchant, error } = await supabase
      .from('merchants').select('*').eq('id', req.params.id).single();
    if (error || !merchant) return res.status(404).json({ status: 'error', message: 'Merchant not found' });

    const { data: transactions } = await supabase
      .from('transactions')
      .select('id, amount, currency, status, created_at, provider')
      .eq('merchant_id', req.params.id)
      .order('created_at', { ascending: false })
      .limit(20);

    return res.json({ status: 'success', data: { ...merchant, recent_transactions: transactions || [] } });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Failed to fetch merchant' });
  }
});

// ============================================================================
// PATCH /api/v1/admin/merchants/:id
// Body: { status: 'active' | 'suspended' }
// ============================================================================
router.patch('/merchants/:id', requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['active', 'suspended'].includes(status)) {
      return res.status(400).json({ status: 'error', message: 'status must be active or suspended' });
    }
    const { error } = await supabase
      .from('merchants')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;
    logger.info(`Admin set merchant ${req.params.id} → ${status}`);
    return res.json({ status: 'success', message: `Merchant ${status} successfully` });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Failed to update merchant' });
  }
});

// ============================================================================
// GET /api/v1/admin/transactions
// ============================================================================
router.get('/transactions', requireAdmin, async (req, res) => {
  try {
    const { status, sandbox, limit = 100, merchant_id } = req.query;

    let query = supabase
      .from('transactions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit), 500));

    if (status)      query = query.eq('status', status);
    if (merchant_id) query = query.eq('merchant_id', merchant_id);
    if (sandbox === 'true')  query = query.eq('is_sandbox', true);
    if (sandbox === 'false') query = query.eq('is_sandbox', false);

    const { data: transactions, error } = await query;
    if (error) throw error;

    const all = transactions || [];
    const summary = {
      total:   all.length,
      success: all.filter(t => t.status === 'success').length,
      failed:  all.filter(t => t.status === 'failed').length,
      pending: all.filter(t => t.status === 'pending').length,
      revenue: all.filter(t => t.status === 'success').reduce((s, t) => s + (Number(t.amount) || 0), 0),
    };

    return res.json({ status: 'success', data: { transactions: all, summary } });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Failed to fetch transactions' });
  }
});

// ============================================================================
// GET /api/v1/admin/stats
// ============================================================================
router.get('/stats', requireAdmin, async (req, res) => {
  try {
    const [
      { count: totalMerchants },
      { count: activeMerchants },
      { count: kycPending },
      { count: kycApproved },
      { data: recentTx },
    ] = await Promise.all([
      supabase.from('merchants').select('*', { count: 'exact', head: true }),
      supabase.from('merchants').select('*', { count: 'exact', head: true }).eq('status', 'active'),
      supabase.from('kyc_applications').select('*', { count: 'exact', head: true }).eq('status', 'under_review'),
      supabase.from('merchants').select('*', { count: 'exact', head: true }).eq('kyc_status', 'approved'),
      supabase.from('transactions').select('amount, status').limit(500),
    ]);

    const txs     = recentTx || [];
    const revenue = txs.filter(t => t.status === 'success').reduce((s, t) => s + (Number(t.amount) || 0), 0);

    return res.json({
      status: 'success',
      data: {
        merchants:    { total: totalMerchants || 0, active: activeMerchants || 0 },
        kyc:          { pending: kycPending || 0, approved: kycApproved || 0 },
        transactions: { total: txs.length, success: txs.filter(t => t.status === 'success').length, failed: txs.filter(t => t.status === 'failed').length, revenue },
      },
    });
  } catch (err) {
    return res.status(500).json({ status: 'error', message: 'Failed to fetch stats' });
  }
});

module.exports = router;
module.exports.requireAdminSecret = requireAdminSecret;