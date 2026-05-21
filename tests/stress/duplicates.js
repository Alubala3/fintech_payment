/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║        k6 Stress Test — Stripe-Grade Duplicate Detection         ║
 * ║                  Idempotency & Dedup Validation                  ║
 * ╠══════════════════════════════════════════════════════════════════╣
 * ║  Run:                                                            ║
 * ║    k6 run tests/stress/duplicates.js \                           ║
 * ║      -e API_KEY=fpk_d15f18c242df1e5d5496cea90318bbdf            ║
 * ╚══════════════════════════════════════════════════════════════════╝
 */

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Rate, Trend, Gauge } from 'k6/metrics';

// ═══════════════════════════════════════════════════════════════════
//  CUSTOM METRICS
// ═══════════════════════════════════════════════════════════════════
const firstCreated            = new Counter('dedup_first_created');
const deduplicated            = new Counter('dedup_deduplicated');
const idMismatch              = new Counter('dedup_id_mismatch');
const payloadMutationRejected = new Counter('dedup_payload_mutation_rejected');
const crossProviderBlocked    = new Counter('dedup_cross_provider_blocked');
const rapidFireDeduped        = new Counter('dedup_rapid_fire_deduped');
const unexpectedErrors        = new Counter('dedup_unexpected_errors');
const errorRate               = new Rate('dedup_error_rate');
const dedupeLatency           = new Trend('dedup_response_latency_ms', true);
const activeVUs               = new Gauge('dedup_active_vus');

// ═══════════════════════════════════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════════════════════════════════
const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const API_KEY  = __ENV.API_KEY  || 'your-api-key-here';
const ENDPOINT = `${BASE_URL}/api/v1/payments/collect-payment`;

// ═══════════════════════════════════════════════════════════════════
//  LOAD PROFILE
// ═══════════════════════════════════════════════════════════════════
export const options = {
  scenarios: {
    steady_dedup: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: 20  },
        { duration: '30s', target: 50  },
        { duration: '15s', target: 100 },
        { duration: '20s', target: 0   },
      ],
      exec: 'scenarioBasic',
    },
    cross_provider: {
      executor:  'constant-vus',
      vus:       10,
      duration:  '60s',
      startTime: '10s',
      exec:      'scenarioCrossProvider',
    },
    edge_cases: {
      executor:   'per-vu-iterations',
      vus:        10,
      iterations: 3,
      startTime:  '5s',
      exec:       'scenarioEdgeCases',
    },
  },

  thresholds: {
    http_req_duration:               ['p(95)<3000', 'p(99)<5000'],
    dedup_response_latency_ms:       ['p(95)<2500'],
    dedup_error_rate:                ['rate<0.05'],
    dedup_id_mismatch:               ['count<1'],
    dedup_payload_mutation_rejected: ['count>=1'],
  },
};

// ═══════════════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════════════
function vuPhone() {
  const prefixes = ['0771', '0772', '0773', '0774', '0775', '0756', '0757'];
  return `${prefixes[__VU % prefixes.length]}${String(__VU * 1000 + __ITER).padStart(6, '0')}`;
}

function idempotencyKey(tag = 'basic') {
  return `stress-${tag}-vu${__VU}-iter${__ITER}`;
}

function safeJson(body) {
  try { return JSON.parse(body); } catch (_) { return {}; }
}

function makeHeaders(key) {
  return {
    'Content-Type':    'application/json',
    'x-api-key':       API_KEY,
    'Idempotency-Key': key,
  };
}

function post(key, payload, tag = '') {
  const res  = http.post(ENDPOINT, JSON.stringify(payload), {
    headers: makeHeaders(key),
    timeout: '12s',
    tags:    { scenario: tag },
  });
  const body = safeJson(res.body);
  dedupeLatency.add(res.timings.duration);
  errorRate.add(res.status >= 500 ? 1 : 0);
  if (res.status >= 500) unexpectedErrors.add(1);
  return { res, body };
}

// ═══════════════════════════════════════════════════════════════════
//  SCENARIO A + B — Basic Dedup & Rapid-Fire
// ═══════════════════════════════════════════════════════════════════
export function scenarioBasic() {
  activeVUs.add(1);
  const key     = idempotencyKey('basic');
  const phone   = vuPhone();
  const payload = { customerPhone: phone, amount: 500, currency: 'EUR' }; // ← EUR

  // ── A: Basic Dedup ───────────────────────────────────────────────
  group('A: Basic Dedup', () => {
    const before = new Date().toISOString(); // timestamp before 1st request

    const { res: r1, body: b1 } = post(key, payload, 'basic');

    check(r1, {
      '[A] 1st → 200 or 201':        (r) => r.status === 200 || r.status === 201,
      '[A] 1st → has transactionId': () => !!b1?.data?.transactionId,
      '[A] 1st → has provider':      () => !!b1?.data?.provider,
    });

    // Count as first created if transaction was made after this iteration started
    const createdAt = b1?.data?.createdAt;
    const isFirst   = createdAt && createdAt >= before;
    if (isFirst) firstCreated.add(1);

    sleep(0.05);

    const { res: r2, body: b2 } = post(key, payload, 'basic');
    const txId1 = b1?.data?.transactionId;
    const txId2 = b2?.data?.transactionId;

    const deduped = check(r2, {
      '[A] 2nd → 200 Deduped':         (r) => r.status === 200,
      '[A] 2nd → same transactionId':  () => !!txId1 && txId1 === txId2,
      '[A] 2nd → fast dedup (<500ms)': (r) => r.timings.duration < 500,
    });

    if (deduped) deduplicated.add(1);

    if (txId1 && txId1 !== txId2) {
      idMismatch.add(1);
      console.error(`ID MISMATCH [VU ${__VU}] Key:${key} | tx1:${txId1} tx2:${txId2}`);
    }
    if (!deduped) {
      console.warn(`DEDUP MISS [VU ${__VU}] Key:${key} | r1:${r1.status} r2:${r2.status}`);
    }
  });

  // ── B: Rapid-Fire ────────────────────────────────────────────────
  group('B: Rapid-Fire Dedup (5x)', () => {
    const rfKey     = idempotencyKey('rapid');
    const rfPayload = { customerPhone: phone, amount: 250, currency: 'EUR' }; // ← EUR

    const { res: r0 } = post(rfKey, rfPayload, 'rapid');
    const baseOk = r0.status === 200 || r0.status === 201; // ← accept both

    let rfDeduped = 0;
    for (let i = 0; i < 4; i++) {
      sleep(0.02);
      const { res } = post(rfKey, rfPayload, 'rapid');
      const ok = check(res, {
        [`[B] rapid #${i + 2} → 200 deduped`]:  (r) => r.status === 200,
        [`[B] rapid #${i + 2} → fast (<400ms)`]: (r) => r.timings.duration < 400,
      });
      if (ok) rfDeduped++;
    }
    if (baseOk) rapidFireDeduped.add(rfDeduped);
  });

  sleep(0.1);
  activeVUs.add(-1);
}

// ═══════════════════════════════════════════════════════════════════
//  SCENARIO C — Cross-Provider Key Collision
// ═══════════════════════════════════════════════════════════════════
export function scenarioCrossProvider() {
  activeVUs.add(1);
  const key   = idempotencyKey('xprovider');
  const phone = vuPhone();

  group('C: Cross-Provider Dedup', () => {
    const payloadMTN = { customerPhone: phone, amount: 1000, currency: 'EUR', provider: 'mtn' }; // ← EUR
    const { res: rMTN, body: bMTN } = post(key, payloadMTN, 'cross-provider');

    check(rMTN, {
      '[C] MTN 1st → 200 or 201':    (r) => r.status === 200 || r.status === 201,
      '[C] MTN 1st → transactionId': () => !!bMTN?.data?.transactionId,
    });

    sleep(0.1);

    const payloadAirtel = { customerPhone: phone, amount: 1000, currency: 'EUR', provider: 'airtel' }; // ← EUR
    const { res: rAirtel, body: bAirtel } = post(key, payloadAirtel, 'cross-provider');

    const txMTN    = bMTN?.data?.transactionId;
    const txAirtel = bAirtel?.data?.transactionId;

    const blocked = check(rAirtel, {
      '[C] Airtel 2nd → 200 or 409':            (r) => r.status === 200 || r.status === 409,
      '[C] Airtel 2nd → no duplicate created':  () => txAirtel === undefined || txAirtel === txMTN,
    });

    if (blocked) crossProviderBlocked.add(1);
    else console.warn(`CROSS-PROVIDER LEAK [VU ${__VU}] Key:${key} MTN:${txMTN} Airtel:${txAirtel}`);
  });

  sleep(0.15);
  activeVUs.add(-1);
}

// ═══════════════════════════════════════════════════════════════════
//  SCENARIO D + E — Edge Cases
// ═══════════════════════════════════════════════════════════════════
export function scenarioEdgeCases() {
  activeVUs.add(1);
  const phone = vuPhone();

  // ── D: Payload Mutation ──────────────────────────────────────────
  group('D: Payload Mutation Rejection', () => {
    const key      = idempotencyKey('mutation');
    const original = { customerPhone: phone, amount: 100, currency: 'EUR' }; // ← EUR
    const mutated  = { customerPhone: phone, amount: 999, currency: 'EUR' }; // ← EUR, different amount

    const { res: r1 } = post(key, original, 'mutation');
    check(r1, { '[D] original → 200 or 201': (r) => r.status === 200 || r.status === 201 });
    sleep(0.2);

    const { res: r2, body: b2 } = post(key, mutated, 'mutation');

    const rejected = check(r2, {
      '[D] mutated → 422/400/409': (r) =>
        r.status === 422 || r.status === 400 || r.status === 409,
      '[D] mutated → error message': () =>
        /mismatch|conflict|different|invalid|original|payload/i.test(
          b2?.message || b2?.error || ''
        ),
    });

    if (rejected) {
      payloadMutationRejected.add(1);
      console.log(`MUTATION BLOCKED [VU ${__VU}] Key:${key} → ${r2.status}`);
    } else {
      console.warn(`MUTATION ACCEPTED [VU ${__VU}] Key:${key} → ${r2.status} — should be rejected!`);
    }
  });

  // ── E: Unique Keys ───────────────────────────────────────────────
  group('E: Unique Keys Always New Transaction', () => {
    const txIds = new Set();
    let allNew  = true;

    for (let i = 0; i < 3; i++) {
      const key     = idempotencyKey(`unique-e${i}`);
      const payload = { customerPhone: phone, amount: 50 * (i + 1), currency: 'EUR' }; // ← EUR
      const { res, body } = post(key, payload, 'unique');

      check(res, {
        [`[E] unique #${i + 1} → 200 or 201`]:  (r) => r.status === 200 || r.status === 201,
        [`[E] unique #${i + 1} → new txId`]:    () => {
          const id = body?.data?.transactionId;
          if (!id || txIds.has(id)) { allNew = false; return false; }
          txIds.add(id);
          return true;
        },
      });

      firstCreated.add(1);
      sleep(0.05);
    }

    if (!allNew) console.warn(`TXID COLLISION on unique keys [VU ${__VU}]`);
  });

  sleep(0.1);
  activeVUs.add(-1);
}

// ═══════════════════════════════════════════════════════════════════
//  SUMMARY
// ═══════════════════════════════════════════════════════════════════
export function handleSummary(data) {
  const m   = data.metrics;
  const get = (key, field = 'count') => m[key]?.values[field] || 0;

  const totalReqs    = get('http_reqs');
  const created      = get('dedup_first_created');
  const deduped      = get('dedup_deduplicated');
  const mismatches   = get('dedup_id_mismatch');
  const mutBlocked   = get('dedup_payload_mutation_rejected');
  const xProvBlocked = get('dedup_cross_provider_blocked');
  const rapidDeduped = get('dedup_rapid_fire_deduped');
  const errPct       = (get('dedup_error_rate', 'rate') * 100).toFixed(2);
  const p95          = Math.round(get('http_req_duration', 'p(95)'));
  const p99          = Math.round(get('http_req_duration', 'p(99)'));
  const dedupP95     = Math.round(get('dedup_response_latency_ms', 'p(95)'));

  const pass    = (cond) => cond ? '✅' : '❌';
  const pad     = (v, n = 32) => String(v).padEnd(n);
  const verdict = mismatches === 0 && parseFloat(errPct) < 5 && deduped > 0
    ? '🟢 PASS — System deduplicates correctly    '
    : '🔴 FAIL — Review warnings above            ';

  const lines = [
    '',
    '╔══════════════════════════════════════════════════════════════╗',
    '║         DUPLICATE DETECTION TEST — FULL SUMMARY              ║',
    '╠══════════════════════════════════════════════════════════════╣',
    `║  Total HTTP Requests      : ${pad(totalReqs)}║`,
    `║  ✅ First Created         : ${pad(created)}║`,
    `║  🔄 Deduplicated (A)      : ${pad(deduped)}║`,
    `║  ⚡ Rapid-Fire Deduped    : ${pad(rapidDeduped)}║`,
    `║  🚫 Cross-Provider Block  : ${pad(xProvBlocked)}║`,
    `║  🛡  Mutation Rejected    : ${pad(mutBlocked)}║`,
    '╠══════════════════════════════════════════════════════════════╣',
    `║  ${pass(mismatches === 0)} ID Mismatches        : ${pad(mismatches)}║`,
    `║  ${pass(parseFloat(errPct) < 5)} Error Rate           : ${pad(errPct + '%')}║`,
    '╠══════════════════════════════════════════════════════════════╣',
    `║  ⏱  p95 Latency (all)     : ${pad(p95 + 'ms')}║`,
    `║  ⏱  p99 Latency (all)     : ${pad(p99 + 'ms')}║`,
    `║  ⏱  p95 Dedup Latency     : ${pad(dedupP95 + 'ms')}║`,
    '╠══════════════════════════════════════════════════════════════╣',
    `║  VERDICT: ${verdict}║`,
    '╚══════════════════════════════════════════════════════════════╝',
    '',
  ];

  lines.forEach((l) => console.log(l));

  return {
    stdout: lines.join('\n'),
    'tests/stress/reports/dedup-summary.json': JSON.stringify({
      timestamp:            new Date().toISOString(),
      totalRequests:        totalReqs,
      firstCreated:         created,
      deduplicated:         deduped,
      rapidFireDeduped:     rapidDeduped,
      crossProviderBlocked: xProvBlocked,
      mutationRejected:     mutBlocked,
      idMismatches:         mismatches,
      errorRatePct:         parseFloat(errPct),
      latency:              { p95, p99, dedupP95 },
      verdict:              mismatches === 0 && parseFloat(errPct) < 5 && deduped > 0
        ? 'PASS' : 'FAIL',
    }, null, 2),
  };
}