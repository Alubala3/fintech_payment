/**
 * Provider Registry
 *
 * Central place to register and resolve payment providers.
 * Add new providers here — paymentService never needs to change.
 *
 * Usage:
 *   const provider = getProvider('mtn');
 *   await provider.createPayment(data);
 */

const mtn    = require('./mtn');
const airtel = require('./airtel');

const providers = {
  mtn,
  airtel,
};

/**
 * Get a provider by name
 * @param {string} providerName - 'mtn' | 'airtel'
 */
const getProvider = (providerName) => {
  const provider = providers[providerName?.toLowerCase()];
  if (!provider) {
    throw new Error(
      `Unknown payment provider: "${providerName}". Available: ${Object.keys(providers).join(', ')}`
    );
  }
  return provider;
};

/**
 * Auto-detect provider based on phone number prefix
 * MTN Uganda: 077, 078, 076
 * Airtel Uganda: 070, 075
 */
const detectProvider = (phone) => {
  const cleaned = phone.replace(/\D/g, '');
  const local   = cleaned.startsWith('256') ? cleaned.substring(3) : cleaned;
  const prefix  = local.substring(0, 3);

  const mtnPrefixes    = ['077', '078', '076', '039'];
  const airtelPrefixes = ['070', '075', '074'];

  if (mtnPrefixes.includes(prefix))    return getProvider('mtn');
  if (airtelPrefixes.includes(prefix)) return getProvider('airtel');

  // FIX: Don't silently default to MTN for unknown prefixes.
  // Throw a typed ValidationError so the error handler returns 400.
  const err = new Error(
    `Phone prefix "${prefix}" is not supported. Use MTN (077x/078x/076x) or Airtel (070x/075x/074x).`
  );
  err.status = 400;
  err.code   = 'UNSUPPORTED_PHONE_PREFIX';
  throw err;
};

module.exports = { getProvider, detectProvider };