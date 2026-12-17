/**
 * Bundled Tool Installer
 *
 * Installs tools shipped with the app (in bundled-tools/) on first run.
 * Also exposes a manual trigger for the "Install default tools" button.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { logger } = require('./logger');

// ============================================================================
// PATH RESOLUTION
// ============================================================================

/**
 * Get the path to bundled tools directory.
 * In dev: project-root/bundled-tools/
 * In packaged: process.resourcesPath/bundled-tools/
 */
function getBundledToolsPath() {
  try {
    if (app && app.isPackaged) {
      return path.join(process.resourcesPath, 'bundled-tools');
    }
  } catch (_) {}
  // Dev mode: relative to this file (src/main/) → project root
  return path.join(__dirname, '..', '..', 'bundled-tools');
}

// ============================================================================
// DISCOVERY
// ============================================================================

/**
 * Scan bundled-tools/ for valid tool directories.
 * A valid tool directory contains a bridge_context.json manifest.
 * @returns {string[]} Array of absolute paths to tool directories
 */
function discoverBundledTools() {
  const bundledPath = getBundledToolsPath();

  if (!fs.existsSync(bundledPath)) {
    logger.info({ path: bundledPath }, '[BundledTools] No bundled tools directory found');
    return [];
  }

  const entries = fs.readdirSync(bundledPath, { withFileTypes: true });
  const tools = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const toolDir = path.join(bundledPath, entry.name);
    const manifestPath = path.join(toolDir, 'bridge_context.json');

    if (fs.existsSync(manifestPath)) {
      tools.push(toolDir);
      logger.info({ tool: entry.name }, '[BundledTools] Found bundled tool');
    }
  }

  return tools;
}

// ============================================================================
// INSTALL
// ============================================================================

/**
 * Install all bundled tools into the user's plugins directory.
 * Skips tools that are already installed.
 * Continues on individual failures — one bad tool doesn't block the rest.
 *
 * @returns {{success: boolean, installed: string[], skipped: string[], failed: Array<{tool: string, error: string}>}}
 */
async function installBundledTools() {
  const toolInstaller = require('./toolInstaller');
  const ipcSync = require('./ipcSync');

  const toolDirs = discoverBundledTools();

  if (toolDirs.length === 0) {
    logger.info('[BundledTools] No bundled tools to install');
    return { success: true, installed: [], skipped: [], failed: [] };
  }

  logger.info({ count: toolDirs.length }, '[BundledTools] Installing bundled tools...');

  const installed = [];
  const skipped = [];
  const failed = [];

  for (const toolDir of toolDirs) {
    const toolName = path.basename(toolDir);
    try {
      const result = await toolInstaller.installTool(toolDir, { skipDeps: false });

      if (result.success) {
        installed.push(toolName);
        logger.info({ tool: toolName, port: result.port }, '[BundledTools] Installed');
      } else if (result.error && result.error.includes('already installed')) {
        skipped.push(toolName);
        logger.info({ tool: toolName }, '[BundledTools] Already installed, skipping');
      } else {
        failed.push({ tool: toolName, error: result.error || 'Unknown error' });
        logger.warn({ tool: toolName, error: result.error }, '[BundledTools] Install failed');
      }
    } catch (err) {
      failed.push({ tool: toolName, error: err.message });
      logger.error({ tool: toolName, err: err.message }, '[BundledTools] Install exception');
    }
  }

  // Broadcast update so picklists refresh
  if (installed.length > 0) {
    ipcSync.emitServicesUpdated();
  }

  logger.info(
    { installed: installed.length, skipped: skipped.length, failed: failed.length },
    '[BundledTools] Installation complete'
  );

  return { success: failed.length === 0, installed, skipped, failed };
}

// ============================================================================
// IPC HANDLER (for manual "Install default tools" button)
// ============================================================================

/**
 * Register IPC handler for manual bundled tool installation trigger
 */
function registerIpcHandler(ipcMain) {
  ipcMain.handle('bundled-tools:install', async () => {
    return await installBundledTools();
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  getBundledToolsPath,
  discoverBundledTools,
  installBundledTools,
  registerIpcHandler
};
