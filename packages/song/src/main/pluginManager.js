/**
 * @file Plugin manager.
 * @description Manages tool plugins from the user plugins directory.
 * Each plugin is a self-contained folder with a manifest file.
 * Discovered plugins are automatically registered with the global store.
 */

// ============================================================================
// Expected layout (in ~/.config/song/plugins/):
//   my_tool/
//     bridge_context.json   ← manifest (name, port, entry, …)
//     app.py                ← entry point
//
// The shared venv path is resolved at runtime, so absolute paths are never
// baked into persisted config.
//

const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');
const globalStore = require('./globalStore');
const ipcSync = require('./ipcSync');
const stateManager = require('./stateManager');
const venvManager = require('./venvManager');
const { assertSenderRole } = require('./ipcAuth');

const { ipcMain } = require('electron');

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function normalizeEntry(entry, manifest) {
  if (entry) return entry;
  if (manifest?.startup_command) {
    const parts = manifest.startup_command.split(/\s+/);
    if (parts.length >= 2) {
      return path.basename(parts[parts.length - 1]);
    }
  }
  return 'app.py';
}

// ============================================================================
// CONFIGURATION
// ============================================================================

/** Resolve the base directory for plugins/venv at runtime.
 *  In dev: next to this file (__dirname). In packaged: resourcesPath.
 */
function getAppRoot() {
  try {
    const { app } = require('electron');
    if (app && app.isPackaged) {
      return process.resourcesPath;
    }
  } catch (_) {
    // electron not available in test / worker contexts
  }
  return __dirname;
}

/** Name of the manifest file inside each plugin folder. */
const MANIFEST_NAME = 'bridge_context.json';

/** User-level plugin directory (writable even in packaged builds). */
function getUserPluginsDir() {
  try {
    const { app } = require('electron');
    if (app) {
      return path.join(app.getPath('userData'), 'plugins');
    }
  } catch (_) {}
  return path.join(require('os').homedir(), '.config', 'song', 'plugins');
}

// ============================================================================
// STATE
// ============================================================================

/** Cache of discovered plugins: { toolId: PluginInfo } */
const discoveredPlugins = new Map();

/** Directory currently being scanned (abs path) - always user plugins dir. */
let pluginsDir = getUserPluginsDir();

// ============================================================================
// TYPES  (for documentation)
// ============================================================================

/**
 * @typedef {Object} PluginManifest
 * @property {string} id            - Unique tool identifier
 * @property {string} [application] - Human-readable name (fallback: id)
 * @property {string} [name]        - Alias for application
 * @property {number} [port]          - TCP bridge / service port
 * @property {string} [entry]         - Entry-point file inside plugin dir (default: app.py)
 * @property {string} [description]   - Short description
 * @property {string[]} [capabilities]- Capability list
 * @property {string} [startup_command]- DEPRECATED: ignored; derived at runtime
 * @property {string} [type]          - 'bridge' | 'web' | 'native' (default: 'bridge')
 */

/**
 * @typedef {Object} PluginInfo
 * @property {string} toolId
 * @property {string} name
 * @property {number|null} port
 * @property {string} pluginDir      - Absolute path to the plugin folder
 * @property {string} entryFile      - Absolute path to the entry script
 * @property {string} launchCommand  - Resolved command string (e.g. "/…/venv/bin/python3 /…/my_tool/app.py")
 * @property {string} workingDir     - Same as pluginDir
 * @property {string|null} uiUrl      - For web-ui tools
 * @property {Object} manifest       - The raw manifest object
 * @property {boolean} isDiscovered  - True if found by scanner
 */

// ============================================================================
// VENV RESOLUTION
// ============================================================================

/**
 * Resolve the absolute path to the Python interpreter inside the shared venv.
 * Ensures venv exists before returning path.
 * @returns {string|null} Path to venv Python or null if venv creation failed
 */
function resolveVenvPython() {
  const result = venvManager.ensureVenvExists();
  if (!result.success) {
    logger.error({ error: result.error }, '[PluginManager] Failed to ensure venv exists');
    return null;
  }
  return result.pythonPath;
}

// ============================================================================
// MANIFEST LOADING
// ============================================================================

/**
 * Read and normalise a plugin manifest from disk.
 * @param {string} pluginDir - Absolute path to the plugin folder
 * @returns {PluginManifest|null}
 */
function loadManifest(pluginDir) {
  const manifestPath = path.join(pluginDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return null;

  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);

    // Normalise id
    manifest.id = manifest.id || manifest._service_id || path.basename(pluginDir);

    // Normalise name
    if (!manifest.name && manifest.application) {
      manifest.name = manifest.application;
    }
    if (!manifest.name) manifest.name = manifest.id;

    // Normalise entry
    if (!manifest.entry) {
      // Try to infer from legacy startup_command if present
      if (manifest.startup_command) {
        const parts = manifest.startup_command.split(/\s+/);
        if (parts.length >= 2) {
          manifest.entry = path.basename(parts[parts.length - 1]);
        }
      }
      if (!manifest.entry) manifest.entry = 'app.py';
    }

    // Normalise type — explicit "webview" or "native", default "bridge"
    if (!manifest.type) manifest.type = 'bridge';

    // Normalise uiUrl — auto-generate for webview tools if not specified
    if (!manifest.uiUrl && manifest.type === 'webview') {
      // uiUrl will be set at launch time when port is assigned
      manifest.uiUrl = null; // explicitly null, filled in at launch
    }

    return manifest;
  } catch (err) {
    logger.warn({ pluginDir, err: err.message }, '[PluginManager] Failed to parse manifest');
    return null;
  }
}

// ============================================================================
// PLUGIN DISCOVERY
// ============================================================================

/**
 * Scan a single plugins directory and return a list of valid PluginInfo objects.
 * Does NOT mutate global state — pure function.
 * @param {string} dir - Directory to scan
 * @returns {PluginInfo[]}
 */
function _scanSingleDir(dir) {
  if (!fs.existsSync(dir)) {
    logger.warn({ dir }, '[PluginManager] Plugins directory does not exist');
    return [];
  }

  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const pluginDir = path.join(dir, entry.name);
    const manifest = loadManifest(pluginDir);
    if (!manifest) continue;

    const toolId = manifest.id;
    const entryFile = path.join(pluginDir, manifest.entry);

    // Validate that the entry file actually exists
    if (!fs.existsSync(entryFile)) {
      logger.warn({ toolId, entryFile }, '[PluginManager] Entry file does not exist; skipping plugin');
      continue;
    }

    const python = resolveVenvPython();
    const launchCommand = `"${python}" "${entryFile}"`;

    results.push({
      toolId,
      name: manifest.name,
      port: manifest.port || null,
      pluginDir,
      entryFile,
      launchCommand,
      workingDir: pluginDir,
      uiUrl: manifest.uiUrl || null,
      mirrorUrl: manifest.mirrorUrl || null,
      manifest,
      isDiscovered: true,
    });
  }

  return results;
}

/**
 * Scan the user plugins directory and return PluginInfo objects.
 * Only scans the user plugins directory - no built-in/toolbox scanning.
 * @param {string} [userDir] - User plugins directory (defaults to getUserPluginsDir())
 * @returns {PluginInfo[]}
 */
function scanPlugins(userDir = getUserPluginsDir()) {
  // Only scan user plugins directory - toolbox/built-in discovery removed
  return _scanSingleDir(userDir);
}

// ============================================================================
// REGISTRATION
// ============================================================================

/**
 * Register a single discovered plugin with the global store.
 * If the tool is already registered (e.g. from persisted services.json),
 * this updates only the launch metadata while preserving user overrides.
 * @param {PluginInfo} plugin
 */
function registerPlugin(plugin) {
  const existing = globalStore.getService(plugin.toolId);

  // Use existing port or let dynamic assignment happen later
  // Don't use manifest.bridge_port - Song uses dynamic port allocation
  const port = existing?.port || null;

  const serviceRecord = {
    toolId: plugin.toolId,
    type: plugin.manifest.type || 'tool',
    port: port,
    status: existing?.status || 'idle',
    manifest: plugin.manifest,
    manifestPath: path.join(plugin.pluginDir, MANIFEST_NAME),
    env: existing?.env ?? plugin.manifest.env ?? {},
    // Plugin-derived fields (can be overridden by user via UI)
    launchCommand: existing?.launchCommand || plugin.launchCommand,
    workingDir: existing?.workingDir || plugin.workingDir,
    uiUrl: existing?.uiUrl || plugin.uiUrl,
    mirrorUrl: existing?.mirrorUrl || plugin.mirrorUrl,
    // Native embedding metadata
    endpointId: existing?.endpointId || plugin.manifest.endpointId || null,
    windowType: existing?.windowType || plugin.manifest.windowType || null,
    dockedByDefault: existing?.dockedByDefault ?? plugin.manifest.dockedByDefault ?? true,
    // Preserve the user's chat-only-on-activate preference across restarts.
    chatOnlyOnActivate: existing?.chatOnlyOnActivate ?? plugin.manifest.chatOnlyOnActivate ?? false,
    isDiscovered: true,
    discoveredAt: new Date().toISOString(),
  };

  // If user has previously customised the launch command, preserve it
  if (existing && existing.launchCommand && !existing.isDiscovered) {
    serviceRecord.launchCommand = existing.launchCommand;
    serviceRecord.workingDir = existing.workingDir || plugin.workingDir;
  }

  globalStore.setService(plugin.toolId, serviceRecord);
  discoveredPlugins.set(plugin.toolId, plugin);

  logger.info(
    { toolId: plugin.toolId, port, entry: plugin.manifest.entry },
    '[PluginManager] Registered discovered plugin'
  );
}

/**
 * Scan the plugins directories and register every valid plugin found.
 * Idempotent — safe to call multiple times.
 * @param {Object} [opts]
 * @param {string} [opts.dir]     - Built-in plugins directory to scan
 * @param {string} [opts.userDir] - User plugins directory to scan
 * @param {boolean} [opts.save]   - Persist services after registration
 */
function discoverAndRegister(opts = {}) {
  // Only scan user plugins directory - toolbox scanning removed
  const userDir = opts.userDir || getUserPluginsDir();

  const plugins = scanPlugins(userDir);
  for (const p of plugins) {
    registerPlugin(p);
  }

  if (opts.save !== false) {
    stateManager.saveServices();
  }

  logger.info(
    { count: plugins.length, dir: userDir },
    '[PluginManager] Plugin discovery complete'
  );

  return plugins;
}

// ============================================================================
// QUERY API
// ============================================================================

/**
 * Get a single discovered plugin by toolId.
 * @param {string} toolId
 * @returns {PluginInfo|undefined}
 */
function getPlugin(toolId) {
  return discoveredPlugins.get(toolId);
}

/**
 * Get all discovered plugins.
 * @returns {PluginInfo[]}
 */
function getAllPlugins() {
  return Array.from(discoveredPlugins.values());
}

/**
 * Check whether a toolId was discovered by the scanner (vs manually added).
 * @param {string} toolId
 * @returns {boolean}
 */
function isDiscovered(toolId) {
  return discoveredPlugins.has(toolId);
}

// ============================================================================
// LIFECYCLE
// ============================================================================

/**
 * Re-scan the plugins directories and sync with global store.
 * New plugins are added; removed plugin directories are marked 'orphaned'.
 * @param {Object} [opts]
 */
function rescan(opts = {}) {
  // Mark current discovered set
  const previouslyDiscovered = new Set(discoveredPlugins.keys());

  // Re-scan and register - only user plugins directory
  const current = discoverAndRegister({ ...opts, save: false });

  // Detect removals
  const currentIds = new Set(current.map(p => p.toolId));
  for (const toolId of previouslyDiscovered) {
    if (!currentIds.has(toolId)) {
      discoveredPlugins.delete(toolId);
      const svc = globalStore.getService(toolId);
      if (svc && svc.isDiscovered) {
        svc.status = 'orphaned';
        globalStore.setService(toolId, svc);
        logger.info({ toolId }, '[PluginManager] Plugin directory removed; marked orphaned');
      }
    }
  }

  stateManager.saveServices();
  return current;
}

// ============================================================================
// VALIDATION
// ============================================================================

/**
 * Validate a candidate plugin folder.
 * @param {string} candidateDir - Absolute path to the candidate folder
 * @returns {{valid: boolean, errors: string[], warnings: string[]}}
 */
function validatePluginDir(candidateDir) {
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(candidateDir)) {
    errors.push('Directory does not exist');
    return { valid: false, errors, warnings };
  }

  const manifestPath = path.join(candidateDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) {
    errors.push(`Missing ${MANIFEST_NAME}`);
  } else {
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(raw);
      if (!manifest.id && !manifest._service_id) {
        errors.push('Manifest missing id or _service_id');
      }
      if (manifest.port !== undefined && (typeof manifest.port !== 'number' || manifest.port < 1 || manifest.port > 65535)) {
        warnings.push('Port is not a valid TCP port number');
      }
    } catch (err) {
      errors.push(`Invalid JSON in ${MANIFEST_NAME}: ${err.message}`);
    }
  }

  // Try to locate an entry file
  const manifest = loadManifest(candidateDir);
  const entry = manifest?.entry || 'app.py';
  const entryFile = path.join(candidateDir, entry);
  if (!fs.existsSync(entryFile)) {
    errors.push(`Entry file not found: ${entry}`);
  } else {
    // Optional: naïve check for __main__ block
    const content = fs.readFileSync(entryFile, 'utf8');
    if (!content.includes("if __name__") && !content.includes("__main__")) {
      warnings.push('Entry file does not contain a __main__ guard; it may not start correctly');
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Copy an external tool directory into the user plugin directory and register it.
 * @param {string} sourceDir - Absolute path to the external tool folder
 * @returns {{success: boolean, toolId?: string, errors?: string[]}}
 */
function addExternalPlugin(sourceDir) {
  const validation = validatePluginDir(sourceDir);
  if (!validation.valid) {
    return { success: false, errors: validation.errors };
  }

  const manifest = loadManifest(sourceDir);
  const toolId = manifest.id;
  const userDir = getUserPluginsDir();
  if (!fs.existsSync(userDir)) {
    fs.mkdirSync(userDir, { recursive: true });
  }

  const destDir = path.join(userDir, path.basename(sourceDir));
  if (fs.existsSync(destDir)) {
    return { success: false, errors: [`Destination already exists: ${destDir}`] };
  }

  try {
    fs.cpSync(sourceDir, destDir, { recursive: true });
  } catch (err) {
    return { success: false, errors: [`Copy failed: ${err.message}`] };
  }

  // Re-scan and register
  const plugins = scanPlugins(pluginsDir, userDir);
  const added = plugins.find(p => p.toolId === toolId);
  if (added) {
    registerPlugin(added);
    stateManager.saveServices();
  }

  return { success: true, toolId };
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register plugin-manager IPC handlers.
 * Call once during app startup (after ipcMain is available).
 */
function registerPluginIpc() {
  // List all discovered plugins
  ipcMain.handle('plugin:list', () => {
    return getAllPlugins().map(p => ({
      toolId: p.toolId,
      name: p.name,
      port: p.port,
      pluginDir: p.pluginDir,
      entryFile: p.entryFile,
      launchCommand: p.launchCommand,
      workingDir: p.workingDir,
      uiUrl: p.uiUrl,
      isDiscovered: p.isDiscovered,
    }));
  });

  // Rescan plugins directory
  ipcMain.handle('plugin:rescan', (event) => {
    assertSenderRole(event, 'configuration', 'Plugin rescan');
    const plugins = rescan();
    return { success: true, count: plugins.length };
  });

  // Get plugin details
  ipcMain.handle('plugin:get', (event, toolId) => {
    const p = getPlugin(toolId);
    if (!p) return null;
    return {
      toolId: p.toolId,
      name: p.name,
      port: p.port,
      pluginDir: p.pluginDir,
      entryFile: p.entryFile,
      launchCommand: p.launchCommand,
      workingDir: p.workingDir,
      uiUrl: p.uiUrl,
      manifest: p.manifest,
      isDiscovered: p.isDiscovered,
    };
  });

  // Check if a tool is a discovered plugin
  ipcMain.handle('plugin:is-discovered', (event, toolId) => {
    return isDiscovered(toolId);
  });

  // Validate a candidate plugin folder
  ipcMain.handle('plugin:validate', (event, candidateDir) => {
    assertSenderRole(event, 'configuration', 'Plugin validation');
    return validatePluginDir(candidateDir);
  });

  // Add an external plugin from a source directory
  ipcMain.handle('plugin:add-external', (event, sourceDir) => {
    assertSenderRole(event, 'configuration', 'Plugin import');
    return addExternalPlugin(sourceDir);
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Configuration
  MANIFEST_NAME,
  getUserPluginsDir,

  // Discovery
  scanPlugins,
  discoverAndRegister,
  rescan,

  // Query
  getPlugin,
  getAllPlugins,
  isDiscovered,

  // Venv (via venvManager)
  resolveVenvPython,

  // Validation / External tools
  validatePluginDir,
  addExternalPlugin,

  // IPC
  registerPluginIpc,
};
