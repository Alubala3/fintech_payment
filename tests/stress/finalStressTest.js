/**
 * Final Comprehensive Stress Test
 * Tests: Payments, Idempotency, Webhooks, Dashboard API, Rate Limiting
 *
 * Run with:
 *   k6 run tests/stress/finalStressTest.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf
 *   k6 run tests/stress/finalStressTest.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf -e BASE_URL=https://your-domain.com
 */

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// ── Custom Metrics ─────────────────────────────────────────────────────────────
const paymentSuccess    = new Counter('payment_success');
const paymentFailed     = new Counter('payment_failed');
const duplicateDetected = new Counter('duplicate_detected');
const rateLimitHit      = new Counter('rate_limit_hit');
const webhookSuccess    = new Counter('webhook_success');
const errorRate         = new Rate('error_rate');
const paymentDuration   = new Trend('payment_duration', true);

// ── Config ─────────────────────────────────────────────────────────────────────
const BASE_URL    = __ENV.BASE_URL    || 'http://localhost:3000';
const API_KEY     = __ENV.API_KEY     || 'your-api-key-here';
const MERCHANT_ID = __ENV.MERCHANT_ID || '524bfac8-f546-45a5-8646-edb312745f35';

// ── Test Stages ─────────────────────────────────────────────────────────────────
export const options = {
  stages: [
    { duration: '10s', target: 10  },  // Warm up
    { duration: '20s', target: 50  },  // Ramp up
    { duration: '30s', target: 100 },  // Peak load
    { duration: '10s', target: 50  },  // Ramp down
    { duration: '10s', target: 0   },  // Cool down
  ],
  thresholds: {
    http_req_duration: ['p(95)<3000'],
    http_req_failed:   ['rate<0.10'],
    error_rate:        ['rate<0.15'],
    payment_duration:  ['p(95)<5000'],
  },
};

// ── Helpers ─────────────────────────────────────────────────────────────────────
const randomPhone = () => {
  const prefixes = ['0771', '0772', '0773', '0774', '0775'];
  const prefix   = prefixes[Math.floor(Math.random() * prefixes.length)];
  const suffix   = Math.floor(100000 + Math.random() * 900000);
  return `${prefix}${suffix}`;
};

const uniqueKey = () => `stress_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

const makeHeaders = (idempotencyKey) => ({
  'Content-Type':    'application/json',
  'x-api-key':       API_KEY,
  'Idempotency-Key': idempotencyKey || uniqueKey(),
});

const safeJson = (str) => {
  try { return JSON.parse(str); } catch (_) { return {}; }
};

// ── Main Test ───────────────────────────────────────────────────────────────────
export default function () {
  const vuId = __VU;

  // ── GROUP 1: Fresh Payment ──────────────────────────────────────────────────
  group('1. Create Fresh Payment', () => {
    const key   = uniqueKey();
    const start = Date.now();

    const res  = http.post(
      `${BASE_URL}/api/v1/payments/collect-payment`,   // ✅ v1 prefix
      JSON.stringify({
        amount:        '100',
        currency:      'EUR',
        customerPhone: randomPhone(),
        merchant:      { id: MERCHANT_ID },
      }),
      { headers: makeHeaders(key), timeout: '10s' }
    );

    paymentDuration.add(Date.now() - start);

    const body = safeJson(res.body);

    check(res, {
      'payment created (201)':          (r) => r.status === 201,
      'has transactionId':              (_) => body?.data?.transactionId !== undefined,
      'status is pending or initiated': (_) => ['pending', 'initiated'].includes(body?.data?.status),
    });

    if (res.status === 201) paymentSuccess.add(1);
    if (res.status === 429) rateLimitHit.add(1);
    if (res.status >= 500)  paymentFailed.add(1);

    errorRate.add(res.status >= 400 && res.status !== 429 ? 1 : 0);
  });

  sleep(0.5);

  // ── GROUP 2: Duplicate Detection ────────────────────────────────────────────
  group('2. Idempotency / Duplicate Detection', () => {
    const sharedKey = `dup_test_vu_${vuId}_${__ITER}`;
    const phone     = randomPhone();

    const body1Payload = JSON.stringify({
      amount:        '50',
      currency:      'EUR',
      customerPhone: phone,
      merchant:      { id: MERCHANT_ID },
    });

    // First request — expect 201
    const res1  = http.post(
      `${BASE_URL}/api/v1/payments/collect-payment`,   // ✅ v1 prefix
      body1Payload,
      { headers: makeHeaders(sharedKey), timeout: '10s' }
    );
    const body1 = safeJson(res1.body);

    // Duplicate request — expect 200
    const res2  = http.post(
      `${BASE_URL}/api/v1/payments/collect-payment`,   // ✅ v1 prefix
      body1Payload,
      { headers: makeHeaders(sharedKey), timeout: '10s' }
    );
    const body2 = safeJson(res2.body);

    const txId1 = body1?.data?.transactionId;
    const txId2 = body2?.data?.transactionId;

    const isDuplicate = check(res2, {
      'duplicate returns 200':       (r) => r.status === 200,
      'duplicate message present':   (_) => {
        const msg = (body2?.message || '').toLowerCase();
        return msg.includes('duplicate') || msg.includes('original') || msg.includes('idempotent');
      },
      'same transactionId returned': (_) => txId1 !== undefined && txId1 === txId2,
    });

    if (isDuplicate) duplicateDetected.add(1);
    errorRate.add(res2.status >= 500 ? 1 : 0);

    if (!isDuplicate) {
      console.log(`⚠️  DEDUP MISS [VU ${vuId}] Key: ${sharedKey} | res1: ${res1.status} txId: ${txId1} | res2: ${res2.status} txId: ${txId2}`);
    }
  });

  sleep(0.5);

  // ── GROUP 3: Merchant Dashboard API ─────────────────────────────────────────
  group('3. Merchant Dashboard API', () => {
    const health     = http.get(`${BASE_URL}/health`, { timeout: '5s' });
    const healthBody = safeJson(health.body);

    check(health, {
      'health check OK': (r) => r.status === 200,
      'uptime present':  (_) => (healthBody?.uptime || 0) > 0,
    });

    // Unauthenticated — should return 401
    const noAuth = http.get(
      `${BASE_URL}/api/v1/merchants/transactions`,     // ✅ v1 prefix
      { timeout: '5s' }
    );
    check(noAuth, {
      'rejects unauthenticated (401)': (r) => r.status === 401,
    });

    errorRate.add(health.status >= 500 ? 1 : 0);
  });

  sleep(0.5);

  // ── GROUP 4: Webhook Receiver ────────────────────────────────────────────────
  group('4. Webhook Receiver', () => {
    const res  = http.post(
      `${BASE_URL}/test/webhook`,
      JSON.stringify({
        event:     'payment.success',
        timestamp: new Date().toISOString(),
        data: {
          transactionId: `test_${uniqueKey()}`,
          amount:        100,
          currency:      'EUR',
          status:        'success',
        },
      }),
      {
        headers: {
          'Content-Type':       'application/json',
          'X-FinPay-Signature': 'sha256=test',
        },
        timeout: '5s',
      }
    );
    const body = safeJson(res.body);

    const ok = check(res, {
      'webhook receiver OK':        (r) => r.status === 200,
      'received: true in response': (_) => body?.received === true,
    });

    if (ok) webhookSuccess.add(1);
    errorRate.add(res.status >= 500 ? 1 : 0);
  });

  sleep(0.5);

  // ── GROUP 5: Rate Limit Verification ────────────────────────────────────────
  group('5. Rate Limit Verification', () => {
    for (let i = 0; i < 5; i++) {
      const res  = http.post(
        `${BASE_URL}/api/v1/payments/collect-payment`,  // ✅ v1 prefix
        JSON.stringify({
          amount:        '10',
          currency:      'EUR',
          customerPhone: randomPhone(),
          merchant:      { id: MERCHANT_ID },
        }),
        { headers: makeHeaders(uniqueKey()), timeout: '10s' }
      );
      const body = safeJson(res.body);

      check(res, {
        'valid response (201/429)': (r) => [200, 201, 429].includes(r.status),
        '429 has retryAfter':       (_) => res.status !== 429 || (body?.retryAfter || 0) > 0,
      });

      if (res.status === 429) rateLimitHit.add(1);
      errorRate.add(res.status >= 500 ? 1 : 0);
    }
  });

  sleep(1);
}

// ── Summary ─────────────────────────────────────────────────────────────────────
export function handleSummary(data) {
  const m = data.metrics;

  const summary = {
    '🏆 FINAL STRESS TEST RESULTS': {
      duration:         '80 seconds',
      peakVirtualUsers: 100,
    },
    '💳 Payments': {
      successful:  m.payment_success?.values?.count || 0,
      failed:      m.payment_failed?.values?.count  || 0,
      rateLimited: m.rate_limit_hit?.values?.count  || 0,
      avgDuration: `${Math.round(m.payment_duration?.values?.avg || 0)}ms`,
      p95Duration: `${Math.round(m.payment_duration?.values['p(95)'] || 0)}ms`,
    },
    '🔄 Idempotency': {
      duplicatesDetected: m.duplicate_detected?.values?.count || 0,
    },
    '🎯 Webhooks': {
      webhookReceiverOK: m.webhook_success?.values?.count || 0,
    },
    '⚡ Performance': {
      totalRequests:   m.http_reqs?.values?.count || 0,
      p95ResponseTime: `${Math.round(m.http_req_duration?.values['p(95)'] || 0)}ms`,
      errorRate:       `${((m.error_rate?.values?.rate || 0) * 100).toFixed(2)}%`,
    },
    '✅ Thresholds': {
      p95Under3s:       (m.http_req_duration?.values['p(95)'] || 0) < 3000 ? 'PASSED ✅' : 'FAILED ❌',
      errorRateUnder15: (m.error_rate?.values?.rate || 0) < 0.15 ? 'PASSED ✅' : 'FAILED ❌',
    },
  };

  console.log('\n' + JSON.stringify(summary, null, 2));
  return {};
}