/**
 * @file Standardized error codes & factory.
 * @description Single source of truth for all error handling.
 * Every module imports from here — no ad-hoc error strings.
 */

// ============================================

const codes = {
  // Workspace errors
  WORKSPACE_NOT_FOUND:          'WORKSPACE_NOT_FOUND',
  WORKSPACE_CREATE_FAILED:      'WORKSPACE_CREATE_FAILED',
  WORKSPACE_SAVE_FAILED:        'WORKSPACE_SAVE_FAILED',
  WORKSPACE_LOAD_FAILED:        'WORKSPACE_LOAD_FAILED',
  WORKSPACE_VALIDATION_ERROR:   'WORKSPACE_VALIDATION_ERROR',

  // Provider errors
  PROVIDER_NOT_FOUND:           'PROVIDER_NOT_FOUND',
  PROVIDER_UNREACHABLE:         'PROVIDER_UNREACHABLE',
  MODEL_NOT_FOUND:              'MODEL_NOT_FOUND',
  MODEL_FETCH_FAILED:           'MODEL_FETCH_FAILED',

  // Chat / streaming errors
  STREAM_ERROR:                 'STREAM_ERROR',
  EMPTY_RESPONSE:               'EMPTY_RESPONSE',
  TOOL_CALL_RECOVERY_FAILED:    'TOOL_CALL_RECOVERY_FAILED',
  JSON_PARSE_ERROR:             'JSON_PARSE_ERROR',
  UNRECOGNIZED_RESPONSE_FORMAT: 'UNRECOGNIZED_RESPONSE_FORMAT',

  // RAG / Vector errors
  SEARCH_ERROR:                 'SEARCH_ERROR',
  EMBEDDING_ERROR:              'EMBEDDING_ERROR',
  DOCUMENT_PROCESSING_ERROR:    'DOCUMENT_PROCESSING_ERROR',
  NO_TEXT_CONTENT:              'NO_TEXT_CONTENT',

  // Tool lifecycle errors
  TOOL_NOT_FOUND:               'TOOL_NOT_FOUND',
  TOOL_NOT_RUNNING:             'TOOL_NOT_RUNNING',
  TOOL_LAUNCH_FAILED:           'TOOL_LAUNCH_FAILED',
  TOOL_STOP_FAILED:             'TOOL_STOP_FAILED',
  TOOL_EXECUTION_ERROR:         'TOOL_EXECUTION_ERROR',
  TOOL_ALREADY_RUNNING:         'TOOL_ALREADY_RUNNING',

  // Network / connection errors
  NETWORK_ERROR:                'NETWORK_ERROR',
  CONNECTION_TIMEOUT:           'CONNECTION_TIMEOUT',
  CONNECTION_REFUSED:           'CONNECTION_REFUSED',
  TCP_BRIDGE_ERROR:             'TCP_BRIDGE_ERROR',
  TCP_BRIDGE_TIMEOUT:           'TCP_BRIDGE_TIMEOUT',

  // Storage / persistence errors
  STORAGE_ERROR:                'STORAGE_ERROR',
  STATE_LOAD_FAILED:            'STATE_LOAD_FAILED',
  STATE_SAVE_FAILED:            'STATE_SAVE_FAILED',
  THEME_LOAD_FAILED:            'THEME_LOAD_FAILED',
  THEME_SAVE_FAILED:            'THEME_SAVE_FAILED',

  // Validation errors
  VALIDATION_ERROR:             'VALIDATION_ERROR',
  INVALID_CHAT_MODE:            'INVALID_CHAT_MODE',
  INVALID_PROVIDER:             'INVALID_PROVIDER',

  // Internal errors
  INTERNAL_ERROR:               'INTERNAL_ERROR',
  UNKNOWN_ERROR:                'UNKNOWN_ERROR',
  MODULE_NOT_FOUND:             'MODULE_NOT_FOUND',
  INVALID_ARGUMENT:             'INVALID_ARGUMENT',
};

/**
 * Build a standardized error result object.
 * Every function in the app returns this shape on failure.
 *
 * @param {string} code    - Error code from codes map
 * @param {string} message - Human-readable message
 * @param {Object} details - Optional context (original error, stack, etc.)
 * @returns {{ success: false, error: { code, message, details, timestamp } }}
 */
function result(code, message, details = {}) {
  return {
    success: false,
    error: {
      code,
      message,
      details,
      timestamp: Date.now(),
    },
  };
}

/**
 * Wrap a thrown Error with a standardized code and extra context.
 * Preserves the original error's stack trace.
 *
 * @param {Error|string} err     - The caught error
 * @param {string}       code    - Error code
 * @param {Object}       context - Additional context to embed in the message
 * @returns {Error}
 */
function wrap(err, code, context = {}) {
  const original = err?.message || String(err);
  const ctxStr = Object.keys(context).length
    ? ` | ${JSON.stringify(context)}`
    : '';
  const wrapped = new Error(`${code}: ${original}${ctxStr}`);
  wrapped.originalError = err;
  wrapped.code = code;
  wrapped.context = context;
  // Preserve stack
  if (err instanceof Error && err.stack) {
    wrapped.stack = err.stack;
  }
  return wrapped;
}

/**
 * Check if a value is a standardized error result.
 * Use this instead of checking `!result.success` everywhere.
 *
 * @param {*} value
 * @returns {boolean}
 */
function isErrorResult(value) {
  return (
    value != null &&
    value.success === false &&
    value.error != null &&
    typeof value.error.code === 'string'
  );
}

/**
 * Determine if an error is retryable (transient).
 * Used by retry logic.
 *
 * @param {Error} err
 * @returns {boolean}
 */
function isRetryable(err) {
  const msg = (err?.message || '').toLowerCase();
  return (
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('timeout') ||
    msg.includes('econnrefused') ||
    msg.includes('json-parse') ||
    msg.includes('network_error') ||
    msg.includes('connection timeout')
  );
}

module.exports = {
  codes,
  result,
  wrap,
  isErrorResult,
  isRetryable,
};