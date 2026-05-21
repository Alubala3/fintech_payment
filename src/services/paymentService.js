/**
 * Payment Service
 *
 
 * Orchestrates payment lifecycle — provider-agnostic.
 * All provider-specific logic lives in src/providers/.
 */

// At the top of createPaymentRequest, after provider is resolved
const { validateCurrency, getDefaultCurrency, formatAmount } = require('../config/currency');

const { v4: uuidv4 } = require('uuid');
const { getProvider, detectProvider } = require('../providers');
const { logger } = require('../utils/logger');
const { insert, update, getById, select } = require('../config/database');

// ============================================================================
// TYPED ERRORS — caught by Express error handler and mapped to HTTP status
// ============================================================================




/**
 * ValidationError → 400 Bad Request
 * Use for any invalid input the client sent (wrong currency, missing field, etc.)
 */
class ValidationError extends Error {
  constructor(message, code = 'VALIDATION_ERROR') {
    super(message);
    this.name    = 'ValidationError';
    this.code    = code;
    this.status  = 400;
  }
}

/**
 * NotFoundError → 404 Not Found
 */
class NotFoundError extends Error {
  constructor(message, code = 'NOT_FOUND') {
    super(message);
    this.name   = 'NotFoundError';
    this.code   = code;
    this.status = 404;
  }
}

// ============================================================================
// VALID STATE TRANSITIONS — enforced in code
// ============================================================================
const validTransitions = {
  initiated: ['pending', 'failed'],
  pending:   ['success', 'failed', 'expired'],
  success:   ['reversed'],
  failed:    [],
  expired:   [],
  reversed:  [],
};

/**
 * Safely transition a transaction to a new status.
 * Throws if the transition is not allowed.
 */
const transitionStatus = async (transactionId, currentStatus, newStatus) => {
  const allowed = validTransitions[currentStatus] || [];

  if (!allowed.includes(newStatus)) {
    throw new Error(
      `Invalid transition: ${currentStatus} → ${newStatus} for transaction ${transactionId}`
    );
  }

  await update('transactions', transactionId, {
    status:            newStatus,
    status_updated_at: new Date().toISOString(),
  });

  logger.info(`🔄 Status transition: ${currentStatus} → ${newStatus}`, { transactionId });
};

// ============================================================================
// CREATE PAYMENT REQUEST
// ============================================================================
const createPaymentRequest = async ({
  amount,
  currency,
  customerPhone,
  merchant,
  idempotencyKey,
  providerName,
  
  
  
  
  // optional — auto-detected from phone if not provided
}) => {

  // ── Input validation — fail fast with 400, not 500 ─────────────────────────
  if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
    throw new ValidationError('Amount must be a positive number.', 'INVALID_AMOUNT');
  }

  if (!currency || typeof currency !== 'string') {
    throw new ValidationError('Currency is required.', 'MISSING_CURRENCY');
  }

  if (!customerPhone) {
    throw new ValidationError('Customer phone number is required.', 'MISSING_PHONE');
  }

  if (!merchant?.id) {
    throw new ValidationError('Merchant ID is required.', 'MISSING_MERCHANT');
  }

  const normalizedCurrency = currency.toUpperCase().trim();
  const transactionId      = uuidv4();
  const externalId         = uuidv4();

  // ── Resolve provider ───────────────────────────────────────────────────────
  let provider;
  try {
    provider = providerName
      ? getProvider(providerName)
      : detectProvider(customerPhone);
  } catch (err) {
    // detectProvider throws if phone prefix is unrecognised — return 400 not 500
    throw new ValidationError(
      `Could not determine payment provider for phone number "${customerPhone}". ` +
      `Please use a valid MTN or Airtel Uganda number.`,
      'UNSUPPORTED_PHONE_PREFIX'
    );
  }

  // ── Mock mode for stress testing — skips real MTN API call 
    if (process.env.NODE_ENV === 'stress-test') {
    await insert('transactions', {
      id:                transactionId,
      amount,
      currency:          normalizedCurrency,
      customer_phone:    customerPhone,
      status:            'pending',
      status_updated_at: new Date().toISOString(),
      merchant_id:       merchant.id,
      provider:          provider.name,
      mtn_reference_id:  externalId,
      idempotency_key:   idempotencyKey || null,
      metadata:          { mock: true },
    });
    logger.info('🧪 Mock transaction created', { transactionId });
    return {
      transactionId,
      referenceId:   externalId,
      provider:      provider.name,
      amount,
      currency:      normalizedCurrency,
      customerPhone,
      status:        'pending',
    };
  }

   // ── End mock mode ─

  // ── Validate currency — 400 not 500 ───────────────────────────────────────
  if (!provider.supportsCurrency(normalizedCurrency)) {
    throw new ValidationError(
      `Currency "${normalizedCurrency}" is not supported by provider "${provider.name}". ` +
      `Supported currencies: ${provider.supportedCurrencies?.join(', ') || 'UGX'}.`,
      'UNSUPPORTED_CURRENCY'
    );
  }

  // ── STEP 1: Save with status = 'initiated' ─────────────────────────────────
  await insert('transactions', {
    id:                transactionId,
    amount,
    currency:          normalizedCurrency,
    customer_phone:    customerPhone,
    status:            'initiated',
    status_updated_at: new Date().toISOString(),
    merchant_id:       merchant.id,
    provider:          provider.name,
    mtn_reference_id:  externalId,
    idempotency_key:   idempotencyKey || null,
    metadata:          {},
  });

  logger.info('✅ Transaction initiated', { transactionId, provider: provider.name });

  try {
    // ── STEP 2: Call provider API ────────────────────────────────────────────
    const providerResult = await provider.createPayment({
      externalId,
      amount,
      currency: normalizedCurrency,
      customerPhone,
    });

    // ── STEP 3: Provider accepted — transition initiated → pending ───────────
    await transitionStatus(transactionId, 'initiated', 'pending');

    await update('transactions', transactionId, {
      mtn_transaction_id: providerResult.providerTransactionId,
      mtn_status:         providerResult.providerStatus,
      metadata: {
        providerResponse: providerResult.rawResponse,
        timestamp:        new Date().toISOString(),
      },
    });

    logger.info('⏳ Transaction pending — waiting for customer', { transactionId, externalId });

    return {
      status:        'success',
      transactionId,
      referenceId:   externalId,
      provider:      provider.name,
      message:       'Payment request created',
      amount,
      currency:      normalizedCurrency,
      customerPhone,
    };

  } catch (error) {
    logger.error('❌ Payment request failed', { transactionId, error: error.message });

    try {
      await transitionStatus(transactionId, 'initiated', 'failed');
      await update('transactions', transactionId, {
        error_message: error.message,
        error_code:    error.code || 'UNKNOWN_ERROR',
      });
    } catch (updateError) {
      logger.error('Failed to update transaction with error', { transactionId, updateError });
    }

    throw error;
  }

  



};

// ============================================================================
// CHECK PAYMENT STATUS
// ============================================================================
const checkPaymentStatus = async (transactionId) => {
  try {
    logger.info('🔍 Checking payment status', { transactionId });

    const transaction = await getById('transactions', transactionId);

    // FIX: 404 instead of generic 500 "Transaction not found"
    if (!transaction) {
      throw new NotFoundError(`Transaction "${transactionId}" not found.`, 'TRANSACTION_NOT_FOUND');
    }

    // Terminal states — no need to call provider
    const terminalStates = ['success', 'failed', 'expired', 'reversed'];
    if (terminalStates.includes(transaction.status)) {
      logger.info('⛔ Transaction already in terminal state', {
        transactionId,
        status: transaction.status,
      });
      return buildStatusResponse(transaction, transaction.status);
    }

    // ── Resolve provider ─────────────────────────────────────────────────────
    const provider = getProvider(transaction.provider || 'mtn');

    // ── Call provider for latest status ──────────────────────────────────────
    const { providerStatus, mappedStatus, rawResponse } = await provider.checkStatus(
      transaction.mtn_reference_id
    );

    logger.info('📊 Provider status response', { providerStatus, transactionId });

    // Only transition if status actually changed
    if (mappedStatus && mappedStatus !== transaction.status) {
      await transitionStatus(transactionId, transaction.status, mappedStatus);
      await update('transactions', transactionId, {
        mtn_status: providerStatus,
        metadata: {
          providerResponse: rawResponse,
          lastChecked:      new Date().toISOString(),
        },
      });
    }

    return buildStatusResponse(transaction, mappedStatus || transaction.status);

  } catch (error) {
    logger.error('❌ Status check failed', { transactionId, error: error.message });
    throw error;
  }
};

// ============================================================================
// HELPER — consistent status response shape
// ============================================================================
const buildStatusResponse = (transaction, status) => ({
  transactionId: transaction.id,
  status,
  provider:      transaction.provider,
  mtnStatus:     transaction.mtn_status,
  amount:        transaction.amount,
  currency:      transaction.currency,
  customerPhone: transaction.customer_phone,
  createdAt:     transaction.created_at,
  updatedAt:     transaction.status_updated_at,
});

// ============================================================================
// GET TRANSACTION BY ID
// ============================================================================
const getTransaction = async (transactionId) => {
  try {
    const transaction = await getById('transactions', transactionId);
    if (!transaction) {
      throw new NotFoundError(`Transaction "${transactionId}" not found.`, 'TRANSACTION_NOT_FOUND');
    }
    return transaction;
  } catch (error) {
    logger.error('Failed to fetch transaction', { transactionId, error });
    throw error;
  }
};

// ============================================================================
// GET TRANSACTIONS BY PHONE
// ============================================================================
const getTransactionsByPhone = async (customerPhone, options = {}) => {
  const { limit = 10, offset = 0 } = options;

  try {
    const transactions = await select('transactions', {
      where:  { customer_phone: customerPhone },
      order:  { by: 'created_at', ascending: false },
      limit,
      offset,
    });
    return transactions;
  } catch (error) {
    logger.error('Failed to fetch transactions', { customerPhone, error });
    throw error;
  }
};

module.exports = {
  createPaymentRequest,
  checkPaymentStatus,
  getTransaction,
  getTransactionsByPhone,
  transitionStatus,
  ValidationError,   // export so controllers/middleware can instanceof-check
  NotFoundError,
};