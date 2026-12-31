/**
 * @file Tool manager.
 * @description Manages tool lifecycle: list, register, launch, stop, and status updates.
 * Handles IPC communication for tool-related operations.
 */

// ============================================

const { BrowserWindow, ipcMain } = require('electron');
const { spawnManagedProcess, stopManagedProcess } = require('./processLifecycle');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const ipcSync = require('./ipcSync');
const stateManager = require('./stateManager');
const globalStore = require('./globalStore');
const { logger, childLogger, toolStream } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');
const pluginManager = require('./pluginManager');
const { assertSenderRole } = require('./ipcAuth');
const jsonRpcManager = require('./jsonRpcManager');
const pendingStops = new Map();

// ============================================================================
// TOOL LIST & QUERY
// ============================================================================

function isPathInside(parentDir, candidateDir) {
  const relative = path.relative(parentDir, candidateDir);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function deleteUserPluginDirectory(toolId, pluginDir) {
  if (!pluginDir) {
    logger.info({ toolId }, '[ToolManager] No plugin directory found for tool');
    return;
  }

  try {
    if (!fs.existsSync(pluginDir)) {
      logger.info({ toolId, dir: path.resolve(pluginDir) }, '[ToolManager] Plugin directory does not exist');
      return;
    }

    const realPluginDir = fs.realpathSync(pluginDir);
    const realUserPluginsDir = fs.realpathSync(pluginManager.getUserPluginsDir());
    logger.info({ toolId, pluginDir: realPluginDir, userPluginsDir: realUserPluginsDir }, '[ToolManager] Checking plugin directory for deletion');

    if (!isPathInside(realUserPluginsDir, realPluginDir)) {
      logger.warn({ toolId, pluginDir: realPluginDir, userPluginsDir: realUserPluginsDir }, '[ToolManager] Refused to delete plugin directory outside user plugins directory');
      return;
    }

    fs.rmSync(realPluginDir, { recursive: true, force: true });
    logger.info({ toolId, dir: realPluginDir }, '[ToolManager] Deleted plugin directory');
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[ToolManager] Failed to delete plugin directory');
  }
}

/**
 * Get a list of all registered tools with their status
 * @returns {Array} List of tool objects
 */
function listTools() {
  return Object.entries(globalStore.getAllServices()).map(([toolId, info]) => ({
    toolId,
    port: info.port ?? null,
    status: info.status ?? 'unknown',
    manifest: info.manifest ?? null,
    launchCommand: info.launchCommand ?? null,
    workingDir: info.workingDir ?? null,
    uiUrl: info.uiUrl ?? null,
    mirrorUrl: info.mirrorUrl ?? info.manifest?.mirrorUrl ?? null,
    chatOnlyOnActivate: info.chatOnlyOnActivate ?? false,
    dockedByDefault: info.dockedByDefault ?? true,
    isRunning: !!globalStore.getProcess(toolId)
  }));
}

// ============================================================================
// TOOL REGISTRATION & UPDATES
// ============================================================================

/**
 * Initialize tool managers IPC handlers
 */
function initToolIpc() {
  /**
   * Manually register a tool
   */
  ipcMain.handle('tool:register-manual', (event, toolId, port, manifest, status, extra) => {
    assertSenderRole(event, 'configuration', 'Tool registration');
    ipcSync.registerService(toolId, manifest, port);
    if (status && status !== 'idle') {
      ipcSync.setToolStatus(toolId, status);
    }
    // Persist extra launch/UI fields if supplied
    if (extra && globalStore.hasService(toolId)) {
      const svc = globalStore.getService(toolId);
      svc.launchCommand = extra.launchCommand ?? null;
      svc.workingDir = extra.workingDir ?? null;
      svc.uiUrl = extra.uiUrl ?? null;
      globalStore.setService(toolId, svc);
    }
    stateManager.saveServices();
    ipcSync.emitServicesUpdated();
    return { success: true };
  });

  /**
   * Get a tool by ID
   */
  ipcMain.handle('tool:get', (event, toolId) => {
    return globalStore.getService(toolId);
  });

  /**
   * List all tools
   */
  ipcMain.handle('tool:list', () => {
    return listTools();
  });

  /**
   * Remove a tool
   */
  ipcMain.handle('tool:remove', async (event, toolId) => {
    assertSenderRole(event, 'configuration', 'Tool removal');
    const svc = globalStore.getService(toolId);
    
    // Stop any running process first
    const proc = globalStore.getProcess(toolId);
    if (proc) {
      try {
        proc.kill('SIGTERM');
      } catch (e) {
        // Ignore errors
      }
      globalStore.removeProcess(toolId);
    }
    
    // Release port
    globalStore.releasePort(toolId);
    
    // Remove any MCP servers this tool declared in its manifest.
    try {
      await require('./toolInstaller').unregisterToolMcpServers(toolId);
    } catch (err) {
      logger.warn({ toolId, err: err.message }, '[ToolManager] Failed to unregister tool MCP servers');
    }

    // Remove the tool's JSON-RPC endpoint so stale port URLs cannot survive reinstall.
    const endpointId = svc?.endpointId || svc?.manifest?.endpointId || toolId;
    try {
      if (jsonRpcManager.getEndpoint(endpointId)) {
        await jsonRpcManager.removeEndpoint(endpointId);
      }
    } catch (err) {
      logger.warn({ toolId, endpointId, err: err.message }, '[ToolManager] Failed to remove tool JSON-RPC endpoint');
    }
    
    // Get plugin directory before removing from store
    // Try plugin manager first, then fall back to service workingDir
    let pluginDir = null;
    const plugin = pluginManager.getPlugin(toolId);
    if (plugin && plugin.pluginDir) {
      pluginDir = plugin.pluginDir;
    } else if (svc && svc.workingDir) {
      pluginDir = svc.workingDir;
    }
    
    // Remove from global store
    globalStore.removeService(toolId);
    stateManager.saveServices();
    
    deleteUserPluginDirectory(toolId, pluginDir);
    
    ipcSync.emitServicesUpdated();
    return { success: true };
  });

  /**
   * Set tool status
   */
  ipcMain.handle('tool:set-status', (event, toolId, status) => {
    assertSenderRole(event, 'configuration', 'Tool status update');
    globalStore.setServiceStatus(toolId, status);
    stateManager.saveServices();
    return { success: true };
  });

  /**
   * Update tool manifest
   */
  ipcMain.handle('tool:update-manifest', (event, toolId, manifest) => {
    assertSenderRole(event, 'configuration', 'Tool manifest update');
    const svc = globalStore.getService(toolId) ?? {};
    svc.manifest = manifest;
    globalStore.setService(toolId, svc);
    stateManager.saveServices();
    ipcSync.emitServicesUpdated();
    return { success: true };
  });

  /**
   * Update tool port
   */
  ipcMain.handle('tool:update-port', (event, toolId, port) => {
    assertSenderRole(event, 'configuration', 'Tool port update');
    const svc = globalStore.getService(toolId) ?? {};
    svc.port = port;
    globalStore.setService(toolId, svc);
    stateManager.saveServices();
    ipcSync.emitServicesUpdated();
    return { success: true };
  });

  /**
   * Update extra tool fields
   */
  ipcMain.handle('tool:update-extra', (event, toolId, extra) => {
    assertSenderRole(event, 'configuration', 'Tool metadata update');
    const svc = globalStore.getService(toolId) ?? {};
    if (extra.launchCommand !== undefined) svc.launchCommand = extra.launchCommand ?? null;
    if (extra.workingDir !== undefined) svc.workingDir = extra.workingDir ?? null;
    if (extra.uiUrl !== undefined) svc.uiUrl = extra.uiUrl ?? null;
    if (extra.mirrorUrl !== undefined) svc.mirrorUrl = extra.mirrorUrl ?? null;
    if (extra.chatOnlyOnActivate !== undefined) svc.chatOnlyOnActivate = !!extra.chatOnlyOnActivate;
    if (extra.dockedByDefault !== undefined) svc.dockedByDefault = !!extra.dockedByDefault;
    globalStore.setService(toolId, svc);
    stateManager.saveServices();
    ipcSync.emitServicesUpdated();
    return { success: true };
  });

  /**
   * Clear all tools
   */
  ipcMain.handle('tool:clear-all', (event) => {
    assertSenderRole(event, 'configuration', 'Tool clear all');
    return clearAllTools();
  });

  /**
   * Launch a tool process
   */
  ipcMain.handle('tool:launch', (event, toolId) => handleLaunch(toolId));

  /**
   * Stop a tool process
   */
  ipcMain.handle('tool:stop', (event, toolId) => handleStop(toolId));
}

// ============================================================================
// TOOL LAUNCH & STOP
// ============================================================================

/**
 * Check whether a TCP port is accepting connections (i.e. a server is listening).
 * @param {number} port
 * @returns {Promise<boolean>}
 */
function _isPortListening(port) {
  return new Promise((resolve) => {
    if (!port) return resolve(false);
    const socket = net.createConnection({ port, host: '127.0.0.1' });
    const done = (val) => { try { socket.destroy(); } catch (_) {} resolve(val); };
    socket.setTimeout(1000);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/**
 * Handle launching a tool.
 *
 * If the tool is already running (tracked process alive, or its port is
 * listening), we connect to it and mark it running instead of spawning a
 * duplicate process. Otherwise we spawn it fresh.
 */
function buildLaunchEnvironment(svc, assignedPort) {
  const configured = svc.env ?? svc.manifest?.env ?? {};
  const validation = require('./toolInstaller').validateLaunchEnv(configured, 'Tool env');
  if (!validation.valid) throw new Error(validation.error);

  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'cohira_bridge_port')
  );
  return {
    ...inherited,
    ...validation.env,
    Cohira_BRIDGE_PORT: assignedPort.toString(),
  };
}

async function handleLaunch(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc) return result(codes.TOOL_NOT_FOUND, 'Tool not found', { toolId });
  if (!svc.launchCommand && !svc.manifest?.command) return result(codes.TOOL_LAUNCH_FAILED, 'No launch command configured', { toolId });
  if (pendingStops.has(toolId)) return result(codes.TOOL_LAUNCH_FAILED, 'The tool is still stopping. Wait for it to stop before starting it again.', { toolId });

  // Ensure port is assigned before launching
  const assignedPort = globalStore.getOrAssignPort(toolId);
  if (svc.port !== assignedPort) {
    svc.port = assignedPort;
    stateManager.saveServices();
    logger.info({ toolId, port: assignedPort }, '[ToolManager] Assigned port for launch');
  }

  // Already tracked and alive → just (re)connect and mark running.
  const existingProc = globalStore.getProcess(toolId);
  if (existingProc && existingProc.exitCode === null && existingProc.signalCode == null) {
    logger.info({ toolId, pid: existingProc.pid }, '[ToolManager] Tool already running — connecting instead of respawning');
    _markToolRunning(toolId);
    return { success: true, alreadyRunning: true };
  }

  // Not tracked, but its port is already listening (e.g. started externally or
  // a previous instance survived) → connect to it instead of spawning a duplicate.
  if (await _isPortListening(assignedPort)) {
    logger.info({ toolId, port: assignedPort }, '[ToolManager] Port already listening — connecting instead of respawning');
    _markToolRunning(toolId);
    return { success: true, alreadyRunning: true };
  }

  // Kill any stale tracked process (dead or dying) before spawning.
  if (existingProc) {
    try { existingProc.kill('SIGTERM'); } catch (_) {}
    globalStore.removeProcess(toolId);
  }

  ipcSync.setToolStatus(toolId, 'launching');
  stateManager.saveServices();

  const parts = svc.launchCommand ? (svc.launchCommand.match(/(?:[^\s"\']+|"[^"]*"|\'[^\']*\')+/g) || []).map(p => p.replace(/^["\']|["\']$/g, ''))
    : [svc.manifest.command, ...(svc.manifest.args || [])];
  const [cmd, ...args] = parts;
  
  let env;
  try {
    env = buildLaunchEnvironment(svc, assignedPort);
  } catch (err) {
    ipcSync.setToolStatus(toolId, 'error');
    return result(codes.TOOL_LAUNCH_FAILED, err.message, { toolId });
  }

  const opts = {
    cwd: svc.workingDir || svc.manifest?.cwd || undefined,
    stdio: 'pipe',
    env,
  };

  let proc;
  try {
    proc = spawnManagedProcess(cmd, args, opts);
  } catch (err) {
    const tlog = childLogger({ toolId });
    tlog.error({ err: err.message }, 'Spawn failed');
    ipcSync.setToolStatus(toolId, 'error');
    return result(codes.TOOL_LAUNCH_FAILED, err.message, { toolId });
  }

  globalStore.setProcess(toolId, proc);
  const outStream = toolStream(toolId);
  if (proc.stdout) proc.stdout.on('data', d => outStream.write(d));
  if (proc.stderr) proc.stderr.on('data', d => outStream.write(d));

  // For webview tools, poll the HTTP server until it responds before marking "running".
  // This replaces the blind 1.5s wait with actual readiness detection.
  let startTimer;
  if (svc.type === 'webview' && svc.uiUrl) {
    _waitForWebServer(toolId, proc, svc.uiUrl, assignedPort);
  } else {
    // Native/bridge tools: mark running after brief startup window
    startTimer = setTimeout(() => {
      if (globalStore.getProcess(toolId) === proc && proc.exitCode === null && proc.signalCode == null && !pendingStops.has(toolId)) {
        ipcSync.setToolStatus(toolId, 'running');
        stateManager.saveServices();
        BrowserWindow.getAllWindows().forEach(w => {
          if (!w.isDestroyed()) w.webContents.send('tool:launched', { toolId });
        });
        _connectToolEndpoint(toolId);
        _connectToolMcpServers(toolId);
      }
    }, 1500);
  }

  proc.on('error', (err) => {
    clearTimeout(startTimer);
    if (globalStore.getProcess(toolId) !== proc) return;
    const tlog = childLogger({ toolId });
    tlog.error({ err: err.message }, 'Spawn error');
    globalStore.removeProcess(toolId);
    ipcSync.setToolStatus(toolId, 'error');
    stateManager.saveServices();
    _disconnectToolEndpoint(toolId);
    _disconnectToolMcpServers(toolId);
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) w.webContents.send('tool:stopped', { toolId, code: null, error: err.message });
    });
  });

  proc.on('exit', (code) => {
    clearTimeout(startTimer);
    if (globalStore.getProcess(toolId) !== proc || pendingStops.has(toolId)) return;
    const tlog = childLogger({ toolId });
    tlog.info({ code }, 'Process exited');
    globalStore.removeProcess(toolId);
    ipcSync.setToolStatus(toolId, 'stopped');
    stateManager.saveServices();
    _disconnectToolEndpoint(toolId);
    _disconnectToolMcpServers(toolId);
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) w.webContents.send('tool:stopped', { toolId, code });
    });
  });
  return { success: true };
}

/**
 * Poll a web tool's HTTP server until it responds, then mark as running.
 * Replaces the blind 1.5s wait with actual readiness detection.
 * @param {string} toolId
 * @param {ChildProcess} proc
 * @param {string} uiUrl - The URL to poll
 * @param {number} port - The assigned port
 */
function _waitForWebServer(toolId, proc, uiUrl, port) {
  const MAX_WAIT_MS = 30000;  // 30s timeout
  const POLL_INTERVAL_MS = 500;
  const startTime = Date.now();

  const poll = () => {
    if (globalStore.getProcess(toolId) !== proc || pendingStops.has(toolId)) return;
    // Check if process died
    if (proc.exitCode !== null) {
      logger.warn({ toolId, exitCode: proc.exitCode }, '[ToolManager] Web tool process exited before server ready');
      return;
    }

    // Check timeout
    if (Date.now() - startTime > MAX_WAIT_MS) {
      logger.warn({ toolId, uiUrl }, '[ToolManager] Web server did not respond within 30s, marking running anyway');
      _markToolRunning(toolId);
      return;
    }

    // HEAD request to check readiness
    const req = http.request(uiUrl, { method: 'HEAD', timeout: 2000 }, (res) => {
      res.resume();
      if (globalStore.getProcess(toolId) !== proc || pendingStops.has(toolId)) return;
      // Any response (even 404) means the server is listening
      logger.info({ toolId, uiUrl, status: res.statusCode }, '[ToolManager] Web server responded');
      _markToolRunning(toolId);
    });

    req.on('error', () => {
      // Server not ready yet, poll again
      setTimeout(poll, POLL_INTERVAL_MS);
    });

    req.on('timeout', () => {
      req.destroy();
      setTimeout(poll, POLL_INTERVAL_MS);
    });

    req.end();
  };

  // Start polling after a short initial delay
  setTimeout(poll, 500);
}

/**
 * Mark a tool as running and notify renderers.
 * @param {string} toolId
 */
function _markToolRunning(toolId) {
  ipcSync.setToolStatus(toolId, 'running');
  stateManager.saveServices();
  BrowserWindow.getAllWindows().forEach(w => {
    if (!w.isDestroyed()) w.webContents.send('tool:launched', { toolId });
  });

  // Lazy JSON-RPC connect: the tool's server is now up, so connect its endpoint
  // (and discover methods) instead of polling from app startup.
  _connectToolEndpoint(toolId);

  // Lazy MCP connect: connect any MCP servers this tool declared in its manifest.
  _connectToolMcpServers(toolId);
}

/**
 * Connect the MCP servers declared by a launched tool (lazy connect).
 *
 * Tool-declared MCP servers are registered with `autoConnect: false` at install
 * time (their process isn't running yet). Once the tool is up, connect them so
 * their tools surface as `mcp_{serverId}_{toolName}`.
 * @param {string} toolId
 */
function _connectToolMcpServers(toolId) {
  const mcpManager = require('./mcpManager');
  const owned = mcpManager.getAllServers().filter((s) => s.toolId === toolId);
  for (const server of owned) {
    mcpManager.connectServer(server.id).catch(err => {
      logger.warn({ toolId, serverId: server.id, err: err.message }, '[ToolManager] Lazy MCP connect failed');
    });
  }
}

/**
 * Disconnect the MCP servers declared by a stopped tool.
 * @param {string} toolId
 */
function _disconnectToolMcpServers(toolId) {
  const mcpManager = require('./mcpManager');
  const owned = mcpManager.getAllServers().filter((s) => s.toolId === toolId);
  for (const server of owned) {
    mcpManager.disconnectServer(server.id).catch(err => {
      logger.warn({ toolId, serverId: server.id, err: err.message }, '[ToolManager] MCP disconnect failed');
    });
  }
}

/**
 * Connect the JSON-RPC endpoint for a launched tool (lazy connect).
 * @param {string} toolId
 */
function _connectToolEndpoint(toolId) {
  const svc = globalStore.getService(toolId);
  const endpointId = (svc && svc.endpointId) || toolId;
  const config = jsonRpcManager.getEndpoint(endpointId);
  if (!config) return; // no JSON-RPC endpoint registered for this tool

  jsonRpcManager.connectEndpoint(endpointId).catch(err => {
    logger.warn({ toolId, endpointId, err: err.message }, '[ToolManager] Lazy endpoint connect failed');
  });
}

/**
 * Disconnect the JSON-RPC endpoint for a stopped tool.
 * @param {string} toolId
 */
function _disconnectToolEndpoint(toolId) {
  const svc = globalStore.getService(toolId);
  const endpointId = (svc && svc.endpointId) || toolId;
  const config = jsonRpcManager.getEndpoint(endpointId);
  if (!config) return;

  jsonRpcManager.disconnectEndpoint(endpointId).catch(err => {
    logger.warn({ toolId, endpointId, err: err.message }, '[ToolManager] Endpoint disconnect failed');
  });
}

/**
 * Handle stopping a tool
 */
async function stopToolProcess(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc) return result(codes.TOOL_NOT_FOUND, 'Tool not found', { toolId });
  const proc = globalStore.getProcess(toolId);
  if (!proc) {
    if (await _isPortListening(svc.port)) {
      return result(codes.TOOL_STOP_FAILED, 'The tool is running outside this Song session. Song does not own that process and cannot safely stop it. Stop it in the application or terminal that launched it.', { toolId, port: svc.port });
    }
    ipcSync.setToolStatus(toolId, 'stopped');
    stateManager.saveServices();
    _disconnectToolEndpoint(toolId);
    _disconnectToolMcpServers(toolId);
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) w.webContents.send('tool:stopped', { toolId, code: null });
    });
    return { success: true, alreadyStopped: true };
  }

  const tlog = childLogger({ toolId });
  tlog.info({ pid: proc.pid }, 'Stopping tool');

  try {
    ipcSync.setToolStatus(toolId, 'stopping');
    stateManager.saveServices();
    await stopManagedProcess(proc);
  } catch (err) {
    tlog.error({ err: err.message, pid: proc.pid }, 'Tool stop failed');
    ipcSync.setToolStatus(toolId, 'error');
    stateManager.saveServices();
    return result(codes.TOOL_STOP_FAILED, err.message, { toolId });
  }

  if (globalStore.getProcess(toolId) === proc) globalStore.removeProcess(toolId);
  ipcSync.setToolStatus(toolId, 'stopped');
  stateManager.saveServices();
  _disconnectToolEndpoint(toolId);
  _disconnectToolMcpServers(toolId);
  BrowserWindow.getAllWindows().forEach(w => {
    if (!w.isDestroyed()) w.webContents.send('tool:stopped', { toolId, code: proc.exitCode });
  });
  tlog.info({ pid: proc.pid }, 'Tool process tree stopped');
  return { success: true };
}

async function handleStop(toolId) {
  if (pendingStops.has(toolId)) return pendingStops.get(toolId);
  const operation = stopToolProcess(toolId);
  pendingStops.set(toolId, operation);
  try { return await operation; }
  finally { pendingStops.delete(toolId); }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  initToolIpc,
  registerToolHandlers: () => {}, // IPC handlers registered in initToolIpc
  listTools,
  buildLaunchEnvironment,
  handleLaunch,
  handleStop,
};

/**
 * Clear all tools from the registry and delete plugin directories
 * @returns {{success: boolean, count: number}}
 */
function clearAllTools() {
  const services = globalStore.getAllServices();
  const count = Object.keys(services).length;
  const userPluginsDir = path.resolve(pluginManager.getUserPluginsDir());
  
  logger.info({ count, userPluginsDir }, '[ToolManager] Starting clearAllTools');
  
  // Remove all services and release ports
  Object.keys(services).forEach(toolId => {
    // Get service info before removing
    const svc = globalStore.getService(toolId);
    
    // Stop any running processes first
    const proc = globalStore.getProcess(toolId);
    if (proc) {
      try {
        proc.kill();
      } catch (e) {
        // Ignore errors
      }
      globalStore.removeProcess(toolId);
    }
    
    // Get plugin directory before removing from store
    // Try plugin manager first, then fall back to service workingDir
    let pluginDir = null;
    const plugin = pluginManager.getPlugin(toolId);
    if (plugin && plugin.pluginDir) {
      pluginDir = plugin.pluginDir;
    } else if (svc && svc.workingDir) {
      pluginDir = svc.workingDir;
    }
    
    deleteUserPluginDirectory(toolId, pluginDir);

    // Remove the tool's JSON-RPC endpoint so it does not linger in
    // jsonrpc-endpoints.json after the service is gone.
    const endpointId = svc?.endpointId || svc?.manifest?.endpointId || toolId;
    try {
      if (jsonRpcManager.getEndpoint(endpointId)) {
        jsonRpcManager.removeEndpoint(endpointId).catch(err => {
          logger.warn({ toolId, endpointId, err: err.message }, '[ToolManager] Failed to remove tool JSON-RPC endpoint during clearAllTools');
        });
      }
    } catch (err) {
      logger.warn({ toolId, endpointId, err: err.message }, '[ToolManager] Failed to remove tool JSON-RPC endpoint during clearAllTools');
    }
    
    // Release port before removing service
    globalStore.releasePort(toolId);
    globalStore.removeService(toolId);
  });
  
  stateManager.saveServices();
  ipcSync.emitServicesUpdated();
  
  return { success: true, count };
}
