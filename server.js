require('dotenv').config();

const express   = require('express');
const path      = require('path');
const rateLimit = require('express-rate-limit');

const { connectDatabase } = require('./src/config/database');
const { errorMiddleware } = require('./src/middleware/errorMiddleware');
const { logger }          = require('./src/utils/logger');
const { applySecurityHeaders, diagnosticGuard } = require('./src/middleware/securityMiddleware');



// ── Routes ────────────────────────────────────────────────────────────────────
const paymentRoutes        = require('./src/routes/paymentRoutes');
const reconciliationRoutes = require('./src/routes/reconciliationRoutes');
const merchantRoutes       = require('./src/routes/merchantRoutes');
const refundRoutes         = require('./src/routes/refundRoutes');
const payoutRoutes         = require('./src/routes/payoutRoutes');
const sandboxRoutes        = require('./src/routes/sandboxRoutes');

const kycRoutes = require('./src/routes/kycRoutes');
const swaggerUi   = require('swagger-ui-express');
const swaggerSpec = require('./src/config/swaggerConfig');
const adminRoutes = require('./src/routes/adminRoutes');

// ── Middleware ────────────────────────────────────────────────────────────────
const { sandboxMiddleware } = require('./src/middleware/sandboxMiddleware');


// ── Services ──────────────────────────────────────────────────────────────────
const { runReconciliation }   = require('./src/services/reconciliationService');
const { retryFailedWebhooks } = require('./src/services/webhookService');

// ── App ───────────────────────────────────────────────────────────────────────
const app  = express();
const PORT = process.env.PORT || 3000;

// ── CORS ──────────────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-api-key,x-session-token,x-admin-secret,Idempotency-Key,Authorization');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Security ──────────────────────────────────────────────────────────────────
applySecurityHeaders(app);
app.use(diagnosticGuard);


app.use(express.static(path.join(__dirname, 'src/public')));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.use('/api/v1/admin', adminRoutes);


app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`, {
    timestamp: new Date().toISOString(),
    ip: req.ip,
  });
  next();
});

// ── Rate Limiters ─────────────────────────────────────────────────────────────
const paymentLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max:      5000,
  standardHeaders: true,
  legacyHeaders:   false,
  keyGenerator: (req) => {
    // Use API key if present, otherwise fall back to IP (IPv6-safe)
    if (req.headers['x-api-key']) return req.headers['x-api-key'];
    const ip = req.ip || '';
    return ip.startsWith('::ffff:') ? ip.substring(7) : ip;
  },
  handler: (req, res) => {
    logger.warn('⚠️ Rate limit exceeded', { apiKey: req.headers['x-api-key'] });
    res.status(429).json({
      status:     'error',
      message:    'Too many payment requests. Please slow down.',
      retryAfter: 60,
    });
  },
});

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      5000,
  standardHeaders: true,
  legacyHeaders:   false,
  handler: (req, res) => {
    logger.warn('⚠️ General rate limit exceeded', { ip: req.ip });
    res.status(429).json({
      status:     'error',
      message:    'Too many requests. Please slow down.',
      retryAfter: 60,
    });
  },
});

const webhookLimiter = rateLimit({
  windowMs: 1000,
  max:      50,
  standardHeaders: true,
  legacyHeaders:   false,
  skip:    (req) => process.env.NODE_ENV !== 'production' && req.path.includes('/simulate/'),
  handler: (req, res) => {
    res.status(429).json({ status: 'error', message: 'Webhook rate limit exceeded.' });
  },
});


const kycLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      20,
  keyGenerator: (req) => req.headers['x-session-token'] || req.ip,
  handler: (req, res) => {
    res.status(429).json({ status: 'error', message: 'Too many KYC requests.' });
  },
});




// ── Apply rate limiters BEFORE routes ─────────────────────────────────────────
app.use('/api/v1/payments/collect-payment', paymentLimiter);
app.use('/api/v1/payments/webhook',         webhookLimiter);
app.use('/api/v1/payments/refund',          generalLimiter);
app.use('/api/v1/payments',                 generalLimiter);
app.use('/api/v1/reconcile',                generalLimiter);
app.use('/api/v1/merchants',                generalLimiter);
app.use('/api/v1/payouts',                  generalLimiter);
app.use('/api/v1/sandbox',                  generalLimiter);

app.use('/api/v1/kyc', kycLimiter);
app.use('/api/v1/kyc', kycRoutes);


// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status:    'ok',
    timestamp: new Date().toISOString(),
    uptime:    process.uptime(),
    version:   'v1',
  });
});

// ── Test webhook receiver ─────────────────────────────────────────────────────
app.post('/test/webhook', (req, res) => {
  logger.info('🎯 Test webhook received!', {
    event:     req.body.event,
    status:    req.body.data?.status,
    amount:    req.body.data?.amount,
    signature: req.headers['x-finpay-signature'],
  });
  res.json({ received: true });
});

// ── Sandbox middleware (intercepts fpk_test_ keys on collect-payment) ─────────
app.use('/api/v1/payments/collect-payment', sandboxMiddleware);

// ── Routes v1 ─────────────────────────────────────────────────────────────────
app.use('/api/v1/payments',  paymentRoutes);
app.use('/api/v1/payments',  refundRoutes);
app.use('/api/v1/reconcile', reconciliationRoutes);
app.use('/api/v1/merchants', merchantRoutes);
app.use('/api/v1/payouts',   payoutRoutes);
app.use('/api/v1/sandbox',   sandboxRoutes);

// ── Backward-compatibility ────────────────────────────────────────────────────
app.use('/api/payments',  paymentRoutes);
app.use('/api/payments',  refundRoutes);
app.use('/api/reconcile', reconciliationRoutes);
app.use('/api/merchants', merchantRoutes);

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ status: 'error', message: 'Route not found', path: req.path });
});

app.use(errorMiddleware);

// ── Server startup ────────────────────────────────────────────────────────────
const startServer = async () => {
  try {
    await connectDatabase();
    logger.info('✅ Supabase database connected successfully');

    const server = app.listen(PORT, () => {
      logger.info(`✅ Server is running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
      logger.info(`API base: /api/v1`);
    });

    // Scheduled jobs
    setTimeout(async () => {
      try {
        logger.info('⏰ Running startup reconciliation...');
        await runReconciliation();
      } catch (err) {
        logger.error('Startup reconciliation failed:', err.message);
      }
    }, 30000);

    setInterval(async () => {
      try { await runReconciliation(); }
      catch (err) { logger.error('Scheduled reconciliation failed:', err.message); }
    }, 10 * 60 * 1000);

    setInterval(async () => {
      try { await retryFailedWebhooks(); }
      catch (err) { logger.error('Webhook retry failed:', err.message); }
    }, 5 * 60 * 1000);

    // Graceful shutdown
    const gracefulShutdown = (signal) => {
      logger.info(`${signal} received, shutting down gracefully...`);
      server.close(() => {
        logger.info('Server shut down gracefully');
        process.exit(0);
      });
      setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
      }, 30000);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT',  () => gracefulShutdown('SIGINT'));

  } catch (error) {
    logger.error('Failed to start server', error);
    process.exit(1);
  }
};

startServer();

process.on('uncaughtException', (error) => {
  logger.error('💥 Uncaught Exception — keeping server alive', {
    message: error.message,
    stack:   error.stack,
  });
});

process.on('unhandledRejection', (reason) => {
  logger.error('💥 Unhandled Promise Rejection — keeping server alive', {
    reason: reason?.message || reason,
  });
});

module.exports = app;