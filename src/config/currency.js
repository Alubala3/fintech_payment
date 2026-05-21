/**
 * Currency Configuration
 * Central place to manage supported currencies, validation, and formatting.
 * Switch PRODUCTION_CURRENCY to 'UGX' when going live with MTN Uganda.
 */

// ── Supported currencies per environment ──────────────────────────────────────
const SANDBOX_CURRENCY    = 'EUR';   // MTN sandbox only accepts EUR
const PRODUCTION_CURRENCY = 'UGX';  // MTN Uganda production uses UGX

// ── All currencies the system accepts ─────────────────────────────────────────
const SUPPORTED_CURRENCIES = ['EUR', 'UGX', 'USD', 'GBP', 'KES', 'TZS', 'RWF'];

// ── Currency metadata ──────────────────────────────────────────────────────────
const CURRENCY_META = {
  EUR: { symbol: '€',  decimals: 2, name: 'Euro' },
  UGX: { symbol: 'UGX', decimals: 0, name: 'Ugandan Shilling' },
  USD: { symbol: '$',  decimals: 2, name: 'US Dollar' },
  GBP: { symbol: '£',  decimals: 2, name: 'British Pound' },
  KES: { symbol: 'KES', decimals: 2, name: 'Kenyan Shilling' },
  TZS: { symbol: 'TZS', decimals: 2, name: 'Tanzanian Shilling' },
  RWF: { symbol: 'RWF', decimals: 0, name: 'Rwandan Franc' },
};

// ── Get the default currency based on environment ─────────────────────────────
const getDefaultCurrency = () => {
  const env = process.env.NODE_ENV;
  if (env === 'production') return PRODUCTION_CURRENCY;
  return SANDBOX_CURRENCY;
};

// ── Validate a currency string ─────────────────────────────────────────────────
// Returns { valid: true, currency: 'UGX' } or { valid: false, message: '...' }
const validateCurrency = (currency) => {
  if (!currency || typeof currency !== 'string') {
    return { valid: false, message: 'Currency is required.' };
  }

  const normalized = currency.toUpperCase().trim();

  if (!SUPPORTED_CURRENCIES.includes(normalized)) {
    return {
      valid:   false,
      message: `Currency "${normalized}" is not supported. Supported: ${SUPPORTED_CURRENCIES.join(', ')}`,
    };
  }

  return { valid: true, currency: normalized };
};

// ── Format an amount for display ───────────────────────────────────────────────
// e.g. formatAmount(5000, 'UGX') → 'UGX 5,000'
//      formatAmount(12.5, 'EUR') → '€12.50'
const formatAmount = (amount, currency) => {
  const normalized = (currency || getDefaultCurrency()).toUpperCase().trim();
  const meta       = CURRENCY_META[normalized];

  if (!meta) return `${normalized} ${amount}`;

  const num = Number(amount);
  if (isNaN(num)) return `${normalized} ${amount}`;

  const formatted = num.toLocaleString('en-US', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  });

  // Prefix symbol for common currencies, otherwise use code
  if (['EUR', 'USD', 'GBP'].includes(normalized)) {
    return `${meta.symbol}${formatted}`;
  }

  return `${meta.symbol} ${formatted}`;
};

// ── Check if a currency is valid for a given provider environment ──────────────
const isCurrencyValidForEnvironment = (currency) => {
  const normalized = currency?.toUpperCase?.().trim();
  const env        = process.env.NODE_ENV;

  if (env === 'production') {
    return normalized === PRODUCTION_CURRENCY;
  }

  // Sandbox and development accept EUR (MTN sandbox limitation)
  return normalized === SANDBOX_CURRENCY;
};

module.exports = {
  validateCurrency,
  getDefaultCurrency,
  formatAmount,
  isCurrencyValidForEnvironment,
  SUPPORTED_CURRENCIES,
  SANDBOX_CURRENCY,
  PRODUCTION_CURRENCY,
  CURRENCY_META,
};