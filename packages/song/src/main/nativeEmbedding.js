/**
 * @file Native embedding module — JSON-RPC bridge.
 * @description Universal native window embedding for non-web tools (Qt/Tk/wx).
 * Uses JSON-RPC 2.0 methods for window control instead of raw TCP code injection.
 */

// ============================================
const { logger } = require('./logger');
const globalStore = require('./globalStore');
const jsonRpcManager = require('./jsonRpcManager');
const electronBridge = require('./electronBridge');

// ============================================================================
// JSON-RPC WINDOW CONTROL
// ============================================================================

/**
 * Send a window positioning command to a tool via JSON-RPC.
 * Calls `window.set_position` method on the endpoint.
 */
async function sendPositionViaBridge(toolId, bounds) {
  if (globalStore.isChatOnlyMode()) {
    logger.debug({ toolId }, '[Native Embed] Skipping position — chat-only mode active');
    return false;
  }

  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    logger.warn({ toolId }, '[Native Embed] No JSON-RPC endpoint for tool');
    return false;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    return electronBridge.reposition(toolId, bounds);
  }

  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const w = Math.max(1, Math.round(bounds.width));
  const h = Math.max(1, Math.round(bounds.height));

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.set_position', {
      x, y, width: w, height: h
    });
    if (result.success) {
      logger.info({ toolId, bounds }, '[Native Embed] Positioned via JSON-RPC');
      return true;
    }
    logger.warn({ toolId, error: result.error }, '[Native Embed] Position JSON-RPC failed');
    return false;
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Native Embed] Positioning failed');
    return false;
  }
}

/**
 * Hide or show window decorations (title bar) via JSON-RPC.
 * Calls `window.set_decorations` method.
 */
async function sendDecorationsViaBridge(toolId, hideTitles) {
  if (globalStore.isChatOnlyMode()) {
    logger.debug({ toolId }, '[Native Embed] Skipping decorations — chat-only mode active');
    return false;
  }

  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    logger.warn({ toolId }, '[Native Embed] No JSON-RPC endpoint for decoration control');
    return false;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    return electronBridge.sendDecorations(toolId, hideTitles);
  }

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.set_decorations', {
      hidden: !!hideTitles
    });
    if (result.success) {
      logger.info({ toolId, hideTitles }, '[Native Embed] Decorations set via JSON-RPC');
      return true;
    }
    logger.warn({ toolId, error: result.error }, '[Native Embed] Decoration JSON-RPC failed');
    return false;
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Native Embed] Decoration control failed');
    return false;
  }
}

/**
 * Set or clear always-on-top flag via JSON-RPC.
 * Calls `window.set_always_on_top` method.
 */
async function sendAlwaysOnTopViaBridge(toolId, enabled) {
  if (globalStore.isChatOnlyMode()) {
    logger.debug({ toolId }, '[Native Embed] Skipping always-on-top — chat-only mode active');
    return false;
  }

  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    return false;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    return electronBridge.setAlwaysOnTop(toolId, enabled);
  }

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.set_always_on_top', {
      enabled: !!enabled
    });
    if (result.success) {
      logger.info({ toolId, enabled }, '[Native Embed] Always-on-top set via JSON-RPC');
      return true;
    }
    logger.warn({ toolId, error: result.error }, '[Native Embed] Always-on-top JSON-RPC failed');
    return false;
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Native Embed] Always-on-top update failed');
    return false;
  }
}

/**
 * Show or hide an embedded tool window via JSON-RPC (optional capability).
 * Calls `window.set_visible` for native tools, or `window:setVisible` for Electron tools.
 * Tools that do not implement this method are ignored gracefully.
 */
async function sendVisibilityViaBridge(toolId, visible) {
  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    return false;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    const res = await electronBridge.sendWindowCommand(toolId, 'window:setVisible', { visible: !!visible }, 3000);
    return !!res?.success;
  }

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.set_visible', {
      visible: !!visible
    });
    if (result.success) {
      logger.debug({ toolId, visible: !!visible }, '[Native Embed] Visibility set via JSON-RPC');
      return true;
    }
    const errMsg = String(result.error || '');
    if (errMsg.toLowerCase().includes('method not found')) {
      logger.debug({ toolId }, '[Native Embed] window.set_visible not supported by tool');
    } else {
      logger.warn({ toolId, error: result.error }, '[Native Embed] Visibility JSON-RPC failed');
    }
    return false;
  } catch (err) {
    const errMsg = String(err.message || '');
    if (errMsg.toLowerCase().includes('method not found')) {
      logger.debug({ toolId }, '[Native Embed] window.set_visible not supported by tool');
    } else {
      logger.warn({ toolId, err: err.message }, '[Native Embed] Visibility update failed');
    }
    return false;
  }
}

/**
 * Minimize or restore an embedded tool window via JSON-RPC (optional capability).
 * Calls `window.set_minimized` for native tools; if the tool does not implement
 * it, falls back to `sendVisibilityViaBridge(toolId, !minimized)`.
 */
async function sendMinimizedViaBridge(toolId, minimized) {
  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    return false;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    return sendVisibilityViaBridge(toolId, !minimized);
  }

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.set_minimized', {
      minimized: !!minimized
    });
    if (result.success) {
      logger.debug({ toolId, minimized: !!minimized }, '[Native Embed] Minimized state set via JSON-RPC');
      return true;
    }
    const errMsg = String(result.error || '');
    if (errMsg.toLowerCase().includes('method not found')) {
      logger.debug({ toolId }, '[Native Embed] window.set_minimized not supported — falling back to window.set_visible');
      return sendVisibilityViaBridge(toolId, !minimized);
    }
    logger.warn({ toolId, error: result.error }, '[Native Embed] Minimize JSON-RPC failed');
    return false;
  } catch (err) {
    const errMsg = String(err.message || '');
    if (errMsg.toLowerCase().includes('method not found')) {
      logger.debug({ toolId }, '[Native Embed] window.set_minimized not supported — falling back to window.set_visible');
      return sendVisibilityViaBridge(toolId, !minimized);
    }
    logger.warn({ toolId, err: err.message }, '[Native Embed] Minimize update failed');
    return false;
  }
}

/**
 * Query a native tool window's state via JSON-RPC (optional capability).
 * Calls `window.get_state`. Returns the state object or null if unsupported/failed.
 */
async function getWindowStateViaBridge(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    return null;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    return null;
  }

  try {
    const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.get_state', {});
    if (result && result.success) {
      // executeTool() stringifies the JSON-RPC result into a string, so parse
      // it back before inspecting it.
      let payload = result.result;
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch { return null; }
      }
      if (!payload || typeof payload !== 'object') return null;
      // FreeCAD nests the state under `result` ({ success, result: {...} });
      // Spyder returns it flat ({ success, visible, minimized, ... }).
      return (payload.success && payload.result) ? payload.result : payload;
    }
    return null;
  } catch (err) {
    logger.debug({ toolId, err: err.message }, '[Native Embed] window.get_state unavailable');
    return null;
  }
}

// ============================================================================
// EMBED/RELEASE FUNCTIONS
// ============================================================================

/**
 * Embed a tool's native window into the Song panel area.
 * Uses JSON-RPC `window.embed` method for atomic setup.
 */
async function embedNativeWindow(toolId, bounds) {
  if (globalStore.isChatOnlyMode()) {
    logger.debug({ toolId }, '[Native Embed] Skipping embed — chat-only mode active');
    return;
  }

  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) {
    logger.warn({ toolId }, '[Native Embed] No JSON-RPC endpoint for tool');
    return;
  }

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    const effectiveBounds = bounds || globalStore.getLastPanelBounds(toolId);
    if (effectiveBounds) {
      await electronBridge.embed(toolId, effectiveBounds);
    }
    return;
  }

  let effectiveBounds = bounds || globalStore.getLastPanelBounds(toolId);
  if (!effectiveBounds) {
    const mainWin = globalStore.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      const contentBounds = mainWin.getContentBounds();
      effectiveBounds = {
        x: contentBounds.x,
        y: contentBounds.y,
        width: Math.max(1, contentBounds.width - 360),
        height: contentBounds.height
      };
    }
  }

  if (!effectiveBounds || effectiveBounds.width <= 0 || effectiveBounds.height <= 0) {
    logger.warn({ toolId }, '[Native Embed] Invalid bounds, cannot embed');
    return;
  }

  const x = Math.round(effectiveBounds.x);
  const y = Math.round(effectiveBounds.y);
  const w = Math.max(1, Math.round(effectiveBounds.width));
  const h = Math.max(1, Math.round(effectiveBounds.height));

  const maxAttempts = 40;
  let attempts = 0;
  let success = false;
  let positioned = false;

  while (attempts < maxAttempts && !success) {
    try {
      const result = await jsonRpcManager.executeTool(svc.endpointId, 'window.embed', {
        x, y, width: w, height: h,
        frameless: true,
        alwaysOnTop: true
      });

      if (result.success) {
        success = true;
        positioned = true;
        break;
      }

      logger.error({ toolId, error: result.error, attempt: attempts }, '[Native Embed] Embed JSON-RPC error');
      attempts++;
      await new Promise(r => setTimeout(r, 500));
    } catch (err) {
      logger.warn({ toolId, err: err.message, attempt: attempts }, '[Native Embed] Retry...');
      attempts++;
      await new Promise(r => setTimeout(r, 500));
    }
  }

  if (success) {
    globalStore.setEmbeddedWindow(toolId, { bridge: true, bounds: effectiveBounds, positioned });
    logger.info({ toolId, positioned }, '[Native Embed] Successfully embedded');

    const mainWin = globalStore.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.focus();
    }
  } else {
    logger.warn({ toolId }, '[Native Embed] Failed after max attempts');
  }

  const win = globalStore.getMainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('tool:native-embedded', { toolId, success, positioned });
  }
}

/**
 * Release an embedded native window.
 */
async function releaseNativeWindow(toolId) {
  const entry = globalStore.getEmbeddedWindow(toolId);
  if (!entry) return;

  const svc = globalStore.getService(toolId);

  const windowType = svc?.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    await electronBridge.release(toolId);
    return;
  }

  if (svc && svc.endpointId) {
    await sendDecorationsViaBridge(toolId, false);
    await sendAlwaysOnTopViaBridge(toolId, false);

    try {
      await jsonRpcManager.executeTool(svc.endpointId, 'window.release', {});
    } catch (err) {
      logger.warn({ toolId, err: err.message }, '[Native Embed] Post-release failed');
    }
  }

  globalStore.removeEmbeddedWindow(toolId);
  logger.info({ toolId }, '[Native Embed] Released');
}

/**
 * Reposition an embedded native window.
 * Also ensures decorations stay hidden.
 * @param {string} toolId - Tool ID
 * @param {Object} bounds - Screen bounds {x, y, width, height}
 * @param {Object} options - Options { skipFocus: boolean }
 */
async function repositionEmbedded(toolId, bounds, options = {}) {
  if (globalStore.isChatOnlyMode()) {
    logger.debug({ toolId }, '[Native Embed] Skipping reposition — chat-only mode active');
    return;
  }

  const entry = globalStore.getEmbeddedWindow(toolId);
  if (!entry) return;

  const svc = globalStore.getService(toolId);
  if (!svc || !svc.endpointId) return;

  const windowType = svc.manifest?.windowType || 'native';
  if (windowType === 'electron') {
    await electronBridge.reposition(toolId, bounds);
    return;
  }

  await sendPositionViaBridge(toolId, bounds);

  globalStore.setEmbeddedWindow(toolId, { ...entry, bounds });
  logger.info({ toolId, bounds }, '[Native Embed] Repositioned');

  if (!options.skipFocus) {
    const mainWin = globalStore.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.focus();
    }
  }
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register native embedding IPC handlers.
 * @param {Object} ipcMain - Electron's ipcMain module
 */
function registerNativeEmbeddingHandlers(ipcMain) {
  ipcMain.on('native:set-always-on-top', (event, toolId, enabled) => {
    const entry = globalStore.getEmbeddedWindow(toolId);
    if (!entry) return;
    sendAlwaysOnTopViaBridge(toolId, enabled);
  });

  ipcMain.on('tool-panel:set-bounds', (event, toolId, bounds, isRightSidebar, sidebarWidth) => {
    if (!toolId || !bounds) return;

    if (globalStore.isChatOnlyMode()) {
      logger.debug({ toolId }, '[Native Embed] Skipping set-bounds — chat-only mode active');
      return;
    }

    const mainWindow = globalStore.getMainWindow();
    const contentPos = (mainWindow && !mainWindow.isDestroyed())
      ? mainWindow.getContentBounds()
      : { x: 0, y: 0 };

    const screenBounds = {
      x: bounds.x + contentPos.x,
      y: bounds.y + contentPos.y,
      width: bounds.width,
      height: bounds.height
    };

    globalStore.setLastPanelBounds(toolId, screenBounds);
    globalStore.setLastRelBounds(toolId, {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height
    });

    if (globalStore.getEmbeddedWindow(toolId)) {
      repositionEmbedded(toolId, screenBounds, { skipFocus: true });
    }

    const svc = globalStore.getService(toolId);
    const isEmbedded = !!globalStore.getEmbeddedWindow(toolId);

    // Respect tools that want to start undocked (e.g. Blender). The user can
    // dock them later with the Dock/Re-dock button, or override via the
    // "Dock by default" checkbox in tool configuration.
    // NOTE: svc.dockedByDefault is the single source of truth — it is seeded
    // from the manifest at registration and reflects any user override. We
    // must NOT also require svc.manifest.dockedByDefault, or a user override
    // to `true` would be silently ignored when the manifest ships `false`.
    const shouldAutoEmbed = svc && (svc.dockedByDefault !== false);

    if (svc && svc.port && !svc.uiUrl && screenBounds && !isEmbedded && shouldAutoEmbed) {
      embedNativeWindow(toolId, screenBounds).catch(err => {
        logger.warn({ toolId, err: err.message }, '[Native Embed] Deferred embed failed');
      });
    }
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  sendPositionViaBridge,
  sendDecorationsViaBridge,
  sendAlwaysOnTopViaBridge,
  sendVisibilityViaBridge,
  sendMinimizedViaBridge,
  getWindowStateViaBridge,
  embedNativeWindow,
  releaseNativeWindow,
  repositionEmbedded,
  registerNativeEmbeddingHandlers
};
