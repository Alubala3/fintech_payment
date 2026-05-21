/**
 * k6 Stress Test — Payment Load Test
 *
 * Run with:
 *   k6 run tests/stress/payments.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf
 *   k6 run tests/stress/payments.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf -e BASE_URL=https://your-domain.com
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// ── Custom Metrics ─────────────────────────────────────────────────────────────
const paymentSuccess = new Counter('payment_success');
const paymentFailed  = new Counter('payment_failed');
const rateLimitHit   = new Counter('rate_limit_hit');
const errorRate      = new Rate('payment_error_rate');
const paymentLatency = new Trend('payment_latency', true);

// ── Config ─────────────────────────────────────────────────────────────────────
const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const API_KEY  = __ENV.API_KEY  || 'your-api-key-here';
const CURRENCY = __ENV.CURRENCY || 'EUR';
const AMOUNT   = __ENV.AMOUNT   || '100';

export const options = {
  stages: [
    { duration: '10s', target: 20  },  // Warm up
    { duration: '20s', target: 100 },  // Ramp up to peak
    { duration: '10s', target: 0   },  // Cool down
  ],
  thresholds: {
    http_req_duration:  ['p(95)<3000'],
    payment_error_rate: ['rate<0.05'],
  },
};

// ── Helpers ────────────────────────────────────────────────────────────────────
const randomMtnPhone = () => {
  const prefixes = ['0771', '0772', '0773', '0774', '0775',
                    '0761', '0762', '0763',
                    '0781', '0782', '0783'];
  const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
  const suffix = Math.floor(100000 + Math.random() * 900000);
  return `${prefix}${suffix}`;
};

// ── Main Test ──────────────────────────────────────────────────────────────────
export default function () {
  const idempotencyKey = `stress-pay-${__VU}-${__ITER}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
  const start          = Date.now();

  const res = http.post(
    `${BASE_URL}/api/v1/payments/collect-payment`,   // ✅ v1 prefix
    JSON.stringify({
      customerPhone: randomMtnPhone(),
      amount:        AMOUNT,
      currency:      CURRENCY,
    }),
    {
      headers: {
        'Content-Type':    'application/json',
        'x-api-key':       API_KEY,
        'Idempotency-Key': idempotencyKey,
      },
      timeout: '10s',
    }
  );

  paymentLatency.add(Date.now() - start);

  let body = {};
  try { body = JSON.parse(res.body); } catch (_) {}

  const isSuccess     = res.status === 201 || res.status === 200;
  const isRateLimited = res.status === 429;
  const isServerError = res.status >= 500;

if (isSuccess) {
    check(res, {
      'status is 201 or 200':  (r) => [200, 201].includes(r.status),
      'has transactionId':     (_) => body?.data?.transactionId !== undefined,
      'response under 3s':     (r) => r.timings.duration < 3000,
    });
    paymentSuccess.add(1);

  } else if (isRateLimited) {
    check(res, {
      'rate limited (429 — expected under load)': (r) => r.status === 429,
      'retryAfter present in response':           (_) => (body?.retryAfter || 0) > 0,
    });
    rateLimitHit.add(1);
    const backoff = Math.min(body?.retryAfter || 5, 10);
    console.log(`🚦 Rate limited [VU ${__VU}] — backing off ${backoff}s`);
    sleep(backoff);
    return;

  } else if (isServerError) {
    paymentFailed.add(1);
    console.log(`❌ SERVER ERROR [VU ${__VU} | ITER ${__ITER}]: HTTP ${res.status} — ${res.body?.substring(0, 200)}`);

  } else {
    console.log(`⚠️  UNEXPECTED [VU ${__VU} | ITER ${__ITER}]: HTTP ${res.status} — ${res.body?.substring(0, 200)}`);
  }

  errorRate.add(isServerError ? 1 : 0);
  sleep(0.5);
}

// ── Summary ────────────────────────────────────────────────────────────────────
export function handleSummary(data) {
  const m           = data.metrics;
  const total       = m.http_reqs?.values.count        || 0;
  const success     = m.payment_success?.values.count  || 0;
  const failed      = m.payment_failed?.values.count   || 0;
  const rateLimited = m.rate_limit_hit?.values.count   || 0;
  const successRate = total > 0 ? ((success / total) * 100).toFixed(1) : '0.0';

  console.log('\n════════════════════════════════════════');
  console.log('   PAYMENT LOAD TEST — SUMMARY');
  console.log('════════════════════════════════════════');
  console.log(`  Total Requests   : ${total}`);
  console.log(`  ✅ Successful    : ${success} (${successRate}%)`);
  console.log(`  ❌ Server Errors : ${failed}`);
  console.log(`  🚦 Rate Limited  : ${rateLimited} (expected under load)`);
  console.log(`  ⏱  Avg Latency   : ${Math.round(m.payment_latency?.values.avg || 0)}ms`);
  console.log(`  ⏱  p95 Latency   : ${Math.round(m.payment_latency?.values['p(95)'] || 0)}ms`);
  console.log(`  📊 5xx Error Rate : ${((m.payment_error_rate?.values.rate || 0) * 100).toFixed(2)}%`);
  console.log('════════════════════════════════════════');
  console.log(failed > 0
    ? `  ⚠️  ${failed} server errors — check your server logs!`
    : `  🎉 Zero server errors — rate limiter working correctly.`
  );
  console.log('════════════════════════════════════════\n');
  return {};
}