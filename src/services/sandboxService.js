/**
 * Sandbox Service
 * Simulates payment outcomes without hitting real provider APIs.
 */
const { supabase }  = require('../config/supabase');
const { logger }    = require('../utils/logger');
const crypto        = require('crypto');

const SANDBOX_OUTCOMES = {
  '1': 'success',
  '2': 'failed',
  '3': 'pending',
};

function getSandboxOutcome(phone, forcedOutcome) {
  if (forcedOutcome && ['success', 'failed', 'pending'].includes(forcedOutcome)) {
    return forcedOutcome;
  }
  const lastDigit = String(phone).slice(-1);
  return SANDBOX_OUTCOMES[lastDigit] || 'success';
}

async function createSandboxPayment({ merchantId, payload, idempotencyKey }) {
  const {
    customerPhone,
    amount,
    currency = 'EUR',
    forcedOutcome,
  } = payload;

  const outcome       = getSandboxOutcome(customerPhone, forcedOutcome);
  const referenceId   = `sandbox_${crypto.randomBytes(8).toString('hex')}`;
  const transactionId = crypto.randomUUID();
  const now           = new Date().toISOString();

  // ── Map to your ACTUAL transactions table columns ──────────────────────────
  const transaction = {
    id:                transactionId,
    merchant_id:       merchantId,
    mtn_reference_id:  referenceId,        // ✅ real column name
    idempotency_key:   idempotencyKey,
    customer_phone:    customerPhone,
    amount:            parseFloat(amount),
    currency,
    provider:          'sandbox',
    status:            outcome,
    status_updated_at: now,
    metadata: {
      sandbox:          true,
      simulatedOutcome: outcome,
      ...(outcome === 'failed' && { failure_reason: 'Sandbox simulated failure' }),
    },
    created_at: now,
  };

  const { data, error } = await supabase
    .from('transactions')
    .insert(transaction)
    .select()
    .single();

  if (error) {
    logger.error('Sandbox transaction insert failed', { error: error.message });
    throw new Error('Failed to create sandbox transaction: ' + error.message);
  }

  logger.info('🧪 Sandbox payment created', {
    transactionId,
    outcome,
    merchantId,
    amount,
    phone: customerPhone,
  });

  return {
    transactionId:    data.id,
    referenceId:      data.mtn_reference_id,   // ✅ real column name
    status:           data.status,
    provider:         'sandbox',
    amount:           data.amount,
    currency:         data.currency,
    customerPhone:    data.customer_phone,
    createdAt:        data.created_at,
    sandbox:          true,
    simulatedOutcome: outcome,
    tip: outcome === 'pending'
      ? 'This transaction stays pending. Use POST /api/v1/sandbox/resolve to change its status.'
      : undefined,
  };
}

async function resolveSandboxTransaction({ transactionId, merchantId, outcome }) {
  if (!['success', 'failed'].includes(outcome)) {
    throw new Error('outcome must be "success" or "failed"');
  }

  // ── Fetch transaction — filter by merchant and sandbox provider ────────────
  const { data: tx, error: fetchErr } = await supabase
    .from('transactions')
    .select('*')
    .eq('id', transactionId)
    .eq('merchant_id', merchantId)
    .eq('provider', 'sandbox')             // ✅ use provider='sandbox' instead of is_sandbox
    .single();

  if (fetchErr || !tx) throw new Error('Sandbox transaction not found');
  if (tx.status !== 'pending') throw new Error(`Transaction is already "${tx.status}"`);

  const now = new Date().toISOString();

  const updates = {
    status:            outcome,
    status_updated_at: now,
    metadata: {
      ...tx.metadata,
      resolvedAt:     now,
      resolvedBy:     'sandbox',
      ...(outcome === 'failed' && { failure_reason: 'Manually resolved in sandbox' }),
    },
  };

  const { data, error } = await supabase
    .from('transactions')
    .update(updates)
    .eq('id', transactionId)
    .select()
    .single();

  if (error) throw new Error('Failed to resolve sandbox transaction: ' + error.message);

  logger.info('🧪 Sandbox transaction resolved', { transactionId, outcome, merchantId });
  return data;
}

function isSandboxKey(apiKey) {
  return typeof apiKey === 'string' && apiKey.startsWith('fpk_test_');
}

module.exports = { createSandboxPayment, resolveSandboxTransaction, isSandboxKey, getSandboxOutcome };