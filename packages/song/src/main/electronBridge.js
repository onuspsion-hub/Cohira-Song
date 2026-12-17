/**
 * @file Electron Bridge module.
 * @description JSON-based window control for Electron tools (like OpenPLC Editor).
 * Sends JSON commands over TCP instead of Python code strings.
 * This is the third embedding pattern alongside Native (Qt/Tk) and Web (WebContentsView).
 *
 * Protocol (line-delimited JSON):
 *   Request:  {"cmd": "window:setBounds", "data": {"x": 100, "y": 100, "width": 800, "height": 600}}
 *   Response: {"success": true, "data": {...}} or {"success": false, "error": "..."}
 */

const net = require('net');
const { logger } = require('./logger');
const globalStore = require('./globalStore');

// ============================================================================
// TCP CLIENT FOR JSON COMMANDS
// ============================================================================

/**
 * Send a JSON command to an Electron tool's TCP bridge and return the response.
 *
 * @param {number} port - TCP port of the tool's bridge
 * @param {string} cmd - Command string (e.g. "window:setBounds")
 * @param {Object} data - Command data payload
 * @param {number} timeoutMs - Timeout in milliseconds
 * @returns {Promise<Object>} Response object with success/data/error
 */
function sendJsonCommand(port, cmd, data = {}, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const message = JSON.stringify({ cmd, data }) + '\n';
    let responseBuffer = '';

    const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
      socket.write(message);
    });

    const timeoutId = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Electron Bridge command timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    socket.on('data', (chunk) => {
      responseBuffer += chunk.toString('utf8');
      const newlineIndex = responseBuffer.indexOf('\n');
      if (newlineIndex !== -1) {
        const line = responseBuffer.slice(0, newlineIndex).trim();
        clearTimeout(timeoutId);
        socket.destroy();
        try {
          const response = JSON.parse(line);
          resolve(response);
        } catch (err) {
          reject(new Error(`Invalid JSON response: ${line}`));
        }
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timeoutId);
      reject(err);
    });

    socket.on('close', (hadError) => {
      if (hadError) return; // error handler already fired
      clearTimeout(timeoutId);
      // If we get here without data, the connection closed prematurely
      if (!responseBuffer.includes('\n')) {
        reject(new Error('Electron Bridge connection closed before response'));
      }
    });
  });
}

// ============================================================================
// WINDOW CONTROL API
// ============================================================================

/**
 * Get the TCP port for a tool from the global store.
 */
function getToolPort(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc || !svc.port) {
    logger.warn({ toolId }, '[Electron Bridge] No bridge port for tool');
    return null;
  }
  return svc.port;
}

/**
 * Send a window command to an Electron tool.
 */
async function sendWindowCommand(toolId, cmd, data = {}, timeoutMs = 5000) {
  const port = getToolPort(toolId);
  if (!port) return { success: false, error: 'No bridge port for tool' };

  try {
    const response = await sendJsonCommand(port, cmd, data, timeoutMs);
    return response;
  } catch (err) {
    logger.warn({ toolId, cmd, err: err.message }, '[Electron Bridge] Command failed');
    return { success: false, error: err.message };
  }
}

// ============================================================================
// EMBED / RELEASE / REPOSITION
// ============================================================================

/**
 * Embed an Electron tool window into the Song panel area.
 * Sets bounds and always-on-top, but does NOT steal focus.
 */
async function embed(toolId, bounds) {
  const port = getToolPort(toolId);
  if (!port) return false;

  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const w = Math.max(1, Math.round(bounds.width));
  const h = Math.max(1, Math.round(bounds.height));

  try {
    // Set bounds
    const boundsResult = await sendJsonCommand(port, 'window:setBounds', { x, y, width: w, height: h }, 5000);
    if (!boundsResult.success) {
      logger.warn({ toolId, error: boundsResult.error }, '[Electron Bridge] setBounds failed');
      return false;
    }

    // Set always-on-top (keeps window visible above Song)
    const ontopResult = await sendJsonCommand(port, 'window:setAlwaysOnTop', { enabled: true }, 3000);
    if (!ontopResult.success) {
      logger.warn({ toolId, error: ontopResult.error }, '[Electron Bridge] setAlwaysOnTop failed');
    }

    // Show window (in case it was hidden)
    await sendJsonCommand(port, 'window:setVisible', { visible: true }, 3000);

    globalStore.setEmbeddedWindow(toolId, { bridge: 'electron', bounds });
    logger.info({ toolId, bounds }, '[Electron Bridge] Embedded');

    // Return focus to Song — do NOT focus the tool window
    const mainWin = globalStore.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.focus();
    }

    return true;
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Electron Bridge] Embed failed');
    return false;
  }
}

/**
 * Release an embedded Electron tool window.
 * Clears always-on-top and shifts position to visually "detach".
 */
async function release(toolId) {
  const entry = globalStore.getEmbeddedWindow(toolId);
  if (!entry) return;

  const port = getToolPort(toolId);
  if (!port) {
    globalStore.removeEmbeddedWindow(toolId);
    return;
  }

  try {
    // Clear always-on-top
    await sendJsonCommand(port, 'window:setAlwaysOnTop', { enabled: false }, 3000);

    // Shift window to visually indicate detachment
    const currentBounds = await sendJsonCommand(port, 'window:getBounds', {}, 3000);
    if (currentBounds.success && currentBounds.data) {
      const b = currentBounds.data;
      await sendJsonCommand(port, 'window:setBounds', {
        x: b.x + 100,
        y: b.y + 100,
        width: b.width,
        height: b.height
      }, 3000);
    }

    globalStore.removeEmbeddedWindow(toolId);
    logger.info({ toolId }, '[Electron Bridge] Released');
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Electron Bridge] Release failed');
    globalStore.removeEmbeddedWindow(toolId);
  }
}

/**
 * Reposition an embedded Electron tool window.
 */
async function reposition(toolId, bounds) {
  const entry = globalStore.getEmbeddedWindow(toolId);
  if (!entry) return;

  const port = getToolPort(toolId);
  if (!port) return;

  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const w = Math.max(1, Math.round(bounds.width));
  const h = Math.max(1, Math.round(bounds.height));

  try {
    await sendJsonCommand(port, 'window:setBounds', { x, y, width: w, height: h }, 5000);
    globalStore.setEmbeddedWindow(toolId, { ...entry, bounds });
    logger.debug({ toolId, bounds }, '[Electron Bridge] Repositioned');
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Electron Bridge] Reposition failed');
  }
}

/**
 * Set always-on-top state.
 */
async function setAlwaysOnTop(toolId, enabled) {
  const port = getToolPort(toolId);
  if (!port) return false;

  try {
    await sendJsonCommand(port, 'window:setAlwaysOnTop', { enabled }, 3000);
    return true;
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[Electron Bridge] setAlwaysOnTop failed');
    return false;
  }
}

/**
 * Send decorations command. For Electron apps, frameless can't be toggled
 * at runtime — this is a no-op but returns success for API compatibility.
 */
async function sendDecorations(toolId, hideTitles) {
  // Electron cannot toggle frame: false at runtime.
  // If frameless is needed, the editor must be started with frame: false.
  logger.debug({ toolId, hideTitles }, '[Electron Bridge] Decorations: no-op (Electron cannot toggle frame at runtime)');
  return true;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  embed,
  release,
  reposition,
  setAlwaysOnTop,
  sendDecorations,
  sendWindowCommand,
};
