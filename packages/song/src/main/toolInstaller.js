/**
 * Tool Installer Module
 * 
 * Manages the installation, validation, and dependency management
 * of external tools. Replaces auto-discovery with explicit onboarding.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const tar = require('tar');
const { app, BrowserWindow, ipcMain } = require('electron');
const { logger } = require('./logger');
const globalStore = require('./globalStore');
const stateManager = require('./stateManager');
const venvManager = require('./venvManager');

const MANIFEST_NAME = 'bridge_context.json';
const REQUIREMENTS_NAME = 'requirements.txt';
const PACKAGE_EXTENSION = '.songtool';
const RESOLVED_ENV_NAME = 'song-env.json';
const PROTECTED_ENV_NAMES = new Set(['cohira_bridge_port']);

function validateLaunchEnv(env, source) {
  if (env === undefined || env === null) return { valid: true, env: {} };
  if (typeof env !== 'object' || Array.isArray(env)) {
    return { valid: false, error: `${source} must be an object of string values` };
  }

  const validated = {};
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return { valid: false, error: `${source} contains invalid environment variable name: ${name}` };
    }
    if (PROTECTED_ENV_NAMES.has(name.toLowerCase())) {
      return { valid: false, error: `${source} cannot override protected variable: ${name}` };
    }
    if (typeof value !== 'string') {
      return { valid: false, error: `${source}.${name} must be a string` };
    }
    validated[name] = value;
  }
  return { valid: true, env: validated };
}

function readResolvedToolEnv(toolDir) {
  const resolvedEnvPath = path.join(toolDir, RESOLVED_ENV_NAME);
  if (!fs.existsSync(resolvedEnvPath)) return { success: true, env: {} };

  try {
    const parsed = JSON.parse(fs.readFileSync(resolvedEnvPath, 'utf8'));
    const validation = validateLaunchEnv(parsed, RESOLVED_ENV_NAME);
    if (!validation.valid) return { success: false, error: validation.error };
    return { success: true, env: validation.env };
  } catch (err) {
    return { success: false, error: `Invalid ${RESOLVED_ENV_NAME}: ${err.message}` };
  }
}

function getToolLaunchEnv(toolDir, manifest) {
  const manifestEnv = validateLaunchEnv(manifest.env, 'Manifest env');
  if (!manifestEnv.valid) return { success: false, error: manifestEnv.error };

  const resolvedEnv = readResolvedToolEnv(toolDir);
  if (!resolvedEnv.success) return resolvedEnv;
  return { success: true, env: { ...manifestEnv.env, ...resolvedEnv.env } };
}

function getUserPluginsDir() {
  try {
    if (app) {
      return path.join(app.getPath('userData'), 'plugins');
    }
  } catch (_) {}
  return path.join(require('os').homedir(), '.config', 'song', 'plugins');
}

/**
 * Resolve the port for a tool, preferring the manifest's port but falling back
 * to a free port when the manifest port is missing or already in use.
 * @param {Object} manifest - The tool manifest
 * @param {string} toolId - The tool identifier
 * @returns {number|null} The resolved port, or null if none could be assigned
 */
function resolveToolPort(manifest, toolId) {
  const usedPorts = new Set(globalStore.getUsedPorts());
  const manifestPort = manifest.port;

  if (manifestPort && !usedPorts.has(manifestPort)) {
    return manifestPort;
  }

  if (manifestPort && usedPorts.has(manifestPort)) {
    logger.warn(
      { toolId, port: manifestPort },
      '[ToolInstaller] Manifest port already in use — assigning a free port'
    );
  }

  try {
    const port = globalStore.getNextAvailablePort();
    logger.info({ toolId, port }, '[ToolInstaller] Auto-assigned port');
    return port;
  } catch (err) {
    logger.error({ toolId, err: err.message }, '[ToolInstaller] Failed to auto-assign port');
    return null;
  }
}

/**
 * Resolve the venv Python path, ensuring venv exists
 * @returns {string|null} Path to venv Python or null if creation failed
 */
function resolveVenvPython() {
  const result = venvManager.ensureVenvExists();
  if (!result.success) {
    logger.error({ error: result.error }, '[ToolInstaller] Failed to ensure venv exists');
    return null;
  }
  return result.pythonPath;
}

/**
 * Validate a tool directory before installation
 */
function validateToolDirectory(toolDir) {
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(toolDir)) {
    errors.push('Directory does not exist');
    return { valid: false, errors, warnings };
  }

  const manifestPath = path.join(toolDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) {
    errors.push(`Missing ${MANIFEST_NAME} manifest file`);
    return { valid: false, errors, warnings };
  }

  let manifest;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    manifest = JSON.parse(raw);
  } catch (err) {
    errors.push(`Invalid JSON in ${MANIFEST_NAME}: ${err.message}`);
    return { valid: false, errors, warnings };
  }

  if (!manifest.id && !manifest._service_id) {
    errors.push('Manifest missing required field: id or _service_id');
  }

  const toolId = manifest.id || manifest._service_id;
  const existing = globalStore.getService(toolId);
  if (existing) {
    errors.push(`Tool "${toolId}" is already installed`);
  }

  if (manifest.port !== undefined) {
    if (typeof manifest.port !== 'number' || manifest.port < 1 || manifest.port > 65535) {
      warnings.push('Port is not a valid TCP port number (1-65535)');
    }
  }

  const envValidation = validateLaunchEnv(manifest.env, 'Manifest env');
  if (!envValidation.valid) {
    errors.push(envValidation.error);
  }

  if (fs.existsSync(path.join(toolDir, 'manifest.json'))) {
    warnings.push('Legacy manifest.json is present; bridge_context.json is the canonical manifest');
  }

  const hookScript = manifest.installHook || manifest.install_hook;
  if (hookScript && !fs.existsSync(path.join(toolDir, hookScript))) {
    warnings.push(`Install hook script not found: ${hookScript}`);
  }

  const entry = manifest.entry || 'app.py';
  const entryFile = path.join(toolDir, entry);
  if (!fs.existsSync(entryFile)) {
    errors.push(`Entry file not found: ${entry}`);
  }

  const requirementsPath = path.join(toolDir, REQUIREMENTS_NAME);
  if (!fs.existsSync(requirementsPath)) {
    warnings.push(`No ${REQUIREMENTS_NAME} found; tool may have missing dependencies`);
  }

  return { 
    valid: errors.length === 0, 
    errors, 
    warnings,
    manifest: errors.length === 0 ? manifest : null
  };
}

/**
 * Install dependencies from requirements.txt into the shared venv
 */
async function installDependencies(toolDir, progressCallback = null) {
  const requirementsPath = path.join(toolDir, REQUIREMENTS_NAME);
  
  if (!fs.existsSync(requirementsPath)) {
    return { success: true, output: 'No dependencies to install' };
  }

  // Ensure venv exists and install requirements using venvManager
  return await venvManager.installRequirements(requirementsPath, progressCallback);
}

/**
 * Run a tool's custom install hook (manifest.installHook).
 *
 * Some tools need to install into a target environment other than SONG's shared
 * venv — e.g. Spyder's plugin must be pip-installed into the bundled
 * `spyder-runtime` conda env so Spyder can discover it via its entry-point
 * group. The hook is a small script shipped inside the tool that knows how to
 * locate that environment cross-platform.
 *
 * The hook is invoked as:  <python> <hookScript> <toolDir>
 * where <python> is SONG's shared-venv Python (always present after install).
 *
 * @param {string} toolDir - Absolute path to the installed tool directory.
 * @param {Object} manifest - The tool manifest (may carry installHook + installHookArgs).
 * @param {Function} [progressCallback] - Progress callback.
 * @returns {Promise<{success: boolean, output?: string, error?: string}>}
 */
async function runInstallHook(toolDir, manifest, progressCallback = null) {
  const hookScript = manifest && (manifest.installHook || manifest.install_hook);
  if (!hookScript) {
    return { success: true, output: 'No install hook' };
  }

  const hookPath = path.join(toolDir, hookScript);
  if (!fs.existsSync(hookPath)) {
    return { success: false, error: `Install hook script not found: ${hookScript}` };
  }

  const venvResult = venvManager.ensureVenvExists();
  if (!venvResult.success) {
    return { success: false, error: `Failed to setup Python environment for install hook: ${venvResult.error}` };
  }

  const args = [hookPath, toolDir];
  if (Array.isArray(manifest.installHookArgs)) {
    args.push(...manifest.installHookArgs);
  }

  if (progressCallback) {
    progressCallback({ step: 'hook', message: 'Running tool install hook...' });
  }

  return await new Promise((resolve) => {
    // Install hooks can legitimately take a long time (e.g. cloning a repo,
    // installing torch, downloading model weights), so allow up to 30 minutes.
    execFile(venvResult.pythonPath, args, { timeout: 1800000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${stdout || ''}${stderr ? '\n' + stderr : ''}`.trim();
      if (err) {
        logger.error({ toolDir, hookScript, output }, '[ToolInstaller] Install hook failed');
        resolve({ success: false, error: `Install hook failed: ${err.message}`, output });
      } else {
        logger.info({ toolDir, hookScript }, '[ToolInstaller] Install hook completed');
        resolve({ success: true, output });
      }
    });
  });
}

/**
 * Install a tool from source directory
 */
async function installTool(sourceDir, options = {}, progressCallback = null) {
  const { skipDeps = false, skipHook = false } = options;

  // Step 1: Validate
  if (progressCallback) {
    progressCallback({ step: 'validate', message: 'Validating tool...' });
  }

  const validation = validateToolDirectory(sourceDir);
  if (!validation.valid) {
    return { 
      success: false, 
      error: `Validation failed: ${validation.errors.join(', ')}` 
    };
  }

  const manifest = validation.manifest;
  const toolId = manifest.id || manifest._service_id;
  const userDir = getUserPluginsDir();

  // Step 2: Copy to user plugins
  if (progressCallback) {
    progressCallback({ step: 'copy', message: 'Copying tool files...' });
  }

  if (!fs.existsSync(userDir)) {
    fs.mkdirSync(userDir, { recursive: true });
  }

  const targetDir = path.join(userDir, path.basename(sourceDir));
  
  if (fs.existsSync(targetDir)) {
    return { success: false, error: `Tool already exists at ${targetDir}` };
  }

  try {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
  } catch (err) {
    return { success: false, error: `Copy failed: ${err.message}` };
  }

  // Step 3: Install dependencies
  if (!skipDeps) {
    if (progressCallback) {
      progressCallback({ step: 'deps', message: 'Installing dependencies...' });
    }

    const depResult = await installDependencies(targetDir, (update) => {
      if (progressCallback) progressCallback({ step: 'deps', ...update });
    });

    if (!depResult.success) {
      // Rollback
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true });
      }
      return { success: false, error: `Dependency installation failed: ${depResult.error}` };
    }
  }

  fs.rmSync(path.join(targetDir, RESOLVED_ENV_NAME), { force: true });
  if (!skipHook) {
    const hookResult = await runInstallHook(targetDir, manifest, (update) => {
      if (progressCallback) progressCallback({ step: 'hook', ...update });
    });
    if (!hookResult.success) {
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true });
      }
      return { success: false, error: hookResult.error };
    }
  }

  const launchEnv = getToolLaunchEnv(targetDir, manifest);
  if (!launchEnv.success) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    return { success: false, error: launchEnv.error };
  }

  // Step 4: Register
  if (progressCallback) {
    progressCallback({ step: 'register', message: 'Registering tool...' });
  }

  // Auto-assign port if not specified in manifest, or if the manifest port is taken
  const assignedPort = resolveToolPort(manifest, toolId);

  const entry = manifest.entry || 'app.py';
  const entryFile = path.join(targetDir, entry);
  
  // Ensure venv exists and get Python path
  const venvResult = venvManager.ensureVenvExists();
  if (!venvResult.success) {
    // Rollback
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true });
    }
    return { success: false, error: `Failed to setup Python environment: ${venvResult.error}` };
  }
  
  const python = venvResult.pythonPath;
  
  // Build launch command with port injection (paths quoted for cross-platform spaces)
  let launchCommand = `"${python}" "${entryFile}"`;
  if (assignedPort) {
    launchCommand += ` --port ${assignedPort}`;
  }

  const serviceRecord = {
    toolId,
    type: manifest.type || 'tool',
    port: assignedPort,
    status: 'idle',
    manifest,
    manifestPath: path.join(targetDir, MANIFEST_NAME),
    env: launchEnv.env,
    launchCommand,
    workingDir: targetDir,
    // Auto-generate uiUrl for webview tools: http://127.0.0.1:{port}
    uiUrl: manifest.uiUrl || (manifest.type === 'webview' && assignedPort ? `http://127.0.0.1:${assignedPort}` : null),
    mirrorUrl: manifest.mirrorUrl || null,
    // Native embedding metadata
    endpointId: manifest.endpointId || null,
    windowType: manifest.windowType || null,
    dockedByDefault: manifest.dockedByDefault ?? true,
    // Enter chat-only sidebar mode when this tool is activated (default off).
    chatOnlyOnActivate: manifest.chatOnlyOnActivate ?? false,
    isInstalled: true,
    installedAt: new Date().toISOString(),
  };

  globalStore.setService(toolId, serviceRecord);
  stateManager.saveServices();

  // Register the JSON-RPC endpoint so SONG can discover/execute the tool's methods.
  registerToolEndpoint(serviceRecord);

  // Register any MCP servers the tool declares in its manifest.
  registerToolMcpServers(serviceRecord);

  if (progressCallback) {
    progressCallback({ step: 'complete', message: `Installation complete! Port: ${assignedPort || 'none'}` });
  }

  return { success: true, toolId, port: assignedPort };
}

/**
 * Register a JSON-RPC endpoint for an installed tool.
 *
 * This closes the gap where a tool's service was registered in services.json
 * but its JSON-RPC endpoint was never added to jsonrpc-endpoints.json, so the
 * model could not actually call the tool's methods.
 *
 * @param {Object} serviceRecord - The service record (must have toolId, port, manifest)
 * @returns {void}
 */
function registerToolEndpoint(serviceRecord) {
  const { toolId, port, manifest } = serviceRecord;
  if (!port) return;

  const endpointId = manifest.endpointId || toolId;
  const name = manifest.name || manifest.application || toolId;

  try {
    const jsonRpcManager = require('./jsonRpcManager');
    const expectedUrl = `http://127.0.0.1:${port}`;
    const existing = jsonRpcManager.getEndpoint(endpointId);
    if (existing) {
      if (existing.url !== expectedUrl) {
        logger.info({ endpointId, oldUrl: existing.url, newUrl: expectedUrl }, '[ToolInstaller] Updating JSON-RPC endpoint URL to match assigned port');
        jsonRpcManager.updateEndpoint(endpointId, { url: expectedUrl }).catch(err => {
          logger.warn({ endpointId, err: err.message }, '[ToolInstaller] Failed to update JSON-RPC endpoint URL');
        });
      } else {
        logger.info({ endpointId }, '[ToolInstaller] JSON-RPC endpoint already registered');
      }
      return;
    }

    const result = jsonRpcManager.addEndpoint({
      id: endpointId,
      name,
      url: expectedUrl,
      headers: {},
      methods: [],
      enabled: true,
      autoConnect: true,
      toolId
    });

    if (result && result.success) {
      logger.info({ endpointId, port }, '[ToolInstaller] Registered JSON-RPC endpoint');
    } else {
      logger.warn({ endpointId, result }, '[ToolInstaller] Failed to register JSON-RPC endpoint');
    }
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[ToolInstaller] Could not register JSON-RPC endpoint');
  }
}

/**
 * Register the MCP servers declared by a tool's manifest with SONG's native
 * MCP manager.
 *
 * Tools that expose a built-in MCP server (e.g. Unreal's ModelContextProtocol
 * plugin, Blender's MCP add-on) declare it in `manifest.mcpServers` instead of
 * re-implementing an MCP client in Python. SONG connects to it directly and
 * surfaces its tools as `mcp_{serverId}_{toolName}` — the same path as any
 * user-configured MCP server.
 *
 * Each entry supports the same shape as a user MCP server config:
 *   { id, name, transport: 'stdio'|'sse'|'streamable-http', command?, args?,
 *     env?, url?, token?, autoConnect? }
 *
 * `autoConnect` defaults to false for tool-declared servers: the server is
 * connected lazily when the tool is launched (see toolManager), not at install
 * time, since the tool's process isn't running yet.
 *
 * @param {Object} serviceRecord - The service record (must have toolId, manifest)
 * @returns {void}
 */
function registerToolMcpServers(serviceRecord) {
  const { toolId, manifest } = serviceRecord;
  const servers = manifest && manifest.mcpServers;
  if (!Array.isArray(servers) || servers.length === 0) return;

  const mcpManager = require('./mcpManager');

  for (const server of servers) {
    if (!server || !server.id) {
      logger.warn({ toolId }, '[ToolInstaller] Skipping MCP server entry without an id');
      continue;
    }

    const existing = mcpManager.getRawConfig(server.id);
    if (existing) {
      // Already registered (by this tool or a user). Don't clobber a
      // user-configured server; just record ownership if it's ours.
      if (existing.toolId === toolId) {
        logger.info({ toolId, serverId: server.id }, '[ToolInstaller] MCP server already registered for this tool');
      } else {
        logger.info({ toolId, serverId: server.id }, '[ToolInstaller] MCP server already exists (user-configured) — leaving as-is');
      }
      continue;
    }

    const result = mcpManager.addServer({
      id: server.id,
      name: server.name || server.id,
      transport: server.transport || 'streamable-http',
      command: server.command || '',
      args: server.args || [],
      env: server.env || {},
      url: server.url || '',
      token: server.token || '',
      enabled: server.enabled !== false,
      // Tool-declared servers connect lazily on tool launch, not at install.
      autoConnect: server.autoConnect === true,
      toolId,
    });

    if (result && result.success) {
      logger.info({ toolId, serverId: server.id, transport: server.transport }, '[ToolInstaller] Registered MCP server');
    } else {
      logger.warn({ toolId, serverId: server.id, result }, '[ToolInstaller] Failed to register MCP server');
    }
  }
}

/**
 * Remove the MCP servers owned by a tool (declared in its manifest).
 *
 * Only removes servers whose `toolId` matches, so a user-configured server that
 * happens to share an id is never deleted. Called on uninstall and on update
 * (before re-registering, so removed declarations are cleaned up).
 *
 * @param {string} toolId - The tool identifier.
 * @returns {void}
 */
async function unregisterToolMcpServers(toolId) {
  const mcpManager = require('./mcpManager');
  const owned = mcpManager.getAllServers().filter((s) => s.toolId === toolId);
  for (const server of owned) {
    await mcpManager.removeServer(server.id);
    logger.info({ toolId, serverId: server.id }, '[ToolInstaller] Removed MCP server');
  }
}

/**
 * Install a tool from a `.songtool` package file (a gzipped tar archive).
 *
 * The archive's root must contain the tool files plus a `bridge_context.json`
 * manifest. This is the canonical, painless install path: extract → validate →
 * auto-assign a free port → copy → install deps → register service + endpoint.
 *
 * @param {string} packagePath - Absolute path to the `.songtool` file
 * @param {Object} [options] - { skipDeps?: boolean, skipHook?: boolean }
 * @param {Function} [progressCallback] - Progress callback
 * @returns {Promise<{success: boolean, toolId?: string, port?: number, error?: string}>}
 */
async function installToolPackage(packagePath, options = {}, progressCallback = null) {
  const { skipDeps = false, skipHook = false } = options;

  if (!packagePath || typeof packagePath !== 'string') {
    return { success: false, error: 'No package path provided' };
  }

  if (!fs.existsSync(packagePath)) {
    return { success: false, error: `Package not found: ${packagePath}` };
  }

  const userDir = getUserPluginsDir();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'songtool-'));

  try {
    if (progressCallback) {
      progressCallback({ step: 'extract', message: 'Extracting package...' });
    }

    // Extract the archive into a temp directory.
    await tar.x({ file: packagePath, cwd: tmpRoot });

    // Locate the tool directory: either the archive root itself, or a single
    // top-level directory that contains bridge_context.json.
    const entries = fs.readdirSync(tmpRoot).filter((n) => n !== '__MACOSX');
    let sourceDir = tmpRoot;
    if (entries.length === 1) {
      const only = path.join(tmpRoot, entries[0]);
      if (fs.statSync(only).isDirectory()) {
        sourceDir = only;
      }
    }

    if (progressCallback) {
      progressCallback({ step: 'validate', message: 'Validating tool...' });
    }

    const validation = validateToolDirectory(sourceDir);
    if (!validation.valid) {
      return { success: false, error: `Validation failed: ${validation.errors.join(', ')}` };
    }

    const manifest = validation.manifest;
    const toolId = manifest.id || manifest._service_id;
    const targetDir = path.join(userDir, toolId);

    if (fs.existsSync(targetDir)) {
      return { success: false, error: `Tool "${toolId}" is already installed` };
    }

    if (progressCallback) {
      progressCallback({ step: 'copy', message: 'Copying tool files...' });
    }

    if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
    }
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    if (!skipDeps) {
      if (progressCallback) {
        progressCallback({ step: 'deps', message: 'Installing dependencies...' });
      }
      const depResult = await installDependencies(targetDir, (update) => {
        if (progressCallback) progressCallback({ step: 'deps', ...update });
      });
      if (!depResult.success) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        return { success: false, error: `Dependency installation failed: ${depResult.error}` };
      }
    }

    fs.rmSync(path.join(targetDir, RESOLVED_ENV_NAME), { force: true });
    if (!skipHook) {
      const hookResult = await runInstallHook(targetDir, manifest, (update) => {
        if (progressCallback) progressCallback({ step: 'hook', ...update });
      });
      if (!hookResult.success) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        return { success: false, error: hookResult.error };
      }
    }

    const launchEnv = getToolLaunchEnv(targetDir, manifest);
    if (!launchEnv.success) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      return { success: false, error: launchEnv.error };
    }

    if (progressCallback) {
      progressCallback({ step: 'register', message: 'Registering tool...' });
    }

    const assignedPort = resolveToolPort(manifest, toolId);
    const entry = manifest.entry || 'app.py';
    const entryFile = path.join(targetDir, entry);

    const venvResult = venvManager.ensureVenvExists();
    if (!venvResult.success) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      return { success: false, error: `Failed to setup Python environment: ${venvResult.error}` };
    }
    const python = venvResult.pythonPath;

    let launchCommand = `"${python}" "${entryFile}"`;
    if (assignedPort) {
      launchCommand += ` --port ${assignedPort}`;
    }

    const serviceRecord = {
      toolId,
      type: manifest.type || 'tool',
      port: assignedPort,
      status: 'idle',
      manifest,
      manifestPath: path.join(targetDir, MANIFEST_NAME),
      env: launchEnv.env,
      launchCommand,
      workingDir: targetDir,
      uiUrl: manifest.uiUrl || (manifest.type === 'webview' && assignedPort ? `http://127.0.0.1:${assignedPort}` : null),
      mirrorUrl: manifest.mirrorUrl || null,
      endpointId: manifest.endpointId || null,
      windowType: manifest.windowType || null,
      dockedByDefault: manifest.dockedByDefault ?? true,
      isInstalled: true,
      installedAt: new Date().toISOString(),
    };

    globalStore.setService(toolId, serviceRecord);
    stateManager.saveServices();
    registerToolEndpoint(serviceRecord);
    registerToolMcpServers(serviceRecord);

    if (progressCallback) {
      progressCallback({ step: 'complete', message: `Installation complete! Port: ${assignedPort || 'none'}` });
    }

    return { success: true, toolId, port: assignedPort };
  } catch (err) {
    logger.error({ err: err.message }, '[ToolInstaller] Package install failed');
    return { success: false, error: err.message };
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {}
  }
}

/**
 * Update an already-installed tool in place from a source directory or package.
 *
 * Stops the running process (if any), copies the new files over the existing
 * install, refreshes the service record + JSON-RPC endpoint, and relaunches the
 * tool if it was running (or if `launch` is true). This is the missing
 * counterpart to installTool/installToolPackage, which refuse to touch an
 * already-installed tool.
 *
 * @param {string} sourceDir - Absolute path to a tool directory or `.songtool` package.
 * @param {Object} [options] - { skipDeps?: boolean, skipHook?: boolean, launch?: boolean }
 * @param {Function} [progressCallback] - Optional progress callback.
 * @returns {Promise<{success: boolean, toolId?: string, port?: number, relaunched?: boolean, error?: string}>}
 */
async function updateTool(sourceDir, options = {}, progressCallback = null) {
  const { skipDeps = false, skipHook = false, launch = true } = options;

  // Resolve source: a directory, or a `.songtool` package that must be extracted.
  let resolvedSource = sourceDir;
  let tmpRoot = null;
  if (sourceDir.endsWith(PACKAGE_EXTENSION)) {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'songtool-upd-'));
    await tar.x({ file: sourceDir, cwd: tmpRoot });
    const entries = fs.readdirSync(tmpRoot).filter((n) => n !== '__MACOSX');
    resolvedSource = tmpRoot;
    if (entries.length === 1) {
      const only = path.join(tmpRoot, entries[0]);
      if (fs.statSync(only).isDirectory()) resolvedSource = only;
    }
  }

  try {
    // Read the manifest directly — deliberately bypass validateToolDirectory(),
    // whose "already installed" check would reject an update.
    const manifestPath = path.join(resolvedSource, MANIFEST_NAME);
    if (!fs.existsSync(manifestPath)) {
      return { success: false, error: `Missing ${MANIFEST_NAME} in source` };
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      return { success: false, error: `Invalid JSON in ${MANIFEST_NAME}: ${err.message}` };
    }
    const toolId = manifest.id || manifest._service_id;
    if (!toolId) {
      return { success: false, error: 'Manifest missing required field: id or _service_id' };
    }

    const svc = globalStore.getService(toolId);
    if (!svc) {
      return { success: false, error: `Tool "${toolId}" is not installed. Use install_songtool first.` };
    }

    const targetDir = svc.workingDir || path.join(getUserPluginsDir(), toolId);
    if (!fs.existsSync(targetDir)) {
      return { success: false, error: `Installed tool directory missing: ${targetDir}` };
    }

    // Stop the running process if any, so files can be overwritten safely.
    const wasRunning = !!globalStore.getProcess(toolId) || svc.status === 'running';
    if (wasRunning) {
      const proc = globalStore.getProcess(toolId);
      if (proc) {
        try { proc.kill('SIGTERM'); } catch (_) {}
        globalStore.removeProcess(toolId);
      }
      require('./ipcSync').setToolStatus(toolId, 'stopped');
    }

    // Copy new files over the existing install.
    fs.cpSync(resolvedSource, targetDir, { recursive: true, force: true });

    // Install dependencies if requested.
    if (!skipDeps) {
      const depResult = await installDependencies(targetDir);
      if (!depResult.success) {
        return { success: false, error: `Dependency installation failed: ${depResult.error}` };
      }
    }

    fs.rmSync(path.join(targetDir, RESOLVED_ENV_NAME), { force: true });
    if (!skipHook) {
      if (progressCallback) progressCallback({ step: 'hook', message: 'Running tool install hook...' });
      const hookResult = await runInstallHook(targetDir, manifest, (update) => {
        if (progressCallback) progressCallback({ step: 'hook', ...update });
      });
      if (!hookResult.success) {
        return { success: false, error: hookResult.error };
      }
    }

    const launchEnv = getToolLaunchEnv(targetDir, manifest);
    if (!launchEnv.success) {
      return { success: false, error: launchEnv.error };
    }

    // Refresh the service record (keep the port, update manifest + launch command).
    const entry = manifest.entry || 'app.py';
    const entryFile = path.join(targetDir, entry);
    const venvResult = venvManager.ensureVenvExists();
    if (!venvResult.success) {
      return { success: false, error: `Failed to setup Python environment: ${venvResult.error}` };
    }
    const python = venvResult.pythonPath;
    let launchCommand = `"${python}" "${entryFile}"`;
    if (svc.port) launchCommand += ` --port ${svc.port}`;

    svc.manifest = manifest;
    svc.manifestPath = path.join(targetDir, MANIFEST_NAME);
    svc.env = launchEnv.env;
    svc.launchCommand = launchCommand;
    svc.workingDir = targetDir;
    svc.uiUrl = manifest.uiUrl || (manifest.type === 'webview' && svc.port ? `http://127.0.0.1:${svc.port}` : null);
    svc.mirrorUrl = manifest.mirrorUrl || null;
    svc.endpointId = manifest.endpointId || null;
    svc.windowType = manifest.windowType || null;
    svc.dockedByDefault = manifest.dockedByDefault ?? true;
    svc.updatedAt = new Date().toISOString();
    globalStore.setService(toolId, svc);
    stateManager.saveServices();

    // Re-register the JSON-RPC endpoint (port is preserved, so URL is unchanged).
    registerToolEndpoint(svc);

    // Refresh MCP servers: drop any the tool no longer declares, then re-register.
    await unregisterToolMcpServers(toolId);
    registerToolMcpServers(svc);

    // Relaunch if it was running, or if launch was explicitly requested.
    const shouldRelaunch = wasRunning || launch;
    if (shouldRelaunch) {
      await require('./toolManager').handleLaunch(toolId);
    }

    require('./ipcSync').emitServicesUpdated();

    return { success: true, toolId, port: svc.port, relaunched: shouldRelaunch };
  } catch (err) {
    logger.error({ err: err.message }, '[ToolInstaller] Update failed');
    return { success: false, error: err.message };
  } finally {
    if (tmpRoot) {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

/**
 * Uninstall a tool
 */
async function uninstallTool(toolId) {
  const svc = globalStore.getService(toolId);
  if (!svc) {
    return { success: false, error: 'Tool not found' };
  }

  // Release the port before removing
  globalStore.releasePort(toolId);
  logger.info({ toolId, port: svc.port }, '[ToolInstaller] Released port');

  // Remove any MCP servers this tool declared.
  await unregisterToolMcpServers(toolId);

  // Remove the tool's JSON-RPC endpoint so it does not linger in
  // jsonrpc-endpoints.json after the service is gone.
  const endpointId = svc.endpointId || svc.manifest?.endpointId || toolId;
  try {
    const jsonRpcManager = require('./jsonRpcManager');
    if (jsonRpcManager.getEndpoint(endpointId)) {
      await jsonRpcManager.removeEndpoint(endpointId);
    }
  } catch (err) {
    logger.warn({ toolId, endpointId, err: err.message }, '[ToolInstaller] Failed to remove tool JSON-RPC endpoint');
  }

  globalStore.removeService(toolId);
  stateManager.saveServices();

  if (svc.workingDir) {
    const userDir = getUserPluginsDir();
    if (svc.workingDir.startsWith(userDir) && fs.existsSync(svc.workingDir)) {
      try {
        fs.rmSync(svc.workingDir, { recursive: true });
      } catch (err) {
        return { success: false, error: `Failed to remove directory: ${err.message}` };
      }
    }
  }

  return { success: true };
}

/**
 * Register IPC handlers
 */
function registerIpcHandlers(ipcMain) {
  ipcMain.handle('tool:validate', (event, dir) => {
    return validateToolDirectory(dir);
  });

  ipcMain.handle('tool:install', async (event, sourceDir, options = {}) => {
    const result = await installTool(sourceDir, options);
    if (result.success) {
      require('./ipcSync').emitServicesUpdated();
    }
    return result;
  });

  ipcMain.handle('tool:install-with-progress', async (event, sourceDir, options = {}) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await installTool(sourceDir, options, (progress) => {
      if (window && !window.isDestroyed()) {
        window.webContents.send('tool:install-progress', progress);
      }
    });
    if (result.success) {
      require('./ipcSync').emitServicesUpdated();
    }
    return result;
  });

  ipcMain.handle('tool:install-package', async (event, packagePath, options = {}) => {
    const result = await installToolPackage(packagePath, options);
    if (result.success) {
      require('./ipcSync').emitServicesUpdated();
    }
    return result;
  });

  ipcMain.handle('tool:install-package-with-progress', async (event, packagePath, options = {}) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await installToolPackage(packagePath, options, (progress) => {
      if (window && !window.isDestroyed()) {
        window.webContents.send('tool:install-progress', progress);
      }
    });
    if (result.success) {
      require('./ipcSync').emitServicesUpdated();
    }
    return result;
  });

  ipcMain.handle('tool:uninstall', async (event, toolId) => {
    return await uninstallTool(toolId);
  });

  ipcMain.handle('tool:list-installed', () => {
    const services = globalStore.getAllServices();
    return Object.values(services).filter(svc => svc.isInstalled || svc.workingDir);
  });
}

/**
 * List all installed tools
 * @returns {Array} List of installed tool service records
 */
function listInstalledTools() {
  const services = globalStore.getAllServices();
  // Return all services that look like installed tools (have workingDir or isInstalled flag)
  // Since auto-discovery is disabled, all services in registry are user-installed tools
  return Object.values(services).filter(svc => svc.isInstalled || svc.workingDir);
}

/**
 * Remove JSON-RPC endpoints that belong to tools no longer installed.
 *
 * Tool-created endpoints carry a `toolId` (set by registerToolEndpoint). Any
 * endpoint whose toolId has no matching service is an orphan left behind by an
 * old removal path and is dropped. As a safety net for legacy endpoints that
 * predate the `toolId` marker, an unmarked endpoint is also dropped when its
 * URL points at the tool port range AND its id/name does not match any service
 * (endpointId or toolId) — this is how the pre-existing orphans are cleaned up
 * without touching endpoints the user configured by hand for non-tool servers.
 *
 * @returns {{success: boolean, removed: number, endpointsRemoved: string[]}}
 */
async function reconcileToolEndpoints() {
  const jsonRpcManager = require('./jsonRpcManager');
  const endpoints = jsonRpcManager.getAllEndpoints() || [];
  const services = globalStore.getAllServices() || {};

  const basePort = globalStore.getBasePort();
  const maxPort = globalStore.getMaxPort();

  const serviceIds = new Set(Object.keys(services));
  for (const svc of Object.values(services)) {
    if (svc && svc.endpointId) serviceIds.add(svc.endpointId);
    if (svc && svc.manifest && svc.manifest.endpointId) serviceIds.add(svc.manifest.endpointId);
  }

  const portOf = url => {
    try {
      const u = new URL(url);
      return Number.isFinite(Number(u.port)) ? Number(u.port) : null;
    } catch (_) {
      return null;
    }
  };

  const removedIds = [];
  for (const endpoint of endpoints) {
    const id = endpoint && endpoint.id;
    if (!id) continue;

    let orphaned = false;
    if (endpoint.toolId) {
      // Explicitly tool-owned: orphaned if the tool is gone.
      orphaned = !serviceIds.has(endpoint.toolId);
    } else {
      // Legacy: no toolId. Only treat as a tool endpoint if it lives in the
      // tool port range AND its id is not a known service id.
      const port = portOf(endpoint.url);
      const inToolRange = port != null && port >= basePort && port <= maxPort;
      orphaned = inToolRange && !serviceIds.has(id);
    }

    if (orphaned) {
      try {
        await jsonRpcManager.removeEndpoint(id);
        removedIds.push(id);
      } catch (err) {
        logger.warn({ endpointId: id, err: err.message }, '[ToolInstaller] Failed to remove orphaned tool endpoint');
      }
    }
  }

  if (removedIds.length) {
    logger.info({ removedIds }, '[ToolInstaller] Removed orphaned tool endpoints');
  }
  return { success: true, removed: removedIds.length, endpointsRemoved: removedIds };
}

module.exports = {
  validateToolDirectory,
  installTool,
  installToolPackage,
  updateTool,
  installDependencies,
  runInstallHook,
  validateLaunchEnv,
  readResolvedToolEnv,
  getToolLaunchEnv,
  uninstallTool,
  registerIpcHandlers,
  getUserPluginsDir,
  listInstalledTools,
  registerToolMcpServers,
  unregisterToolMcpServers,
  reconcileToolEndpoints,
  PACKAGE_EXTENSION,
};
