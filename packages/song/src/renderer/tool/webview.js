/**
 * @file Renderer tool webview module.
 * @description Webview URL loading, native card display, and tool panel bounds management.
 */

// ====== SEND TOOL PANEL BOUNDS TO MAIN PROCESS ======
// Debounced: waits for layout to settle via double rAF before reading bounds.
// This prevents race conditions where getBoundingClientRect() returns stale
// values during CSS transitions or concurrent resizes.
let _sendBoundsPending = false;

/**
 * Send the tool panel bounds to the main process for WebContentsView positioning.
 * Debounced via double requestAnimationFrame to avoid stale rect reads.
 * @returns {void}
 */
function sendToolPanelBounds() {
  if (!toolPanel) return;
  if (_sendBoundsPending) return; // already queued
  _sendBoundsPending = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      _sendBoundsPending = false;
      const r = toolPanel.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      
      // Get sidebar info for right sidebar adjustment
      const isRightSidebar = document.body.classList.contains('sidebar-right');
      const sidebarWidth = chatSidebar ? chatSidebar.getBoundingClientRect().width : 360;
      
      // Calculate CSS pixel bounds first, then convert to device pixels
      let cssBounds = {
        x:      r.left,
        y:      r.top,
        width:  r.width,
        height: r.height
      };
      
      // Adjust for right sidebar if needed (still in CSS pixels)
      if (isRightSidebar) {
        cssBounds.width = Math.min(cssBounds.width, window.innerWidth - sidebarWidth);
      }

      // NOTE: Electron's WebContentsView.setBounds() and native window
      // coordinates are in DIPs (device-independent pixels), NOT raw device
      // pixels. getBoundingClientRect() already returns DIPs, so we must NOT
      // multiply by devicePixelRatio here — doing so double-scales on
      // multi-monitor setups with differing scale factors and pushes the panel
      // off-screen. Pass the CSS-pixel bounds through unchanged.
      const bounds = {
        x:      Math.round(cssBounds.x),
        y:      Math.round(cssBounds.y),
        width:  Math.round(cssBounds.width),
        height: Math.round(cssBounds.height)
      };

      console.log('[Renderer] sendToolPanelBounds:', cssBounds, '→', bounds,
                  'isRightSidebar:', isRightSidebar);

      // Reposition the WebContentsView if a web tool is active
      if (_webviewCurrentUrl && window.songApi && window.songApi.webviewShow) {
        window.songApi.webviewShow(bounds);
      }

      // Send bounds for native tool bridge positioning
      if (activeToolId && window.songApi && window.songApi.setToolPanelBounds) {
        window.songApi.setToolPanelBounds(activeToolId, bounds, isRightSidebar, Math.round(sidebarWidth));
      }
    });
  });
}


// ====== WEBVIEW / NATIVE CARD DISPLAY ======
// Track current webview URL so duplicate calls (from tool:launched + active-tool-changed)
// don't keep resetting the webview while it is already loading the same page.
let _webviewCurrentUrl = null;
// Track whether webview diagnostics listeners have been installed
let _webviewDiagnosticsInstalled = false;

/**
 * Compute the tool panel bounds in device pixels for WebContentsView positioning.
 * Returns null if the panel element is not available or has zero dimensions.
 * @returns {Object|null} Bounds object with x, y, width, height in device pixels, or null.
 */
function getToolPanelDeviceBounds() {
  if (!toolPanel) return null;
  const r = toolPanel.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;

  const isRightSidebar = document.body.classList.contains('sidebar-right');
  const sidebarWidth = chatSidebar ? chatSidebar.getBoundingClientRect().width : 360;

  let cssBounds = { x: r.left, y: r.top, width: r.width, height: r.height };
  if (isRightSidebar) {
    cssBounds.width = Math.min(cssBounds.width, window.innerWidth - sidebarWidth);
  }

  // Electron coordinates are DIPs; getBoundingClientRect() already returns
  // DIPs, so do NOT multiply by devicePixelRatio (double-scales on multi-monitor).
  return {
    x:      Math.round(cssBounds.x),
    y:      Math.round(cssBounds.y),
    width:  Math.round(cssBounds.width),
    height: Math.round(cssBounds.height)
  };
}

/**
 * Load a URL in the WebContentsView and show it over the tool panel.
 * Replaces the old attachWebview() which manipulated the <webview> DOM element.
 * @param {string} url - The URL to load in the webview.
 * @returns {Promise<void>}
 */
async function loadWebviewUrl(url) {
  // Validate URL
  if (!url || typeof url !== 'string') {
    console.warn('[Renderer] loadWebviewUrl: invalid URL', url);
    return;
  }

  // Normalize URL
  let normalizedUrl;
  try {
    normalizedUrl = new URL(url).toString();
  } catch (e) {
    console.warn('[Renderer] loadWebviewUrl: malformed URL', url, e.message);
    return;
  }

  // Always hide the placeholder and native card
  if (defaultPlaceholder) defaultPlaceholder.style.display = 'none';
  if (nativeStatusCard) nativeStatusCard.classList.remove('active');

  // De-duplicate: if the same URL is already loaded, just ensure it's visible
  if (_webviewCurrentUrl === normalizedUrl) {
    console.log('[Renderer] loadWebviewUrl already active for', normalizedUrl, '— ensuring visible');
    const bounds = getToolPanelDeviceBounds();
    if (bounds && window.songApi && window.songApi.webviewShow) {
      await window.songApi.webviewShow(bounds);
    }
    return;
  }
  _webviewCurrentUrl = normalizedUrl;

  // Install webview diagnostics listeners once
  if (!_webviewDiagnosticsInstalled && window.songApi) {
    _webviewDiagnosticsInstalled = true;

    if (window.songApi.onWebviewDidStartLoading) {
      window.songApi.onWebviewDidStartLoading(() => {
        console.log('[Renderer] Webview did-start-loading');
      });
    }

    if (window.songApi.onWebviewDidStopLoading) {
      window.songApi.onWebviewDidStopLoading(() => {
        console.log('[Renderer] Webview did-stop-loading');
      });
    }

    if (window.songApi.onWebviewDidFinishLoad) {
      window.songApi.onWebviewDidFinishLoad(() => {
        console.log('[Renderer] Webview did-finish-load – guest page loaded');
        _webviewRetryCount = 0;
        if (_webviewRetryTimer) {
          clearTimeout(_webviewRetryTimer);
          _webviewRetryTimer = null;
        }
      });
    }

    if (window.songApi.onWebviewDidFailLoad) {
      window.songApi.onWebviewDidFailLoad((payload) => {
        // Ignore aborted loads
        if (payload.errorCode === -3) return;
        console.error('[Renderer] Webview did-fail-load – errorCode:', payload.errorCode,
          'errorDescription:', payload.errorDescription,
          'validatedURL:', payload.validatedURL,
          'isMainFrame:', payload.isMainFrame);

        // Connection refused — retries are handled in the main process (webViewManager).
        // If we get here, all retries have been exhausted.
        if (payload.errorCode === -102) {
          appendSystemMessage(
            `Server not reachable at ${payload.validatedURL}. Make sure the tool web server is running.`,
            true
          );
          return;
        }

        appendSystemMessage(`Webview load failed: ${payload.errorDescription} (${payload.errorCode})`, true);
      });
    }
  }

  // Load the URL via IPC
  console.log('[Renderer] loadWebviewUrl:', normalizedUrl);
  if (window.songApi && window.songApi.webviewLoadUrl) {
    await window.songApi.webviewLoadUrl(normalizedUrl);
  }

  // Show the view over the tool panel
  const bounds = getToolPanelDeviceBounds();
  if (bounds && window.songApi && window.songApi.webviewShow) {
    await window.songApi.webviewShow(bounds);
  }

  appendSystemMessage(`🪟 Web tool loading…`);
}

/**
 * Show the native tool status card with the given tool ID.
 * @param {string} toolId - The native tool identifier.
 * @param {boolean} [positioned=true] - Whether the tool window is positioned via the bridge.
 * @returns {void}
 */
function showNativeCard(toolId, positioned = true) {
  if (nativeName) nativeName.textContent = toolId;
  if (nativeStatus) {
    nativeStatus.textContent = positioned
      ? 'Running — positioned via bridge'
      : 'Running — window not controlled by Song';
  }
  if (nativeHint) {
    nativeHint.textContent = positioned
      ? 'This native tool runs in its own window. Song tells it where the panel is via the TCP bridge, so it positions itself independently of any OS window manager.'
      : 'This tool runs in its own window. Song cannot control its position or decorations — the tool manages its own window independently.';
  }
  if (nativeStatusCard) nativeStatusCard.classList.add('active');
  // Hide the WebContentsView via IPC
  if (window.songApi && window.songApi.webviewHide) {
    window.songApi.webviewHide();
  }
  _webviewCurrentUrl = null;
  if (defaultPlaceholder) defaultPlaceholder.style.display = 'none';
}

/**
 * Show the default placeholder and hide any active webview or native card.
 * @returns {void}
 */
function showPlaceholder() {
  // Hide the WebContentsView via IPC
  if (window.songApi && window.songApi.webviewHide) {
    window.songApi.webviewHide();
  }
  _webviewCurrentUrl = null;
  if (nativeStatusCard) nativeStatusCard.classList.remove('active');
  if (defaultPlaceholder) defaultPlaceholder.style.display = 'block';
}


