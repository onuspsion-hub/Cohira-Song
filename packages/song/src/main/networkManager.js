/**
 * @file Network manager.
 * @description Handles network-related functionality:
 * orchestrator HTTP server (port 9000) and service registration.
 * TCP bridge and UDP discovery removed — replaced by JSON-RPC 2.0 over HTTP/WebSocket.
 */

// ============================================

const orchestrator = require('./orchestrator');
const ipcSync = require('./ipcSync');
const stateManager = require('./stateManager');
const globalStore = require('./globalStore');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');

// ============================================================================
// ORCHESTRATOR HTTP SERVER (Port 9000)
// ============================================================================

/**
 * Start the Orchestrator HTTP Server
 * @returns {Object} Server status
 */
function startOrchestratorServer() {
  return orchestrator.startOrchestratorServer(process.env.SONG_PACKAGED_SMOKE_TEST ? 0 : 9000);
}

/**
 * Stop the Orchestrator HTTP Server
 */
function stopOrchestratorServer() {
  orchestrator.stopOrchestratorServer();
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register all network-related IPC handlers
 * @param {Object} ipcMainParam - Electron's ipcMain module
 */
function registerNetworkHandlers(ipcMainParam) {
  // Get all registered services
  ipcMainParam.handle('ipc:get-services', () => {
    return Object.entries(globalStore.getAllServices()).map(([toolId, info]) => ({
      toolId,
      ...info
    }));
  });

  // Get the currently active tool
  ipcMainParam.handle('ipc:get-active-tool', () => {
    return globalStore.getActiveTool();
  });

  // Set active tool (from renderer) — uses ipcSync to emit event
  ipcMainParam.handle('ipc:set-active-tool', (event, toolId, port, manifest) => {
    // Cache the manifest if explicitly provided (not null/undefined)
    if (manifest !== null && manifest !== undefined) {
      stateManager.cacheManifest(toolId, manifest);
    }

    // Get cached manifest
    const cachedManifest = stateManager.getManifest(toolId);

    // FIX: Respect explicit null — only use cache if manifest is not provided
    const effectiveManifest = manifest !== null && manifest !== undefined ? manifest : cachedManifest;

    const svc = globalStore.getService(toolId) || {};
    const activeTool = {
      toolId,
      port,
      manifest: effectiveManifest,
      uiUrl:    svc.uiUrl    ?? null,
      mirrorUrl: svc.mirrorUrl ?? null
    };
    ipcSync.setActiveTool(activeTool);
    return { success: true, activeTool: globalStore.getActiveTool() };
  });

  // Register a service — uses ipcSync to emit event
  ipcMainParam.handle('ipc:register-service', (event, toolId, manifest) => {
    // Cache the manifest if provided
    if (manifest) {
      stateManager.cacheManifest(toolId, manifest);
    }

    ipcSync.registerService(toolId, manifest);
    return { success: true };
  });
}

// ============================================================================
// INITIALIZATION
// ============================================================================

/**
 * Initialize all core modules in the correct order.
 *
 * This function orchestrates the startup sequence:
 * 1. Orchestrator — REST API for tool lifecycle (port 9000)
 * 2. IPC Sync — Event emission handlers
 *
 * @param {Object} ipcMain - Electron's ipcMain module
 * @returns {Promise<Object>} Initialization status report
 */
async function init(ipcMain) {
  logger.info('[Init] Starting initialization sequence...');

  const status = {
    orchestrator: false,
    ipcSync: false,
    ipcCommands: false,
    errors: []
  };

  try {
    // 1. Initialize Orchestrator (REST API on port 9000)
    logger.info('[Init] Initializing Orchestrator...');
    try {
      startOrchestratorServer();
      status.orchestrator = true;
      logger.info('[Init] Orchestrator initialized on port 9000');
    } catch (err) {
      const error = new Error(`Orchestrator initialization failed: ${err.message}`);
      status.errors.push(error.message);
      console.error('[Init] Orchestrator failed:', err);
    }

    // 2. Initialize IPC Command Handlers
    logger.info('[Init] Initializing IPC Command Handlers...');
    try {
      const ipcCommands = require('./ipcCommands');
      if (typeof ipcCommands.registerIpcHandlers !== 'function') {
        throw new Error('IPC Commands module missing registerIpcHandlers function');
      }
      status.ipcCommands = true;
      logger.info('[Init] IPC Command Handlers module verified');
    } catch (err) {
      const error = new Error(`IPC Command Handlers initialization failed: ${err.message}`);
      status.errors.push(error.message);
      console.error('[Init] IPC Command Handlers failed:', err);
    }

    // 3. Initialize IPC Sync
    logger.info('[Init] Initializing IPC Sync...');
    try {
      if (typeof ipcSync.setActiveTool !== 'function') {
        throw new Error('IPC Sync module missing setActiveTool function');
      }
      if (typeof ipcSync.registerService !== 'function') {
        throw new Error('IPC Sync module missing registerService function');
      }
      if (typeof ipcSync.emitActiveToolChanged !== 'function') {
        throw new Error('IPC Sync module missing emitActiveToolChanged function');
      }
      status.ipcSync = true;
      logger.info('[Init] IPC Sync module verified');
    } catch (err) {
      const error = new Error(`IPC Sync initialization failed: ${err.message}`);
      status.errors.push(error.message);
      console.error('[Init] IPC Sync failed:', err);
    }

    logger.info('[Init] Initialization complete');
    return status;

  } catch (error) {
    console.error('[Init] Initialization failed:', error);
    status.errors.push(error.message);
    return status;
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Orchestrator
  startOrchestratorServer,
  stopOrchestratorServer,

  // IPC
  registerNetworkHandlers,

  // Initialization
  init
};
