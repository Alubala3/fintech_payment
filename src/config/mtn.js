/**
 * MTN MoMo API Configuration
 * 
 * Configuration for MTN Collections API including:
 * - OAuth2 authentication
 * - API endpoints
 * - Request timeouts
 * 
 * Reference: https://momodeveloper.mtn.com/
 */

const dotenv = require('dotenv');
const { logger } = require('../utils/logger');

dotenv.config();

/**
 * MTN API Configuration Object
 * 
 * Contains all settings needed to interact with MTN MoMo API
 */
const mtnConfig = {
  // Base URL for MTN Sandbox API
  baseUrl: process.env.MTN_BASE_URL || 'https://sandbox.momodeveloper.mtn.com',

  // Primary Key (UUID format) - Subscription key for API calls
  primaryKey: process.env.MTN_PRIMARY_KEY,

  // Secondary Key (UUID format) - Backup subscription key for failover
  secondaryKey: process.env.MTN_SECONDARY_KEY,

  // Timeout for API requests (in milliseconds)
  timeout: parseInt(process.env.MTN_TIMEOUT || '30000', 10),

  // Supported currencies
  supportedCurrencies: ['UGX', 'EUR', 'USD'],

  // API version
  version: 'v1_0',

  // Target environment
  targetEnvironment: process.env.MTN_TARGET_ENVIRONMENT || 'sandbox',
};

/**
 * Validate Configuration
 * 
 * Ensures all required environment variables are set.
 * Throws an error if configuration is incomplete.
 */
const validateConfig = () => {
  const errors = [];

  // Check subscription key
  if (!mtnConfig.primaryKey) {
    errors.push('MTN_PRIMARY_KEY is missing');
  }

  // Check OAuth2 credentials
  if (!process.env.MTN_API_USER) {
    errors.push('MTN_API_USER is missing');
  }

  if (!process.env.MTN_API_KEY) {
    errors.push('MTN_API_KEY is missing');
  }

  // Check target environment
  if (!mtnConfig.targetEnvironment) {
    errors.push('MTN_TARGET_ENVIRONMENT is missing');
  }

  if (errors.length > 0) {
    const errorMessage = errors.join('\n  - ');
    logger.error('❌ MTN Configuration Errors:', { errors });
    throw new Error(
      'Missing required MTN configuration:\n  - ' + errorMessage + '\n\n' +
      'Please set these environment variables in your .env file:\n' +
      '  - MTN_PRIMARY_KEY (from MTN Dashboard → Collections API)\n' +
      '  - MTN_API_USER (from MTN Dashboard → Settings → API User)\n' +
      '  - MTN_API_KEY (from MTN Dashboard → Settings → API Key)\n' +
      '  - MTN_TARGET_ENVIRONMENT (sandbox or production)\n\n' +
      'Get them from: https://momodeveloper.mtn.com'
    );
  }

  logger.info('✅ MTN Configuration validated successfully', {
    baseUrl: mtnConfig.baseUrl,
    environment: mtnConfig.targetEnvironment,
    hasKeys: !!mtnConfig.primaryKey && !!process.env.MTN_API_USER,
  });

  return true;
};

// Validate on module load
try {
  validateConfig();
} catch (error) {
  logger.error('MTN Configuration Error:', error.message);
  throw error;
}

module.exports = {
  mtnConfig,
  validateConfig,
};