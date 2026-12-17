/**
 * @file Tool install & activation handlers.
 * @description Model-callable tools for installing packaged `.songtool` tools
 * and activating (showing the UI of) any installed tool.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { logger } = require('../logger');
const globalStore = require('../globalStore');
const toolInstaller = require('../toolInstaller');
const toolManager = require('../toolManager');
const ipcSync = require('../ipcSync');

/**
 * Build the active-tool object expected by ipcSync.setActiveTool().
 * @param {Object} svc - Service record from globalStore.getService(toolId).
 * @returns {Object} Active tool object {toolId, port, manifest, uiUrl, mirrorUrl}.
 */
function buildActiveTool(svc) {
  return {
    toolId: svc.toolId,
    port: svc.port ?? null,
    manifest: svc.manifest ?? {},
    uiUrl: svc.uiUrl ?? null,
    mirrorUrl: svc.mirrorUrl ?? null,
  };
}

/**
 * Download a `.songtool` package from a URL to a temporary file.
 * @param {string} url - http(s) URL to download.
 * @returns {Promise<string>} Absolute path to the downloaded temp file.
 */
async function downloadPackage(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Cohira Song/0.2 tool installer' },
  });
  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'songtool-dl-'));
  const tmpPath = path.join(tmpDir, 'package.songtool');
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(tmpPath, buffer);
  return tmpPath;
}

/**
 * Activate an installed tool and display its UI.
 * Launches the tool first if it is not already running.
 * @param {string} toolId - The tool identifier.
 * @returns {Promise<string>} Human-readable status summary.
 */
async function activateToolById(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc) {
    return `Error: Tool "${toolId}" is not installed. Install it first with install_songtool.`;
  }

  // Launch if not already running (handleLaunch connects to a live process
  // instead of respawning when the tool is already up).
  const isRunning = !!globalStore.getProcess(toolId) || svc.status === 'running';
  if (!isRunning) {
    const launchResult = await toolManager.handleLaunch(toolId);
    if (launchResult && launchResult.success === false) {
      return `Error: Failed to launch "${toolId}": ${launchResult.error?.message || launchResult.error || 'unknown error'}`;
    }
  }

  ipcSync.setActiveTool(buildActiveTool(svc));

  const uiType = svc.uiUrl ? 'webview' : (svc.type || 'native');
  return `Tool "${toolId}" activated (${uiType}). Its UI is now displayed in the tool window.`;
}

/**
 * Install a packaged `.songtool` tool from a local path or URL, then
 * automatically activate it so its UI appears.
 * @param {Object} args - { source: string, launch?: boolean }.
 * @returns {Promise<string>} Human-readable summary.
 */
async function toolInstallSongtool(args) {
  const source = args?.source;
  if (!source || typeof source !== 'string') {
    return 'Error: install_songtool requires a "source" (local path or http(s):// URL).';
  }

  let packagePath = source;
  let downloaded = false;

  try {
    if (/^https?:\/\//i.test(source)) {
      packagePath = await downloadPackage(source);
      downloaded = true;
    }

    if (!fs.existsSync(packagePath)) {
      return `Error: Package not found at "${source}".`;
    }

    const result = await toolInstaller.installToolPackage(packagePath, {});
    if (!result.success) {
      return `Error: Installation failed: ${result.error || 'unknown error'}`;
    }

    // Refresh the renderer tool selector and model tool list.
    ipcSync.emitServicesUpdated();

    // Optionally launch the tool process.
    if (args.launch) {
      const launchResult = await toolManager.handleLaunch(result.toolId);
      if (launchResult && launchResult.success === false) {
        logger.warn({ toolId: result.toolId, error: launchResult.error }, '[ToolInstall] Launch failed after install');
      }
    }

    // Auto-activate so the UI appears immediately.
    const activateSummary = await activateToolById(result.toolId);

    return `Installed tool "${result.toolId}" (port ${result.port ?? 'auto'}). ${activateSummary}`;
  } catch (err) {
    logger.error({ err: err.message, source }, '[ToolInstall] install_songtool failed');
    return `Error: install_songtool failed: ${err.message || String(err)}`;
  } finally {
    if (downloaded && packagePath) {
      try {
        fs.rmSync(path.dirname(packagePath), { recursive: true, force: true });
      } catch (_) {}
    }
  }
}

/**
 * Update an already-installed tool in place from a local directory or package.
 * @param {Object} args - { source: string, launch?: boolean }.
 * @returns {Promise<string>} Human-readable summary.
 */
async function toolUpdateSongtool(args) {
  const source = args?.source;
  if (!source || typeof source !== 'string') {
    return 'Error: update_songtool requires a "source" (local path to a tool directory or .songtool package).';
  }

  try {
    if (!fs.existsSync(source)) {
      return `Error: Source not found at "${source}".`;
    }

    const result = await toolInstaller.updateTool(source, { launch: args.launch !== false });
    if (!result.success) {
      return `Error: Update failed: ${result.error || 'unknown error'}`;
    }

    ipcSync.emitServicesUpdated();

    const relaunchNote = result.relaunched
      ? ' The tool was relaunched with the updated files.'
      : '';
    return `Updated tool "${result.toolId}" (port ${result.port ?? 'auto'}).${relaunchNote}`;
  } catch (err) {
    logger.error({ err: err.message, source }, '[ToolInstall] update_songtool failed');
    return `Error: update_songtool failed: ${err.message || String(err)}`;
  }
}

/**
 * Activate an installed tool and display its UI.
 * @param {Object} args - { tool_id: string }.
 * @returns {Promise<string>} Human-readable summary.
 */
async function toolActivateTool(args) {
  const toolId = args?.tool_id;
  if (!toolId || typeof toolId !== 'string') {
    return 'Error: activate_tool requires a "tool_id".';
  }

  try {
    return await activateToolById(toolId);
  } catch (err) {
    logger.error({ err: err.message, toolId }, '[ToolInstall] activate_tool failed');
    return `Error: activate_tool failed: ${err.message || String(err)}`;
  }
}

module.exports = {
  toolInstallSongtool,
  toolUpdateSongtool,
  toolActivateTool,
};
