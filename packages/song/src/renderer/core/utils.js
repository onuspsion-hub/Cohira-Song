/**
 * @file Renderer core utilities module.
 * @description Error formatting, HTML escaping, and debug logging helpers.
 */

// ====== RENDERER CORE: UTILITIES ======
// Error formatting, HTML escaping, and debug logging.

// ====== ERROR DISPLAY HELPERS ======

/**
 * Error code → user-friendly message mapping.
 * Single source of truth for what every standardized error code
 * means to the end-user in the chat UI.
 */
const rendererErrorMap = {
  // Workspace
  WORKSPACE_NOT_FOUND:          'Workspace not found.',
  WORKSPACE_CREATE_FAILED:      'Could not create workspace.',
  WORKSPACE_SAVE_FAILED:        'Could not save workspace settings.',
  WORKSPACE_LOAD_FAILED:        'Could not load workspace settings.',
  WORKSPACE_VALIDATION_ERROR:   'Workspace settings are invalid.',

  // Provider / model
  PROVIDER_NOT_FOUND:           'AI provider not found.',
  PROVIDER_UNREACHABLE:         'Cannot reach the AI provider. Is the server running?',
  MODEL_NOT_FOUND:              'The selected model is not available from this provider.',
  MODEL_FETCH_FAILED:           'Could not retrieve the model list.',

  // Chat / streaming
  STREAM_ERROR:                 'A streaming error occurred.',
  EMPTY_RESPONSE:               'The model returned an empty response.',
  TOOL_CALL_RECOVERY_FAILED:    'Tool call recovery failed — the response was malformed.',
  JSON_PARSE_ERROR:             'Received an invalid response from the model.',
  UNRECOGNIZED_RESPONSE_FORMAT: 'Received an unexpected response format.',

  // RAG / document
  SEARCH_ERROR:                 'Document search failed.',
  EMBEDDING_ERROR:              'Could not process document text.',
  DOCUMENT_PROCESSING_ERROR:    'Could not process the uploaded document.',
  NO_TEXT_CONTENT:              'That file contains no readable text.',

  // Tool lifecycle
  TOOL_NOT_FOUND:               'Tool not found.',
  TOOL_NOT_RUNNING:             'No tool is currently running.',
  TOOL_LAUNCH_FAILED:           'Could not start the tool.',
  TOOL_STOP_FAILED:             'Could not stop the tool.',
  TOOL_EXECUTION_ERROR:         'The tool returned an error.',
  TOOL_ALREADY_RUNNING:         'That tool is already running.',

  // Network / connection
  NETWORK_ERROR:                'Network error — check your connection.',
  CONNECTION_TIMEOUT:           'Connection timed out.',
  CONNECTION_REFUSED:           'Connection refused. Is the server running?',
  TCP_BRIDGE_ERROR:             'Could not communicate with the tool.',
  TCP_BRIDGE_TIMEOUT:           'Tool communication timed out.',

  // Storage / persistence
  STORAGE_ERROR:                'Storage error — data may not have been saved.',
  STATE_LOAD_FAILED:            'Could not load saved settings.',
  STATE_SAVE_FAILED:            'Could not save settings.',
  THEME_LOAD_FAILED:            'Could not load theme settings.',
  THEME_SAVE_FAILED:            'Could not save theme settings.',

  // Validation
  VALIDATION_ERROR:             'Invalid input.',
  INVALID_CHAT_MODE:            'Chat mode is not valid.',
  INVALID_PROVIDER:             'Provider configuration is invalid.',

  // Internal
  INTERNAL_ERROR:               'An internal error occurred.',
  UNKNOWN_ERROR:                'An unexpected error occurred.',
};

/**
 * Format any error value into a user-friendly message.
 *
 * Accepts:
 *  - Structured result: { success: false, error: { code, message } }
 *  - Error object:     err (uses .code if mapped, otherwise .message)
 *  - Plain string:     rendered as-is
 *
 * @param {*} err - The error value to format.
 * @returns {string} Human-readable message.
 */
function formatUserError(err) {
  const cleanMessage = (message) => {
    if (!message || typeof message !== 'string') return '';
    return message
      .replace(/\(\s*\$\{err\.message\}\s*\)/g, '')
      .replace(/\$\{err\.message\}/g, '')
      .trim();
  };

  // Structured { success: false, error: { code, message } }
  if (err && typeof err === 'object' && err.error && typeof err.error.code === 'string') {
    const code = err.error.code;
    const message = cleanMessage(err.error.providerMessage || err.error.message);
    // Prefer mapped friendly text; fall back to the structured message
    if (rendererErrorMap[code]) {
      return `${rendererErrorMap[code]} ${message ? `(${message})` : ''}`.trim();
    }
    return message || code;
  }

  // Structured direct error payload { code, message }
  if (err && typeof err === 'object' && typeof err.code === 'string') {
    const code = err.code;
    const message = cleanMessage(err.providerMessage || err.message);
    if (rendererErrorMap[code]) {
      return `${rendererErrorMap[code]} ${message ? `(${message})` : ''}`.trim();
    }
    return message || code;
  }

  // Plain Error object — use mapped code if present
  if (err instanceof Error || (err && typeof err === 'object' && typeof err.message === 'string')) {
    const code = err.code;
    const message = cleanMessage(err.message);
    if (code && rendererErrorMap[code]) {
      return `${rendererErrorMap[code]} ${message ? `(${message})` : ''}`.trim();
    }
    return message || 'An unexpected error occurred.';
  }

  // Plain string
  if (typeof err === 'string') {
    // If it looks like "CODE: message" try to look the code up
    const m = err.match(/^([A-Z_]+):\s*(.*)/);
    if (m && rendererErrorMap[m[1]]) {
      return rendererErrorMap[m[1]];
    }
    return cleanMessage(err) || err;
  }

  return 'An unexpected error occurred.';
}

// Make workspaceSettings globally accessible for appendMessage
window.workspaceSettings = workspaceSettings;

/**
 * On-screen debug logger (no DevTools needed).
 * Appends a labeled log entry to the debug panel element.
 * @param {string} label - Log label/category.
 * @param {*} data - Data to log; objects are JSON-stringified.
 * @returns {void}
 */
function debugLog(label, data) {
  const panel = document.getElementById('debugPanel');
  if (!panel) return;
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  panel.textContent += `[${label}] ${text}\n`;
  panel.scrollTop = panel.scrollHeight;
}

// Also tee console.log to debug panel
//const _origConsoleLog = console.log.bind(console);
//console.log = function(...args) {
  //_origConsoleLog.apply(console, args);
  //if (typeof args[0] === 'string' && args[0].startsWith('[')) {
 //   debugLog('CONSOLE', args.join(' '));
 // }
//};


/**
 * Escape HTML special characters in a string by rendering it as text in a DIV.
 * @param {string} text - Raw text that may contain HTML characters.
 * @returns {string} Escaped HTML-safe string.
 */
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
