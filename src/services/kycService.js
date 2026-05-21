/**
 * KYC Service — Flutterwave-style
 *
 * Handles merchant KYC/KYB verification flow:
 * not_started → pending → under_review → approved / rejected
 *
 * Place at: src/services/kycService.js
 */

const { supabase } = require('../config/database');
const { logger }   = require('../utils/logger');

// ============================================================================
// TYPED ERROR
// ============================================================================
class KycError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name   = 'KycError';
    this.code   = code;
    this.status = status;
  }
}

// ============================================================================
// REQUIRED DOCUMENTS
// ============================================================================
const REQUIRED_DOCUMENTS = [
  'national_id',
  'business_registration',
  'tin_certificate',
  'bank_statement',
];

const DOCUMENT_LABELS = {
  national_id:            'National ID or Passport',
  passport:               'Passport',
  business_registration:  'Business Registration Certificate (URSB)',
  tin_certificate:        'TIN Certificate (URA)',
  bank_statement:         'Bank Statement or MoMo Statement (3 months)',
};

// ============================================================================
// GET KYC STATUS
// ============================================================================
const getKycStatus = async (merchantId) => {
  const { data: merchant, error } = await supabase
    .from('merchants')
    .select('id, business_name, kyc_status, kyc_application_id')
    .eq('id', merchantId)
    .single();

  if (error || !merchant) throw new KycError('Merchant not found', 'MERCHANT_NOT_FOUND', 404);

  let application = null;
  let documents   = [];

  if (merchant.kyc_application_id) {
    const { data: app } = await supabase
      .from('kyc_applications')
      .select('*')
      .eq('id', merchant.kyc_application_id)
      .single();

    application = app;

    if (app) {
      const { data: docs } = await supabase
        .from('kyc_documents')
        .select('*')
        .eq('application_id', app.id)
        .order('uploaded_at', { ascending: true });
      documents = docs || [];
    }
  }

  const uploadedTypes = documents.map(d => d.document_type);
  const missingDocs   = REQUIRED_DOCUMENTS.filter(type => {
    if (type === 'national_id') return !uploadedTypes.includes('national_id') && !uploadedTypes.includes('passport');
    return !uploadedTypes.includes(type);
  });

  return {
    merchantId,
    kycStatus:         merchant.kyc_status,
    canAcceptPayments: merchant.kyc_status === 'approved',
    application,
    documents,
    missingDocuments:  missingDocs.map(type => ({ type, label: DOCUMENT_LABELS[type] })),
    requiredDocuments: REQUIRED_DOCUMENTS.map(type => ({
      type,
      label:    DOCUMENT_LABELS[type],
      uploaded: uploadedTypes.includes(type) || (type === 'national_id' && uploadedTypes.includes('passport')),
    })),
  };
};

// ============================================================================
// START KYC APPLICATION
// ============================================================================
const startKycApplication = async (merchantId) => {
  const { data: merchant, error } = await supabase
    .from('merchants')
    .select('id, kyc_status, kyc_application_id')
    .eq('id', merchantId)
    .single();

  if (error || !merchant) throw new KycError('Merchant not found', 'MERCHANT_NOT_FOUND', 404);
  if (merchant.kyc_status === 'approved')     throw new KycError('KYC already approved', 'ALREADY_APPROVED', 409);
  if (merchant.kyc_status === 'under_review') throw new KycError('Application already under review', 'UNDER_REVIEW', 409);

  // Return existing non-rejected application
  if (merchant.kyc_application_id) {
    const { data: existing } = await supabase
      .from('kyc_applications')
      .select('*')
      .eq('id', merchant.kyc_application_id)
      .single();
    if (existing && existing.status !== 'rejected') {
      return { applicationId: existing.id, status: existing.status, message: 'Application already exists' };
    }
  }

  const { data: application, error: appErr } = await supabase
    .from('kyc_applications')
    .insert({ merchant_id: merchantId, status: 'pending', created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .select()
    .single();

  if (appErr) throw new KycError(`Failed to create application: ${appErr.message}`, 'DB_ERROR', 500);

  await supabase
    .from('merchants')
    .update({ kyc_status: 'pending', kyc_application_id: application.id })
    .eq('id', merchantId);

  logger.info('📋 KYC application started', { merchantId, applicationId: application.id });

  return {
    applicationId:     application.id,
    status:            'pending',
    message:           'KYC application started. Please upload the required documents.',
    requiredDocuments: REQUIRED_DOCUMENTS.map(type => ({ type, label: DOCUMENT_LABELS[type] })),
  };
};

// ============================================================================
// UPLOAD DOCUMENT
// ============================================================================
const uploadDocument = async ({ merchantId, applicationId, documentType, fileName, fileUrl, fileSize, mimeType }) => {
  const validTypes = [...REQUIRED_DOCUMENTS, 'passport'];
  if (!validTypes.includes(documentType)) {
    throw new KycError(`Invalid document type. Must be one of: ${validTypes.join(', ')}`, 'INVALID_DOCUMENT_TYPE');
  }

  const { data: app, error } = await supabase
    .from('kyc_applications')
    .select('*')
    .eq('id', applicationId)
    .eq('merchant_id', merchantId)
    .single();

  if (error || !app) throw new KycError('Application not found', 'APPLICATION_NOT_FOUND', 404);
  if (['approved', 'rejected'].includes(app.status)) {
    throw new KycError(`Cannot upload to a ${app.status} application`, 'APPLICATION_CLOSED', 409);
  }

  // Replace existing doc of same type
  await supabase.from('kyc_documents').delete().eq('application_id', applicationId).eq('document_type', documentType);

  const { data: doc, error: docErr } = await supabase
    .from('kyc_documents')
    .insert({
      application_id: applicationId,
      merchant_id:    merchantId,
      document_type:  documentType,
      file_name:      fileName,
      file_url:       fileUrl,
      file_size:      fileSize || null,
      mime_type:      mimeType || null,
      status:         'uploaded',
      uploaded_at:    new Date().toISOString(),
    })
    .select()
    .single();

  if (docErr) throw new KycError(`Failed to save document: ${docErr.message}`, 'DB_ERROR', 500);

  logger.info('📄 KYC document uploaded', { merchantId, documentType, fileName });

  return {
    documentId:   doc.id,
    documentType,
    fileName,
    status:       'uploaded',
    message:      `${DOCUMENT_LABELS[documentType]} uploaded successfully`,
  };
};

// ============================================================================
// SUBMIT FOR REVIEW
// ============================================================================
const submitForReview = async (merchantId, applicationId) => {
  const { data: app, error } = await supabase
    .from('kyc_applications')
    .select('*')
    .eq('id', applicationId)
    .eq('merchant_id', merchantId)
    .single();

  if (error || !app) throw new KycError('Application not found', 'APPLICATION_NOT_FOUND', 404);
  if (!['pending', 'more_info_required'].includes(app.status)) {
    throw new KycError(`Application is already ${app.status}`, 'INVALID_STATUS', 409);
  }

  const { data: docs } = await supabase.from('kyc_documents').select('document_type').eq('application_id', applicationId);
  const uploadedTypes   = (docs || []).map(d => d.document_type);

  const hasId       = uploadedTypes.includes('national_id') || uploadedTypes.includes('passport');
  const hasBusiness = uploadedTypes.includes('business_registration');
  const hasTin      = uploadedTypes.includes('tin_certificate');
  const hasBank     = uploadedTypes.includes('bank_statement');

  const missing = [];
  if (!hasId)       missing.push('National ID or Passport');
  if (!hasBusiness) missing.push('Business Registration Certificate');
  if (!hasTin)      missing.push('TIN Certificate');
  if (!hasBank)     missing.push('Bank Statement');

  if (missing.length > 0) {
    throw new KycError(`Missing required documents: ${missing.join(', ')}`, 'MISSING_DOCUMENTS', 422);
  }

  await supabase.from('kyc_applications').update({ status: 'under_review', submitted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', applicationId);
  await supabase.from('merchants').update({ kyc_status: 'under_review' }).eq('id', merchantId);

  logger.info('🔍 KYC submitted for review', { merchantId, applicationId });

  return {
    applicationId,
    status:  'under_review',
    message: 'Application submitted. You will be notified within 1-3 business days.',
  };
};

// ============================================================================
// ADMIN: LIST ALL APPLICATIONS
// ============================================================================
const listApplications = async ({ status, limit = 20, offset = 0 } = {}) => {
  let query = supabase
    .from('kyc_applications')
    .select('*, merchants(id, business_name, email, kyc_status)')
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) throw new KycError(`Failed to fetch applications: ${error.message}`, 'DB_ERROR', 500);
  return data || [];
};

// ============================================================================
// ADMIN: REVIEW APPLICATION
// ============================================================================
const reviewApplication = async ({ applicationId, decision, reason, reviewedBy }) => {
  if (!['approved', 'rejected', 'more_info_required'].includes(decision)) {
    throw new KycError('Decision must be: approved, rejected, or more_info_required', 'INVALID_DECISION');
  }
  if (decision === 'rejected' && !reason) {
    throw new KycError('Rejection reason is required', 'MISSING_REASON');
  }

  const { data: app, error } = await supabase
    .from('kyc_applications')
    .select('*, merchants(id, business_name, email)')
    .eq('id', applicationId)
    .single();

  if (error || !app) throw new KycError('Application not found', 'APPLICATION_NOT_FOUND', 404);
  if (!['under_review', 'pending'].includes(app.status)) {
    throw new KycError(`Application is already ${app.status}`, 'INVALID_STATUS', 409);
  }

  await supabase.from('kyc_applications').update({
    status:           decision,
    reviewed_at:      new Date().toISOString(),
    reviewed_by:      reviewedBy || 'admin',
    rejection_reason: reason || null,
    updated_at:       new Date().toISOString(),
  }).eq('id', applicationId);

  const merchantKycStatus = decision === 'more_info_required' ? 'pending' : decision;
  await supabase.from('merchants').update({
    kyc_status: merchantKycStatus,
    status:     decision === 'approved' ? 'active' : 'pending',
  }).eq('id', app.merchant_id);

  logger.info(`✅ KYC ${decision}`, { applicationId, merchantId: app.merchant_id, reviewedBy });

  return {
    applicationId,
    decision,
    merchantId:   app.merchant_id,
    businessName: app.merchants?.business_name,
    message:      `Application ${decision} successfully`,
  };
};

// ============================================================================
// PAYMENT GUARD — call before processing any real payment
// ============================================================================
const requireKycApproved = async (merchantId) => {
  const { data: merchant } = await supabase
    .from('merchants')
    .select('kyc_status')
    .eq('id', merchantId)
    .single();

  if (!merchant) throw new KycError('Merchant not found', 'MERCHANT_NOT_FOUND', 404);

  if (merchant.kyc_status !== 'approved') {
    throw new KycError(
      `KYC verification required before processing real payments. Current status: ${merchant.kyc_status}. Please complete your KYC application.`,
      'KYC_REQUIRED',
      403
    );
  }
};

// ============================================================================
// RESUBMIT — start a fresh application after rejection
// ============================================================================
const resubmitApplication = async (merchantId) => {
  const { data: merchant, error } = await supabase
    .from('merchants')
    .select('id, kyc_status')
    .eq('id', merchantId)
    .single();

  if (error || !merchant) throw new KycError('Merchant not found', 'MERCHANT_NOT_FOUND', 404);
  if (merchant.kyc_status === 'approved')     throw new KycError('KYC already approved', 'ALREADY_APPROVED', 409);
  if (merchant.kyc_status === 'under_review') throw new KycError('Application is under review — cannot resubmit yet', 'UNDER_REVIEW', 409);

  const { data: application, error: appErr } = await supabase
    .from('kyc_applications')
    .insert({ merchant_id: merchantId, status: 'pending', created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .select()
    .single();

  if (appErr) throw new KycError(`Failed to create application: ${appErr.message}`, 'DB_ERROR', 500);

  await supabase
    .from('merchants')
    .update({ kyc_status: 'pending', kyc_application_id: application.id })
    .eq('id', merchantId);

  logger.info('🔄 KYC resubmission started', { merchantId, applicationId: application.id });

  return {
    applicationId:     application.id,
    status:            'pending',
    message:           'New KYC application started. Please upload your documents again.',
    requiredDocuments: REQUIRED_DOCUMENTS.map(type => ({ type, label: DOCUMENT_LABELS[type] })),
  };
};

module.exports = {
  getKycStatus,
  startKycApplication,
  resubmitApplication,
  uploadDocument,
  submitForReview,
  listApplications,
  reviewApplication,
  requireKycApproved,
  KycError,
  REQUIRED_DOCUMENTS,
  DOCUMENT_LABELS,
};