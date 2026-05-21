/**
 * Global test setup
 * File: tests/setup.js
 *
 * Runs once before all test suites.
 * Loads .env so Supabase credentials are available during integration tests.
 */

const path = require('path');

module.exports = async () => {
  // Load environment variables from .env
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

  // Set test environment flag (prevents stress-test mode from activating)
  process.env.NODE_ENV = 'test';

  console.log('\n🧪 FinPay Test Suite starting...');
  console.log(`   Supabase URL : ${process.env.SUPABASE_URL ? '✅ loaded' : '❌ missing'}`);
  console.log(`   Admin Secret : ${process.env.ADMIN_SECRET ? '✅ loaded' : '⚠️  using default'}`);
  console.log('');
};