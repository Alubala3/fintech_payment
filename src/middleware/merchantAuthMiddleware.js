/**
 * Merchant Auth Middleware
 * Validates session token for dashboard routes
 */

const { supabase } = require('../config/database');
const { logger } = require('../utils/logger');

const merchantAuth = async (req, res, next) => {
  const token = req.headers['x-session-token'] || req.query.token;

  if (!token) {
    return res.status(401).json({ status: 'error', message: 'Session token required' });
  }

  try {
    const { data: merchant, error } = await supabase
      .from('merchants')
      .select('*')
      .eq('session_token', token)
      .single();

    if (error || !merchant) {
      return res.status(401).json({ status: 'error', message: 'Invalid or expired session' });
    }

    // Check expiry
    if (new Date(merchant.session_expires_at) < new Date()) {
      return res.status(401).json({ status: 'error', message: 'Session expired — please login again' });
    }

    req.merchant = merchant;
    next();

  } catch (err) {
    logger.error('❌ Merchant auth error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Authentication failed' });
  }
};

module.exports = { merchantAuth };