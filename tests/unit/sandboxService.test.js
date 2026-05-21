/**
 * Unit Tests — Sandbox Service
 * File: tests/unit/sandboxService.test.js
 */

const { processSandboxPayment } = require('../../src/services/sandboxService');

describe('processSandboxPayment — phone ending rules', () => {

  test('phone ending in 1 → success', async () => {
    const result = await processSandboxPayment({ phone: '256771234561', amount: 5000, currency: 'UGX' });
    expect(result.status).toBe('success');
    expect(result.sandbox).toBe(true);
  });

  test('phone ending in 2 → failed', async () => {
    const result = await processSandboxPayment({ phone: '256771234562', amount: 5000, currency: 'UGX' });
    expect(result.status).toBe('failed');
    expect(result.sandbox).toBe(true);
  });

  test('phone ending in 3 → pending', async () => {
    const result = await processSandboxPayment({ phone: '256771234563', amount: 5000, currency: 'UGX' });
    expect(result.status).toBe('pending');
    expect(result.sandbox).toBe(true);
  });

  test('result always includes required fields', async () => {
    const result = await processSandboxPayment({ phone: '256771234561', amount: 5000, currency: 'UGX' });
    expect(result).toHaveProperty('status');
    expect(result).toHaveProperty('transactionId');
    expect(result).toHaveProperty('sandbox');
    expect(result).toHaveProperty('provider');
    expect(result).toHaveProperty('amount');
  });

  test('uses local 07x format phone correctly', async () => {
    const result = await processSandboxPayment({ phone: '0771234561', amount: 5000, currency: 'UGX' });
    expect(result.status).toBe('success');
  });

  test('detects MTN for 077 prefix', async () => {
    const result = await processSandboxPayment({ phone: '256771234561', amount: 5000, currency: 'UGX' });
    expect(result.provider).toBe('mtn');
  });

  test('detects Airtel for 070 prefix', async () => {
    const result = await processSandboxPayment({ phone: '256701234561', amount: 5000, currency: 'UGX' });
    expect(result.provider).toBe('airtel');
  });
});