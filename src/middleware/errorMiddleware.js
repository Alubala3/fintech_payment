/**
 * Error Handling Middleware
 * 
 * Centralized error handling for the entire application.
 * This middleware catches all errors and returns consistent error responses.
 * 
 * Must be the last middleware in the application.
 */

const { logger } = require('../utils/logger');

/**
 * Error Response Structure
 * 
 * All errors are returned in this standardized format:
 * {
 *   status: "error",
 *   message: "Human readable error message",
 *   code: "ERROR_CODE",
 *   statusCode: 400|500|...
 *   details: {} (optional, for development)
 * }
 */

/**
 * Main Error Middleware
 * 
 * @param {Error} error - Error object
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */
const errorMiddleware = (error, req, res, next) => {
  // Get error details
  const statusCode = error.statusCode || 500;
  const message = error.message || 'Internal Server Error';
  const code = error.code || 'INTERNAL_ERROR';

  // Log error with context
  logger.error('Error occurred', {
    statusCode,
    message,
    code,
    path: req.path,
    method: req.method,
    stack: error.stack,
  });

  // Build error response
  const errorResponse = {
    status: 'error',
    message,
    code,
  };

  // Include details in development environment
  if (process.env.NODE_ENV === 'development') {
    errorResponse.details = {
      path: req.path,
      method: req.method,
      stack: error.stack,
    };
  }

  // Send response
  res.status(statusCode).json(errorResponse);
};

/**
 * Custom Error Class
 * 
 * Use this to throw API errors with custom status codes
 * 
 * @example
 * throw new ApiError('User not found', 404, 'USER_NOT_FOUND');
 */
class ApiError extends Error {
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.name = 'ApiError';
  }
}

module.exports = {
  errorMiddleware,
  ApiError,
};