/**
 * @file Main process entry point.
 * @description Application lifecycle coordinator.
 * Imports and coordinates all modules.
 */

// ============================================

const { app, BrowserWindow, ipcMain, clipboard, protocol, net, screen } = require('electron');

app.setName('Cohira Song');
if (process.platform === 'win32') {
  app.setAppUserModelId('ai.cohira.song');
}

const smokeTestDir = process.env.SONG_PACKAGED_SMOKE_TEST;
if (smokeTestDir) {
  app.setPath('userData', smokeTestDir);
  app.setPath('logs', require('path').join(smokeTestDir, 'logs'));
  process.on('uncaughtException', (error) => {
    console.error('[smoke] Uncaught exception:', error);
    app.exit(1);
  });
  process.on('unhandledRejection', (error) => {
    console.error('[smoke] Unhandled rejection:', error);
    app.exit(1);
  });
}

const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
// initialize logger as early as possible
const { logger, ensureDirs } = require('./logger');
ensureDirs();
logger.info('[App] Logger initialized');

// Error boundary — must be registered before any other module
require('./errorBoundary');
logger.info('[App] Error boundary registered');

// ============================================================================
// IMPORT MODULES
// ============================================================================

const stateManager = require('./stateManager');
const validation = require('./validation');
const nativeEmbedding = require('./nativeEmbedding');
const toolManager = require('./toolManager');
const networkManager = require('./networkManager');
const windowManager = require('./windowManager');
const toolInstaller = require('./toolInstaller');
const venvManager = require('./venvManager');
const webViewManager = require('./webViewManager');
const researchBrowser = require('./researchBrowser');
const localMedia = require('./localMedia');
const mcpManager = require('./mcpManager');

// ============================================================================
// LOCAL MEDIA PROTOCOL (`song-media://`)
// ============================================================================
// Lets the model show local images (generated output, screenshots) in chat via
// `![alt](song-media://<abs-path>)`. User-data and temporary images are allowed
// directly; external tool images must be registered from an actual tool result.
// Must be registered as privileged BEFORE app.whenReady().

const SONG_MEDIA_SCHEME = 'song-media';

function songMediaMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
  };
  return map[ext] || 'application/octet-stream';
}

function registerSongMediaProtocol() {
  try {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: SONG_MEDIA_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          stream: true,
        },
      },
    ]);
  } catch (err) {
    logger.warn({ err: err.message }, '[Media] registerSchemesAsPrivileged failed');
  }
}

function handleSongMediaRequest(request) {
  try {
    const rawPath = localMedia.parseUrlPath(request.url);
    if (!rawPath) {
      return new Response('Bad request', { status: 400 });
    }

    const absPath = fs.realpathSync(path.resolve(rawPath));
    if (!localMedia.isAllowed(absPath, app)) {
      logger.warn({ absPath }, '[Media] Refused unregistered song-media request');
      return new Response('Forbidden', { status: 403 });
    }

    const mime = songMediaMimeType(absPath);
    const headers = { 'Content-Type': mime };
    // Neutralize any script inside SVG (and other) payloads.
    headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";

    return net.fetch(pathToFileURL(absPath).toString()).then((resp) => {
      const out = new Response(resp.body, { status: resp.status, headers });
      return out;
    });
  } catch (err) {
    logger.warn({ err: err.message }, '[Media] song-media request failed');
    return new Response('Not Found', { status: 404 });
  }
}

// ============================================================================
// TOOL PACKAGE INSTALLATION (`.songtool` files)
// ============================================================================

const TOOL_PACKAGE_EXTENSION = toolInstaller.PACKAGE_EXTENSION || '.songtool';

// Single-instance lock so a second launch (e.g. double-clicking a .songtool
// file) forwards the file to the already-running instance instead of spawning
// a duplicate app.
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Register a protocol so "songtool://" links can be handled (optional).
  try {
    app.setAsDefaultProtocolClient('songtool');
  } catch (_) {}

  // macOS: files opened via Finder / "Open with" arrive here.
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    installDroppedToolPackage(filePath);
  });

  // Windows/Linux: a second launch forwards its argv here.
  app.on('second-instance', (_event, argv) => {
    const pkg = argv.find((a) => a && a.toLowerCase().endsWith(TOOL_PACKAGE_EXTENSION));
    if (pkg) installDroppedToolPackage(pkg);
  });
}

// Register the song-media:// scheme as privileged. MUST run before
// app.whenReady() (Electron throws if called after the app is ready).
registerSongMediaProtocol();

/**
 * Install a dropped/opened `.songtool` package and notify the renderer.
 * @param {string} packagePath - Absolute path to the `.songtool` file
 */
function installDroppedToolPackage(packagePath) {
  if (!packagePath || typeof packagePath !== 'string') return;
  if (!packagePath.toLowerCase().endsWith(TOOL_PACKAGE_EXTENSION)) return;

  logger.info({ packagePath }, '[App] Installing dropped tool package');

  toolInstaller.installToolPackage(packagePath).then((result) => {
    if (result.success) {
      require('./ipcSync').emitServicesUpdated();
    }
    // Forward the outcome to any open renderer windows.
    BrowserWindow.getAllWindows().forEach((win) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('tool:package-dropped', packagePath);
        win.webContents.send('tool:package-install-result', result);
      }
    });
  }).catch((err) => {
    logger.error({ err: err.message }, '[App] Dropped package install failed');
  });
}
const eventBus = require('./eventBus');

const ipcSync = require('./ipcSync');
const ipcCommands = require('./ipcCommands');

// ============================================================================
// GLOBAL STATE — Encapsulated in GlobalStore
// ============================================================================

const globalStore = require('./globalStore');

// ============================================================================
// WORKSPACE & PROVIDER MODULES
// ============================================================================

const workspaces = require('./workspaces');
const providers = require('./providers');
const vectorStore = require('./vectorStore');
const { embedderManager } = require('./embedders');
const documentProcessor = require('./documentProcessor');
const chatView = require('./chatView');
const localInferenceManager = require('./localInferenceManager');
const localModelCatalog = require('./localModelCatalog');
const usageStore = require('./usageStore');
const usageMeter = require('./usageMeter');
const secretStore = require('./secretStore');
const { assertSenderRole } = require('./ipcAuth');

const chatViewManager = new chatView.ChatViewManager();

const HUGGING_FACE_API_BASE = 'https://huggingface.co/api';
const HUGGING_FACE_DOWNLOAD_BASE = 'https://huggingface.co';
const HUGGING_FACE_MODEL_FILES = new Set([
  'config.json',
  'generation_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'special_tokens_map.json',
  'vocab.json',
  'merges.txt',
  'added_tokens.json'
]);

function expandHome(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function encodePathSegments(value) {
  return String(value || '')
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
}

function validateHuggingFaceRepoId(repoId) {
  const value = String(repoId || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error('Use a Hugging Face repo id in owner/model format.');
  }
  return value;
}

function safeTargetPath(baseDir, relativePath) {
  const normalizedRelative = path.normalize(String(relativePath || ''));
  if (!normalizedRelative || normalizedRelative.startsWith('..') || path.isAbsolute(normalizedRelative)) {
    throw new Error(`Unsafe Hugging Face file path: ${relativePath}`);
  }

  const target = path.resolve(baseDir, normalizedRelative);
  const base = path.resolve(baseDir);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error(`Unsafe Hugging Face file path: ${relativePath}`);
  }
  return target;
}

function huggingFaceHubRoot(root) {
  const expanded = path.resolve(expandHome(root || path.join(os.homedir(), '.cache')));
  const parts = expanded.split(path.sep);
  const last = parts[parts.length - 1];
  const previous = parts[parts.length - 2];
  if (last === 'hub' && previous === 'huggingface') return expanded;
  if (last === 'huggingface') return path.join(expanded, 'hub');
  return path.join(expanded, 'huggingface', 'hub');
}

function huggingFaceSnapshotRoot(root, repoId, revision = 'main') {
  const safeRepoDir = `models--${repoId.replace('/', '--')}`;
  return path.join(huggingFaceHubRoot(root), safeRepoDir, 'snapshots', revision);
}

function isDownloadableHuggingFaceModelFile(fileName) {
  const base = path.basename(fileName || '');
  const lower = base.toLowerCase();
  return HUGGING_FACE_MODEL_FILES.has(lower) ||
    lower.endsWith('.gguf') ||
    lower.endsWith('.safetensors') ||
    lower.endsWith('.model') ||
    lower.endsWith('.tiktoken');
}

async function fetchHuggingFaceJson(url) {
  if (typeof fetch !== 'function') {
    throw new Error('This Electron runtime does not expose fetch in the main process.');
  }

  const response = await fetch(url, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'Cohira-Song/1.0'
    }
  });
  if (!response.ok) {
    throw new Error(`Hugging Face returned HTTP ${response.status}`);
  }
  return await response.json();
}

async function downloadHuggingFaceFile(url, destination) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Cohira-Song/1.0'
    }
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${response.status}`);
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const tempDestination = `${destination}.download`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tempDestination));
  fs.renameSync(tempDestination, destination);
  return fs.statSync(destination).size;
}

function sendMainWindow(channel, payload) {
  const win = globalStore.getMainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

chatViewManager.on('message-updated', (workspaceId, message) => {
  sendMainWindow('workspace:chat-stream', { workspaceId, message });
});

// Forward new messages (including tool-call bubbles added via addMessage)
chatViewManager.on('message-added', (workspaceId, message) => {
  sendMainWindow('workspace:chat-stream', { workspaceId, message });
});

// Forward tool call status events to renderer
chatViewManager.on('tool-call-status', (workspaceId, status) => {
  sendMainWindow('workspace:tool-call-status', { workspaceId, status });
});

// NEW: Forward chronological streaming events to renderer
// These events ensure messages appear in strict chronological order

// When a new assistant response turn starts
chatViewManager.on('assistant-stream-started', (workspaceId, data) => {
  sendMainWindow('workspace:assistant-stream-started', { workspaceId, data });
});

// When an assistant stream ends
chatViewManager.on('assistant-stream-ended', (workspaceId, data) => {
  sendMainWindow('workspace:assistant-stream-ended', { workspaceId, data });
});

// When a tool call starts
chatViewManager.on('tool-call-started', (workspaceId, data) => {
  sendMainWindow('workspace:tool-call-started', { workspaceId, data });
});

// When a tool call completes
chatViewManager.on('tool-call-completed', (workspaceId, data) => {
  sendMainWindow('workspace:tool-call-completed', { workspaceId, data });
});

// When a workspace's in-flight model turn starts/ends (background-tab spinner)
chatViewManager.on('busy-changed', (workspaceId, isBusy) => {
  sendMainWindow('workspace:busy-changed', { workspaceId, isBusy });
});

// ============================================================================
// IPC HANDLERS REGISTRATION
// ============================================================================

function registerAllIpcHandlers() {
  stateManager.registerStateHandlers(ipcMain);
  validation.registerValidationHandlers(ipcMain);
  nativeEmbedding.registerNativeEmbeddingHandlers(ipcMain);
  toolManager.registerToolHandlers(ipcMain);
  networkManager.registerNetworkHandlers(ipcMain);
  windowManager.registerWindowHandlers(ipcMain);
  registerWorkspaceHandlers();
  ipcCommands.registerIpcHandlers(ipcMain);

  // Tool installer IPC handlers
  toolInstaller.registerIpcHandlers(ipcMain);

  // MCP IPC handlers
  ipcMain.handle('mcp:list-servers', () => {
    try {
      return { success: true, servers: mcpManager.getAllServers() };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('mcp:add-server', (event, config) => {
    assertSenderRole(event, 'configuration', 'MCP server add');
    return mcpManager.addServer(config);
  });

  ipcMain.handle('mcp:remove-server', async (event, serverId) => {
    assertSenderRole(event, 'configuration', 'MCP server remove');
    return await mcpManager.removeServer(serverId);
  });

  ipcMain.handle('mcp:update-server', async (event, serverId, config) => {
    assertSenderRole(event, 'configuration', 'MCP server update');
    return await mcpManager.updateServer(serverId, config);
  });

  ipcMain.handle('mcp:connect-server', async (event, serverId) => {
    return await mcpManager.connectServer(serverId);
  });

  ipcMain.handle('mcp:disconnect-server', async (event, serverId) => {
    return await mcpManager.disconnectServer(serverId);
  });

  ipcMain.handle('mcp:test-server', async (event, config) => {
    return await mcpManager.testServer(config);
  });

  ipcMain.handle('mcp:get-server-tools', (event, serverId) => {
    try {
      return { success: true, tools: mcpManager.listTools(serverId) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Forward MCP events to all renderer windows
  mcpManager.on('server-connected', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('mcp:server-status-changed', { serverId: data.serverId, status: 'connected', tools: data.tools });
      }
    });
  });

  mcpManager.on('server-disconnected', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('mcp:server-status-changed', { serverId: data.serverId, status: 'disconnected' });
      }
    });
  });

  mcpManager.on('server-error', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('mcp:server-status-changed', { serverId: data.serverId, status: 'error', error: data.error });
      }
    });
  });

  mcpManager.on('tools-changed', (tools) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('mcp:tools-changed', tools);
      }
    });
  });

  // JSON-RPC IPC handlers
  const jsonRpcManager = require('./jsonRpcManager');

  ipcMain.handle('jsonrpc:list-endpoints', () => {
    try {
      return { success: true, endpoints: jsonRpcManager.getAllEndpoints() };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('jsonrpc:add-endpoint', (event, config) => {
    assertSenderRole(event, 'configuration', 'JSON-RPC endpoint add');
    return jsonRpcManager.addEndpoint(config);
  });

  ipcMain.handle('jsonrpc:remove-endpoint', async (event, endpointId) => {
    assertSenderRole(event, 'configuration', 'JSON-RPC endpoint remove');
    return await jsonRpcManager.removeEndpoint(endpointId);
  });

  ipcMain.handle('jsonrpc:update-endpoint', async (event, endpointId, config) => {
    assertSenderRole(event, 'configuration', 'JSON-RPC endpoint update');
    return await jsonRpcManager.updateEndpoint(endpointId, config);
  });

  ipcMain.handle('jsonrpc:connect-endpoint', async (event, endpointId) => {
    return await jsonRpcManager.connectEndpoint(endpointId);
  });

  ipcMain.handle('jsonrpc:disconnect-endpoint', async (event, endpointId) => {
    return await jsonRpcManager.disconnectEndpoint(endpointId);
  });

  ipcMain.handle('jsonrpc:test-endpoint', async (event, config) => {
    return await jsonRpcManager.testConnection(config);
  });

  ipcMain.handle('jsonrpc:get-endpoint-tools', (event, endpointId) => {
    try {
      return { success: true, tools: jsonRpcManager.listMethods(endpointId) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('jsonrpc:execute-tool', async (event, endpointId, methodName, args) => {
    try {
      return await jsonRpcManager.executeTool(endpointId, methodName, args || {});
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('jsonrpc:subscribe-event', async (event, endpointId, eventName) => {
    try {
      return await jsonRpcManager.subscribe(endpointId, eventName, {});
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Forward JSON-RPC events to all renderer windows
  jsonRpcManager.on('endpoint-connected', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('jsonrpc:endpoint-status-changed', { endpointId: data.endpointId, status: 'connected', methods: data.methods });
      }
    });
  });

  jsonRpcManager.on('endpoint-disconnected', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('jsonrpc:endpoint-status-changed', { endpointId: data.endpointId, status: 'disconnected' });
      }
    });
  });

  jsonRpcManager.on('endpoint-error', (data) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('jsonrpc:endpoint-status-changed', { endpointId: data.endpointId, status: 'error', error: data.error });
      }
    });
  });

  jsonRpcManager.on('tools-changed', (tools) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('jsonrpc:tools-changed', tools);
      }
    });
  });

  // Forward JSON-RPC push events to renderer with endpoint attribution
  eventBus.on('push-event', (event) => {
    if (event.source === 'jsonrpc') {
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('jsonrpc:event', event);
        }
      });
    }
  });

  // Forward push events from EventBus to all renderer windows (legacy channel)
  eventBus.on('push-event', (event) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('workspace:push-event', event);
      }
    });
  });

  // Auto-resume: when a push event arrives for the active tool and no model
  // turn is running, inject it as a user message and start a fresh agenticLoop
  // so the model reacts to the async completion (e.g. comfyui.job_completed)
  // instead of the event being silently dropped.
  eventBus.on('push-event', (event) => {
    try {
      // Only tool-originated (JSON-RPC) pushes are routed to the model.
      if (event.source !== 'jsonrpc') return;
      const endpointId = event.endpointId;

      const workspaceId = globalStore.getCurrentWorkspaceId();
      if (!workspaceId) {
        logger.warn({ endpointId, method: event.method }, '[AutoResume] No current workspace; push event not delivered to model');
        return;
      }

      const view = chatViewManager.getView(workspaceId);
      // When busy, agenticLoop's own push-event listener buffers and injects it.
      if (!view || view.isBusy()) return;

      const formatted = `[Push Event from ${event.source}:${event.endpointId}] ${event.method}: ${JSON.stringify(event.params)}`;
      logger.info({ endpointId, method: event.method, workspaceId }, '[AutoResume] Injecting push event as user message');
      view.sendMessage(formatted).catch((err) => {
        logger.warn({ err: err.message, workspaceId }, '[AutoResume] Resume turn failed');
      });
    } catch (err) {
      logger.warn({ err: err.message }, '[AutoResume] Handler error');
    }
  });
}

function registerWorkspaceHandlers() {
  ipcMain.handle('workspace:list', () => {
    try {
      const all = workspaces.getAllWorkspaces();
      logger.info({ count: all.length, workspaces: all.map(w => ({ id: w.id, name: w.name })) }, '[IPC] workspace:list called');
      return all;
    } catch (err) {
      logger.error({ err: err.message }, '[IPC] workspace:list failed');
      throw err;
    }
  });
  ipcMain.handle('workspace:create', (event, name, config) => {
    const workspaceId = workspaces.createWorkspace(name, config);
    const workspace = workspaces.getWorkspace(workspaceId);
    sendMainWindow('workspace:updated', { action: 'created', workspaceId, workspace });
    return workspaceId;
  });
  ipcMain.handle('workspace:get', (event, id) => workspaces.getWorkspace(id));
  ipcMain.handle('workspace:update', async (event, id, updates) => {
    if (updates?.provider === 'codex' && workspaces.getWorkspace(id)?.provider !== 'codex') {
      const { ensureCodexRuntime } = require('./codexRuntime');
      await ensureCodexRuntime(providers.getProvider('codex'));
    }
    const updateResult = workspaces.updateWorkspace(id, updates);
    sendMainWindow('workspace:updated', {
      action: 'updated',
      workspaceId: id,
      workspace: updateResult?.workspace || null,
      success: updateResult?.success !== false
    });
    return updateResult;
  });
  ipcMain.handle('workspace:delete', (event, id) => {
    workspaces.deleteWorkspace(id);
    sendMainWindow('workspace:updated', { action: 'deleted', workspaceId: id });
    return true;
  });

  // Session export — save workspace to a .song-session.json file
  ipcMain.handle('workspace:export', async (event, id) => {
    const { dialog } = require('electron');
    const fs = require('fs');
    const path = require('path');

    const exportResult = workspaces.exportWorkspace(id);
    if (!exportResult.success) return exportResult;

    const workspace = workspaces.getWorkspace(id);
    const defaultName = (workspace?.name || 'session').replace(/[^a-zA-Z0-9_-]/g, '_');

    const saveResult = await dialog.showSaveDialog({
      title: 'Save Session',
      defaultPath: `${defaultName}.song-session.json`,
      filters: [
        { name: 'Song Session', extensions: ['song-session.json'] },
        { name: 'JSON Files', extensions: ['json'] }
      ]
    });

    if (saveResult.canceled) return { canceled: true };

    try {
      fs.writeFileSync(saveResult.filePath, JSON.stringify(exportResult.session, null, 2), 'utf8');
      return { success: true, filePath: saveResult.filePath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Session import — load a workspace from a .song-session.json file
  ipcMain.handle('workspace:import', async () => {
    const { dialog } = require('electron');
    const fs = require('fs');

    const openResult = await dialog.showOpenDialog({
      title: 'Load Session',
      filters: [
        { name: 'Song Session', extensions: ['song-session.json'] },
        { name: 'JSON Files', extensions: ['json'] }
      ],
      properties: ['openFile']
    });

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { canceled: true };
    }

    try {
      const raw = fs.readFileSync(openResult.filePaths[0], 'utf8');
      const sessionData = JSON.parse(raw);
      const importResult = workspaces.importWorkspace(sessionData);
      return importResult;
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('image:select', async (event, workspaceId, droppedPath) => {
    const workspace = workspaces.getWorkspace(workspaceId);
    if (!workspace) return { error: 'Workspace not found.' };

    let imagePath = droppedPath;
    if (imagePath === undefined) {
      const { dialog } = require('electron');
      const selection = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        title: 'Select image',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }]
      });
      if (selection.canceled || !selection.filePaths.length) return { canceled: true };
      imagePath = selection.filePaths[0];
    }

    try {
      const attachment = require('./imageAttachments').storeImage(imagePath, { root: app.getPath('userData'), workspaceId });
      return { attachment };
    } catch (error) {
      return { error: error.message };
    }
  });

  ipcMain.handle('workspace:chat', async (event, workspaceId, content, options) => {
    try {
      const view = chatViewManager.getView(workspaceId);
      if (!view) {
        return { success: false, error: { code: 'WORKSPACE_NOT_FOUND', message: 'No ChatView for workspace ' + workspaceId } };
      }
      return await view.sendMessage(content, options);
    } catch (err) {
      logger.error({ err: err.message, workspaceId }, '[IPC] workspace:chat error');
      return {
        success: false,
        error: {
          code: err.code || 'INTERNAL_ERROR',
          message: err.message || String(err),
          providerMessage: err.providerMessage || err.responseBody || err.cause?.message || ''
        }
      };
    }
  });
  ipcMain.handle('workspace:history', (event, workspaceId, limit, offset) => (
    workspaces.getChatHistory(workspaceId, limit, offset, { includeToolMessages: true })
  ));
  // Live in-flight messages (unpersisted streaming/typing entries still in the
  // ChatView's in-memory array) + busy flag, so a tab switch-back can re-render
  // a turn that is still streaming without waiting for persistence.
  ipcMain.handle('workspace:live-messages', (event, workspaceId) => {
    const view = chatViewManager.getView(workspaceId);
    if (!view) return { messages: [], busy: false };
    return { messages: view.getMessages(), busy: view.isBusy() };
  });
  ipcMain.handle('workspace:clear-history', (event, workspaceId) => {
    workspaces.clearChatHistory(workspaceId);
    // Also clear the ChatView's in-memory messages
    const view = chatViewManager.getView(workspaceId);
    if (view) {
      view.clearMessages();
    }
    return { success: true };
  });
  ipcMain.handle('workspace:abort', (event, workspaceId) => {
    const view = chatViewManager.getView(workspaceId);
    if (view && view.abortController) {
      view.abortController.abort();
    }
    return { success: true };
  });

  // Native confirmation dialog. The renderer's window.confirm() is a
  // synchronous GTK dialog that, on Linux/X11, does not reliably return
  // keyboard focus to the main window after dismissal — leaving the chat input
  // unable to accept focus. Electron's dialog.showMessageBox is a proper modal
  // that restores focus correctly.
  ipcMain.handle('dialog:confirm', async (event, message) => {
    const { dialog } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender) || globalStore.getMainWindow();
    const opts = {
      type: 'question',
      buttons: ['Cancel', 'OK'],
      defaultId: 1,
      cancelId: 0,
      message: String(message || 'Are you sure?'),
    };
    const result = win && !win.isDestroyed()
      ? await dialog.showMessageBox(win, opts)
      : await dialog.showMessageBox(opts);
    return { confirmed: result.response === 1 };
  });

  // Reload the main window
  ipcMain.handle('window:reload', () => {
    const win = globalStore.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.reload();
      // reload() drops OS-level focus on some platforms (notably Linux/X11),
      // leaving the chat input unable to receive keyboard input until another
      // window steals and returns focus. Restore focus once the page reloads.
      win.webContents.once('did-finish-load', () => {
        if (win && !win.isDestroyed()) {
          win.focus();
          win.webContents.focus();
        }
      });
    }
    return { success: true };
  });

  // Chat-only sidebar mode — resize window to sidebar width
  let _preChatOnlyBounds = null;
  let _preChatOnlyWasMaximized = false;

  ipcMain.handle('window:chat-only-mode', (event, enabled, sidebarWidth) => {
    const win = BrowserWindow.fromWebContents(event.sender) || globalStore.getMainWindow();
    if (!win || win.isDestroyed()) return { success: false };

    // Set the global flag so all bridge window positioning is suppressed
    globalStore.setChatOnlyMode(enabled);
    logger.info({ enabled }, '[App] Chat-only mode ' + (enabled ? 'enabled' : 'disabled'));

    const applyResize = (bounds) => {
      if (!bounds || win.isDestroyed()) return;
      win.setResizable(true);
      win.setBounds(bounds, true);
    };

    if (enabled) {
      // Hide all embedded native tool windows so they do not stay floating
      // frameless while repositioning is suppressed.
      globalStore.getAllEmbeddedWindowKeys().forEach(toolId => {
        nativeEmbedding.sendVisibilityViaBridge(toolId, false).catch(err => {
          logger.warn({ toolId, err: err.message }, '[App] Failed to hide embedded tool for chat-only mode');
        });
      });

      // Store current bounds for restore
      const currentBounds = win.getBounds();
      const wasMaximized = win.isMaximized();
      _preChatOnlyBounds = currentBounds;
      _preChatOnlyWasMaximized = wasMaximized;

      if (wasMaximized) {
        win.unmaximize();
      }

      // Resize to the live sidebar width so chat-only matches the current panel size.
      const chatWidth = Number.isFinite(sidebarWidth) && sidebarWidth > 0 ? Math.round(sidebarWidth) : 420;
      const targetBounds = {
        x: currentBounds.x,
        y: currentBounds.y,
        width: chatWidth,
        height: currentBounds.height
      };
      setTimeout(() => applyResize(targetBounds), wasMaximized ? 120 : 0);
      win.setMinimumSize(320, 400);
      win.setAlwaysOnTop(true);
    } else {
      // Restore previous bounds
      const prevBounds = _preChatOnlyBounds;
      const wasMaximized = _preChatOnlyWasMaximized;
      if (prevBounds) {
        const restoreBounds = { ...prevBounds };
        setTimeout(() => applyResize(restoreBounds), wasMaximized ? 120 : 0);
        _preChatOnlyBounds = null;
      }
      if (wasMaximized) {
        setTimeout(() => {
          if (!win.isDestroyed()) {
            win.maximize();
          }
        }, 140);
      }
      _preChatOnlyWasMaximized = false;
      win.setMinimumSize(800, 600);
      win.setAlwaysOnTop(false);

      // Show embedded native windows again and re-sync bounds once restored.
      setTimeout(() => {
        if (win.isDestroyed() || globalStore.isChatOnlyMode()) return;
        const contentPos = win.getContentBounds();
        globalStore.getAllEmbeddedWindowKeys().forEach(toolId => {
          nativeEmbedding.sendVisibilityViaBridge(toolId, true).catch(err => {
            logger.warn({ toolId, err: err.message }, '[App] Failed to restore embedded tool after chat-only mode');
          });
          const relBounds = globalStore.getLastRelBounds(toolId);
          const screenBounds = relBounds
            ? {
                x: relBounds.x + contentPos.x,
                y: relBounds.y + contentPos.y,
                width: relBounds.width,
                height: relBounds.height
              }
            : globalStore.getLastPanelBounds(toolId);
          if (screenBounds) {
            nativeEmbedding.repositionEmbedded(toolId, screenBounds, { skipFocus: true }).catch(err => {
              logger.warn({ toolId, err: err.message }, '[App] Failed to reposition embedded tool after chat-only mode');
            });
          }
        });
      }, wasMaximized ? 250 : 100);
    }
    return { success: true };
  });

  ipcMain.handle('document:list', (event, workspaceId) => workspaces.getDocuments(workspaceId));
  ipcMain.handle('document:search', (event, workspaceId, query) => vectorStore.search(workspaceId, query, 10));

  // Shell operations
  ipcMain.handle('shell:open-external', async (event, url) => {
    const { shell } = require('electron');
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('clipboard:read-text', () => clipboard.readText());
  ipcMain.handle('clipboard:write-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return { success: true };
  });

  // Document library management (Phase 1)
  ipcMain.handle('document:list-extended', async (event, workspaceId) => {
    try {
      const docs = await vectorStore.listDocuments(workspaceId);
      return { success: true, documents: docs };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('document:enable', async (event, workspaceId, source, enabled) => {
    try {
      const result = await vectorStore.setDocumentEnabled(workspaceId, source, enabled);
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('document:delete', async (event, workspaceId, source) => {
    try {
      const result = await vectorStore.deleteDocument(workspaceId, source);
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('document:stats', async (event, workspaceId) => {
    try {
      const stats = await vectorStore.getDocumentStats(workspaceId);
      return { success: true, stats };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('document:test-search', async (event, workspaceId, query) => {
    try {
      const results = await vectorStore.search(workspaceId, query, 10, 0.0);
      return { success: true, results };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('provider:list-models', async (event, id) => {
    try {
      const modelList = await providers.listModels(id);
      return { success: true, models: modelList || [] };
    } catch (err) {
      logger.error({ err }, '[Provider] list-models failed');
      return { success: false, error: { code: err.code || 'MODEL_FETCH_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('provider:ollama-thinking', async (_event, model) => {
    try {
      return { success: true, thinking: await providers.getOllamaThinking(model) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('provider:model-info', async (_event, providerId, model, options = {}) => {
    try {
      const info = await providers.getModelInfo(providerId, model, options || {});
      return { success: true, info };
    } catch (err) {
      return { success: false, error: { message: err.message || String(err) } };
    }
  });

  ipcMain.handle('local-models:list', async (_event, options = {}) => {
    try {
      return { success: true, models: localModelCatalog.listLocalModels(options || {}) };
    } catch (err) {
      logger.error({ err }, '[LocalModels] list failed');
      return { success: false, error: { code: 'LOCAL_MODEL_LIST_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('huggingface:search-models', async (event, options = {}) => {
    assertSenderRole(event, 'configuration', 'Hugging Face model search');
    try {
      const query = String(options.query || '').trim();
      if (!query) {
        return { success: true, models: [] };
      }

      const limit = Math.min(Math.max(Number(options.limit || 12), 1), 50);
      const url = new URL(`${HUGGING_FACE_API_BASE}/models`);
      url.searchParams.set('search', query);
      url.searchParams.set('pipeline_tag', 'text-generation');
      url.searchParams.set('sort', 'downloads');
      url.searchParams.set('direction', '-1');
      url.searchParams.set('limit', String(limit));

      const models = await fetchHuggingFaceJson(url.toString());
      return {
        success: true,
        models: (Array.isArray(models) ? models : []).map(model => ({
          id: model.id || model.modelId,
          modelId: model.modelId || model.id,
          downloads: model.downloads || 0,
          likes: model.likes || 0,
          pipelineTag: model.pipeline_tag || model.pipelineTag || '',
          tags: Array.isArray(model.tags) ? model.tags.slice(0, 12) : []
        })).filter(model => model.id)
      };
    } catch (err) {
      logger.error({ err }, '[HuggingFace] search failed');
      return { success: false, error: { code: 'HUGGINGFACE_SEARCH_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('huggingface:download-model', async (event, options = {}) => {
    assertSenderRole(event, 'configuration', 'Hugging Face model download');
    try {
      const repoId = validateHuggingFaceRepoId(options.repoId);
      const revision = String(options.revision || 'main').trim() || 'main';
      const repoUrl = `${HUGGING_FACE_API_BASE}/models/${encodePathSegments(repoId)}`;
      const metadata = await fetchHuggingFaceJson(repoUrl);
      const siblings = Array.isArray(metadata.siblings) ? metadata.siblings : [];
      const files = siblings
        .map(file => file.rfilename)
        .filter(Boolean)
        .filter(isDownloadableHuggingFaceModelFile);

      if (!files.length) {
        throw new Error('No downloadable model files were found in that Hugging Face repository.');
      }

      const snapshotRoot = huggingFaceSnapshotRoot(options.root, repoId, revision);
      let totalBytes = 0;
      for (const fileName of files) {
        const destination = safeTargetPath(snapshotRoot, fileName);
        const url = `${HUGGING_FACE_DOWNLOAD_BASE}/${encodePathSegments(repoId)}/resolve/${encodeURIComponent(revision)}/${encodePathSegments(fileName)}`;
        totalBytes += await downloadHuggingFaceFile(url, destination);
      }

      return {
        success: true,
        repoId,
        revision,
        path: snapshotRoot,
        files: files.length,
        totalBytes
      };
    } catch (err) {
      logger.error({ err }, '[HuggingFace] download failed');
      return { success: false, error: { code: 'HUGGINGFACE_DOWNLOAD_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('local-inference:status', async () => {
    try {
      return { success: true, status: await localInferenceManager.getStatus() };
    } catch (err) {
      logger.error({ err }, '[LocalInference] status failed');
      return { success: false, error: { code: 'LOCAL_INFERENCE_STATUS_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('local-inference:requirements', async (_event, workspaceConfig = {}) => {
    try {
      const provider = providers.getProvider('cohira-local') || {};
      return { success: true, requirements: localInferenceManager.checkRequirements(workspaceConfig, provider) };
    } catch (err) {
      logger.error({ err }, '[LocalInference] requirements failed');
      return { success: false, error: { code: 'LOCAL_INFERENCE_REQUIREMENTS_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('local-inference:start', async (_event, workspaceConfig = {}) => {
    try {
      const provider = providers.getProvider('cohira-local') || {};
      const runtime = await localInferenceManager.ensureRunning(workspaceConfig, provider);
      return { success: true, runtime, status: await localInferenceManager.getStatus() };
    } catch (err) {
      logger.error({ err }, '[LocalInference] start failed');
      return { success: false, error: { code: 'LOCAL_INFERENCE_START_FAILED', message: err.message || String(err) }, status: await localInferenceManager.getStatus().catch(() => ({ status: 'error' })) };
    }
  });

  ipcMain.handle('local-inference:stop', async () => {
    try {
      await localInferenceManager.stop();
      return { success: true, status: await localInferenceManager.getStatus() };
    } catch (err) {
      logger.error({ err }, '[LocalInference] stop failed');
      return { success: false, error: { code: 'LOCAL_INFERENCE_STOP_FAILED', message: err.message || String(err) } };
    }
  });

  ipcMain.handle('local-inference:test', async (_event, workspaceConfig = {}) => {
    try {
      const provider = providers.getProvider('cohira-local') || {};
      const test = await localInferenceManager.testRuntime(workspaceConfig, provider);
      return { success: true, test, status: await localInferenceManager.getStatus() };
    } catch (err) {
      logger.error({ err }, '[LocalInference] test failed');
      return { success: false, error: { code: 'LOCAL_INFERENCE_TEST_FAILED', message: err.message || String(err) }, status: await localInferenceManager.getStatus().catch(() => ({ status: 'error' })) };
    }
  });

  // ==========================================================================
  // EMBEDDER CONFIGURATION IPC HANDLERS
  // ==========================================================================

  ipcMain.handle('embedder:get-config', () => {
    try {
      return embedderManager.getConfig();
    } catch (err) {
      logger.error({ err }, '[Embedder] get-config failed');
      return { provider: 'none' };
    }
  });

  ipcMain.handle('embedder:save-config', async (event, config) => {
    try {
      assertSenderRole(event, 'configuration', 'Embedder config save');
      await embedderManager.setConfig(config);
      // Re-initialize the vector store with the new embedder
      const dbPath = path.join(userData, 'data', 'vectors.db');
      vectorStore.initSqliteStore(dbPath);
      return { success: true };
    } catch (err) {
      logger.error({ err }, '[Embedder] save-config failed');
      throw new Error(String(err));
    }
  });

  ipcMain.handle('embedder:test-connection', async (event, config) => {
    try {
      const result = await embedderManager.testConnection(config);
      return result;
    } catch (err) {
      logger.error({ err }, '[Embedder] test-connection failed');
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle('embedder:fetch-models', async (event, providerId) => {
    try {
      const models = await embedderManager.fetchModels(providerId);
      return models || [];
    } catch (err) {
      logger.error({ err, providerId }, '[Embedder] fetch-models failed');
      return [];
    }
  });

  ipcMain.handle('embedder:test-embed', async (event, text) => {
    try {
      const embedder = embedderManager.getEmbedder();
      const embedding = await embedder.embed(text);
      return { embedding, dimension: embedding.length };
    } catch (err) {
      logger.error({ err }, '[Embedder] test-embed failed');
      throw new Error(String(err));
    }
  });

  // ==========================================================================
  // VECTOR STORE IPC HANDLERS
  // ==========================================================================

  ipcMain.handle('vectorstore:stats', () => {
    try {
      const manager = vectorStore.getActiveManager();
      const stats = manager.stats();
      return { connected: !!manager, ...stats };
    } catch (err) {
      logger.error({ err }, '[VectorStore] stats failed');
      return { connected: false };
    }
  });

  ipcMain.handle('vectorstore:reindex', async () => {
    try {
      const manager = vectorStore.getActiveManager();
      const embedder = embedderManager.getEmbedder();
      
      // Read all existing documents first (before clearing)
      const allDocs = manager.getAllDocuments();
      if (allDocs.length === 0) {
        return { success: true, documentsProcessed: 0 };
      }
      
      // Clear existing embeddings
      manager.clear();
      
      // Re-embed with current provider and add back
      let count = 0;
      for (const doc of allDocs) {
        const chunks = vectorStore.chunkText(doc.text, 500, 50);
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i];
          const embedding = await embedder.embed(chunk.text);
          await manager.addDocuments(doc.workspaceId, [{
            id: `${doc.id}_chunk_${i}`,
            text: chunk.text,
            metadata: doc.metadata || {},
            source: doc.source,
            embedding
          }]);
          count++;
        }
      }
      return { success: true, documentsProcessed: count };
    } catch (err) {
      logger.error({ err }, '[VectorStore] reindex failed');
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle('vectorstore:clear', (event) => {
    try {
      assertSenderRole(event, 'configuration', 'Vector store clear');
      const manager = vectorStore.getActiveManager();
      manager.clear();
      return { success: true };
    } catch (err) {
      logger.error({ err }, '[VectorStore] clear failed');
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle('vectorstore:migrate', async () => {
    try {
      const result = await vectorStore.migrateJsonToSqlite(embedderManager.getEmbedder());
      return result;
    } catch (err) {
      logger.error({ err }, '[VectorStore] migrate failed');
      return { success: false, error: String(err), documentsMigrated: 0 };
    }
  });
}

// ============================================================================
// UDP DISCOVERY CALLBACK
// ============================================================================

globalStore.setOnToolDiscovered((toolId, pid, bounds) => {
  const svcEntry = globalStore.getService(toolId);

  // Check if tool has pending embed flag (beacon arrived before window was ready)
  if (svcEntry && svcEntry._pendingEmbed && !svcEntry.uiUrl && svcEntry.port) {
    logger.info({ toolId, port: svcEntry.port }, `[UDP Discovery] Processing deferred embed for ${toolId}`);
    delete svcEntry._pendingEmbed;
    const win = globalStore.getMainWindow();
    if (win && !win.isDestroyed()) {
      // Trigger embed now that we have a window
      nativeEmbedding.embedNativeWindow(toolId, null); // Will get bounds from lastPanelBounds
    }
    return;
  }

  // Only embed native tools that have a bridge port AND bounds
  if (svcEntry && svcEntry.port && !svcEntry.uiUrl && bounds) {
    // Respect tools that want to start undocked. svcEntry.dockedByDefault is
    // the single source of truth (seeded from manifest, overridable by user),
    // so we must NOT also check svcEntry.manifest.dockedByDefault here.
    const shouldAutoEmbed = (svcEntry.dockedByDefault !== false);
    if (!shouldAutoEmbed) {
      logger.info({ toolId }, `[UDP Discovery] Tool configured to start undocked — skipping auto-embed`);
      return;
    }
    const win = globalStore.getMainWindow();
    if (win && !win.isDestroyed()) {
      logger.info({ toolId, port: svcEntry.port }, `UDP Discovery beacon received — triggering bridge embed`);
      nativeEmbedding.embedNativeWindow(toolId, bounds);
    }
  }
});

// ============================================================================
// APP LIFECYCLE
// ============================================================================

app.whenReady().then(async () => {
  const userData = app.getPath('userData');

  // Serve local media (images) to the renderer via song-media://.
  try {
    protocol.handle(SONG_MEDIA_SCHEME, handleSongMediaRequest);
    logger.info('[Media] song-media:// protocol handler registered');
  } catch (err) {
    logger.warn({ err: err.message }, '[Media] Failed to register song-media handler');
  }

  stateManager.initUiStatePath(userData);
  stateManager.initServicesPath(userData);
  stateManager.initProvidersPath(userData);
  stateManager.initProviderSettingsPath(userData);
  stateManager.initThemePath(userData);
  secretStore.init(userData);
  embedderManager.init(userData);

  // When a display's scale factor (or bounds) changes, the window's DIP
  // dimensions change and the tool panel reflows — but the WebContentsView /
  // native tool windows keep their stale bounds and slide off the pane. Tell
  // the renderer to re-send the panel bounds so everything re-syncs.
  screen.on('display-metrics-changed', (_event, _display, changedMetrics) => {
    if (!changedMetrics || !changedMetrics.includes('scaleFactor')) return;
    logger.info({ changedMetrics }, '[App] Display scale changed — re-syncing tool panel bounds');
    BrowserWindow.getAllWindows().forEach((win) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('display:scale-changed');
      }
    });
  });

  // Initialize SQLite vector store (Phase 2)
  const { initSqliteStore } = require('./vectorStore');
  const sqliteDbPath = path.join(userData, 'data', 'vectors.db');
  initSqliteStore(sqliteDbPath);
  logger.info({ sqliteDbPath }, '[App] SQLite vector store initialized');

  try {
    usageStore.init(path.join(userData, 'data', 'usage.db'));
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to initialize usage store');
  }
  
  stateManager.loadUiState();
  
  // Restore current workspace ID from persisted UI state
  const persistedWorkspaceId = stateManager.getCurrentWorkspaceId();
  if (persistedWorkspaceId) {
    globalStore.setCurrentWorkspaceId(persistedWorkspaceId);
    logger.info('[App] Restored current workspace:', persistedWorkspaceId);
  }
  
  stateManager.loadServices();

  // No child processes survive a restart, so any persisted "running"/"launching"
  // status is stale. Reset them to "stopped" so the start/stop button reflects
  // reality (a "Start" button) instead of showing "Stop" for a dead process.
  try {
    const services = globalStore.getAllServices();
    let resetCount = 0;
    for (const [toolId, svc] of Object.entries(services)) {
      if (svc && (svc.status === 'running' || svc.status === 'launching')) {
        svc.status = 'stopped';
        resetCount++;
      }
    }
    if (resetCount > 0) {
      stateManager.saveServices();
      logger.info({ resetCount }, '[App] Reset stale running/launching tool statuses on startup');
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[App] Failed to reset stale tool statuses');
  }

  stateManager.loadProviderEndpoints();
  stateManager.loadProviderDefaultSettings();
  stateManager.loadTheme();

  // Initialize internal tools state
  const internalToolsState = require('./internalToolsState');
  internalToolsState.initialize();
  logger.info('[App] Internal tools state initialized');

  // Initialize MCP manager
  try {
    const mcpState = require('./mcpState');
    mcpState.initPath(userData);
    await mcpManager.init();
    logger.info('[App] MCP manager initialized');
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to initialize MCP manager');
  }

  // Initialize JSON-RPC manager
  try {
    const jsonRpcState = require('./jsonRpcState');
    jsonRpcState.initPath(userData);
    const jsonRpcManager = require('./jsonRpcManager');
    await jsonRpcManager.init();
    logger.info('[App] JSON-RPC manager initialized');
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to initialize JSON-RPC manager');
  }

  // Reconcile JSON-RPC endpoints against installed tools. Services were loaded
  // above and the endpoint store just initialized, so drop any tool endpoints
  // orphaned by old removal paths (endpoints without a matching service).
  try {
    const reconciliation = await toolInstaller.reconcileToolEndpoints();
    if (reconciliation && reconciliation.removed > 0) {
      logger.info({ removed: reconciliation.removed, endpointsRemoved: reconciliation.endpointsRemoved }, '[App] Reconciled orphaned tool endpoints');
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[App] Failed to reconcile tool endpoints');
  }

  // DISABLED: Auto-discovery removed - tools are now added explicitly via onboarding
  // const pluginManager = require('./pluginManager');
  // pluginManager.discoverAndRegister();
  // logger.info('[App] Plugin discovery complete');

  // Load previously installed tools from persisted services
  let installedTools = [];
  try {
    installedTools = toolInstaller.listInstalledTools ? toolInstaller.listInstalledTools() : [];
    logger.info({ count: installedTools.length }, '[App] Loaded installed tools');
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to load installed tools');
  }

  // Discover any plugins that were manually copied into the user plugins directory
  // but are not yet registered as services (e.g. Blender copied from bundled-tools).
  // This is safe: registerPlugin preserves existing service records and only fills
  // in missing launch metadata.
  try {
    const pluginManager = require('./pluginManager');
    const discovered = pluginManager.discoverAndRegister();
    if (discovered.length > 0) {
      stateManager.saveServices();
      logger.info({ count: discovered.length }, '[App] Discovered manually-copied plugins');
    }
  } catch (err) {
    logger.error({ err: err.message }, '[App] Plugin discovery failed');
  }

  // Setup workspace data path and load
  try {
    workspaces.setDataPath(path.join(userData, 'workspaces.json'));
    const loadResult = workspaces.loadFromDisk();
    logger.info({ loadResult }, '[App] Workspaces loaded from disk');
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to setup workspaces');
  }

  // Create default workspace if none exist
  let allWorkspaces = [];
  try {
    allWorkspaces = workspaces.getAllWorkspaces();
    logger.info({ count: allWorkspaces.length }, '[App] Workspace count');
  } catch (err) {
    logger.error({ err: err.message }, '[App] Failed to get workspaces');
  }
  
  if (!allWorkspaces || allWorkspaces.length === 0) {
    logger.info('[App] Creating default workspace');
    try {
      workspaces.createWorkspace('Default', { provider: 'ollama', model: '' });
    } catch (err) {
      logger.error({ err: err.message }, '[App] Failed to create default workspace');
    }
  }

  // Register IPC handlers BEFORE creating windows
  registerAllIpcHandlers();
  logger.info('[App] IPC handlers registered');

  // Register WebContentsView IPC handlers (replaces deprecated <webview> tag)
  webViewManager.registerIpc();
  logger.info('[App] WebViewManager IPC handlers registered');

  // Initialize tool IPC handlers after app is ready
  const { initToolIpc } = require('./toolManager');
  initToolIpc();
  logger.info('[App] Tool IPC handlers initialized');

  // Register venv-manager IPC handlers
  venvManager.registerVenvIpc();
  logger.info('[App] Venv IPC handlers registered');

  // Ensure shared venv exists (auto-create if needed)
  const venvResult = venvManager.ensureVenvExists();
  if (venvResult.success) {
    logger.info({ pythonPath: venvResult.pythonPath }, '[App] Shared venv ready');
  } else {
    logger.error({ error: venvResult.error }, '[App] Failed to setup shared venv');
  }

  // Tools are not preloaded. Users install the ones they want from the public
  // tools folder (see TOOLS_URL in src/renderer/config/toolsTab.js) via the
  // External Tools tab, or by dropping a .songtool file on the window.

  // Register plugin-manager IPC handlers
  const { registerPluginIpc } = require('./pluginManager');
  registerPluginIpc();
  logger.info('[App] Plugin IPC handlers registered');
  
  const initStatus = await networkManager.init(ipcMain);
  
  if (initStatus.errors.length > 0) {
    logger.error({ errors: initStatus.errors }, '[App] Initialization completed with errors');
  }
  
  windowManager.createWindow(nativeEmbedding);
  if (smokeTestDir) {
    const smokeWindow = globalStore.getMainWindow();
    smokeWindow.webContents.once('did-fail-load', (_event, code, description) => {
      console.error(`[smoke] Main window failed to load: ${code} ${description}`);
      app.exit(1);
    });
    smokeWindow.webContents.once('did-finish-load', () => {
      fs.writeFileSync(path.join(smokeTestDir, 'ready'), 'ready');
      app.exit(0);
    });
  }

  // Handle a `.songtool` file passed on first launch (e.g. double-click when
  // the app was not already running). On macOS this arrives via 'open-file';
  // on Windows/Linux it is present in process.argv.
  const launchPkg = process.argv.find((a) => a && a.toLowerCase().endsWith(TOOL_PACKAGE_EXTENSION));
  if (launchPkg) {
    installDroppedToolPackage(launchPkg);
  }
  
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      windowManager.createWindow(nativeEmbedding);
    }
  });
}); // Close app.whenReady().then() block

// ============================================================================
// APP LIFECYCLE
// ============================================================================

// Suppress G_MESSAGES_DEBUG for the whole process (before any GTK-touching
// subprocess is spawned) to prevent Chromium GTK3's GSignal handler-mismatch
// noise from corrupting the compositor event loop.
process.env.G_MESSAGES_DEBUG = '';

// Invalidate all active-cleanup timers on quit so stale schedules do not fire.
let activeCleanupTimer = null;

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') { app.quit(); }
});

app.on('renderer-process-crashed', () => {
  activeCleanupTimer = setTimeout(() => {
    const w = BrowserWindow.getAllWindows().find(x => !x.isDestroyed());
    if (w) w.reload();
    activeCleanupTimer = null;
  }, 500);
});

app.on('render-process-gone', (_event, details, p) => {
  if (p?.wereWaitingForDebugger) return; // developer is already looking at it
  activeCleanupTimer = setTimeout(() => {
    const w = BrowserWindow.getAllWindows().find(x => !x.isDestroyed());
    if (w) w.reload();
    activeCleanupTimer = null;
  }, 500);
});

// Standard signal forwarding
process.on('SIGINT',  () => { logger.info('[Signals] SIGINT'); });
process.on('SIGTERM', () => { logger.info('[Signals] SIGTERM'); });
process.on('SIGHUP',  () => { logger.info('[Signals] SIGHUP'); });

// Guarded will-quit — every cleanup call wrapped individually so one
// failure does not block or abort the whole shutdown sequence.
app.on('will-quit', () => {
  try { activeCleanupTimer && clearTimeout(activeCleanupTimer); activeCleanupTimer = null; } catch (_) {}
  try { validation.validateActiveTool(); } catch (_) {}

  // Flush pending workspace saves to disk
  try { workspaces.flushToDisk(); } catch (_) {}

  // Network services
  try { networkManager.stopOrchestratorServer(); } catch (_) {}

  // WebContentsView cleanup
  try { webViewManager.destroy(); } catch (_) {}
  try { researchBrowser.browser.destroy(); } catch (_) {}
  try { localMedia.clear(); } catch (_) {}

  // Process management
  try { globalStore.killAllProcesses(); } catch (_) {}

  // MCP manager shutdown
  try { mcpManager.shutdown(); } catch (_) {}

  // Cohira-managed local inference runtime
  try { localInferenceManager.stop(); } catch (_) {}

  // JSON-RPC manager shutdown
  try {
    const jsonRpcManager = require('./jsonRpcManager');
    jsonRpcManager.shutdown();
  } catch (_) {}

  // Native embeddings
  try {
    (globalStore.getAllEmbeddedWindowKeys() || []).forEach(toolId => {
      try { nativeEmbedding.releaseNativeWindow(toolId); } catch (_) {}
    });
  } catch (_) {}

  // Manifest cache
  try { globalStore.clearManifestCache(); } catch (_) {}

  try { logger.info('[App] Shutdown complete'); } catch (_) {}
});

// ============================================================================
// EXPORTS (for testing/debugging)
// ============================================================================

module.exports = {
  init: networkManager.init,
  validateActiveTool: validation.validateActiveTool,
  validateJsonRpcEndpoint: validation.validateJsonRpcEndpoint
};
