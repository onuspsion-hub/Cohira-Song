/**
 * @file Validation module.
 * @description Validates active tool state and JSON-RPC endpoint connections.
 * Ensures consistency between global state and configured services.
 */

// ============================================

const ipcSync = require('./ipcSync');
const { logger } = require('./logger');
const { codes, result } = require('./errorCodes');
const globalStore = require('./globalStore');

// ============================================================================
// ACTIVE TOOL VALIDATION
// ============================================================================

/**
 * Validate that global.activeTool is consistent with the services registry.
 *
 * Checks:
 * - If activeTool exists, its toolId must be in global.services
 * - If activeTool has a port, it should match the service's port
 *
 * @returns {Object} Validation result { valid, issues: [], actionTaken }
 */
function validateActiveTool() {
  const result = {
    valid: true,
    issues: [],
    actionTaken: null
  };

  // If no active tool, validation passes (nothing to validate)
  const activeTool = globalStore.getActiveTool();
  if (!activeTool) {
    logger.info('[Validate] No active tool — validation passed');
    return result;
  }

  const { toolId, port } = activeTool;

  // Check 1: Is the tool registered in services?
  if (!globalStore.hasService(toolId)) {
    result.valid = false;
    result.issues.push(`Active tool '${toolId}' not found in services registry`);
    result.errorCode = codes.TOOL_NOT_FOUND;
    logger.warn({ toolId }, '[Validate] Active tool not in services registry');

    // Action: Clear invalid active tool
    logger.warn({ toolId }, '[Validate] Clearing invalid active tool');
    ipcSync.setActiveTool(null);
    result.actionTaken = `Cleared active tool '${toolId}'`;
    return result;
  }

  // Check 2: Does the port match?
  const servicePort = globalStore.getService(toolId).port;
  if (port && servicePort && port !== servicePort) {
    result.valid = false;
    result.issues.push(`Active tool port (${port}) mismatch with service port (${servicePort})`);
    result.errorCode = codes.VALIDATION_ERROR;
    logger.warn({ toolId, activePort: port, servicePort }, '[Validate] Port mismatch for tool');

    // Action: Update active tool with correct port
    logger.info({ toolId, newPort: servicePort }, '[Validate] Updating active tool port');
    ipcSync.setActiveTool({ ...activeTool, port: servicePort });
    result.actionTaken = `Updated active tool port from ${port} to ${servicePort}`;
  }

  if (result.valid) {
    logger.info({ toolId }, '[Validate] Active tool validated successfully');
  }

  return result;
}

// ============================================================================
// JSON-RPC ENDPOINT VALIDATION
// ============================================================================

/**
 * Validate that a JSON-RPC endpoint is reachable.
 *
 * Uses the jsonRpcManager module's connection state to verify:
 * - A connection exists for the given endpoint
 * - The endpoint is not in an error state
 *
 * @param {string} endpointId - The endpoint identifier (e.g., toolId or URL)
 * @returns {Object} Validation result { valid, connected, message }
 */
function validateJsonRpcEndpoint(endpointId) {
  const result = {
    valid: false,
    connected: false,
    message: ''
  };

  // Check if jsonRpcManager module reports a connection
  const jsonRpcManager = require('./jsonRpcManager');
  const isConnected = jsonRpcManager.isConnected(endpointId);

  result.connected = isConnected;

  if (!isConnected) {
    result.message = `No active JSON-RPC connection for endpoint '${endpointId}'`;
    logger.info({ endpointId }, `[Validate JSON-RPC] Not connected`);
    return result;
  }

  // Connection is valid
  result.valid = true;
  result.message = `JSON-RPC endpoint '${endpointId}' validated`;
  logger.info({ endpointId }, `[Validate JSON-RPC] Connection valid`);
  return result;
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register all validation-related IPC handlers
 * @param {Object} ipcMain - Electron's ipcMain module
 */
function registerValidationHandlers(ipcMain) {
  // Validate active tool consistency
  ipcMain.handle('validate:active-tool', () => {
    return validateActiveTool();
  });

  // Validate JSON-RPC endpoint connection
  ipcMain.handle('validate:jsonrpc', (event, endpointId) => {
    return validateJsonRpcEndpoint(endpointId);
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  validateActiveTool,
  validateJsonRpcEndpoint,
  registerValidationHandlers
};
