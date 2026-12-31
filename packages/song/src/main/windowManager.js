/**
 * @file Window manager.
 * @description Manages all application windows:
 * main window (BrowserWindow), tool configuration window, model configuration window.
 */

// ============================================
// - Theme Configuration window
// - Application menu
//

const { BrowserWindow, Menu, app, ipcMain, nativeImage } = require('electron');
const path = require('path');
const stateManager = require('./stateManager');
const { codes, result } = require('./errorCodes');
const { logger } = require('./logger');
const globalStore = require('./globalStore');

// ============================================================================
// WINDOW REFERENCES
// ============================================================================

let mainWindow = null;
let configurationWindow = null;
let contextDisplayWindow = null;
let lastConfigInitData = null; // Store init data for late renderer requests
let pendingConfigReview = null;

function getAppWindowIcon() {
  const iconPath = path.join(__dirname, '..', '..', 'build-resources', 'icon.png');
  const image = nativeImage.createFromPath(iconPath);
  return image && !image.isEmpty() ? image : null;
}

// ============================================================================
// CONFIGURATION WINDOW (Consolidated)
// ============================================================================

/**
 * Create (or focus) the Configuration window with tabs.
 * @param {Object} options - Configuration options
 * @param {string} options.activeTab - Tab to show: 'models', 'embedders', 'theme', 'internal-tools', 'mcp', 'jsonrpc'
 * @param {string} options.activeWorkspaceId - Active workspace ID for models tab
 */
function createConfigurationWindow(options = {}) {
  try {
    const { activeTab = 'models', activeWorkspaceId = null, review = null } = options;
    const normalizedReview = review ? {
      workspaceId: review.workspaceId || activeWorkspaceId,
      providerId: review.providerId || null,
      modelId: review.modelId || null
    } : null;
    if (normalizedReview) pendingConfigReview = normalizedReview;

    if (configurationWindow && !configurationWindow.isDestroyed()) {
      // Focus existing window and switch to requested tab
      configurationWindow.focus();
      configurationWindow.webContents.send('config:switch-tab', activeTab);
      if (activeWorkspaceId) {
        configurationWindow.webContents.send('workspace:activated', activeWorkspaceId);
      }
      if (normalizedReview) {
        pendingConfigReview = normalizedReview;
        if (configurationWindow.webContents.isLoading()) {
          configurationWindow.webContents.once('did-finish-load', () => {
            if (configurationWindow && !configurationWindow.isDestroyed()) {
              configurationWindow.webContents.send('config:review-model', normalizedReview);
            }
          });
        } else {
          configurationWindow.webContents.send('config:review-model', normalizedReview);
        }
      }
      return { success: true };
    }

    // Migrate old window bounds if available
    const saved = stateManager.uiState.configurationWindow || 
                  stateManager.uiState.modelConfigWindow || {};
    const bounds = {
      width: Math.max(saved.width || 1120, 980),
      height: Math.max(saved.height || 760, 680),
      ...(saved.x != null && saved.y != null ? { x: saved.x, y: saved.y } : {})
    };

    // Get main window to use as parent for modal behavior
    const parentWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    
    const windowIcon = getAppWindowIcon();
    configurationWindow = new BrowserWindow({
      ...bounds,
      title: 'Configuration',
      minWidth: 900,
      minHeight: 640,
      resizable: true,
      minimizable: true,
      maximizable: true,
      parent: parentWindow,
      modal: !!parentWindow,
      ...(windowIcon ? { icon: windowIcon } : {}),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js')
      }
    });

    configurationWindow.loadFile('configuration.html');

    // Send initial data once loaded (with delay to ensure renderer is ready)
    configurationWindow.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        const initData = {
          activeTab,
          activeWorkspaceId,
          ...(pendingConfigReview ? { review: pendingConfigReview } : {})
        };
        lastConfigInitData = { activeTab, activeWorkspaceId, ...(initData.review ? { review: initData.review } : {}) };
        pendingConfigReview = null;
        logger.info({ activeTab, activeWorkspaceId }, '[WindowManager] Sending config:init');
        configurationWindow.webContents.send('config:init', initData);
      }, 100);
    });

    configurationWindow.on('close', () => {
      if (!configurationWindow.isDestroyed()) {
        const b = configurationWindow.getBounds();
        stateManager.uiState.configurationWindow = { x: b.x, y: b.y, width: b.width, height: b.height };
        stateManager.saveUiState();
      }
    });

    configurationWindow.on('closed', () => {
      configurationWindow = null;
    });

    return { success: true };
  } catch (err) {
    logger.error({ err }, '[WindowManager] Failed to create configuration window');
    return result(codes.INTERNAL_ERROR, 'Failed to create configuration window', { err: err.message });
  }
}

// ============================================================================
// CONTEXT DISPLAY WINDOW
// ============================================================================

/**
 * Create (or reuse) the Context Display window.
 * This window shows the full request body sent to the model (system prompt,
 * tool descriptions, RAG context, conversation history, sampling params).
 *
 * It is intentionally non-focus-stealing: it is created with `show: false` and
 * then shown via `showInactive()` so it never takes focus away from the main
 * Song window when it first appears.
 */
function createContextDisplayWindow() {
  try {
    if (contextDisplayWindow && !contextDisplayWindow.isDestroyed()) {
      return { success: true };
    }

    const saved = stateManager.uiState.contextDisplayWindow || {};
    const bounds = {
      width: Math.max(saved.width || 720, 480),
      height: Math.max(saved.height || 900, 600),
      ...(saved.x != null && saved.y != null ? { x: saved.x, y: saved.y } : {})
    };

    const windowIcon = getAppWindowIcon();
    contextDisplayWindow = new BrowserWindow({
      ...bounds,
      title: 'Context Display',
      minWidth: 400,
      minHeight: 400,
      resizable: true,
      minimizable: true,
      maximizable: true,
      show: false,
      ...(windowIcon ? { icon: windowIcon } : {}),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js')
      }
    });

    contextDisplayWindow.loadFile('contextDisplay.html');

    // Show without stealing focus from the main window.
    contextDisplayWindow.once('ready-to-show', () => {
      if (contextDisplayWindow && !contextDisplayWindow.isDestroyed()) {
        contextDisplayWindow.showInactive();
      }
    });

    contextDisplayWindow.on('close', () => {
      if (!contextDisplayWindow.isDestroyed()) {
        const b = contextDisplayWindow.getBounds();
        stateManager.uiState.contextDisplayWindow = { x: b.x, y: b.y, width: b.width, height: b.height };
        stateManager.saveUiState();
      }
    });

    contextDisplayWindow.on('closed', () => {
      contextDisplayWindow = null;
    });

    return { success: true };
  } catch (err) {
    logger.error({ err }, '[WindowManager] Failed to create context display window');
    return result(codes.INTERNAL_ERROR, 'Failed to create context display window', { err: err.message });
  }
}

/**
 * Send a request body payload to the Context Display window.
 * Creates the window on first use if it does not exist yet.
 * @param {Object} payload - { workspaceId, providerId, model, body, bodyStr, turn }
 */
function sendContextToDisplay(payload) {
  try {
    if (!contextDisplayWindow || contextDisplayWindow.isDestroyed()) {
      createContextDisplayWindow();
    }
    if (!contextDisplayWindow || contextDisplayWindow.isDestroyed()) {
      return;
    }
    // If the renderer hasn't finished loading yet, queue until it has.
    if (contextDisplayWindow.webContents.isLoading()) {
      contextDisplayWindow.webContents.once('did-finish-load', () => {
        if (contextDisplayWindow && !contextDisplayWindow.isDestroyed()) {
          contextDisplayWindow.webContents.send('context:display', payload);
        }
      });
    } else {
      contextDisplayWindow.webContents.send('context:display', payload);
    }
  } catch (err) {
    logger.error({ err: err.message }, '[WindowManager] Failed to send context to display window');
  }
}

// Legacy function wrappers for backward compatibility
function createModelConfigWindow(activeWorkspaceId) {
  return createConfigurationWindow({ activeTab: 'models', activeWorkspaceId });
}

function createThemeConfigWindow() {
  return createConfigurationWindow({ activeTab: 'theme' });
}

function createEmbedderConfigWindow() {
  return createConfigurationWindow({ activeTab: 'embedders' });
}

// ============================================================================
// MAIN WINDOW
// ============================================================================

/**
 * Create the main application window
 * @param {Object} nativeEmbedding - Native embedding module for event handlers
 */
function createWindow(nativeEmbedding) {
  const saved = stateManager.uiState.mainWindow || {};
  const bounds = {
    width: Math.max(saved.width || 1280, 980),
    height: Math.max(saved.height || 820, 700),
    ...(saved.x != null && saved.y != null ? { x: saved.x, y: saved.y } : {})
  };

  const windowIcon = getAppWindowIcon();
  if (process.platform === 'darwin' && windowIcon && app.dock) {
    app.dock.setIcon(windowIcon);
  }

  mainWindow = new BrowserWindow({
    ...bounds,
    title: 'Cohira™ Song',
    minWidth: 320,
    minHeight: 480,
    // Hide the menu bar until Alt (Alt+F to open the File menu) is pressed.
    // On macOS this is a no-op (menu lives in the system menu bar).
    autoHideMenuBar: true,
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // Make mainWindow accessible to other modules via globalStore
  globalStore.setMainWindow(mainWindow);

  mainWindow.loadFile('index.html');
  
  // Explicitly show the window (important for packaged apps)
  mainWindow.show();

  // Persist bounds on close
  mainWindow.on('close', () => {
    if (!mainWindow.isDestroyed()) {
      const b = mainWindow.getBounds();
      stateManager.uiState.mainWindow = { x: b.x, y: b.y, width: b.width, height: b.height };
      stateManager.saveUiState();
    }
  });

  // When the Song window moves, reposition all embedded native windows.
  // Reposition embedded native windows when Song moves/resizes
  // Uses debouncing and position threshold to prevent excessive updates
  let repositionTimeout = null;
  let lastContentPos = null;
  const POSITION_THRESHOLD = 5; // Only reposition if moved more than 5 pixels
  
  const repositionEmbedded = (reason) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    // Skip repositioning while minimized or hidden
    if (mainWindow.isMinimized() || !mainWindow.isVisible()) {
      logger.debug({ reason }, '[WM] Skipping reposition — main window minimized or hidden');
      return;
    }
    
    // Suppress all bridge window repositioning when chat-only mode is active
    if (globalStore.isChatOnlyMode()) {
      logger.debug({ reason }, '[WM] Skipping reposition — chat-only mode active');
      return;
    }
    
    // Debounce rapid move/resize events
    if (repositionTimeout) clearTimeout(repositionTimeout);
    repositionTimeout = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) {
        return;
      }
      const contentPos = mainWindow.getContentBounds();
      
      // Skip if position and size haven't changed significantly
      if (lastContentPos) {
        const dx = Math.abs(contentPos.x - lastContentPos.x);
        const dy = Math.abs(contentPos.y - lastContentPos.y);
        const dw = Math.abs(contentPos.width - lastContentPos.width);
        const dh = Math.abs(contentPos.height - lastContentPos.height);
        if (dx < POSITION_THRESHOLD && dy < POSITION_THRESHOLD &&
            dw < POSITION_THRESHOLD && dh < POSITION_THRESHOLD) {
          return; // Skip minor adjustments
        }
      }
      lastContentPos = contentPos;
      
      const keys = globalStore.getAllEmbeddedWindowKeys();
      if (keys.length === 0) return;
      
      logger.debug({ reason, keyCount: keys.length }, '[WM] Repositioning embedded windows');
      
      keys.forEach(toolId => {
        const entry = globalStore.getEmbeddedWindow(toolId);
        if (!entry) return;
        
        const relBounds = globalStore.getLastRelBounds(toolId);
        let screenBounds;
        if (relBounds) {
          screenBounds = {
            x: relBounds.x + contentPos.x,
            y: relBounds.y + contentPos.y,
            width: relBounds.width,
            height: relBounds.height
          };
          globalStore.setLastPanelBounds(toolId, screenBounds);
        } else {
          screenBounds = globalStore.getLastPanelBounds(toolId);
        }
        if (!screenBounds) return;

        // Use bridge-based repositioning (skip focus activation)
        if (nativeEmbedding && nativeEmbedding.repositionEmbedded) {
          nativeEmbedding.repositionEmbedded(toolId, screenBounds, { skipFocus: true }).catch(err => {
            logger.warn({ toolId, err: err.message }, '[WM] Reposition failed');
          });
        }
      });
    }, 100); // 100ms debounce
  };

  mainWindow.on('move', () => repositionEmbedded('move'));
  mainWindow.on('resize', () => repositionEmbedded('resize'));
  mainWindow.on('maximize', () => setTimeout(() => repositionEmbedded('maximize'), 150));
  mainWindow.on('unmaximize', () => setTimeout(() => repositionEmbedded('unmaximize'), 150));
  mainWindow.on('enter-full-screen', () => setTimeout(() => repositionEmbedded('fullscreen-in'), 150));
  mainWindow.on('leave-full-screen', () => setTimeout(() => repositionEmbedded('fullscreen-out'), 150));

  // Toggle always-on-top for embedded native tools when Song focus changes, so
  // an embedded tool never covers whatever the user switched to. A minimised
  // Song also fires 'blur', so this covers minimise too — no separate handling.
  //
  // Focus events can fire in quick succession (alt-tab storms). A toggle that
  // lands inside the cooldown is DEFERRED rather than dropped, so the last
  // focus event always wins; dropping it would leave a tool stuck on top while
  // the user is looking at something else.
  //
  // _lastAlwaysOnTopState tracks the state we last sent, so a redundant toggle
  // is skipped. Re-enabling on focus is the safe direction: it only ever puts
  // the tool back above Song itself, which is what the user just returned to.
  let _lastFocusState = true; // assume focused on start
  let _focusCooldownUntil = 0; // suppress toggles until this timestamp
  let _lastAlwaysOnTopState = true; // track last-known state to skip no-ops
  let _pendingAlwaysOnTopTimer = null; // deferred toggle waiting out the cooldown
  let _pendingBlurTimer = null; // grace before hiding tools on blur
  let _embeddedMinimizedBySong = false; // track whether Song minimized the docked tools
  const BLUR_GRACE_MS = 200;

  const _setEmbeddedVisibility = (visible) => {
    if (!nativeEmbedding || !nativeEmbedding.sendVisibilityViaBridge) return;
    const keys = globalStore.getAllEmbeddedWindowKeys();
    keys.forEach(toolId => {
      nativeEmbedding.sendVisibilityViaBridge(toolId, visible)
        .catch(err => logger.warn({ toolId, err: err.message }, '[WM] Failed to set embedded visibility'));
    });
  };

  const _setEmbeddedMinimized = (minimized) => {
    if (!nativeEmbedding) return;
    const keys = globalStore.getAllEmbeddedWindowKeys();
    keys.forEach(toolId => {
      if (nativeEmbedding.sendMinimizedViaBridge) {
        nativeEmbedding.sendMinimizedViaBridge(toolId, minimized)
          .catch(err => logger.warn({ toolId, err: err.message }, '[WM] Failed to set embedded minimized state'));
      } else if (nativeEmbedding.sendVisibilityViaBridge) {
        nativeEmbedding.sendVisibilityViaBridge(toolId, !minimized)
          .catch(err => logger.warn({ toolId, err: err.message }, '[WM] Failed to set embedded visibility'));
      }
    });
  };

  const _anyEmbeddedWindowActive = async () => {
    if (!nativeEmbedding || !nativeEmbedding.getWindowStateViaBridge) return false;
    const keys = globalStore.getAllEmbeddedWindowKeys();
    if (keys.length === 0) return false;
    const states = await Promise.all(keys.map(toolId =>
      nativeEmbedding.getWindowStateViaBridge(toolId).catch(() => null)
    ));
    return states.some(state => state && state.active === true);
  };

  const _applyAlwaysOnTop = (enabled) => {
    const keys = globalStore.getAllEmbeddedWindowKeys();
    keys.forEach(toolId => {
      if (nativeEmbedding && nativeEmbedding.sendAlwaysOnTopViaBridge) {
        nativeEmbedding.sendAlwaysOnTopViaBridge(toolId, enabled)
          .catch(err => logger.warn({ toolId, err: err.message }, '[WM] Failed to toggle always-on-top'));
      }
    });
  };

  const _toggleAlwaysOnTop = (enabled) => {
    // Already in the requested state — nothing to send.
    if (_lastAlwaysOnTopState === enabled) {
      // A pending deferred toggle for the opposite state is now stale. Cancel
      // it so it cannot fire after the cooldown and re-apply the wrong state
      // (leaving the tool stuck on top when the user switched away, or stuck
      // off-top when the user returned).
      if (_pendingAlwaysOnTopTimer) {
        clearTimeout(_pendingAlwaysOnTopTimer);
        _pendingAlwaysOnTopTimer = null;
      }
      return;
    }

    const now = Date.now();
    const wait = _focusCooldownUntil - now;
    if (wait > 0) {
      // Defer: keep only the most recent request.
      if (_pendingAlwaysOnTopTimer) clearTimeout(_pendingAlwaysOnTopTimer);
      _pendingAlwaysOnTopTimer = setTimeout(() => {
        _pendingAlwaysOnTopTimer = null;
        _toggleAlwaysOnTop(enabled);
      }, wait);
      return;
    }

    if (_pendingAlwaysOnTopTimer) {
      clearTimeout(_pendingAlwaysOnTopTimer);
      _pendingAlwaysOnTopTimer = null;
    }

    _lastAlwaysOnTopState = enabled;
    _focusCooldownUntil = now + 500; // 500ms cooldown after any toggle
    _applyAlwaysOnTop(enabled);
  };

  mainWindow.on('minimize', () => {
    if (_pendingBlurTimer) { clearTimeout(_pendingBlurTimer); _pendingBlurTimer = null; }
    _lastFocusState = false;
    _toggleAlwaysOnTop(false);
    _embeddedMinimizedBySong = true;
    _setEmbeddedMinimized(true);
  });

  mainWindow.on('hide', () => {
    if (_pendingBlurTimer) { clearTimeout(_pendingBlurTimer); _pendingBlurTimer = null; }
    _toggleAlwaysOnTop(false);
    _setEmbeddedVisibility(false);
  });

  mainWindow.on('restore', () => {
    if (globalStore.isChatOnlyMode()) return;
    lastContentPos = null; // force next reposition
    _embeddedMinimizedBySong = false;
    _setEmbeddedMinimized(false);
    _lastFocusState = true;
    _toggleAlwaysOnTop(true);
    setTimeout(() => repositionEmbedded('restore'), 150);
  });

  mainWindow.on('show', () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
    if (globalStore.isChatOnlyMode()) return;
    lastContentPos = null; // force next reposition
    if (_embeddedMinimizedBySong) {
      _embeddedMinimizedBySong = false;
      _setEmbeddedMinimized(false);
    } else {
      _setEmbeddedVisibility(true);
    }
    setTimeout(() => repositionEmbedded('show'), 150);
  });

  mainWindow.on('blur', () => {
    _lastFocusState = false;
    if (_pendingBlurTimer) clearTimeout(_pendingBlurTimer);
    // Give a short grace period before minimizing the docked tool. Dragging or
    // resizing Song can fire a spurious 'blur' without a matching 'focus' (a
    // Muffin/Cinnamon quirk), so after the grace we check the window's ACTUAL
    // focus state rather than trusting the event ordering. Only minimize when
    // neither Song nor the docked tool truly holds focus.
    _pendingBlurTimer = setTimeout(async () => {
      _pendingBlurTimer = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (_lastFocusState) return; // Song regained focus during grace
      // Song is still the focused window — the blur was spurious (e.g. a drag).
      if (mainWindow.isFocused()) {
        logger.debug('[WM] Skipping minimize — Song is still focused (spurious blur)');
        return;
      }
      const toolActive = await _anyEmbeddedWindowActive();
      if (toolActive) {
        logger.debug('[WM] Keeping docked tool visible — it is the active window');
        return;
      }
      // Drop always-on-top BEFORE minimizing, mirroring the minimize handler: a
      // frameless window minimized while still always-on-top is the state some
      // WMs refuse to de-iconify, so it would not come back on focus.
      _toggleAlwaysOnTop(false);
      _setEmbeddedMinimized(true);
    }, BLUR_GRACE_MS);
  });

  mainWindow.on('focus', () => {
    if (_pendingBlurTimer) {
      clearTimeout(_pendingBlurTimer);
      _pendingBlurTimer = null;
    }
    if (!mainWindow.isMinimized() && mainWindow.isVisible() && !globalStore.isChatOnlyMode()) {
      _embeddedMinimizedBySong = false;
      lastContentPos = null;
      _setEmbeddedMinimized(false);
      setTimeout(() => repositionEmbedded('restore-focus'), 150);
    }
    if (_lastFocusState === true) return; // already focused, skip
    _lastFocusState = true;
    _toggleAlwaysOnTop(true);
  });

  // Build application menu
  const menuTemplate = [
    {
      label: 'File',
      submenu: [
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        {
          label: 'Always on Top',
          type: 'checkbox',
          checked: mainWindow ? mainWindow.isAlwaysOnTop() : false,
          click: (menuItem) => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const enabled = !!menuItem.checked;
            mainWindow.setAlwaysOnTop(enabled);
          }
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        {
          label: 'Toggle Developer Tools',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.toggleDevTools();
            }
          }
        }
      ]
    },
    {
      label: 'Settings',
      submenu: [
        {
          label: 'Configuration…',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'models', activeWorkspaceId: currentWorkspaceId });
          }
        },
        { type: 'separator' },
        {
          label: 'Models',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'models', activeWorkspaceId: currentWorkspaceId });
          }
        },
        {
          label: 'Embedders',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'embedders', activeWorkspaceId: currentWorkspaceId });
          }
        },
        {
          label: 'Theme',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'theme', activeWorkspaceId: currentWorkspaceId });
          }
        },
        {
          label: 'Internal Tools',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'internal-tools', activeWorkspaceId: currentWorkspaceId });
          }
        },
        {
          label: 'MCP Servers',
          click: () => {
            const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
            createConfigurationWindow({ activeTab: 'mcp', activeWorkspaceId: currentWorkspaceId });
          }
        }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'close' }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  // ── Menu bar auto-show on Alt+F (Windows/Linux) ───────────────────────────
  // autoHideMenuBar hides the bar, but the Alt-to-reveal gesture is unreliable
  // (notably on Linux, where the WM/GTK can swallow the bare Alt key). Drive
  // visibility explicitly: Alt+F toggles the menu bar (show + open File, or
  // hide when already open). Escape or window blur also re-hides it.
  if (process.platform !== 'darwin') {
    let menuRevealed = false;
    mainWindow.setMenuBarVisibility(false);

    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      // Alt+F toggles the menu bar; it also focuses the File menu in Electron.
      if (input.alt && (input.key === 'f' || input.key === 'F') && !input.isAutoRepeat) {
        event.preventDefault();
        if (menuRevealed) {
          mainWindow.setMenuBarVisibility(false);
          menuRevealed = false;
        } else {
          mainWindow.setMenuBarVisibility(true);
          menuRevealed = true;
        }
        return;
      }
      if (input.key === 'Escape' && menuRevealed) {
        mainWindow.setMenuBarVisibility(false);
        menuRevealed = false;
      }
    });

    // Re-hide when the window loses focus.
    mainWindow.on('blur', () => {
      mainWindow.setMenuBarVisibility(false);
      menuRevealed = false;
    });
  }

  // Open DevTools in development
  // mainWindow.webContents.openDevTools();
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register all window-related IPC handlers
 * @param {Object} ipcMain - Electron's ipcMain module
 */
function registerWindowHandlers(ipcMain) {
  // Open consolidated configuration window
  ipcMain.handle('config:open', (event, tab) => {
    const currentWorkspaceId = stateManager.getCurrentWorkspaceId();
    createConfigurationWindow({ activeTab: tab, activeWorkspaceId: currentWorkspaceId });
    return { success: true };
  });

  // Open configuration window and flag a newly chosen model for review.
  ipcMain.handle('config:review-model', (event, payload = {}) => {
    const review = {
      workspaceId: payload.workspaceId || stateManager.getCurrentWorkspaceId(),
      providerId: payload.providerId || null,
      modelId: payload.modelId || null
    };
    createConfigurationWindow({ activeTab: 'models', activeWorkspaceId: review.workspaceId, review });
    return { success: true };
  });

  // Handle late requests for config init data (renderer missed initial message)
  ipcMain.on('config:request-init', (event) => {
    if (lastConfigInitData && configurationWindow && !configurationWindow.isDestroyed()) {
      console.log('[WindowManager] Responding to late config:request-init with:', lastConfigInitData);
      event.sender.send('config:init', { ...lastConfigInitData, ...(pendingConfigReview ? { review: pendingConfigReview } : {}) });
      pendingConfigReview = null;
    }
  });

  // Legacy handlers for backward compatibility

  ipcMain.handle('open-model-config', (event, activeWorkspaceId) => {
    createConfigurationWindow({ activeTab: 'models', activeWorkspaceId });
    return { success: true };
  });

  ipcMain.handle('open-theme-config', () => {
    createConfigurationWindow({ activeTab: 'theme' });
    return { success: true };
  });

  ipcMain.handle('open-embedder-config', () => {
    createConfigurationWindow({ activeTab: 'embedders' });
    return { success: true };
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Window creation
  createWindow,
  createConfigurationWindow,
  createContextDisplayWindow,
  sendContextToDisplay,
  createModelConfigWindow,     // Legacy wrapper
  createThemeConfigWindow,     // Legacy wrapper
  createEmbedderConfigWindow,  // Legacy wrapper

  // Window references
  getMainWindow: () => mainWindow,

  // IPC handlers
  registerWindowHandlers
};
