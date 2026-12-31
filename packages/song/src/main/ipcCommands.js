/**
 * @file IPC command routing.
 * @description Main process handler for renderer IPC commands.
 * Pure routing logic — no UI, no state mutation.
 */

// ============================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { codes, result } = require('./errorCodes');
const { logger } = require('./logger');
const globalStore = require('./globalStore');
const stateManager = require('./stateManager');
const nativeEmbedding = require('./nativeEmbedding');
const workspaces = require('./workspaces');
const ipcSync = require('./ipcSync');
const codeview = require('./codeview');

/**
 * Register IPC command handlers with the main process ipcMain.
 * This split allows ipcCommands to work without directly requiring
 * electron (which can resolve to a path string in some environments).
 *
 * @param {Object} ipcMain - Electron's ipcMain module from main process
 */
function registerIpcHandlers(ipcMain) {

// ============================================
// ACTIVE TOOL INFO (JSON-RPC aware)
// ============================================

/**
 * Handle 'get-active-tool-info' IPC command.
 *
 * @param {Event} event - IPC event from Renderer
 * @returns {Object} Active tool information
 */
ipcMain.handle('get-active-tool-info', () => {
  const activeTool = globalStore.getActiveTool();
  if (!activeTool) {
    return { active: false };
  }

  return {
    active: true,
    toolId: activeTool.toolId,
    port: activeTool.port,
    connected: true
  };
});

  /**
   * Handle 'ipc:get-state' IPC command - returns current services and active tool.
   *
   * @param {Event} event - IPC event from Renderer
   * @returns {Object} Current state with services and activeTool
   */
  ipcMain.handle('ipc:get-state', () => {
    const services = globalStore.getAllServices();
    const servicesList = Object.entries(services).map(([toolId, info]) => ({
      toolId,
      port: info.port || null,
      status: info.status || 'unknown',
      manifest: info.manifest || null
    }));

    return {
      services: servicesList,
      activeTool: globalStore.getActiveTool() || null,
      currentWorkspaceId: globalStore.getCurrentWorkspaceId() || null
    };
  });

  /**
   * Handle 'workspace:get-active' IPC command - gets the current workspace ID.
   *
   * @param {Event} event - IPC event from Renderer
   * @returns {Object} Current workspace ID or null
   */
  ipcMain.handle('workspace:get-active', () => {
    return globalStore.getCurrentWorkspaceId();
  });

  /**
   * Handle 'workspace:set-current' IPC command - sets the current workspace ID.
   *
   * @param {Event} event - IPC event from Renderer
   * @param {string} workspaceId - The current workspace ID
   * @returns {Object} Success status
   */
  ipcMain.handle('workspace:set-current', (event, workspaceId) => {
    const previousWorkspaceId = globalStore.getCurrentWorkspaceId();

    // ── Per-tab active tool (Phase 1) ─────────────────────────────────────
    // Bind the external tool to the workspace it was active on, so switching
    // tabs stashes the leaving tab's tool and restores the entering tab's.
    let outgoingToolId = null;
    if (previousWorkspaceId && previousWorkspaceId !== workspaceId) {
      const outgoingTool = globalStore.getActiveTool();
      outgoingToolId = outgoingTool ? outgoingTool.toolId : null;
      workspaces.updateWorkspace(previousWorkspaceId, {
        activeToolId: outgoingToolId
      });
    }

    globalStore.setCurrentWorkspaceId(workspaceId);
    stateManager.setCurrentWorkspaceId(workspaceId);

    if (workspaceId && workspaceId !== previousWorkspaceId) {
      const ws = workspaces.getWorkspace(workspaceId);
      const toolId = ws && ws.activeToolId;

      // Hide outgoing tab's embedded native window so it does not float over
      // the newly selected tab.
      if (outgoingToolId && outgoingToolId !== toolId && globalStore.getEmbeddedWindow(outgoingToolId)) {
        nativeEmbedding.sendVisibilityViaBridge(outgoingToolId, false).catch(err => {
          logger.warn({ toolId: outgoingToolId, err: err.message }, '[IPC Commands] Failed to hide outgoing native tool');
        });
      }

      if (toolId) {
        const svc = globalStore.getService(toolId);
        if (svc) {
          // Reconstruct the active-tool object the renderer expects, then route
          // through the normal setActiveTool pipeline so the webview/native
          // panel + selector re-render exactly as on a manual selection.
          const manifest = svc.manifest || stateManager.getManifest(toolId) || {};
          ipcSync.setActiveTool({
            toolId,
            port: svc.port ?? null,
            manifest,
            uiUrl: svc.uiUrl ?? null,
            mirrorUrl: svc.mirrorUrl ?? null
          });

          // If the entering tab's native tool is already embedded, show it
          // again and re-sync its bounds (unless chat-only mode is active).
          if (globalStore.getEmbeddedWindow(toolId) && !globalStore.isChatOnlyMode()) {
            nativeEmbedding.sendVisibilityViaBridge(toolId, true).catch(err => {
              logger.warn({ toolId, err: err.message }, '[IPC Commands] Failed to show incoming native tool');
            });
            const bounds = globalStore.getLastPanelBounds(toolId);
            if (bounds) {
              nativeEmbedding.repositionEmbedded(toolId, bounds, { skipFocus: true }).catch(err => {
                logger.warn({ toolId, err: err.message }, '[IPC Commands] Failed to reposition incoming native tool');
              });
            }
          }
        } else {
          // Tool no longer registered (uninstalled/removed): clear it.
          ipcSync.setActiveTool(null);
        }
      } else {
        ipcSync.setActiveTool(null);
      }
    }

    return { success: true };
  });

  /**
   * Handle 'native:detach' IPC command - detaches a native tool window.
   * Shows title bar and disables always-on-top.
   *
   * @param {Event} event - IPC event from Renderer
   * @param {string} toolId - The tool identifier
   * @returns {Object} Success status
   */
  ipcMain.handle('native:detach', async (event, toolId) => {
    try {
      await nativeEmbedding.sendDecorationsViaBridge(toolId, false);
      await nativeEmbedding.sendAlwaysOnTopViaBridge(toolId, false);
      logger.info({ toolId }, '[IPC Commands] Native tool detached');
      return { success: true };
    } catch (err) {
      logger.error({ toolId, err: err.message }, '[IPC Commands] Failed to detach native tool');
      return { success: false, error: err.message };
    }
  });

  /**
   * Handle 'native:redock' IPC command - re-docks a native tool window.
   * Re-embeds the window into the Song panel.
   *
   * @param {Event} event - IPC event from Renderer
   * @param {string} toolId - The tool identifier
   * @param {Object} bounds - Panel bounds
   * @returns {Object} Success status
   */
  ipcMain.handle('native:redock', async (event, toolId, bounds) => {
    try {
      await nativeEmbedding.embedNativeWindow(toolId, bounds);
      logger.info({ toolId }, '[IPC Commands] Native tool re-docked');
      return { success: true };
    } catch (err) {
      logger.error({ toolId, err: err.message }, '[IPC Commands] Failed to re-dock native tool');
      return { success: false, error: err.message };
    }
  });

/**
 * Handle 'browse-directory' IPC command - opens a directory picker dialog.
 *
 * @param {Event} event - IPC event from Renderer
 * @returns {Object} Selected directory path or error
 */
ipcMain.handle('browse-directory', async (_event, options = {}) => {
  const { dialog } = require('electron');

  try {
    const requestedDefaultPath = expandHomePath(options.defaultPath || process.cwd());
    const defaultPath = fs.existsSync(requestedDefaultPath) ? requestedDefaultPath : os.homedir();
    const properties = ['openDirectory', 'createDirectory'];
    if (options.showHiddenFiles) {
      properties.push('showHiddenFiles');
    }
    const result = await dialog.showOpenDialog({
      properties,
      title: options.title || 'Select Working Directory',
      defaultPath
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }

    return { path: result.filePaths[0] };
  } catch (err) {
    logger.error({ err: err.message }, '[IPC Commands] Browse directory failed');
    throw err;
  }
});

function expandHomePath(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

/**
 * Handle 'browse-file' IPC command - opens a file picker dialog.
 *
 * @param {Event} event - IPC event from Renderer
 * @param {Object} options - Optional title and filters
 * @returns {Object} Selected file path or cancel state
 */
ipcMain.handle('browse-file', async (_event, options = {}) => {
  const { dialog } = require('electron');

  try {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      title: options.title || 'Select File',
      defaultPath: options.defaultPath || process.cwd(),
      filters: Array.isArray(options.filters) ? options.filters : [{ name: 'All Files', extensions: ['*'] }]
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }

    return { path: result.filePaths[0] };
  } catch (err) {
    logger.error({ err: err.message }, '[IPC Commands] Browse file failed');
    throw err;
  }
});

  /**
   * Let the user open text files in CodeView, returning paths for unsupported formats.
   */
  ipcMain.handle('document:open-in-codeview', async (_event, droppedPaths) => {
    let filePaths = droppedPaths;
    if (filePaths !== undefined && !Array.isArray(filePaths)) {
      return { error: 'Dropped file paths must be provided as a list.' };
    }

    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      const { dialog } = require('electron');
      const pickResult = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        title: 'Open Documents in CodeView',
        filters: [
          {
            name: 'Text and code files',
            extensions: codeview.getSupportedTextExtensions().map(extension => extension.slice(1))
          },
          { name: 'All Files', extensions: ['*'] }
        ]
      });

      if (pickResult.canceled || pickResult.filePaths.length === 0) {
        return { canceled: true, files: [] };
      }

      filePaths = pickResult.filePaths;
    }

    const crypto = require('crypto');
    const files = [];

    for (const selectedPath of filePaths) {
      const filePath = path.resolve(selectedPath);
      const fileName = path.basename(filePath);

      try {
        const stats = fs.statSync(filePath);
        if (!stats.isFile()) {
          files.push({ fileName, path: filePath, error: 'Selected path is not a file' });
          continue;
        }

        const file = {
          fileName,
          path: filePath,
          sizeBytes: stats.size,
          opened: false
        };

        if (codeview.isSupportedTextFile(filePath)) {
          const existing = codeview.cv_list_workspaces().workspaces
            .map(name => codeview.cv_info(name))
            .find(info => info.success && info.path === filePath);
          const codeViewName = existing?.name ||
            `document-${path.basename(filePath, path.extname(filePath)).replace(/[^a-zA-Z0-9_-]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
          const opened = existing || codeview.cv_open(codeViewName, filePath);

          if (!opened.success) {
            files.push({ ...file, error: opened.error || 'Could not open file in CodeView' });
            continue;
          }

          file.opened = true;
          file.codeViewName = codeViewName;
        }

        files.push(file);
      } catch (err) {
        logger.error({ err: err.message, file: filePath }, '[Document Open] Failed to open selected file');
        files.push({ fileName, path: filePath, error: err.message });
      }
    }

    return { files };
  });

  /**
   * Handle 'document:upload' IPC command - opens file picker, processes documents,
   * stores chunks+embeddings in vector store.
   *
   * @param {Event} event - IPC event from Renderer
   * @param {string} workspaceId - Target workspace
   * @returns {Object} Per-file results with chunk counts and errors
   */
  ipcMain.handle('document:upload', async (event, workspaceId) => {
    const { dialog } = require('electron');
    const fs = require('fs');
    const path = require('path');
    const { processor } = require('./documentProcessor');
    const { codes, result } = require('./errorCodes');

    if (!workspaceId) {
      return result(codes.INVALID_INPUT, 'No workspace selected');
    }

    // Open file picker — multi-select, common document types
    const pickResult = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      title: 'Upload Documents',
      filters: [
        { name: 'Documents', extensions: ['pdf', 'txt', 'docx', 'csv', 'md', 'html', 'htm'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (pickResult.canceled || pickResult.filePaths.length === 0) {
      return { canceled: true };
    }

    const filePaths = pickResult.filePaths;
    const perFileResults = [];

    // Process each file sequentially to avoid embedding rate limits
    for (const filePath of filePaths) {
      try {
        const buffer = fs.readFileSync(filePath);
        const fileName = path.basename(filePath);

        // Extract text and chunk
        const processed = await processor.process(buffer, {
          fileName,
          generateEmbeddings: true
        });

        if (!processed.success) {
          perFileResults.push({
            fileName,
            success: false,
            error: processed.message || 'Could not extract text'
          });
          continue;
        }

        // Store chunks as documents in the vector store
        const { addDocuments } = require('./vectorStore');
        const docs = processed.chunks.map((chunk, i) => ({
          id: `${fileName}_${i}`,
          content: chunk.text || chunk,
          embedding: processed.embeddings ? processed.embeddings[i] : null,
          source: fileName,
          metadata: {
            ...processed.metadata,
            chunkIndex: i,
            totalChunks: processed.chunks.length
          }
        }));

        await addDocuments(workspaceId, docs);

        perFileResults.push({
          fileName,
          success: true,
          chunks: processed.chunkCount,
          words: processed.wordCount,
          type: processed.type
        });

        logger.info({ fileName, chunks: processed.chunkCount }, '[Document Upload] Stored successfully');
      } catch (err) {
        logger.error({ err: err.message, file: filePath }, '[Document Upload] Error processing file');
        perFileResults.push({
          fileName: path.basename(filePath),
          success: false,
          error: err.message
        });
      }
    }

    return {
      total: filePaths.length,
      uploaded: perFileResults.filter(r => r.success).length,
      failed: perFileResults.filter(r => !r.success).length,
      files: perFileResults
    };
  });
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  registerIpcHandlers
};
