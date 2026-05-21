/**
 * Sandbox Middleware
 * Intercepts payment requests made with sandbox API keys (fpk_test_...)
 * and routes them to the sandbox service instead of real providers.
 */
const { supabase }      = require('../config/supabase');
const { createSandboxPayment, isSandboxKey } = require('../services/sandboxService');
const { logger }        = require('../utils/logger');

const sandboxMiddleware = async (req, res, next) => {
  const apiKey = req.headers['x-api-key'];

  if (!isSandboxKey(apiKey)) return next();

  logger.info('🧪 Sandbox request detected', { apiKey: apiKey.slice(0, 16) + '...' });

  try {
    const { data: merchant, error } = await supabase
      .from('merchants')
      .select('id, business_name, sandbox_api_key')
      .eq('sandbox_api_key', apiKey)
      .single();

    if (error || !merchant) {
      return res.status(401).json({
        status:  'error',
        message: 'Invalid sandbox API key',
        hint:    'Generate a sandbox key from your dashboard under Settings → Sandbox',
      });
    }

    const { customerPhone, amount } = req.body;
    const idempotencyKey = req.headers['idempotency-key'];

    if (!customerPhone || !amount) {
      return res.status(400).json({ status: 'error', message: 'customerPhone and amount are required' });
    }
    if (!idempotencyKey) {
      return res.status(400).json({ status: 'error', message: 'Idempotency-Key header is required' });
    }
    if (isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      return res.status(400).json({ status: 'error', message: 'amount must be a positive number' });
    }

    // ✅ Use provider='sandbox' instead of is_sandbox (column doesn't exist)
    const { data: existing } = await supabase
      .from('transactions')
      .select('*')
      .eq('merchant_id', merchant.id)
      .eq('idempotency_key', idempotencyKey)
      .eq('provider', 'sandbox')
      .single();

    if (existing) {
      logger.info('🧪 Sandbox duplicate detected', { idempotencyKey, transactionId: existing.id });
      return res.status(200).json({
        status:  'success',
        message: 'Duplicate request — returning original sandbox transaction',
        data: {
          transactionId: existing.id,
          referenceId:   existing.mtn_reference_id,   // ✅ real column name
          status:        existing.status,
          provider:      'sandbox',
          amount:        existing.amount,
          currency:      existing.currency,
          customerPhone: existing.customer_phone,
          createdAt:     existing.created_at,
          sandbox:       true,
          duplicate:     true,
        },
      });
    }

    const result = await createSandboxPayment({
      merchantId:     merchant.id,
      payload:        req.body,
      idempotencyKey,
    });

    return res.status(201).json({
      status:  'success',
      message: 'Sandbox payment created',
      data:    result,
    });

  } catch (err) {
    logger.error('Sandbox middleware error', { error: err.message });
    return res.status(500).json({ status: 'error', message: 'Sandbox error: ' + err.message });
  }
};

module.exports = { sandboxMiddleware };