/**
 * MTN Authentication Service
 * 
 * Handles getting and caching MTN sandbox access tokens
 */

const axios = require('axios');
const { mtnConfig } = require('../config/mtn');
const { logger } = require('../utils/logger');

// ✅ MOVE THESE OUTSIDE THE FUNCTION - at module scope
let cachedToken = null;
let tokenExpiry = null;

/**
 * Get MTN access token
 */
const getAccessToken = async () => {
  const now = Date.now();

  // ✅ Now cachedToken is accessible here
  if (cachedToken && tokenExpiry && now < tokenExpiry - 5000) {
    logger.debug('Returning cached MTN token');
    return cachedToken;
  }

  logger.info('Requesting new MTN access token...');

  const apiUserId = process.env.MTN_API_USER;
  const apiKey = process.env.MTN_API_KEY;
  const primaryKey = process.env.MTN_PRIMARY_KEY;

  // ✅ ADD VALIDATION
  if (!apiUserId || !apiKey || !primaryKey) {
    throw new Error(
      'Missing MTN credentials. Check .env file:\n' +
      '  - MTN_API_USER\n' +
      '  - MTN_API_KEY\n' +
      '  - MTN_PRIMARY_KEY'
    );
  }

  const credentials = `${apiUserId}:${apiKey}`;
  const basicAuth = `Basic ${Buffer.from(credentials).toString('base64')}`;

  const url = `${mtnConfig.baseUrl}/collection/token/`;

  try {
    logger.info('Making token request to MTN', { url });

    const response = await axios.post(
      url,
      {},
      {
        headers: {
          'Authorization': basicAuth,
          'Ocp-Apim-Subscription-Key': primaryKey,
          'Content-Type': 'application/json',
        },
        timeout: mtnConfig.timeout,
        validateStatus: () => true,  // Capture all status codes
      }
    );

    logger.info('MTN token response', { 
      status: response.status,
      hasToken: !!response.data?.access_token,
    });

    if (response.status === 200 && response.data?.access_token) {
      cachedToken = response.data.access_token;
      tokenExpiry = now + response.data.expires_in * 1000;

      logger.info('✅ MTN token obtained', { 
        expiresIn: response.data.expires_in,
        expiresAt: new Date(tokenExpiry).toISOString(),
      });
      return cachedToken;
    } else {
      logger.error('❌ MTN token request failed', {
        status: response.status,
        statusText: response.statusText,
        message: response.data?.message,
        data: response.data,
      });
      throw new Error(
        `Failed to get MTN token: ${response.data?.message || 'Unknown error'} (HTTP ${response.status})`
      );
    }
  } catch (err) {
    logger.error('❌ MTN token request error', {
      message: err.message,
      code: err.code,
      responseStatus: err.response?.status,
      responseData: err.response?.data,
    });
    throw err;
  }
};

module.exports = {
  getAccessToken,
};