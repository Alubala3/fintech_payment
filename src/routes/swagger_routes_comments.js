/**
 * SWAGGER COMMENTS — Add these JSDoc comments to your route files.
 * 
 * Instructions:
 * - paymentRoutes.js    → add payment comments
 * - refundRoutes.js     → add refund comments
 * - payoutRoutes.js     → add payout comments
 * - sandboxRoutes.js    → add sandbox comments
 * - merchantRoutes.js   → add merchant/auth comments
 * - kycRoutes.js        → add KYC comments
 */

// ============================================================================
// paymentRoutes.js — add ABOVE router.post('/collect-payment', ...)
// ============================================================================
/**
 * @swagger
 * /api/v1/payments/collect-payment:
 *   post:
 *     summary: Collect a mobile money payment
 *     description: Initiates a payment request to the customer's mobile money account. Supports MTN MoMo and Airtel Money based on phone prefix.
 *     tags: [Payments]
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: true
 *         schema:
 *           type: string
 *         description: Unique key to prevent duplicate payments
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [customerPhone, amount, currency]
 *             properties:
 *               customerPhone:
 *                 type: string
 *                 example: "0771234561"
 *                 description: Customer's MTN (077/078/076) or Airtel (070/075/074) number
 *               amount:
 *                 type: number
 *                 example: 5000
 *                 description: Amount to charge (UGX in production, EUR in sandbox)
 *               currency:
 *                 type: string
 *                 example: "UGX"
 *               description:
 *                 type: string
 *                 example: "Order #1234"
 *     responses:
 *       201:
 *         description: Payment initiated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: success }
 *                 data:
 *                   $ref: '#/components/schemas/Transaction'
 *       400:
 *         description: Missing required fields
 *       401:
 *         description: Invalid API key
 *       422:
 *         description: Idempotency key reused with different payload
 */

/**
 * @swagger
 * /api/v1/payments/status/{transactionId}:
 *   get:
 *     summary: Check payment status
 *     tags: [Payments]
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *         description: Transaction ID returned from collect-payment
 *     responses:
 *       200:
 *         description: Transaction status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string, example: success }
 *                 data:
 *                   $ref: '#/components/schemas/Transaction'
 *       404:
 *         description: Transaction not found
 */

// ============================================================================
// refundRoutes.js — add ABOVE each router handler
// ============================================================================
/**
 * @swagger
 * /api/v1/refunds/{transactionId}:
 *   post:
 *     summary: Initiate a refund
 *     description: Refunds a successful transaction back to the customer's mobile money account.
 *     tags: [Refunds]
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *                 example: "Customer requested refund"
 *     responses:
 *       201:
 *         description: Refund initiated
 *       400:
 *         description: Transaction not eligible for refund
 *       404:
 *         description: Transaction not found
 */

/**
 * @swagger
 * /api/v1/refunds:
 *   get:
 *     summary: List all refunds
 *     tags: [Refunds]
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, default: 0 }
 *     responses:
 *       200:
 *         description: List of refunds
 */

/**
 * @swagger
 * /api/v1/refunds/{refundId}/status:
 *   get:
 *     summary: Check refund status
 *     tags: [Refunds]
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: refundId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Refund status
 *       404:
 *         description: Refund not found
 */

// ============================================================================
// payoutRoutes.js
// ============================================================================
/**
 * @swagger
 * /api/v1/payouts:
 *   post:
 *     summary: Initiate a payout to your mobile money account
 *     tags: [Payouts]
 *     security:
 *       - SessionToken: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, currency, phone]
 *             properties:
 *               amount:
 *                 type: number
 *                 example: 50000
 *               currency:
 *                 type: string
 *                 example: "UGX"
 *               phone:
 *                 type: string
 *                 example: "0771234561"
 *               description:
 *                 type: string
 *                 example: "Weekly withdrawal"
 *     responses:
 *       201:
 *         description: Payout initiated
 *       422:
 *         description: Insufficient balance
 */

/**
 * @swagger
 * /api/v1/payouts/balance:
 *   get:
 *     summary: Check available balance
 *     tags: [Payouts]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: Current balance
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     totalCollected: { type: number }
 *                     totalPaidOut:   { type: number }
 *                     available:      { type: number }
 *                     currency:       { type: string }
 */

/**
 * @swagger
 * /api/v1/payouts:
 *   get:
 *     summary: List all payouts
 *     tags: [Payouts]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: List of payouts
 */

/**
 * @swagger
 * /api/v1/payouts/{payoutId}:
 *   get:
 *     summary: Get payout status
 *     tags: [Payouts]
 *     security:
 *       - SessionToken: []
 *     parameters:
 *       - in: path
 *         name: payoutId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Payout details
 */

// ============================================================================
// sandboxRoutes.js
// ============================================================================
/**
 * @swagger
 * /api/v1/sandbox/keys:
 *   get:
 *     summary: Get your sandbox and live API keys
 *     tags: [Sandbox]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: API keys
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     liveKey:    { type: string, example: "fpk_abc123" }
 *                     sandboxKey: { type: string, example: "fpk_test_abc123" }
 */

/**
 * @swagger
 * /api/v1/sandbox/keys/regenerate:
 *   post:
 *     summary: Generate a new sandbox key
 *     tags: [Sandbox]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: New sandbox key generated
 */

/**
 * @swagger
 * /api/v1/sandbox/transactions:
 *   get:
 *     summary: List sandbox test transactions
 *     tags: [Sandbox]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: List of sandbox transactions
 */

/**
 * @swagger
 * /api/v1/sandbox/resolve:
 *   post:
 *     summary: Manually resolve a pending sandbox transaction
 *     tags: [Sandbox]
 *     security:
 *       - SessionToken: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [transactionId, outcome]
 *             properties:
 *               transactionId:
 *                 type: string
 *               outcome:
 *                 type: string
 *                 enum: [success, failed]
 *     responses:
 *       200:
 *         description: Transaction resolved
 */

/**
 * @swagger
 * /api/v1/sandbox/reset:
 *   post:
 *     summary: Clear all sandbox test transactions
 *     tags: [Sandbox]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: Sandbox cleared
 */

// ============================================================================
// merchantRoutes.js
// ============================================================================
/**
 * @swagger
 * /api/v1/merchants/register:
 *   post:
 *     summary: Register a new merchant account
 *     tags: [Merchant Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [businessName, email, password]
 *             properties:
 *               businessName: { type: string, example: "Allan Store" }
 *               email:        { type: string, example: "allan@example.com" }
 *               password:     { type: string, example: "securepassword123" }
 *     responses:
 *       201:
 *         description: Merchant registered successfully
 *       409:
 *         description: Email already exists
 */

/**
 * @swagger
 * /api/v1/merchants/login:
 *   post:
 *     summary: Login and get a session token
 *     tags: [Merchant Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:    { type: string, example: "allan@example.com" }
 *               password: { type: string, example: "securepassword123" }
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     sessionToken: { type: string }
 *                     expiresAt:    { type: string, format: date-time }
 *       401:
 *         description: Invalid credentials
 */

/**
 * @swagger
 * /api/v1/merchants/me:
 *   get:
 *     summary: Get current merchant profile
 *     tags: [Merchant Auth]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: Merchant profile
 */

// ============================================================================
// kycRoutes.js
// ============================================================================
/**
 * @swagger
 * /api/v1/kyc/start:
 *   post:
 *     summary: Start a KYC application
 *     tags: [KYC]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       201:
 *         description: KYC application created
 */

/**
 * @swagger
 * /api/v1/kyc/status:
 *   get:
 *     summary: Get your KYC status and uploaded documents
 *     tags: [KYC]
 *     security:
 *       - SessionToken: []
 *     responses:
 *       200:
 *         description: KYC status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     kycStatus:         { type: string, enum: [pending, under_review, approved, rejected] }
 *                     canAcceptPayments: { type: boolean }
 *                     documents:         { type: array }
 */

/**
 * @swagger
 * /api/v1/kyc/{applicationId}/documents:
 *   post:
 *     summary: Upload a KYC document
 *     tags: [KYC]
 *     security:
 *       - SessionToken: []
 *     parameters:
 *       - in: path
 *         name: applicationId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [documentType, fileUrl, fileName]
 *             properties:
 *               documentType:
 *                 type: string
 *                 enum: [national_id, passport, business_registration, tin_certificate, bank_statement]
 *               fileUrl:  { type: string, example: "https://storage.example.com/doc.pdf" }
 *               fileName: { type: string, example: "national_id.pdf" }
 *               mimeType: { type: string, example: "application/pdf" }
 *     responses:
 *       201:
 *         description: Document uploaded
 */

/**
 * @swagger
 * /api/v1/kyc/{applicationId}/submit:
 *   post:
 *     summary: Submit KYC application for review
 *     tags: [KYC]
 *     security:
 *       - SessionToken: []
 *     parameters:
 *       - in: path
 *         name: applicationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Application submitted for review
 *       422:
 *         description: Missing required documents
 */

/**
 * @swagger
 * /api/v1/kyc/admin/applications:
 *   get:
 *     summary: List all KYC applications (admin only)
 *     tags: [KYC Admin]
 *     security:
 *       - AdminSecret: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, under_review, approved, rejected]
 *     responses:
 *       200:
 *         description: List of KYC applications
 */

/**
 * @swagger
 * /api/v1/kyc/admin/applications/{applicationId}/review:
 *   post:
 *     summary: Approve or reject a KYC application (admin only)
 *     tags: [KYC Admin]
 *     security:
 *       - AdminSecret: []
 *     parameters:
 *       - in: path
 *         name: applicationId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [decision]
 *             properties:
 *               decision:
 *                 type: string
 *                 enum: [approved, rejected, more_info_required]
 *               reason:
 *                 type: string
 *                 example: "Documents unclear"
 *               reviewedBy:
 *                 type: string
 *                 example: "admin"
 *     responses:
 *       200:
 *         description: Application reviewed successfully
 */