/**
 * Swagger / OpenAPI Configuration
 * Place at: src/config/swaggerConfig.js
 */

const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title:       'FinPay Payment API',
      version:     '1.0.0',
      description: `
FinPay is a mobile money payment infrastructure for Uganda.

## Authentication
All payment requests require an **API key** passed in the \`x-api-key\` header.  
All merchant dashboard requests require a **session token** passed in the \`x-session-token\` header.

## Sandbox Mode
Use your sandbox key (\`fpk_test_...\`) to test payments without hitting real networks.
- Phone ending in **1** → success
- Phone ending in **2** → failed  
- Phone ending in **3** → pending

## Idempotency
All payment requests require an \`Idempotency-Key\` header to prevent duplicate charges.
      `,
      contact: {
        name:  'FinPay Support',
        email: 'support@finpay.ug',
      },
    },
    servers: [
      {
        url:         'http://localhost:3000',
        description: 'Development server',
      },
      {
        url:         'https://api.finpay.ug',
        description: 'Production server',
      },
    ],
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'apiKey',
          in:   'header',
          name: 'x-api-key',
          description: 'Your live API key (fpk_...) or sandbox key (fpk_test_...)',
        },
        SessionToken: {
          type: 'apiKey',
          in:   'header',
          name: 'x-session-token',
          description: 'Session token from merchant login',
        },
        AdminSecret: {
          type: 'apiKey',
          in:   'header',
          name: 'x-admin-secret',
          description: 'Admin secret for KYC review operations',
        },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            status:  { type: 'string', example: 'error' },
            message: { type: 'string', example: 'Something went wrong' },
          },
        },
        Transaction: {
          type: 'object',
          properties: {
            id:            { type: 'string', format: 'uuid' },
            referenceId:   { type: 'string', example: 'ref_abc123' },
            status:        { type: 'string', enum: ['initiated', 'pending', 'success', 'failed', 'expired', 'reversed'] },
            amount:        { type: 'number', example: 5000 },
            currency:      { type: 'string', example: 'UGX' },
            customerPhone: { type: 'string', example: '0771234561' },
            provider:      { type: 'string', example: 'mtn' },
            createdAt:     { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },
  apis: ['./src/routes/*.js'],
};

const swaggerSpec = swaggerJsdoc(options);

module.exports = swaggerSpec;