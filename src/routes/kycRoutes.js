/**
 * KYC Routes
 *
 * Merchant routes (requires session token):
 *   GET  /api/v1/kyc/status                        — get KYC status
 *   POST /api/v1/kyc/start                         — start application
 *   POST /api/v1/kyc/:applicationId/documents      — upload document URL
 *   POST /api/v1/kyc/:applicationId/submit         — submit for review
 *
 * Admin routes (requires admin secret):
 *   GET  /api/v1/kyc/admin/applications            — list all applications
 *   POST /api/v1/kyc/admin/applications/:id/review — approve/reject
 *
 * Place at: src/routes/kycRoutes.js
 */

const express          = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { supabase }     = require('../config/database');
const { logger }       = require('../utils/logger');
const {
  getKycStatus,
  startKycApplication,
  resubmitApplication,
  uploadDocument,
  submitForReview,
  listApplications,
  reviewApplication,
  KycError,
} = require('../services/kycService');

const router = express.Router();

// ── Auth helpers ──────────────────────────────────────────────────────────────
const getMerchantFromSession = async (token) => {
  if (!token) return null;
  const { data, error } = await supabase
    .from('merchants')
    .select('*')
    .eq('session_token', token)
    .single();
  if (error || !data) return null;
  if (new Date(data.session_expires_at) < new Date()) return null;
  return data;
};

const requireSession = async (req, res) => {
  const token = req.headers['x-session-token'];
  if (!token) { res.status(401).json({ status: 'error', message: 'Session token required' }); return null; }
  const merchant = await getMerchantFromSession(token);
  if (!merchant) { res.status(401).json({ status: 'error', message: 'Invalid or expired session' }); return null; }
  return merchant;
};

const requireAdmin = (req, res) => {
  const adminSecret = req.headers['x-admin-secret'];
  const expected    = process.env.ADMIN_SECRET || 'finpay-admin-2026-change-this-in-production';
  if (adminSecret !== expected) {
    res.status(401).json({ status: 'error', message: 'Admin access required' });
    return false;
  }
  return true;
};

const handleKycError = (err, res) => {
  if (err instanceof KycError) {
    return res.status(err.status).json({ status: 'error', message: err.message, code: err.code });
  }
  throw err;
};

// ============================================================================
// GET /status — Merchant's KYC status and documents
// ============================================================================
router.get('/status', asyncHandler(async (req, res) => {
  const merchant = await requireSession(req, res);
  if (!merchant) return;

  try {
    const status = await getKycStatus(merchant.id);
    return res.json({ status: 'success', data: status });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// POST /start — Start KYC application
// ============================================================================
router.post('/start', asyncHandler(async (req, res) => {
  const merchant = await requireSession(req, res);
  if (!merchant) return;

  try {
    const result = await startKycApplication(merchant.id);
    return res.status(201).json({ status: 'success', data: result });
  } catch (err) {
    return handleKycError(err, res);
  }
}));


// ============================================================================
// POST /resubmit — Start a fresh application after rejection
// ============================================================================
router.post('/resubmit', asyncHandler(async (req, res) => {
  const merchant = await requireSession(req, res);
  if (!merchant) return;

  try {
    const result = await resubmitApplication(merchant.id);
    return res.status(201).json({ status: 'success', data: result });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// POST /:applicationId/documents — Upload a document
// Body: { documentType, fileName, fileUrl, fileSize, mimeType }
// Note: fileUrl should be a Supabase Storage public URL
// ============================================================================
router.post('/:applicationId/documents', asyncHandler(async (req, res) => {
  const merchant = await requireSession(req, res);
  if (!merchant) return;

  const { documentType, fileName, fileUrl, fileSize, mimeType } = req.body;

  if (!documentType || !fileName || !fileUrl) {
    return res.status(400).json({
      status:  'error',
      message: 'documentType, fileName, and fileUrl are required',
    });
  }

  try {
    const result = await uploadDocument({
      merchantId:    merchant.id,
      applicationId: req.params.applicationId,
      documentType,
      fileName,
      fileUrl,
      fileSize,
      mimeType,
    });
    return res.status(201).json({ status: 'success', data: result });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// POST /:applicationId/submit — Submit for review
// ============================================================================
router.post('/:applicationId/submit', asyncHandler(async (req, res) => {
  const merchant = await requireSession(req, res);
  if (!merchant) return;

  try {
    const result = await submitForReview(merchant.id, req.params.applicationId);
    return res.json({ status: 'success', data: result });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// ADMIN: GET /admin/applications — List all KYC applications
// ============================================================================
router.get('/admin/applications', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;

  const { status, limit = 20, offset = 0 } = req.query;

  try {
    const applications = await listApplications({
      status,
      limit:  Math.min(parseInt(limit, 10), 100),
      offset: Math.max(parseInt(offset, 10), 0),
    });

    // Get document counts per application
    const appIds = applications.map(a => a.id);
    const { data: docCounts } = await supabase
      .from('kyc_documents')
      .select('application_id')
      .in('application_id', appIds);

    const countMap = (docCounts || []).reduce((acc, d) => {
      acc[d.application_id] = (acc[d.application_id] || 0) + 1;
      return acc;
    }, {});

    const enriched = applications.map(app => ({
      ...app,
      documentCount: countMap[app.id] || 0,
    }));

    return res.json({ status: 'success', data: enriched, meta: { count: enriched.length } });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// ADMIN: GET /admin/applications/:id — Get single application with documents
// ============================================================================
router.get('/admin/applications/:applicationId', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const { data: app, error } = await supabase
      .from('kyc_applications')
      .select('*, merchants(id, business_name, email, kyc_status, created_at)')
      .eq('id', req.params.applicationId)
      .single();

    if (error || !app) {
      return res.status(404).json({ status: 'error', message: 'Application not found' });
    }

    const { data: documents } = await supabase
      .from('kyc_documents')
      .select('*')
      .eq('application_id', app.id)
      .order('uploaded_at', { ascending: true });

    return res.json({ status: 'success', data: { ...app, documents: documents || [] } });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

// ============================================================================
// ADMIN: POST /admin/applications/:id/review — Approve or reject
// Body: { decision: 'approved'|'rejected'|'more_info_required', reason?, reviewedBy? }
// ============================================================================
router.post('/admin/applications/:applicationId/review', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;

  const { decision, reason, reviewedBy } = req.body;

  if (!decision) {
    return res.status(400).json({ status: 'error', message: 'decision is required' });
  }

  try {
    const result = await reviewApplication({
      applicationId: req.params.applicationId,
      decision,
      reason,
      reviewedBy: reviewedBy || req.headers['x-reviewed-by'] || 'admin',
    });

    logger.info(`🔐 KYC ${decision} by admin`, { applicationId: req.params.applicationId });
    return res.json({ status: 'success', data: result });
  } catch (err) {
    return handleKycError(err, res);
  }
}));

module.exports = router;