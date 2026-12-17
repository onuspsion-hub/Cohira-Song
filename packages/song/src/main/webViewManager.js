// ============================================
// WEBVIEW MANAGER
// ============================================
//
// Manages a WebContentsView for embedding web-based tools
// in the main window's tool panel.  Replaces the deprecated
// <webview> DOM tag with the main-process-only WebContentsView API.
//
// The view is created once and reused for all web tools.
// It is shown/hidden by repositioning it on/off screen rather
// than adding/removing from the view tree, which preserves
// WebContents state across tool switches.
//

const { WebContentsView, ipcMain, shell } = require('electron');
const { logger } = require('./logger');
const globalStore = require('./globalStore');

// ============================================================================
// STATE
// ============================================================================

/** @type {WebContentsView|null} */
let view = null;

/** @type {boolean} */
let _visible = false;

/** @type {string|null} */
let _currentUrl = null;

/** @type {{x:number, y:number, width:number, height:number}} */
let _lastBounds = { x: 0, y: 0, width: 0, height: 0 };

// Retry state for connection-refused errors (server still booting up)
let _retryTimer = null;
let _retryCount = 0;
const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 1500;

// ============================================================================
// CREATE / DESTROY
// ============================================================================

/**
 * Create the WebContentsView and add it to the main window's contentView.
 * Safe to call multiple times — returns the existing view if already created.
 *
 * @returns {WebContentsView}
 */
function getOrCreateView() {
  if (view) return view;

  const mainWindow = globalStore.getMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    logger.error('[WebViewManager] Cannot create view — no main window');
    return null;
  }

  view = new WebContentsView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // No preload — external tools are independent HTTP servers
    }
  });

  // Start offscreen (hidden)
  view.setBounds({ x: -9999, y: -9999, width: 1, height: 1 });

  // Add to the main window's view tree
  mainWindow.contentView.addChildView(view);

  // ---- Event handlers ----

  view.webContents.on('did-start-loading', () => {
    logger.info('[WebViewManager] did-start-loading');
    _forwardToRenderer('webview:did-start-loading', {});
  });

  view.webContents.on('did-stop-loading', () => {
    logger.info('[WebViewManager] did-stop-loading');
    _forwardToRenderer('webview:did-stop-loading', {});
  });

  view.webContents.on('did-finish-load', () => {
    logger.info('[WebViewManager] did-finish-load');
    _cancelRetry();
    _forwardToRenderer('webview:did-finish-load', { url: _currentUrl });
  });

  view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 = ERR_ABORTED — harmless, typically from a cancelled navigation
    if (errorCode === -3 && validatedURL === 'about:blank') {
      return;
    }

    // -102 = ERR_CONNECTION_REFUSED — server not ready yet, retry with backoff
    if (errorCode === -102) {
      _scheduleRetry(validatedURL);
      return;
    }

    logger.warn({ errorCode, errorDescription, validatedURL, isMainFrame },
      '[WebViewManager] did-fail-load');
    _forwardToRenderer('webview:did-fail-load', {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame
    });
  });

  // Open popups in the default browser
  view.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Grant microphone (and other media) permission to local tool webviews.
  // The Vocal tool captures the user's mic via getUserMedia; without this
  // handler the request is silently denied. We only grant for localhost
  // (127.0.0.1) origins — every Song tool is a local HTTP server.
  view.webContents.session.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      const url = details && details.requestingUrl;
      const isLocal = url && (
        url.startsWith('http://127.0.0.1') ||
        url.startsWith('http://localhost')
      );
      if (isLocal && permission === 'media') {
        logger.info('[WebViewManager] Granting media permission to local tool');
        callback(true);
      } else {
        logger.warn({ permission, url }, '[WebViewManager] Denying permission request');
        callback(false);
      }
    }
  );

  logger.info('[WebViewManager] WebContentsView created');
  return view;
}

// ============================================================================
// LOAD / SHOW / HIDE
// ============================================================================

/**
 * Load a URL in the WebContentsView, with automatic retry on connection refused.
 *
 * @param {string} url - The URL to load
 * @returns {{ success: boolean, error?: string }}
 */
function loadUrl(url) {
  const v = getOrCreateView();
  if (!v) return { success: false, error: 'No main window available' };

  if (!url || typeof url !== 'string') {
    return { success: false, error: 'Invalid URL' };
  }

  // Normalize
  let normalizedUrl;
  try {
    normalizedUrl = new URL(url).toString();
  } catch (_) {
    return { success: false, error: `Malformed URL: ${url}` };
  }

  // Clear any pending retry
  _cancelRetry();

  _currentUrl = normalizedUrl;
  _retryCount = 0;
  _doLoad(normalizedUrl);
  return { success: true };
}

/**
 * Internal: attempt to load a URL, retrying on connection refused.
 * Retries are handled in BOTH the loadURL().catch() path AND the
 * did-fail-load event, since Electron may use either path depending
 * on the failure mode.
 *
 * @param {string} url
 */
function _doLoad(url) {
  const v = view;
  if (!v) return;

  logger.info({ url, attempt: _retryCount + 1 }, '[WebViewManager] Loading URL');
  v.webContents.loadURL(url).catch((err) => {
    logger.warn({ url, message: err?.message, code: err?.code },
      '[WebViewManager] loadURL rejected');
    _scheduleRetry(url);
  });
}

/**
 * Schedule a retry if we haven't exhausted attempts.
 * @param {string} url
 */
function _scheduleRetry(url) {
  if (_retryCount < MAX_RETRIES) {
    _retryCount++;
    const delay = RETRY_DELAY_MS * Math.pow(2, _retryCount - 1);
    logger.info({ url, attempt: _retryCount, delay },
      '[WebViewManager] Scheduling retry...');
    _retryTimer = setTimeout(() => _doLoad(url), delay);
    return;
  }

  logger.warn({ url, attempts: _retryCount },
    '[WebViewManager] Max retries exhausted');
  _forwardToRenderer('webview:did-fail-load', {
    errorCode: -102,
    errorDescription: 'ERR_CONNECTION_REFUSED',
    validatedURL: url,
    isMainFrame: true
  });
}

/**
 * Cancel any pending retry timer.
 */
function _cancelRetry() {
  if (_retryTimer) {
    clearTimeout(_retryTimer);
    _retryTimer = null;
  }
  _retryCount = 0;
}

/**
 * Position and show the WebContentsView over the tool panel area.
 *
 * @param {{ x: number, y: number, width: number, height: number }} bounds
 *        Device-pixel bounds for the view.
 * @returns {{ success: boolean }}
 */
function show(bounds) {
  const v = getOrCreateView();
  if (!v) return { success: false };

  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    logger.warn('[WebViewManager] show() called with invalid bounds, ignoring');
    return { success: false };
  }

  _lastBounds = { ...bounds };
  v.setBounds(bounds);
  _visible = true;
  logger.info({ bounds }, '[WebViewManager] View shown');
  return { success: true };
}

/**
 * Hide the WebContentsView by moving it offscreen.
 *
 * @returns {{ success: boolean }}
 */
function hide() {
  _cancelRetry();
  if (!view) return { success: true }; // nothing to hide

  view.setBounds({ x: -9999, y: -9999, width: 1, height: 1 });
  _visible = false;
  logger.info('[WebViewManager] View hidden');
  return { success: true };
}

/**
 * Stop any in-flight navigation and cancel pending retries.
 *
 * @returns {{ success: boolean }}
 */
function stop() {
  _cancelRetry();
  if (!view) return { success: true };
  view.webContents.stop();
  return { success: true };
}

// ============================================================================
// QUERIES
// ============================================================================

/**
 * @returns {boolean}
 */
function isVisible() {
  return _visible;
}

/**
 * @returns {{ x: number, y: number, width: number, height: number }|null}
 */
function getBounds() {
  return _visible ? { ..._lastBounds } : null;
}

/**
 * @returns {string|null}
 */
function getCurrentUrl() {
  return _currentUrl;
}

// ============================================================================
// DESTROY
// ============================================================================

/**
 * Remove and destroy the WebContentsView.  Called on app shutdown.
 */
function destroy() {
  if (!view) return;

  const mainWindow = globalStore.getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.contentView.removeChildView(view); } catch (_) { /* ignore */ }
  }

  try { view.webContents.close(); } catch (_) { /* ignore */ }
  view = null;
  _visible = false;
  _currentUrl = null;
  _lastBounds = { x: 0, y: 0, width: 0, height: 0 };
  logger.info('[WebViewManager] View destroyed');
}

// ============================================================================
// IPC REGISTRATION
// ============================================================================

/**
 * Register IPC handlers so the renderer can control the WebContentsView.
 * Called once from main.js after the app is ready.
 */
function registerIpc() {
  ipcMain.handle('webview:load-url', async (_event, url) => {
    return loadUrl(url);
  });

  ipcMain.handle('webview:show', async (_event, bounds) => {
    return show(bounds);
  });

  ipcMain.handle('webview:hide', async () => {
    return hide();
  });

  ipcMain.handle('webview:stop', async () => {
    return stop();
  });

  ipcMain.handle('webview:is-visible', async () => {
    return isVisible();
  });

  ipcMain.handle('webview:get-bounds', async () => {
    return getBounds();
  });

  ipcMain.handle('webview:get-url', async () => {
    return getCurrentUrl();
  });

  logger.info('[WebViewManager] IPC handlers registered');
}

// ============================================================================
// HELPERS
// ============================================================================

/**
 * Forward an event to the renderer via the main window's webContents.
 *
 * @param {string} channel
 * @param {*} payload
 */
function _forwardToRenderer(channel, payload) {
  const mainWindow = globalStore.getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  getOrCreateView,
  loadUrl,
  show,
  hide,
  stop,
  isVisible,
  getBounds,
  getCurrentUrl,
  destroy,
  registerIpc
};
