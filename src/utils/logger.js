/**
 * Logger Utility
 * 
 * Provides structured logging for the entire application.
 * Logs include timestamp, level, message, and metadata.
 * 
 * Usage:
 * logger.info('Message', { key: 'value' });
 * logger.error('Error message', error);
 * logger.debug('Debug info', data);
 * logger.warn('Warning message', data);
 */

const fs = require('fs');
const path = require('path');

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, '../../logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir);
}

/**
 * Format log entry with timestamp and level
 * 
 * @param {string} level - Log level (INFO, ERROR, DEBUG, WARN)
 * @param {string} message - Log message
 * @param {Object} meta - Additional metadata
 * @returns {string} Formatted log entry
 */
const formatLog = (level, message, meta = {}) => {
  const timestamp = new Date().toISOString();
  const entry = {
    timestamp,
    level,
    message,
    ...meta,
  };
  return JSON.stringify(entry);
};

/**
 * Write log to file
 * 
 * @param {string} level - Log level
 * @param {string} message - Message
 * @param {Object} meta - Metadata
 */
const writeToFile = (level, message, meta) => {
  const logFile = path.join(logsDir, `${level.toLowerCase()}.log`);
  const logEntry = formatLog(level, message, meta) + '\n';

  try {
    fs.appendFileSync(logFile, logEntry, 'utf8');
  } catch (error) {
    console.error('Failed to write to log file:', error);
  }
};

/**
 * Console output with colors
 * 
 * @param {string} level - Log level
 * @param {string} message - Message
 * @param {Object} meta - Metadata
 */
const consoleOutput = (level, message, meta = {}) => {
  const timestamp = new Date().toISOString();
  const colors = {
    INFO: '\x1b[36m', // Cyan
    ERROR: '\x1b[31m', // Red
    WARN: '\x1b[33m', // Yellow
    DEBUG: '\x1b[35m', // Magenta
    RESET: '\x1b[0m',
  };

  const color = colors[level] || '';
  const reset = colors.RESET;

  console.log(
    `${color}[${timestamp}] ${level}${reset}: ${message}`,
    Object.keys(meta).length > 0 ? meta : ''
  );
};

/**
 * Logger object with methods for different log levels
 */
const logger = {
  /**
   * Log info level message
   */
  info: (message, meta = {}) => {
    consoleOutput('INFO', message, meta);
    if (process.env.NODE_ENV === 'production') {
      writeToFile('INFO', message, meta);
    }
  },

  /**
   * Log error level message
   */
  error: (message, error = {}, meta = {}) => {
    const errorInfo = error instanceof Error ? {
      message: error.message,
      stack: error.stack,
      code: error.code,
    } : error;

    const fullMeta = { ...errorInfo, ...meta };
    consoleOutput('ERROR', message, fullMeta);
    writeToFile('ERROR', message, fullMeta);
  },

  /**
   * Log warning level message
   */
  warn: (message, meta = {}) => {
    consoleOutput('WARN', message, meta);
    if (process.env.NODE_ENV === 'production') {
      writeToFile('WARN', message, meta);
    }
  },

  /**
   * Log debug level message (development only)
   */
  debug: (message, meta = {}) => {
    if (process.env.NODE_ENV !== 'production') {
      consoleOutput('DEBUG', message, meta);
    }
  },
};

module.exports = { logger };