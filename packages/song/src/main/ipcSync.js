/**
 * @file IPC state sync — main-to-renderer event emission.
 * @description Provides functions to emit state change events from the main
 * process to all renderer windows via webContents.send().
 */

const { BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');
const globalStore = require('./globalStore');
const codeview = require('./codeview');
const toolNotes = require('./toolNotes');

// ============================================================================
// TEXT FILE EXTENSIONS — Whitelist for tooldocs auto-loading
// ============================================================================
const TEXT_EXTENSIONS = new Set([
  '.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.xml', '.cfg', '.ini', '.conf',
  '.py', '.js', '.ts', '.jsx', '.tsx', '.html', '.css', '.scss', '.sass', '.less',
  '.sh', '.bash', '.zsh', '.fish', '.rb', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.hpp',
  '.cs', '.swift', '.kt', '.scala', '.r', '.lua', '.sql', '.graphql', '.proto',
  '.env', '.gitignore', '.editorconfig', '.dockerfile', '.makefile', '.cmake', '.gradle',
  '.properties', '.plist', '.bat', '.cmd', '.ps1', '.vbs', '.ahk'
]);

// ============================================================================
// IPC STATE SYNC — Main-to-Renderer Event Emission
// ============================================================================
// This module provides functions to emit state change events from the Main
// process to all Renderer windows. Call these functions whenever global state
// changes to keep all Renderers in sync.
// ============================================================================

/**
 * Emit 'active-tool-changed' event to all windows
 * Called when globalStore._activeTool is updated
 * @param {Object|null} activeTool - The new active tool state {toolId, port, manifest} or null
 */
function emitActiveToolChanged(activeTool) {
  const svc = activeTool ? globalStore.getService(activeTool.toolId) : null;
  const payload = {
    workspaceId: globalStore.getCurrentWorkspaceId(),
    id: activeTool?.toolId || null,
    port: activeTool?.port ?? null,
    type: activeTool?.type ?? null,
    manifest: activeTool?.manifest || {},
    uiUrl: activeTool?.uiUrl ?? null,
    mirrorUrl: activeTool?.mirrorUrl ?? null,
    chatOnlyOnActivate: (svc && svc.chatOnlyOnActivate) || (activeTool?.chatOnlyOnActivate ?? false)
  };
  
  logger.info({ id: payload?.id || null }, `[IPC Sync] Emitting active-tool-changed`);
  
  BrowserWindow.getAllWindows().forEach(window => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send('active-tool-changed', payload);
    }
  });
}

/**
 * Load documentation files from {workingDir}/tooldocs/ into CodeView workspaces.
 * @param {string} toolId - The tool identifier
 * @param {string} workingDir - The tool's working directory
 * @returns {{opened: Array<{name:string,path:string,lineCount:number}>, summary: string|null}}
 */
function loadToolDocs(toolId, workingDir) {
  if (!workingDir || !toolId) return { opened: [], summary: null };

  const tooldocsPath = path.join(workingDir, 'tooldocs');
  if (!fs.existsSync(tooldocsPath)) {
    return { opened: [], summary: null };
  }

  const stats = fs.statSync(tooldocsPath);
  if (!stats.isDirectory()) {
    return { opened: [], summary: null };
  }

  const opened = [];

  try {
    const allPaths = fs.readdirSync(tooldocsPath, { recursive: true });
    const files = allPaths.filter(f => {
      const fullPath = path.join(tooldocsPath, f);
      try {
        return fs.statSync(fullPath).isFile();
      } catch {
        return false;
      }
    });

    // Sort alphabetically for deterministic ordering
    files.sort();

    for (const relativePath of files) {
      const ext = path.extname(relativePath).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) continue;

      const fullPath = path.join(tooldocsPath, relativePath);
      // Workspace name: tool-{toolId}-{relativePath-with-dashes}
      const workspaceName = `tool-${toolId}-${relativePath.replace(/[\\/]/g, '-')}`;

      try {
        const result = codeview.cv_open(workspaceName, fullPath);
        if (result && result.success) {
          opened.push({
            name: workspaceName,
            path: fullPath,
            lineCount: result.lineCount || 0
          });
          logger.info({ toolId, workspaceName, path: fullPath }, `[IPC Sync] Loaded tooldoc into CodeView`);
        } else {
          logger.warn({ toolId, workspaceName, path: fullPath, result }, `[IPC Sync] Failed to load tooldoc into CodeView`);
        }
      } catch (err) {
        logger.error({ toolId, workspaceName, path: fullPath, err: err.message }, `[IPC Sync] Error loading tooldoc`);
      }
    }
  } catch (err) {
    logger.error({ toolId, path: tooldocsPath, err: err.message }, `[IPC Sync] Error scanning tooldocs directory`);
  }

  if (opened.length === 0) {
    return { opened: [], summary: null };
  }

  const summary = `${opened.length} documentation file${opened.length > 1 ? 's' : ''} auto-loaded into CodeView: ${opened.map(o => o.name).join(', ')}`;

  return { opened, summary };
}

/**
 * Load a tool's notes files (per-tool + global) into CodeView workspaces.
 * Creates empty templates if missing. Returns { opened, summary }.
 * @param {string} toolId - The tool identifier
 */
function loadToolNotes(toolId) {
  if (!toolId) return { opened: [], summary: null };

  const opened = [];
  const entries = [
    { key: toolId, workspace: `tool-notes-${toolId}` },
    { key: 'global', workspace: 'tool-notes-global' },
  ];

  for (const entry of entries) {
    try {
      const file = toolNotes.ensure(entry.key);
      const result = codeview.cv_open(entry.workspace, file);
      if (result && result.success) {
        const counts = toolNotes.summarize(entry.key);
        opened.push({
          name: entry.workspace,
          path: file,
          lineCount: result.lineCount || 0,
          counts
        });
        logger.info({ toolId, workspace: entry.workspace }, '[IPC Sync] Loaded tool notes into CodeView');
      }
    } catch (err) {
      logger.warn({ toolId, err: err.message }, '[IPC Sync] Failed to load tool notes');
    }
  }

  if (opened.length === 0) {
    return { opened: [], summary: null };
  }

  const summary = opened
    .map((o) => {
      const c = o.counts || {};
      return `${o.name} (${c.total || 0} notes: ${c.open || 0} open, ${c.verified || 0} verified)`;
    })
    .join(', ');

  return { opened, summary };
}

/**
 * Close (discard) all CodeView workspaces for a tool's tooldocs.
 * @param {string} toolId - The tool identifier
 */
function closeToolDocs(toolId) {
  if (!toolId) return;

  try {
    const workspaces = codeview.cv_list_workspaces();
    const prefix = `tool-${toolId}-`;
    const toClose = workspaces.filter(name => name.startsWith(prefix));

    for (const name of toClose) {
      try {
        codeview.cv_discard(name);
        logger.info({ toolId, workspaceName: name }, `[IPC Sync] Discarded tooldoc workspace`);
      } catch (err) {
        logger.warn({ toolId, workspaceName: name, err: err.message }, `[IPC Sync] Error discarding tooldoc workspace`);
      }
    }
  } catch (err) {
    logger.error({ toolId, err: err.message }, `[IPC Sync] Error listing workspaces for tooldoc cleanup`);
  }
}

/**
 * Emit 'tool-primed' event to all windows
 * Called when a tool is activated and ready to use
 * Sends detailed tool context to prime the model for tool usage
 * @param {Object} activeTool - The active tool {toolId, port, manifest}
 */
function emitToolPrimed(activeTool) {
  if (!activeTool) return;

  const manifest = activeTool.manifest || {};
  const capabilities = manifest.capabilities || [];
  const tools = manifest.tools || {};

  // Build quick start info from manifest
  let quickStart = manifest.quick_start || null;
  let preCheck = manifest.pre_check || null;

  // If no quick_start, try to build from tools
  if (!quickStart && tools.ai_helpers) {
    const helpers = tools.ai_helpers;
    const firstHelper = Object.values(helpers)[0];
    if (firstHelper) {
      quickStart = firstHelper;
    }
  }

  // Load tooldocs if available
  const service = globalStore.getService(activeTool.toolId);
  const workingDir = service?.workingDir;
  const tooldocs = workingDir ? loadToolDocs(activeTool.toolId, workingDir) : { opened: [], summary: null };

  // Open the tool's notes files in CodeView (per-tool + global), creating empty
  // templates if missing, so the model always has a place to document pitfalls.
  const notes = loadToolNotes(activeTool.toolId);

  const payload = {
    type: 'tool_primed',
    workspaceId: globalStore.getCurrentWorkspaceId(),
    toolId: activeTool.toolId,
    name: manifest.application || manifest.name || activeTool.toolId,
    port: activeTool.port,
    status: 'ready',
    capabilities: capabilities,
    quickStart: quickStart,
    preCheck: preCheck,
    description: manifest.description || '',
    version: manifest.version || '',
    engine: manifest.engine || '',
    tools: tools
  };

  // Only include tooldocs if files were actually loaded
  if (tooldocs.summary) {
    payload.tooldocs = tooldocs;
  }

  // Include the tool notes summary (workspace names + counts).
  if (notes.summary) {
    payload.toolNotes = notes;
  }

  logger.info({
    toolId: payload.toolId,
    name: payload.name,
    capabilities: capabilities.length,
    tooldocsCount: tooldocs.opened.length
  }, `[IPC Sync] Emitting tool-primed`);

  BrowserWindow.getAllWindows().forEach(window => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send('tool-primed', payload);
    }
  });
}

/**
 * Emit 'services-updated' event to all windows
 * Called when the services registry is updated
 * @param {Object} [services] - Optional services object; defaults to store
 */
function emitServicesUpdated(services) {
  const src = services || globalStore.getAllServices();
  // Convert services object to array format for easier consumption
  const servicesList = Object.entries(src).map(([toolId, info]) => ({
    toolId,
    port:          info.port,
    status:        info.status,
    manifest:      info.manifest,
    launchCommand: info.launchCommand ?? null,
    workingDir:    info.workingDir    ?? null,
    uiUrl:         info.uiUrl         ?? null,
    mirrorUrl:     info.mirrorUrl     ?? null,
    chatOnlyOnActivate: info.chatOnlyOnActivate ?? false,
    isRunning:     !!globalStore.getProcess(toolId)
  }));
  
  logger.info({ count: servicesList.length }, `[IPC Sync] Emitting services-updated`);
  
  BrowserWindow.getAllWindows().forEach(window => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send('services-updated', servicesList);
    }
  });
}

/**
 * Emit 'tool-status-updated' event to all windows
 * Called when a single tool's status changes (start/stop)
 * @param {string} toolId - The tool identifier
 * @param {string} status - The new status ('running', 'idle', 'stopped', 'error')
 * @param {Object} [extra] - Optional extra data (pid, error message, etc.)
 */
function emitToolStatusUpdated(toolId, status, extra = {}) {
  const payload = {
    id: toolId,
    status,
    ...extra
  };
  
  logger.info({ toolId, status }, `[IPC Sync] Emitting tool-status-updated`);
  
  BrowserWindow.getAllWindows().forEach(window => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send('tool-status-updated', payload);
    }
  });
}

/**
 * Emit 'tool-redocked' event to all windows
 * Called when a detached tool's window is closed and the view is reattached to primary
 * @param {string} toolId - The tool identifier that was redocked
 */
function emitToolRedocked(toolId) {
  const payload = { toolId };
  
  logger.info({ toolId }, `[IPC Sync] Emitting tool-redocked`);
  
  BrowserWindow.getAllWindows().forEach(window => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send('tool-redocked', payload);
    }
  });
}

// ============================================================================
// STATE MUTATORS — Update state AND emit events atomically
// ============================================================================
// These functions both update global state AND emit the corresponding event.
// Use these instead of directly modifying globalStore state.
// ============================================================================

/**
 * Set the active tool and emit 'active-tool-changed'
 * Also emits 'tool-primed' to provide detailed context for model usage
 * @param {Object|null} activeTool - {toolId, port, manifest} or null
 */
function setActiveTool(activeTool) {
  const previousToolId = globalStore.getActiveTool()?.toolId;
  globalStore.setActiveTool(activeTool);

  const newToolId = activeTool?.toolId;
  if (previousToolId !== newToolId) {
    // Close previous tool's tooldocs
    if (previousToolId) {
      closeToolDocs(previousToolId);
    }

    emitActiveToolChanged(activeTool);

    // Emit tool-primed event to provide detailed context
    // This helps the model understand the tool's capabilities
    if (activeTool) {
      emitToolPrimed(activeTool);
    }
  }
}

/**
 * Update a service entry and emit 'services-updated'
 * @param {string} toolId - The tool identifier
 * @param {Object} updates - Partial update object (manifest, port, status)
 */
function updateService(toolId, updates) {
  const existing = globalStore.getService(toolId) || {};
  const before = existing.launchCommand;
  Object.assign(existing, updates);
  globalStore.setService(toolId, existing);
  const after = existing.launchCommand;
  if (before !== after) {
    const stack = new Error().stack.split('\n').slice(1, 4).join(' | ');
    logger.warn({ toolId, before, after, stack }, `[ipcSync:updateService] launchCommand CHANGED`);
  }
  emitServicesUpdated();
}

/**
 * Register a new service and emit 'services-updated'
 * @param {string} toolId - The tool identifier
 * @param {Object} manifest - The tool manifest
 * @param {number} [port] - Optional port number
 */
function registerService(toolId, manifest, port = null) {
  const existing = globalStore.getService(toolId) || {};
  globalStore.setService(toolId, {
    launchCommand: existing.launchCommand ?? null,
    workingDir:    existing.workingDir    ?? null,
    uiUrl:         existing.uiUrl         ?? null,
    env:           existing.env           ?? manifest.env ?? {},
    manifest,
    port,
    status: 'idle'
  });
  emitServicesUpdated();
}

/**
 * Remove a service and emit 'services-updated'
 * @param {string} toolId - The tool identifier
 */
function unregisterService(toolId) {
  globalStore.removeService(toolId);
  
  // Clear active tool if this was the active one
  if (globalStore.isActiveTool(toolId)) {
    globalStore.setActiveTool(null);
    emitActiveToolChanged(null);
  }
  
  emitServicesUpdated();
}

/**
 * Update a tool's status and emit 'tool-status-updated'
 * @param {string} toolId - The tool identifier
 * @param {string} status - The new status
 * @param {Object} [extra] - Optional extra data
 */
function setToolStatus(toolId, status, extra = {}) {
  globalStore.setServiceStatus(toolId, status);
  emitToolStatusUpdated(toolId, status, extra);
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Event emitters
  emitActiveToolChanged,
  emitServicesUpdated,
  emitToolStatusUpdated,
  emitToolRedocked,
  emitToolPrimed,
  
  // State mutators (update + emit)
  setActiveTool,
  updateService,
  registerService,
  unregisterService,
  setToolStatus
};
