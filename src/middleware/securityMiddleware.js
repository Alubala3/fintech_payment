/**
 * Security Setup
 * 
 * Add to server.js BEFORE all routes.
 * Place at: src/middleware/securityMiddleware.js
 */

const helmet = require('helmet');

// ============================================================================
// HELMET — Security headers (like Stripe uses)
// ============================================================================
const applySecurityHeaders = (app) => {
  app.use(helmet({
    contentSecurityPolicy:     false, // dashboard uses inline JS — enable after refactor
    crossOriginEmbedderPolicy: false, // allow dashboard iframes
  }));

  app.disable('x-powered-by'); // hide Express fingerprint
};

// ============================================================================
// DIAGNOSTIC ENDPOINTS GUARD
// Blocks /debug-config, /check-credentials, /get-mtn-token in production
// ============================================================================
const diagnosticGuard = (req, res, next) => {
  const isDiagnostic = [
    '/debug-config',
    '/check-credentials',
    '/get-mtn-token',
    '/test-mtn',
  ].some(path => req.path.includes(path));

  if (isDiagnostic && process.env.NODE_ENV === 'production') {
    return res.status(404).json({
      status:  'error',
      message: 'Route not found',
      path:    req.path,
    });
  }

  next();
};

module.exports = { applySecurityHeaders, diagnosticGuard };


// ============================================================================
// HOW TO USE IN server.js
// ============================================================================

/*
// 1. Install helmet:
//    npm install helmet bcrypt

// 2. Add imports at top of server.js:
const { applySecurityHeaders, diagnosticGuard } = require('./src/middleware/securityMiddleware');

// 3. Add BEFORE all routes in server.js:
applySecurityHeaders(app);
app.use(diagnosticGuard);
*/