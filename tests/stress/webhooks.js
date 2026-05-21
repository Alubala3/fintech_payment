/**
 * k6 Stress Test — 500 Webhook Callbacks
 *
 * Run with:
 *   k6 run tests/stress/webhooks.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf
 *   k6 run tests/stress/webhooks.js -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf -e TRANSACTION_ID=<id> -e REFERENCE_ID=<ref>
 */

import http  from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

// ── Custom Metrics ─────────────────────────────────────────────────────────────
const processedCount = new Counter('webhooks_processed');
const failureCount   = new Counter('webhooks_failed');
const errorRate      = new Rate('webhook_error_rate');    // FIX: now tracks both pass AND fail
const responseTrend  = new Trend('webhook_response_time', true);

// ── Config ─────────────────────────────────────────────────────────────────────
const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const API_KEY  = __ENV.API_KEY  || 'your-api-key-here';

export const options = {
  scenarios: {
    webhook_flood: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 50  },  // Warm up
        { duration: '30s', target: 500 },  // Flood
        { duration: '10s', target: 0   },  // Cool down
      ],
    },
  },
  thresholds: {
    http_req_duration:  ['p(95)<2000'],  // Webhooks should be fast
    webhook_error_rate: ['rate<0.10'],   // Up to 10% allowed (404s from random IDs are expected)
  },
};

// ── Main Test ──────────────────────────────────────────────────────────────────
export default function () {
  const externalId             = __ENV.REFERENCE_ID  || uuidv4();
  const financialTransactionId = __ENV.TRANSACTION_ID || uuidv4();

  const payload = JSON.stringify({
    externalId,
    financialTransactionId,
    status:   'SUCCESSFUL',
    amount:   '100',
    currency: 'EUR',
    payer: {
      partyIdType: 'MSISDN',
      partyId:     '+256771234567',
    },
  });

  const res = http.post(
    `${BASE_URL}/api/v1/payments/webhook/mtn`,
    payload,
    {
      headers: {
        'Content-Type': 'application/json',
        'x-api-key':    API_KEY,
      },
      timeout: '10s',
    }
  );

  responseTrend.add(res.timings.duration);

  // FIX: safe body parse — server may return non-JSON on 500/502
  let body = {};
  try { body = JSON.parse(res.body); } catch (_) {}

  // 200 = processed, 404 = not found (expected with random IDs), 409 = already processed
  const isExpected = [200, 404, 409].includes(res.status);
  const isFailure  = res.status === 500 || res.status === 0;

  check(res, {
    'server responded':          (r) => r.status !== 0,
    'no 500 errors':             (r) => r.status !== 500,
    'response under 2s':         (r) => r.timings.duration < 2000,
    'valid status (200/404/409)':(r) => isExpected,
  });

  // FIX: always add 0 or 1 so the rate is computed correctly
  if (isFailure) {
    failureCount.add(1);
    errorRate.add(1);
    console.log(`❌ Webhook FAILED [VU ${__VU}]: HTTP ${res.status} — ${res.body?.substring(0, 120)}`);
  } else {
    processedCount.add(1);
    errorRate.add(0);  // FIX: register success so rate isn't always 100%
  }

  sleep(0.1);
}

// ── Summary ────────────────────────────────────────────────────────────────────
export function handleSummary(data) {
  const m = data.metrics;
  console.log('\n════════════════════════════════════════');
  console.log('   WEBHOOK FLOOD TEST — SUMMARY');
  console.log('════════════════════════════════════════');
  console.log(`  Total Requests : ${m.http_reqs?.values.count || 0}`);
  console.log(`  ✅ Processed   : ${m.webhooks_processed?.values.count || 0}`);
  console.log(`  ❌ Failed(500s): ${m.webhooks_failed?.values.count || 0}`);
  console.log(`  ⏱  Avg Response: ${Math.round(m.webhook_response_time?.values.avg || 0)}ms`);
  console.log(`  ⏱  p95 Response: ${Math.round(m.webhook_response_time?.values['p(95)'] || 0)}ms`);
  console.log(`  📊 Error Rate  : ${((m.webhook_error_rate?.values.rate || 0) * 100).toFixed(2)}%`);
  console.log('════════════════════════════════════════\n');
  return {};
}