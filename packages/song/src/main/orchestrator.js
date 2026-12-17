/**
 * @file Orchestrator.
 * @description HTTP server that coordinates tool execution and state.
 */

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const crypto = require('crypto');
const ipcSync = require('./ipcSync');
const globalStore = require('./globalStore');
const codeview = require('./codeview');
const eventBus = require('./eventBus');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');

// ============================================================================
// SHARED SECRET — Simple auth for mutating REST endpoints
// ============================================================================

const ORCHESTRATOR_SECRET = process.env.Cohira_ORCHESTRATOR_SECRET || crypto.randomBytes(32).toString('hex');

/**
 * Verify the shared secret from an Authorization header.
 * @param {http.IncomingMessage} req
 * @returns {boolean}
 */
function verifyAuth(req) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  return token === ORCHESTRATOR_SECRET;
}

// ============================================================================
// ORCHESTRATOR REST API — Tool Lifecycle Management
// ============================================================================

/**
 * Orchestrator HTTP Server — REST API for tool lifecycle
 * Listens on port 9000
 */
let orchestratorServer = null;

// WebSocket clients subscribed to CodeView change events (the viewer tool).
const codeviewWsClients = new Set();

/**
 * Broadcast a CodeView change to all connected viewer clients.
 */
function broadcastCodeviewChange() {
  const payload = JSON.stringify({ type: 'codeview-changed' });
  for (const ws of codeviewWsClients) {
    try {
      ws.send(payload);
    } catch (_) { /* ignore */ }
  }
}

// Listen for CodeView changes and push them to the viewer.
eventBus.on('codeview-changed', broadcastCodeviewChange);

/**
 * Process Registry — tracks spawned tool processes
 * Key: toolId, Value: { process, pid, startTime }
 */
const processRegistry = {};

/**
 * Start the Orchestrator HTTP Server
 * @param {number} port - Port to listen on (default: 9000)
 * @returns {http.Server} The HTTP server instance
 */
function startOrchestratorServer(port = 9000) {
  orchestratorServer = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const pathname = url.pathname;
    const query = url.searchParams;
    
    // Debug logging
    // CORS headers for cross-origin requests
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    
    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }
    
    // Route handling
    if (req.method === 'GET' && pathname === '/services') {
      handleGetServices(res);
      return;
    }

    // Register a new service/tool (requires auth)
    if (req.method === 'POST' && pathname === '/services') {
      if (!verifyAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized', code: codes.VALIDATION_ERROR }));
        return;
      }
      handlePostServices(req, res);
      return;
    }

    // Health check endpoint
    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }));
      return;
    }

    // CodeView viewer endpoints (read-only)
    if (req.method === 'GET' && pathname === '/codeview/workspaces') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(codeview.cv_info()));
      return;
    }

    if (req.method === 'GET' && pathname === '/codeview/content') {
      const name = query.get('name');
      if (!name) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing name query parameter' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(codeview.cv_get_content(name)));
      return;
    }

    if (req.method === 'POST' && pathname === '/start') {
      if (!verifyAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized', code: codes.VALIDATION_ERROR }));
        return;
      }
      handleStartTool(query.get('id'), res);
      return;
    }
    
    if (req.method === 'POST' && pathname === '/stop') {
      if (!verifyAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized', code: codes.VALIDATION_ERROR }));
        return;
      }
      handleStopTool(query.get('id'), res);
      return;
    }
    
    // 404 for unknown routes
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found', path: pathname, code: codes.INTERNAL_ERROR }));
  });
  
  orchestratorServer.listen(port, '127.0.0.1', () => {
    logger.info({ port }, `[Orchestrator] HTTP server listening`);
  });
  
  orchestratorServer.on('error', (err) => {
    logger.error({ err }, `[Orchestrator] Server error`);
  });

  // WebSocket upgrade for CodeView change push (path /codeview/ws).
  orchestratorServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname !== '/codeview/ws') {
      socket.destroy();
      return;
    }
    try {
      const { WebSocketServer } = require('ws');
      const wss = new WebSocketServer({ noServer: true });
      wss.handleUpgrade(req, socket, head, (ws) => {
        codeviewWsClients.add(ws);
        ws.on('close', () => codeviewWsClients.delete(ws));
        ws.on('error', () => codeviewWsClients.delete(ws));
      });
    } catch (err) {
      logger.warn({ err: err.message }, '[Orchestrator] WebSocket upgrade failed');
      socket.destroy();
    }
  });
  
  return orchestratorServer;
}

/**
 * GET /services — Return all registered tools with status
 * @param {http.ServerResponse} res - HTTP response object
 */
function handleGetServices(res) {
  // Access services from globalStore
  const services = globalStore.getAllServices();
  
  const servicesList = Object.entries(services).map(([toolId, info]) => {
    // Determine status based on process registry and service info
    let status = info.status || 'idle';
    
    // Override with actual process state if tracked
    if (processRegistry[toolId]) {
      status = 'running';
    } else if (info.status === 'stopped') {
      status = 'idle';
    }
    
    return {
      toolId,
      port: info.port,
      status,
      manifest: info.manifest,
      pid: processRegistry[toolId]?.pid || null
    };
  });
  
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(servicesList, null, 2));
}

/**
 * POST /services — Register or update a service/tool
 * @param {http.IncomingMessage} req - HTTP request object
 * @param {http.ServerResponse} res - HTTP response object
 */
function handlePostServices(req, res) {
  let body = '';
  
  req.on('data', (chunk) => {
    body += chunk.toString();
  });
  
  req.on('end', () => {
    try {
      const serviceData = JSON.parse(body);
      const { id, type, port, status } = serviceData;
      
      if (!id || !type) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          error: 'Missing required fields: id and type are required',
          code: codes.VALIDATION_ERROR 
        }));
        return;
      }
      
      // Normalize service data for registry
      const serviceRecord = {
        toolId: id,
        type: type,
        port: port || null,
        status: status || 'idle',
        manifest: serviceData.manifest || serviceData.class || null,
        manifestPath: serviceData.manifestPath || null
      };
      
      // Register with globalStore using the top-level import
      
      // Normalize the service data
      const normalizedData = {
        toolId: id,
        ...serviceRecord,
        // Ensure port is properly formatted
        port: port && !isNaN(parseInt(port)) ? parseInt(port) : null,
        // Set initial status
        status: status || 'idle',
        // Store timestamp
        registeredAt: new Date().toISOString()
      };
      
      // Add to global store using setService method
      globalStore.setService(id, normalizedData);
      
      logger.info({ 
        toolId: id, 
        port: normalizedData.port, 
        type,
        status: normalizedData.status
      }, '[Orchestrator] Service registered successfully');
      
      logger.info({ 
        toolId: id, 
        port, 
        type,
        portStatus: port ? `port ${port}` : 'no port'
      }, '[Orchestrator] Service registered');
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        success: true, 
        toolId: id,
        message: `Service ${id} registered successfully`
      }));
    } catch (err) {
      logger.error({ err }, '[Orchestrator] Service registration failed');
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        error: 'Invalid JSON in request body',
        code: codes.VALIDATION_ERROR 
      }));
    }
  });
}

/**
 * POST /start?id=X — Start a tool via spawn
 * @param {string} toolId - Tool identifier from query parameter
 * @param {http.ServerResponse} res - HTTP response object
 */
function handleStartTool(toolId, res) {
  if (!toolId) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing toolId query parameter' }));
    return;
  }
  
  // Check if already running
  if (processRegistry[toolId] && processRegistry[toolId].process) {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ 
      error: 'Tool already running', 
      toolId, 
      pid: processRegistry[toolId].pid 
    }));
    return;
  }
  
  // Get tool info from globalStore
  const serviceInfo = globalStore.getService(toolId);
  
  if (!serviceInfo) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Tool not registered', code: codes.TOOL_NOT_FOUND, toolId }));
    return;
  }
  
  // Determine how to spawn the tool
  // Priority: 1) service record launchCommand/workingDir (set by pluginManager or user)
  //            2) manifest command/args/cwd (legacy registration)
  //            3) defaults
  let command, args, cwd;
  
  if (serviceInfo.launchCommand) {
    // User or pluginManager provided a full launch command — parse it
    const parts = serviceInfo.launchCommand.match(/(?:[^\s"\']+|"[^"]*"|\'[^\']*\')+/g) || [];
    [command, ...args] = parts.map(p => p.replace(/^["\']|["\']$/g, ''));
    cwd = serviceInfo.workingDir || process.cwd();
  } else {
    // Fall back to manifest (legacy)
    const manifest = serviceInfo.manifest || {};
    command = manifest.command || 'node';
    args = manifest.args || [path.join(__dirname, `${toolId}.js`)];
    cwd = manifest.cwd || process.cwd();
  }
  
  const env = { ...process.env, ...(serviceInfo.manifest?.env || {}) };
  
  logger.info({ toolId, command, args }, `[Orchestrator] Starting tool`);
  
  try {
    // Spawn the process
    const childProcess = spawn(command, args, {
      cwd,
      env,
      stdio: ['inherit', 'pipe', 'pipe']
    });
    
    // Track the process
    processRegistry[toolId] = {
      process: childProcess,
      pid: childProcess.pid,
      startTime: Date.now()
    };
    
    // Update service status using ipcSync (emits 'tool-status-updated')
    ipcSync.setToolStatus(toolId, 'running', { pid: childProcess.pid });
    
    // Handle process stdout
    childProcess.stdout.on('data', (data) => {
      logger.info({ toolId, stdout: data.toString().trim() }, `[Tool] stdout`);
    });
    
    // Handle process stderr
    childProcess.stderr.on('data', (data) => {
      logger.error({ toolId, stderr: data.toString().trim() }, `[Tool] stderr`);
    });
    
    // Handle process exit
    childProcess.on('exit', (code, signal) => {
      logger.info({ toolId, code, signal }, `[Tool] Exited`);
      
      // Clean up registry
      delete processRegistry[toolId];
      
      // Update service status using ipcSync (emits 'tool-status-updated')
      ipcSync.setToolStatus(toolId, 'idle');
      
      // Clear active tool if this was the active one
      if (globalStore.isActiveTool(toolId)) {
        ipcSync.setActiveTool(null);
      }
    });
    
    // Handle process error
    childProcess.on('error', (err) => {
      logger.error({ toolId, err }, `[Tool] Process error`);
      delete processRegistry[toolId];
      
      // Emit error status using ipcSync
      ipcSync.setToolStatus(toolId, 'error', { error: err.message });
    });
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      toolId,
      status: 'running',
      pid: childProcess.pid
    }));
    
  } catch (err) {
    logger.error({ toolId, err }, `[Orchestrator] Failed to start tool`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

/**
 * POST /stop?id=X — Kill the tool process
 * @param {string} toolId - Tool identifier from query parameter
 * @param {http.ServerResponse} res - HTTP response object
 */
function handleStopTool(toolId, res) {
  if (!toolId) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing toolId query parameter' }));
    return;
  }
  
  // Check if process exists
  if (!processRegistry[toolId] || !processRegistry[toolId].process) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Tool not running: ${toolId}` }));
    return;
  }
  
  const processInfo = processRegistry[toolId];
  const childProcess = processInfo.process;
  const pid = processInfo.pid;
  
  logger.info({ toolId, pid }, '[Orchestrator] Stopping tool');
  
  try {
    // Kill the process
    childProcess.kill('SIGTERM');
    
    // Force kill after timeout if needed
    const killTimeout = setTimeout(() => {
      if (childProcess.exitCode === null) {
        logger.warn({ toolId, pid }, '[Orchestrator] Force killing');
        childProcess.kill('SIGKILL');
      }
    }, 5000);
    
    // Clear timeout on exit
    childProcess.once('exit', () => {
      clearTimeout(killTimeout);
    });
    
    // Update service status using ipcSync (emits 'tool-status-updated')
    ipcSync.setToolStatus(toolId, 'idle');
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      toolId,
      status: 'idle',
      pid
    }));
    
  } catch (err) {
    console.error(`[Orchestrator] Failed to stop tool ${toolId}:`, err);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

/**
 * Stop the Orchestrator server
 */
function stopOrchestratorServer() {
  if (orchestratorServer && orchestratorServer.listening) {
    orchestratorServer.close(() => {
      logger.info('[Orchestrator] HTTP server stopped');
    });
  }
}

/**
 * Get the process registry (for debugging/inspection)
 * @returns {Object} Copy of process registry
 */
function getProcessRegistry() {
  return Object.entries(processRegistry).map(([toolId, info]) => ({
    toolId,
    pid: info.pid,
    startTime: info.startTime,
    uptime: Date.now() - info.startTime
  }));
}

// Export module
module.exports = {
  startOrchestratorServer,
  stopOrchestratorServer,
  handleGetServices,
  handleStartTool,
  handleStopTool,
  getProcessRegistry,
  getSecret: () => ORCHESTRATOR_SECRET
};
