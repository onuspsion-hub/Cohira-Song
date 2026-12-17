/**
 * @file Retry utility with exponential backoff.
 * @description Standardized retry logic for transient failures.
 * Used by: callProvider, fetchModels, connectToTool, sendCommand.
 */

// ============================================

const { logger } = require('./logger');
const { isRetryable } = require('./errorCodes');

/**
 * Sleep for a given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Execute an async function with retry on transient failures.
 *
 * @param {Function} fn - Async function to execute
 * @param {Object}   options
 * @param {number}   options.maxRetries   - Max retry attempts (default: 2)
 * @param {number}   options.backoffMs    - Initial backoff delay (default: 1000)
 * @param {number}   options.timeoutMs    - Per-attempt timeout (default: 30000)
 * @param {Function} options.isRetryable  - Custom retry predicate (optional)
 * @param {string}   options.operation    - Name of operation for logging
 * @returns {Promise<*>} Resolves with fn() result, rejects on exhausted retries
 */
async function withRetry(fn, {
  maxRetries = 2,
  backoffMs = 1000,
  timeoutMs = 30000,
  isRetryable: customIsRetryable,
  operation = 'operation'
} = {}) {
  const shouldRetry = customIsRetryable || isRetryable;
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const attemptLabel = `${operation} (attempt ${attempt + 1}/${maxRetries + 1})`;

    try {
      logger.debug({ operation, attempt }, `[Retry] Starting ${attemptLabel}`);

      const result = await Promise.race([
        fn(),
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs)
        )
      ]);

      logger.debug({ operation }, `[Retry] ${attemptLabel} succeeded`);
      return result;

    } catch (err) {
      lastError = err;
      const retryable = shouldRetry(err);

      logger.warn(
        { err: err.message, retryable, attempt },
        `[Retry] ${attemptLabel} failed`
      );

      if (!retryable || attempt === maxRetries) {
        logger.error(
          { err: err.message, operation, attempts: attempt + 1 },
          `[Retry] ${retryable ? 'Max retries reached' : 'Non-retryable error'}`
        );
        break;
      }

      const delay = backoffMs * Math.pow(2, attempt);
      logger.info({ delay }, `[Retry] Waiting before retry...`);
      await sleep(delay);
    }
  }

  throw lastError;
}

module.exports = {
  withRetry,
  sleep,
};