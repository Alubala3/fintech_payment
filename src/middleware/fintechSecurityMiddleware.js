const crypto = require('crypto');
const logger = require('../utils/logger');

/**
 * Fintech Security Middleware
 * Protects webhook endpoints from fake callbacks
 */
const fintechSecurityMiddleware = (req, res, next) => {
    try {

        /**
         * -------------------------------------------------
         * 1. Signature Verification (Primary Protection)
         * -------------------------------------------------
         */

        const signatureHeader = req.headers['x-mtn-signature'];

        if (process.env.MTN_WEBHOOK_SECRET && signatureHeader) {

            const payload = JSON.stringify(req.body);

            const computedSignature = crypto
                .createHmac('sha256', process.env.MTN_WEBHOOK_SECRET)
                .update(payload)
                .digest('hex');

            if (computedSignature !== signatureHeader) {

                logger.warn('Webhook signature mismatch detected');

                return res.status(401).json({
                    status: 'error',
                    message: 'Unauthorized webhook request'
                });
            }
        }

        /**
         * -------------------------------------------------
         * 2. Payload Safety Check
         * -------------------------------------------------
         */

        if (!req.body || Object.keys(req.body).length === 0) {
            return res.status(400).json({
                status: 'error',
                message: 'Empty webhook payload'
            });
        }

        next();

    } catch (error) {

        logger.error('Fintech security middleware error', error.message);

        return res.status(500).json({
            status: 'error',
            message: 'Security middleware failure'
        });
    }
};

module.exports = fintechSecurityMiddleware;