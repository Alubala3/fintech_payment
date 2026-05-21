/**
 * FinPay — Joi Validation Middleware
 * Place at: src/middleware/validate.js
 *
 * Usage in routes:
 *   const { validate, schemas } = require('../middleware/validate');
 *   router.post('/collect-payment', validate(schemas.collectPayment), handler);
 */

const Joi = require('joi');

// ── Reusable field definitions ──────────────────────────────────────────────

const ugandaPhone = Joi.string()
  .pattern(/^(256|0)(7[0-9]{8}|[0-9]{9})$/)
  .custom((value, helpers) => {
    // Normalize to 256XXXXXXXXX
    let normalized = value.replace(/\s+/g, '');
    if (normalized.startsWith('0')) {
      normalized = '256' + normalized.slice(1);
    }
    if (normalized.length !== 12) {
      return helpers.error('any.invalid');
    }
    return normalized;
  })
  .messages({
    'string.pattern.base': 'Phone must be a valid Ugandan number (e.g. 256771234567 or 0771234567)',
    'any.invalid': 'Phone number format is invalid',
    'any.required': 'Phone number is required',
  });

const ugxAmount = Joi.number()
  .positive()
  .min(500)
  .max(10_000_000)
  .messages({
    'number.base':     'Amount must be a number',
    'number.positive': 'Amount must be positive',
    'number.min':      'Minimum amount is UGX 500',
    'number.max':      'Maximum amount is UGX 10,000,000 per transaction',
    'any.required':    'Amount is required',
  });

const currency = Joi.string()
  .uppercase()
  .valid('UGX', 'EUR', 'USD')
  .default('UGX')
  .messages({
    'any.only': 'Currency must be UGX, EUR, or USD',
  });

const uuidParam = Joi.string()
  .guid({ version: ['uuidv4'] })
  .messages({
    'string.guid': 'ID must be a valid UUID',
    'any.required': 'ID is required',
  });

// ── Schemas ─────────────────────────────────────────────────────────────────

const schemas = {

  // POST /api/v1/payments/collect-payment
  collectPayment: Joi.object({
    phone:         ugandaPhone.required(),
    customerPhone: ugandaPhone,         // legacy alias — accept either
    amount:        ugxAmount.required(),
    currency:      currency,
    description:   Joi.string().trim().max(255).optional(),
    reference:     Joi.string().trim().max(100).optional(),
    callback_url:  Joi.string().uri({ scheme: ['http', 'https'] }).optional()
      .messages({ 'string.uri': 'callback_url must be a valid http/https URL' }),
  }).or('phone', 'customerPhone')
    .messages({ 'object.missing': 'Either phone or customerPhone is required' }),

  // POST /api/v1/payments/refund
  refund: Joi.object({
    transactionId: uuidParam.required(),
    amount:        ugxAmount.required(),
    reason:        Joi.string().trim().min(5).max(500).required()
      .messages({
        'string.min':  'Refund reason must be at least 5 characters',
        'any.required':'Refund reason is required',
      }),
  }),

  // POST /api/v1/payouts
  payout: Joi.object({
    phone:       ugandaPhone.required(),
    amount:      ugxAmount.required(),
    currency:    currency,
    description: Joi.string().trim().max(255).optional(),
    reference:   Joi.string().trim().max(100).optional(),
  }),

  // POST /api/merchants/register
  merchantRegister: Joi.object({
    business_name: Joi.string().trim().min(2).max(100).required()
      .messages({
        'string.min':  'Business name must be at least 2 characters',
        'any.required':'Business name is required',
      }),
    email: Joi.string().trim().email().lowercase().required()
      .messages({
        'string.email': 'A valid email address is required',
        'any.required': 'Email is required',
      }),
    password: Joi.string().min(8).max(128).required()
      .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
      .messages({
        'string.min':          'Password must be at least 8 characters',
        'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, and one number',
        'any.required':        'Password is required',
      }),
    phone: ugandaPhone.optional(),
  }),

  // POST /api/merchants/login
  merchantLogin: Joi.object({
    email:    Joi.string().trim().email().lowercase().required()
      .messages({ 'string.email': 'Valid email required', 'any.required': 'Email is required' }),
    password: Joi.string().required()
      .messages({ 'any.required': 'Password is required' }),
  }),

  // POST /api/v1/kyc/start
  kycStart: Joi.object({
    // No body required — merchant inferred from session token
  }),

  // POST /api/v1/kyc/:applicationId/documents
  kycDocument: Joi.object({
    documentType: Joi.string()
      .valid('national_id', 'passport', 'business_registration', 'tin_certificate', 'bank_statement')
      .required()
      .messages({
        'any.only':    'documentType must be one of: national_id, passport, business_registration, tin_certificate, bank_statement',
        'any.required':'documentType is required',
      }),
    fileName:  Joi.string().trim().max(255).required()
      .messages({ 'any.required': 'fileName is required' }),
    fileUrl:   Joi.string().uri({ scheme: ['http', 'https', 'local'] }).required()
      .messages({
        'string.uri':  'fileUrl must be a valid URL',
        'any.required':'fileUrl is required',
      }),
    fileSize:  Joi.number().integer().min(1).max(5 * 1024 * 1024).optional()
      .messages({ 'number.max': 'File size must not exceed 5MB' }),
    mimeType:  Joi.string().valid('application/pdf', 'image/jpeg', 'image/png', 'image/jpg').optional()
      .messages({ 'any.only': 'File must be PDF, JPG, or PNG' }),
  }),

  // POST /api/v1/kyc/:applicationId/submit
  kycSubmit: Joi.object({
    // No body required
  }),

  // POST /api/v1/kyc/admin/applications/:id/review
  kycReview: Joi.object({
    decision:   Joi.string().valid('approved', 'rejected', 'more_info_required').required()
      .messages({
        'any.only':    'decision must be: approved, rejected, or more_info_required',
        'any.required':'decision is required',
      }),
    reason:     Joi.when('decision', {
      is:   'rejected',
      then: Joi.string().trim().min(10).max(500).required()
        .messages({
          'string.min':  'Rejection reason must be at least 10 characters',
          'any.required':'Rejection reason is required when rejecting',
        }),
      otherwise: Joi.string().trim().max(500).optional(),
    }),
    reviewedBy: Joi.string().trim().max(100).optional().default('admin'),
    notes:      Joi.string().trim().max(1000).optional(),
  }),

  // POST /api/v1/sandbox/test-payment
  sandboxPayment: Joi.object({
    phone:    ugandaPhone.required(),
    amount:   ugxAmount.required(),
    currency: currency,
  }),

  // GET query params for pagination
  pagination: Joi.object({
    limit:  Joi.number().integer().min(1).max(100).default(20),
    offset: Joi.number().integer().min(0).default(0),
    status: Joi.string().valid('pending', 'success', 'failed', 'under_review', 'approved', 'rejected').optional(),
  }),

  // Webhook simulate endpoints
  webhookSimulate: Joi.object({
    transactionId: uuidParam.required(),
    referenceId:   uuidParam.required(),
    amount:        Joi.string().optional(),
    currency:      Joi.string().optional(),
    phone:         Joi.string().optional(),
  }),

};

// ── Middleware factory ───────────────────────────────────────────────────────

/**
 * validate(schema, target?)
 *   target: 'body' (default) | 'query' | 'params'
 */
function validate(schema, target = 'body') {
  return (req, res, next) => {
    const data = target === 'query'  ? req.query
               : target === 'params' ? req.params
               : req.body;

    const { error, value } = schema.validate(data, {
      abortEarly:   false,   // Return ALL errors at once
      stripUnknown: true,    // Remove unexpected fields silently
      convert:      true,    // Auto-convert types (string→number, etc.)
    });

    if (error) {
      const errors = error.details.map(d => ({
        field:   d.path.join('.'),
        message: d.message.replace(/['"]/g, ''),
      }));

      return res.status(400).json({
        status:  'error',
        message: 'Validation failed',
        errors,
      });
    }

    // Replace req.body/query/params with cleaned, validated data
    if (target === 'query')       req.query  = value;
    else if (target === 'params') req.params = value;
    else                          req.body   = value;

    next();
  };
}

/**
 * validateParams(schema) — shortcut for req.params validation
 */
function validateParams(schema) {
  return validate(schema, 'params');
}

/**
 * validateQuery(schema) — shortcut for req.query validation
 */
function validateQuery(schema) {
  return validate(schema, 'query');
}

// ── Param schemas ────────────────────────────────────────────────────────────

const paramSchemas = {
  transactionId:   Joi.object({ transactionId:   uuidParam.required() }),
  referenceId:     Joi.object({ referenceId:     uuidParam.required() }),
  applicationId:   Joi.object({ applicationId:   uuidParam.required() }),
  customerPhone:   Joi.object({ customerPhone:   ugandaPhone.required() }),
};

module.exports = {
  validate,
  validateParams,
  validateQuery,
  schemas,
  paramSchemas,
};