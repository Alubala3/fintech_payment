/**
 * Unit Tests — Provider Registry (detectProvider, getProvider)
 * File: tests/unit/providers.test.js
 */

// Mock the actual provider modules — we test routing logic only
jest.mock('../../src/providers/mtn',    () => ({ name: 'mtn',    createPayment: jest.fn(), checkStatus: jest.fn() }));
jest.mock('../../src/providers/airtel', () => ({ name: 'airtel', createPayment: jest.fn(), checkStatus: jest.fn() }));

const { getProvider, detectProvider } = require('../../src/providers/index');

// ============================================================================
// getProvider
// ============================================================================
describe('getProvider', () => {
  test('returns mtn provider', () => {
    const provider = getProvider('mtn');
    expect(provider.name).toBe('mtn');
  });

  test('returns airtel provider', () => {
    const provider = getProvider('airtel');
    expect(provider.name).toBe('airtel');
  });

  test('is case-insensitive', () => {
    expect(getProvider('MTN').name).toBe('mtn');
    expect(getProvider('Airtel').name).toBe('airtel');
  });

  test('throws for unknown provider', () => {
    expect(() => getProvider('mpesa')).toThrow('Unknown payment provider');
    expect(() => getProvider('')).toThrow();
    expect(() => getProvider(null)).toThrow();
  });
});

// ============================================================================
// detectProvider — phone number routing
// ============================================================================
describe('detectProvider — MTN numbers', () => {
  const mtnNumbers = [
    '256771234567',  // 077x
    '256781234567',  // 078x
    '256761234567',  // 076x
    '0771234567',    // local format 077x
    '0781234567',    // local format 078x
    '0761234567',    // local format 076x
  ];

  mtnNumbers.forEach(phone => {
    test(`routes ${phone} to MTN`, () => {
      const provider = detectProvider(phone);
      expect(provider.name).toBe('mtn');
    });
  });
});

describe('detectProvider — Airtel numbers', () => {
  const airtelNumbers = [
    '256701234567',  // 070x
    '256741234567',  // 074x
    '256751234567',  // 075x
    '0701234567',    // local format 070x
    '0741234567',    // local format 074x
    '0751234567',    // local format 075x
  ];

  airtelNumbers.forEach(phone => {
    test(`routes ${phone} to Airtel`, () => {
      const provider = detectProvider(phone);
      expect(provider.name).toBe('airtel');
    });
  });
});

describe('detectProvider — edge cases', () => {
  test('handles phone with spaces', () => {
    const provider = detectProvider('256 77 123 4567');
    expect(provider.name).toBe('mtn');
  });

  test('handles phone with dashes', () => {
    const provider = detectProvider('256-77-1234567');
    expect(provider.name).toBe('mtn');
  });

  test('defaults to MTN for unknown prefix', () => {
    const provider = detectProvider('256991234567');
    expect(provider.name).toBe('mtn');
  });
});