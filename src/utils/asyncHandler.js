/**
 * Async Handler Utility
 * 
 * Wraps async route handlers to catch errors and pass them to Express error middleware.
 * Without this wrapper, errors in async functions wouldn't be caught by Express.
 * 
 * @param {Function} fn - Async route handler function
 * @returns {Function} Wrapped function
 * 
 * @example
 * router.post('/endpoint', asyncHandler(async (req, res) => {
 *   // Your async code here
 *   // Errors will automatically be caught and handled
 * }));
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = { asyncHandler };