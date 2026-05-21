/**
 * Unit Tests — Joi Validation Middleware
 * File: tests/unit/validate.test.js
 */

const { validate, validateParams, schemas, paramSchemas } = require('../../src/middleware/validate');

// Helper to create mock req/res/next
function mockReq(body = {}, params = {}, query = {}, headers = {}) {
  return { body, params, query, headers };
}

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json   = jest.fn().mockReturnValue(res);
  return res;
}

const next = jest.fn();

beforeEach(() => jest.clearAllMocks());

// ============================================================================
// COLLECT PAYMENT SCHEMA
// ============================================================================
describe('schemas.collectPayment', () => {
  const middleware = validate(schemas.collectPayment);

  test('accepts valid UGX payment with phone', () => {
    const req = mockReq({ phone: '256771234567', amount: 50000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('accepts phone starting with 0 and normalizes to 256', () => {
    const req = mockReq({ phone: '0771234567', amount: 10000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.body.phone).toBe('256771234567');
  });

  test('accepts customerPhone as alias', () => {
    const req = mockReq({ customerPhone: '256771234567', amount: 10000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('rejects missing phone and customerPhone', () => {
    const req = mockReq({ amount: 10000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', message: 'Validation failed' }));
  });

  test('rejects amount below 500', () => {
    const req = mockReq({ phone: '256771234567', amount: 100, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: 'amount' })])
    }));
  });

  test('rejects amount above 10,000,000', () => {
    const req = mockReq({ phone: '256771234567', amount: 99_000_000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects invalid phone format', () => {
    const req = mockReq({ phone: '123456', amount: 5000, currency: 'UGX' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: expect.stringContaining('phone') })])
    }));
  });

  test('rejects invalid currency', () => {
    const req = mockReq({ phone: '256771234567', amount: 5000, currency: 'KES' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('defaults currency to UGX when omitted', () => {
    const req = mockReq({ phone: '256771234567', amount: 5000 });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.body.currency).toBe('UGX');
  });

  test('rejects invalid callback_url', () => {
    const req = mockReq({ phone: '256771234567', amount: 5000, currency: 'UGX', callback_url: 'not-a-url' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('accepts valid https callback_url', () => {
    const req = mockReq({ phone: '256771234567', amount: 5000, currency: 'UGX', callback_url: 'https://example.com/webhook' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('strips unknown fields', () => {
    const req = mockReq({ phone: '256771234567', amount: 5000, currency: 'UGX', hackyField: 'evil' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.body.hackyField).toBeUndefined();
  });

  test('returns all errors at once (abortEarly: false)', () => {
    const req = mockReq({ phone: '999', amount: -1, currency: 'BAD' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    const response = res.json.mock.calls[0][0];
    expect(response.errors.length).toBeGreaterThan(1);
  });
});

// ============================================================================
// KYC DOCUMENT SCHEMA
// ============================================================================
describe('schemas.kycDocument', () => {
  const middleware = validate(schemas.kycDocument);

  test('accepts valid document upload', () => {
    const req = mockReq({
      documentType: 'national_id',
      fileName:     'id.pdf',
      fileUrl:      'https://storage.supabase.co/id.pdf',
      mimeType:     'application/pdf',
    });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('rejects invalid documentType', () => {
    const req = mockReq({ documentType: 'selfie', fileName: 'me.jpg', fileUrl: 'https://example.com/me.jpg' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: 'documentType' })])
    }));
  });

  test('rejects missing fileName', () => {
    const req = mockReq({ documentType: 'national_id', fileUrl: 'https://example.com/id.pdf' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects missing fileUrl', () => {
    const req = mockReq({ documentType: 'national_id', fileName: 'id.pdf' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects file over 5MB', () => {
    const req = mockReq({
      documentType: 'national_id', fileName: 'huge.pdf',
      fileUrl: 'https://example.com/huge.pdf', fileSize: 10 * 1024 * 1024,
    });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('accepts all valid document types', () => {
    const types = ['national_id', 'passport', 'business_registration', 'tin_certificate', 'bank_statement'];
    types.forEach(documentType => {
      const req = mockReq({ documentType, fileName: 'doc.pdf', fileUrl: 'https://example.com/doc.pdf' });
      const res = mockRes();
      jest.clearAllMocks();
      middleware(req, res, next);
      expect(next).toHaveBeenCalled();
    });
  });
});

// ============================================================================
// KYC REVIEW SCHEMA
// ============================================================================
describe('schemas.kycReview', () => {
  const middleware = validate(schemas.kycReview);

  test('accepts approved decision without reason', () => {
    const req = mockReq({ decision: 'approved' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('accepts rejected decision with reason', () => {
    const req = mockReq({ decision: 'rejected', reason: 'Documents are expired and unclear.' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('rejects rejected decision without reason', () => {
    const req = mockReq({ decision: 'rejected' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: 'reason' })])
    }));
  });

  test('rejects rejection reason that is too short', () => {
    const req = mockReq({ decision: 'rejected', reason: 'Bad' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects invalid decision value', () => {
    const req = mockReq({ decision: 'maybe' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects missing decision', () => {
    const req = mockReq({});
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('defaults reviewedBy to admin', () => {
    const req = mockReq({ decision: 'approved' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.body.reviewedBy).toBe('admin');
  });
});

// ============================================================================
// MERCHANT REGISTER SCHEMA
// ============================================================================
describe('schemas.merchantRegister', () => {
  const middleware = validate(schemas.merchantRegister);

  test('accepts valid registration', () => {
    const req = mockReq({ business_name: 'Allan Store', email: 'allan@example.com', password: 'Password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('rejects weak password (no uppercase)', () => {
    const req = mockReq({ business_name: 'Allan Store', email: 'allan@example.com', password: 'password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: 'password' })])
    }));
  });

  test('rejects password shorter than 8 characters', () => {
    const req = mockReq({ business_name: 'Allan Store', email: 'allan@example.com', password: 'Pa1' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects invalid email', () => {
    const req = mockReq({ business_name: 'Allan Store', email: 'not-an-email', password: 'Password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      errors: expect.arrayContaining([expect.objectContaining({ field: 'email' })])
    }));
  });

  test('normalizes email to lowercase', () => {
    const req = mockReq({ business_name: 'Allan Store', email: 'ALLAN@EXAMPLE.COM', password: 'Password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.body.email).toBe('allan@example.com');
  });

  test('rejects business_name shorter than 2 chars', () => {
    const req = mockReq({ business_name: 'A', email: 'a@example.com', password: 'Password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });
});

// ============================================================================
// MERCHANT LOGIN SCHEMA
// ============================================================================
describe('schemas.merchantLogin', () => {
  const middleware = validate(schemas.merchantLogin);

  test('accepts valid login', () => {
    const req = mockReq({ email: 'allan@example.com', password: 'password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('rejects missing email', () => {
    const req = mockReq({ password: 'password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects missing password', () => {
    const req = mockReq({ email: 'allan@example.com' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects invalid email format', () => {
    const req = mockReq({ email: 'notanemail', password: 'password123' });
    const res = mockRes();
    middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });
});