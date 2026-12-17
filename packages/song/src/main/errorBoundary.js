/**
 * @file Error boundary — global crash protection.
 * @description Catches unhandled exceptions and rejections so the app
 * degrades gracefully instead of crashing silently.
 * Register early in main.js before any other module import.
 */

// ============================================
//

const { logger } = require('./logger');

// --- Uncaught Exceptions ---
let uncaughtCount = 0;
const MAX_UNCAUGHT = 5;

process.on('uncaughtException', (err, origin) => {
  uncaughtCount++;
  logger.error(
    { err, origin, uncaughtCount },
    `[ErrorBoundary] Uncaught exception #${uncaughtCount} from ${origin}`
  );

  // After too many rapid uncaught exceptions, refuse to continue
  if (uncaughtCount >= MAX_UNCAUGHT) {
    logger.error(
      '[ErrorBoundary] Too many uncaught exceptions — exiting to prevent corruption'
    );
    process.exit(1);
  }
});

// --- Unhandled Promise Rejections ---
process.on('unhandledRejection', (reason, promise) => {
  logger.error(
    { reason: reason?.message || String(reason), stack: reason?.stack },
    '[ErrorBoundary] Unhandled rejection'
  );
});

// --- Warning on multiple listeners (EventEmitter leaks) ---
const origEmit = require('events').EventEmitter.prototype.emit;
require('events').EventEmitter.prototype.emit = function (...args) {
  const result = origEmit.apply(this, args);
  if (args[0] === 'error' && !result) {
    logger.warn(
      { event: args[0] },
      '[ErrorBoundary] Unhandled "error" event emitted'
    );
  }
  return result;
};

// --- Periodic health check ---
let lastHealthCheck = Date.now();
setInterval(() => {
  const elapsed = Date.now() - lastHealthCheck;
  if (elapsed > 60000) {
    logger.warn(
      { elapsed },
      '[ErrorBoundary] Main loop may be blocked (>60s since last activity)'
    );
  }
  lastHealthCheck = Date.now();
}, 30000);

module.exports = {
  /** Reset the uncaught exception counter (call after recovery) */
  reset() {
    uncaughtCount = 0;
  },
};