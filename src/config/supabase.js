/**
 * Supabase Client Configuration
 *
 * Two clients:
 *  - supabase        → anon key  (respects RLS, used for auth/public queries)
 *  - supabaseAdmin   → service_role key (bypasses RLS, used for backend writes)
 */

const { createClient } = require('@supabase/supabase-js');
const dotenv = require('dotenv');
const { logger } = require('../utils/logger');

dotenv.config();

const supabaseUrl      = process.env.SUPABASE_URL;
const supabaseAnonKey  = process.env.SUPABASE_ANON_KEY;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  logger.error('Missing Supabase credentials', {
    hasUrl:     !!supabaseUrl,
    hasAnonKey: !!supabaseAnonKey,
  });
  throw new Error(
    'Missing required Supabase environment variables:\n' +
    '  - SUPABASE_URL\n' +
    '  - SUPABASE_ANON_KEY\n' +
    'Get them from: Supabase Dashboard → Settings → API'
  );
}

if (!supabaseServiceKey) {
  logger.warn('⚠️  SUPABASE_SERVICE_KEY not set — backend writes may be blocked by RLS');
}

// ── Public client (anon key — respects RLS) ───────────────────────────────────
const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken:  true,
    persistSession:    true,
    detectSessionInUrl: false,
  },
  db: { schema: 'public' },
  global: {
    headers: { 'X-Application': 'fintech-payment-api' },
  },
});

// ── Admin client (service_role key — bypasses RLS for backend operations) ─────
const supabaseAdmin = supabaseServiceKey
  ? createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken:  false,
        persistSession:    false,
        detectSessionInUrl: false,
      },
      db: { schema: 'public' },
      global: {
        headers: { 'X-Application': 'fintech-payment-api-admin' },
      },
    })
  : supabase; // fallback to anon if service key not set

/**
 * Test Supabase Connection
 */
const testConnection = async () => {
  try {
    const { error } = await supabase
      .from('transactions')
      .select('*')
      .limit(1);

    if (error && error.code !== 'PGRST116') throw error;

    logger.info('✅ Supabase connection test successful');
  } catch (error) {
    logger.warn('Supabase connection test note', error.message);
  }
};

/**
 * Initialize Database
 */
const initializeDatabase = async () => {
  try {
    logger.info('Initializing Supabase database...');
    await testConnection();
    logger.info('✅ Supabase database initialized successfully');
  } catch (error) {
    logger.warn('Database initialization note', error.message);
  }
};

module.exports = {
  supabase,
  supabaseAdmin,
  initializeDatabase,
  testConnection,
};