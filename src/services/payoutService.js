/**
 * Payout Service
 *
 * Handles merchant withdrawals — sends collected funds to a merchant's
 * mobile money number via MTN Disbursements API.
 *
 * Flow: initiated → pending → success/failed
 */

const { v4: uuidv4 }     = require('uuid');
const axios              = require('axios');
const { mtnConfig }      = require('../config/mtn');
const { getAccessToken } = require('./mtnAuthService');
const { supabase }       = require('../config/database');
const { sendWebhookToMerchant } = require('./webhookService');
const { logger }         = require('../utils/logger');

// ============================================================================
// TYPED ERRORS
// ============================================================================
class PayoutError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name   = 'PayoutError';
    this.code   = code;
    this.status = status;
  }
}

// ============================================================================
// STATUS TRANSITIONS
// ============================================================================
const payoutTransitions = {
  initiated: ['pending', 'failed'],
  pending:   ['success', 'failed'],
  success:   [],
  failed:    [],
};

const transitionPayoutStatus = async (payoutId, currentStatus, newStatus) => {
  const allowed = payoutTransitions[currentStatus] || [];
  if (!allowed.includes(newStatus)) {
    throw new PayoutError(
      `Invalid payout transition: ${currentStatus} → ${newStatus}`,
      'INVALID_PAYOUT_TRANSITION',
      409
    );
  }
  const { error } = await supabase
    .from('payouts')
    .update({ status: newStatus, updated_at: new Date().toISOString() })
    .eq('id', payoutId);

  if (error) throw new Error('Failed to update payout status: ' + error.message);
  logger.info(`🔄 Payout status: ${currentStatus} → ${newStatus}`, { payoutId });
};

// ============================================================================
// GET MERCHANT BALANCE
// Calculates available balance: total successful collections - total payouts
// ============================================================================
const getMerchantBalance = async (merchantId) => {
  // Sum of all successful incoming payments
  const { data: incomeData, error: incomeErr } = await supabase
    .from('transactions')
    .select('amount')
    .eq('merchant_id', merchantId)
    .eq('status', 'success')
    .neq('provider', 'sandbox');

  if (incomeErr) throw new Error('Failed to calculate income: ' + incomeErr.message);

  const totalIncome = (incomeData || []).reduce((sum, tx) => sum + Number(tx.amount), 0);

  // Sum of all successful + pending payouts (pending are reserved)
  const { data: payoutData, error: payoutErr } = await supabase
    .from('payouts')
    .select('amount')
    .eq('merchant_id', merchantId)
    .in('status', ['initiated', 'pending', 'success']);

  if (payoutErr) throw new Error('Failed to calculate payouts: ' + payoutErr.message);

  const totalPaidOut = (payoutData || []).reduce((sum, p) => sum + Number(p.amount), 0);

  const available = totalIncome - totalPaidOut;

  return {
    totalIncome:   Number(totalIncome.toFixed(2)),
    totalPaidOut:  Number(totalPaidOut.toFixed(2)),
    available:     Number(available.toFixed(2)),
    currency:      'EUR', // switch to UGX for production
  };
};

// ============================================================================
// CREATE PAYOUT
// ============================================================================
const createPayout = async ({ merchantId, amount, currency, destinationPhone, reason }) => {

  // ── 1. Validate inputs ────────────────────────────────────────────────────
  if (!destinationPhone) {
    throw new PayoutError('destinationPhone is required', 'MISSING_PHONE', 400);
  }

  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    throw new PayoutError('amount must be a positive number', 'INVALID_AMOUNT', 400);
  }

  // ── 2. Check merchant balance ─────────────────────────────────────────────
  const balance = await getMerchantBalance(merchantId);

  if (parsedAmount > balance.available) {
    throw new PayoutError(
      `Insufficient balance. Available: ${balance.available} ${balance.currency}, Requested: ${parsedAmount} ${currency || balance.currency}`,
      'INSUFFICIENT_BALANCE',
      422
    );
  }

  // ── 3. Detect provider from phone ─────────────────────────────────────────
  // MTN Uganda: 077, 078, 076 — Airtel Uganda: 070, 075, 074
  const cleaned = destinationPhone.replace(/\D/g, '');
  const local   = cleaned.startsWith('256') ? cleaned.slice(3) : cleaned.replace(/^0/, '');
  const prefix  = local.substring(0, 2);

  const mtnPrefixes    = ['77', '78', '76'];
  const airtelPrefixes = ['70', '75', '74'];

  let provider;
  if (mtnPrefixes.includes(prefix)) {
    provider = 'mtn';
  } else if (airtelPrefixes.includes(prefix)) {
    throw new PayoutError(
      'Airtel payouts are not yet supported. Please use an MTN number (077, 078, 076).',
      'PROVIDER_NOT_SUPPORTED',
      501
    );
  } else {
    throw new PayoutError(
      'Unrecognized phone number. Use a valid MTN Uganda number (077x, 078x, 076x).',
      'UNKNOWN_PROVIDER',
      400
    );
  }

  const payoutId   = uuidv4();
  const externalId = uuidv4();
  const now        = new Date().toISOString();

  // ── 4. Save payout as initiated ───────────────────────────────────────────
  const { error: insertErr } = await supabase
    .from('payouts')
    .insert({
      id:                payoutId,
      merchant_id:       merchantId,
      amount:            parsedAmount,
      currency:          (currency || balance.currency).toUpperCase(),
      status:            'initiated',
      provider,
      destination_phone: destinationPhone,
      provider_ref:      externalId,
      reason:            reason || 'Merchant withdrawal',
      created_at:        now,
      updated_at:        now,
    });

  if (insertErr) throw new Error('Failed to create payout: ' + insertErr.message);

  logger.info('✅ Payout initiated', { payoutId, merchantId, amount: parsedAmount, destinationPhone });

  // ── 5. Call MTN Disbursements API ─────────────────────────────────────────
  try {
    await sendMtnDisbursement({
      externalId,
      amount:           parsedAmount,
      currency:         (currency || balance.currency).toUpperCase(),
      destinationPhone,
      reason:           reason || 'Merchant withdrawal',
    });

    // ── 6. Transition to pending ───────────────────────────────────────────
    await transitionPayoutStatus(payoutId, 'initiated', 'pending');

    logger.info('⏳ Payout pending — MTN processing', { payoutId, externalId });

    // ── 7. Fire webhook to merchant ────────────────────────────────────────
    sendWebhookToMerchant(
      { id: payoutId, merchant_id: merchantId, amount: parsedAmount, status: 'pending' },
      'payout.pending'
    ).catch(err => logger.error('Webhook error on payout', { error: err.message }));

    return {
      payoutId,
      amount:           parsedAmount,
      currency:         (currency || balance.currency).toUpperCase(),
      destinationPhone,
      provider,
      status:           'pending',
      message:          'Payout initiated. Funds will arrive within 1-3 minutes.',
      remainingBalance: Number((balance.available - parsedAmount).toFixed(2)),
    };

  } catch (error) {
    logger.error('❌ MTN disbursement API failed', { payoutId, error: error.message });

    await transitionPayoutStatus(payoutId, 'initiated', 'failed');
    await supabase
      .from('payouts')
      .update({ error_message: error.message, updated_at: new Date().toISOString() })
      .eq('id', payoutId);

    throw new PayoutError(
      `Payout failed: ${error.message}`,
      'PAYOUT_PROVIDER_ERROR',
      502
    );
  }
};

// ============================================================================
// SEND DISBURSEMENT VIA MTN API
// ============================================================================
const sendMtnDisbursement = async ({ externalId, amount, currency, destinationPhone, reason }) => {
  const accessToken = await getAccessToken();

  // Format to international E.164
  let phone = destinationPhone.replace(/\D/g, '');
  if (phone.startsWith('0'))   phone = '256' + phone.substring(1);
  if (!phone.startsWith('256')) phone = '256' + phone;
  phone = '+' + phone;

  const url = `${mtnConfig.baseUrl}/disbursement/v1_0/transfer`;

  const headers = {
    'Authorization':             `Bearer ${accessToken}`,
    'X-Reference-Id':            externalId,
    'X-Target-Environment':      mtnConfig.environment || 'sandbox',
    'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
    'Content-Type':              'application/json',
  };

  const body = {
    amount:       amount.toString(),
    currency:     currency.toUpperCase(),
    externalId,
    payee: { partyIdType: 'MSISDN', partyId: phone },
    payerMessage: reason || 'Merchant withdrawal',
    payeeNote:    'Payout from FinPay',
  };

  logger.info('📡 [MTN] Calling disbursement/transfer', { url, externalId, phone, amount });

  const response = await axios.post(url, body, { headers, timeout: 15000 });

  return { providerRef: externalId, providerStatus: 'PENDING', rawResponse: response.data };
};

// ============================================================================
// GET PAYOUT STATUS
// ============================================================================
const getPayoutStatus = async (payoutId, merchantId) => {
  const { data: payout, error } = await supabase
    .from('payouts')
    .select('*')
    .eq('id', payoutId)
    .single();

  if (error || !payout) {
    throw new PayoutError(`Payout "${payoutId}" not found.`, 'PAYOUT_NOT_FOUND', 404);
  }

  if (payout.merchant_id !== merchantId) {
    throw new PayoutError('Payout does not belong to this merchant.', 'UNAUTHORIZED', 403);
  }

  // If still pending, poll MTN for latest status
  if (payout.status === 'pending') {
    try {
      const mtnStatus = await checkMtnDisbursementStatus(payout.provider_ref);

      if (mtnStatus === 'success') {
        await transitionPayoutStatus(payoutId, 'pending', 'success');
        payout.status = 'success';

        sendWebhookToMerchant(
          { id: payoutId, merchant_id: merchantId, amount: payout.amount, status: 'success' },
          'payout.success'
        ).catch(() => {});

        logger.info('✅ Payout confirmed by MTN', { payoutId });

      } else if (mtnStatus === 'failed') {
        await transitionPayoutStatus(payoutId, 'pending', 'failed');
        payout.status = 'failed';

        sendWebhookToMerchant(
          { id: payoutId, merchant_id: merchantId, amount: payout.amount, status: 'failed' },
          'payout.failed'
        ).catch(() => {});

        logger.warn('❌ Payout failed at MTN', { payoutId });
      }
    } catch (err) {
      logger.warn('Could not check MTN disbursement status', { payoutId, error: err.message });
    }
  }

  return {
    payoutId:         payout.id,
    amount:           payout.amount,
    currency:         payout.currency,
    destinationPhone: payout.destination_phone,
    provider:         payout.provider,
    status:           payout.status,
    reason:           payout.reason,
    errorMessage:     payout.error_message || null,
    createdAt:        payout.created_at,
    updatedAt:        payout.updated_at,
  };
};

// ============================================================================
// CHECK MTN DISBURSEMENT STATUS
// ============================================================================
const checkMtnDisbursementStatus = async (providerRef) => {
  const accessToken = await getAccessToken();

  const response = await axios.get(
    `${mtnConfig.baseUrl}/disbursement/v1_0/transfer/${providerRef}`,
    {
      headers: {
        'Authorization':             `Bearer ${accessToken}`,
        'X-Target-Environment':      mtnConfig.environment || 'sandbox',
        'Ocp-Apim-Subscription-Key': mtnConfig.primaryKey,
      },
      timeout: 10000,
    }
  );

  const s = response.data?.status;
  if (s === 'SUCCESSFUL') return 'success';
  if (s === 'FAILED')     return 'failed';
  return 'pending';
};

// ============================================================================
// LIST PAYOUTS
// ============================================================================
const listPayouts = async (merchantId, { limit = 20, offset = 0 } = {}) => {
  const { data, error } = await supabase
    .from('payouts')
    .select('*')
    .eq('merchant_id', merchantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw new Error('Failed to fetch payouts: ' + error.message);
  return data || [];
};

module.exports = {
  createPayout,
  getPayoutStatus,
  getMerchantBalance,
  listPayouts,
  PayoutError,
};