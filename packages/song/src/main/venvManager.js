/**
 * Venv Manager Module
 *
 * Manages the shared Python virtual environment in the user plugins folder.
 * Auto-creates venv on demand, handles pip installations, and provides
 * the venv Python path for launching tools.
 *
 * Venv location: ~/.config/song/plugins/venv/
 */

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { app } = require('electron');
const { logger } = require('./logger');

// ============================================================================
// CONFIGURATION
// ============================================================================

/** Get the user plugins directory path */
function getUserPluginsDir() {
  try {
    if (app) {
      return path.join(app.getPath('userData'), 'plugins');
    }
  } catch (_) {}
  return path.join(require('os').homedir(), '.config', 'song', 'plugins');
}

/** Get the shared venv path */
function getVenvPath() {
  return path.join(getUserPluginsDir(), 'venv');
}

function getBundledPython() {
  const root = app?.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', '..');
  return path.join(root, 'bundled-tools', 'python', `${process.platform}-${process.arch}`, 'python.exe');
}

/** Get the venv Python executable path */
function getVenvPython() {
  const venvPath = getVenvPath();
  const candidates = [
    path.join(venvPath, 'bin', 'python'),
    path.join(venvPath, 'bin', 'python3'),
    path.join(venvPath, 'Scripts', 'python.exe'), // Windows
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Get the venv pip executable path */
function getVenvPip() {
  const venvPath = getVenvPath();
  const candidates = [
    path.join(venvPath, 'bin', 'pip'),
    path.join(venvPath, 'bin', 'pip3'),
    path.join(venvPath, 'Scripts', 'pip.exe'), // Windows
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

// ============================================================================
// VENV CREATION
// ============================================================================

/**
 * Check if venv exists and is healthy
 * @returns {{exists: boolean, healthy: boolean, pythonPath: string|null}}
 */
function isVenvHealthy() {
  const venvPath = getVenvPath();
  const pythonPath = getVenvPython();

  if (!pythonPath) {
    return { exists: fs.existsSync(venvPath), healthy: false, pythonPath: null };
  }

  // Try to run Python with --version to verify it works
  try {
    const result = childProcess.execFileSync(pythonPath, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return { exists: true, healthy: true, pythonPath, version: result.trim() };
  } catch (err) {
    return { exists: true, healthy: false, pythonPath: null, error: err.message };
  }
}

/**
 * Create the virtual environment
 * @returns {{success: boolean, pythonPath: string|null, error: string|null}}
 */
function createVenv() {
  const venvPath = getVenvPath();
  const pluginsDir = getUserPluginsDir();

  logger.info({ venvPath }, '[VenvManager] Creating virtual environment');

  // Ensure plugins directory exists
  if (!fs.existsSync(pluginsDir)) {
    try {
      fs.mkdirSync(pluginsDir, { recursive: true });
      logger.info({ pluginsDir }, '[VenvManager] Created plugins directory');
    } catch (err) {
      logger.error({ err: err.message, pluginsDir }, '[VenvManager] Failed to create plugins directory');
      return { success: false, pythonPath: null, error: `Failed to create plugins directory: ${err.message}` };
    }
  }

  if (fs.existsSync(venvPath)) {
    return { success: false, pythonPath: null, error: `Existing Python environment at ${venvPath} was not changed. Repair it or move it aside before creating a replacement.` };
  }

  const interpreter = process.platform === 'win32' ? getBundledPython() : 'python3';
  if (process.platform === 'win32' && !fs.existsSync(interpreter)) {
    return { success: false, pythonPath: null, error: `Bundled Python is missing at ${interpreter}. Reinstall Song or run npm run stage:python in the Song package before development.` };
  }
  try {
    const result = childProcess.spawnSync(interpreter, ['-m', 'venv', venvPath], {
      encoding: 'utf8',
      timeout: 120000,
      windowsHide: true,
      env: { ...process.env, PYTHONHOME: '', PYTHONPATH: '' },
    });

    if (result.status !== 0) {
      const errorMsg = result.error?.message || result.stderr || `venv creation failed with code ${result.status}`;
      logger.error({ error: errorMsg }, '[VenvManager] venv creation failed');
      return { success: false, pythonPath: null, error: errorMsg };
    }

    logger.info({ venvPath }, '[VenvManager] Virtual environment created');
  } catch (err) {
    logger.error({ err: err.message }, '[VenvManager] Failed to create venv');
    return { success: false, pythonPath: null, error: `Failed to create venv: ${err.message}` };
  }

  const pythonPath = getVenvPython();
  if (!pythonPath) {
    return { success: false, pythonPath: null, error: 'Venv created but Python executable not found' };
  }

  if (process.platform === 'win32') return { success: true, pythonPath, error: null };

  try {
    const upgradeResult = childProcess.spawnSync(pythonPath, ['-m', 'pip', 'install', '--upgrade', 'pip', 'setuptools', 'wheel'], {
      encoding: 'utf8',
      timeout: 120000,
    });

    if (upgradeResult.status !== 0) {
      logger.warn({ error: upgradeResult.stderr }, '[VenvManager] pip upgrade failed, continuing anyway');
    } else {
      logger.info('[VenvManager] pip upgraded successfully');
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[VenvManager] pip upgrade failed, continuing anyway');
  }

  return { success: true, pythonPath, error: null };
}

/**
 * Ensure venv exists and is healthy, create if needed
 * @returns {{success: boolean, pythonPath: string|null, error: string|null}}
 */
function ensureVenvExists() {
  const health = isVenvHealthy();

  if (health.healthy) {
    logger.debug({ pythonPath: health.pythonPath }, '[VenvManager] Venv is healthy');
    return { success: true, pythonPath: health.pythonPath, error: null };
  }

  if (health.exists && !health.healthy) {
    logger.warn('[VenvManager] Venv exists but is unhealthy; preserving it');
    return { success: false, pythonPath: null, error: `The Python environment at ${getVenvPath()} is unavailable or unhealthy. Repair it or move it aside before creating a replacement.${health.error ? ` ${health.error}` : ''}` };
  } else {
    logger.info('[VenvManager] Venv does not exist, creating');
  }

  return createVenv();
}

// ============================================================================
// REQUIREMENTS INSTALLATION
// ============================================================================

/**
 * Install requirements from a requirements.txt file into the shared venv
 * @param {string} requirementsPath - Path to requirements.txt
 * @param {Function} progressCallback - Optional callback for progress updates
 * @returns {Promise<{success: boolean, output: string, error: string|null}>}
 */
async function installRequirements(requirementsPath, progressCallback = null) {
  // Ensure venv exists first
  const venvResult = ensureVenvExists();
  if (!venvResult.success) {
    return { success: false, output: '', error: venvResult.error };
  }

  const pipPath = getVenvPip();
  if (!pipPath) {
    return { success: false, output: '', error: 'pip not found in venv' };
  }

  if (!fs.existsSync(requirementsPath)) {
    return { success: true, output: 'No requirements.txt found', error: null };
  }

  logger.info({ requirementsPath }, '[VenvManager] Installing requirements');

  // Filter requirements.txt to only valid package spec lines.
  // Comments, blank lines, and prose instructions cause pip to fail.
  const validLines = fs.readFileSync(requirementsPath, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'));

  if (validLines.length === 0) {
    logger.info('[VenvManager] No valid package requirements found, skipping');
    return { success: true, output: 'No valid package requirements', error: null };
  }

  // Write filtered requirements to a temp file
  const tmpDir = require('os').tmpdir();
  const filteredPath = path.join(tmpDir, `song-reqs-${Date.now()}.txt`);
  fs.writeFileSync(filteredPath, validLines.join('\n') + '\n');

  return new Promise((resolve) => {
    const args = ['install', '-r', filteredPath];
    const proc = childProcess.spawn(pipPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let errorOutput = '';

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      output += text;
      if (progressCallback) progressCallback({ type: 'stdout', data: text });
    });

    proc.stderr.on('data', (data) => {
      const text = data.toString();
      errorOutput += text;
      if (progressCallback) progressCallback({ type: 'stderr', data: text });
    });

    proc.on('close', (code) => {
      // Clean up temp file
      try { fs.unlinkSync(filteredPath); } catch (_) {}

      if (code !== 0) {
        const error = errorOutput || `pip install failed with code ${code}`;
        logger.error({ error }, '[VenvManager] Requirements installation failed');
        return resolve({ success: false, output, error });
      }

      logger.info('[VenvManager] Requirements installed successfully');

      // If the plugin directory is an installable Python package, install it
      // in editable mode so its entry points are registered (e.g. for Spyder
      // plugin discovery via importlib.metadata).
      const pluginDir = path.dirname(requirementsPath);
      const isInstallable = ['pyproject.toml', 'setup.py', 'setup.cfg'].some(
        (f) => fs.existsSync(path.join(pluginDir, f))
      );

      if (!isInstallable) {
        return resolve({ success: true, output: output || 'Dependencies installed', error: null });
      }

      logger.info({ pluginDir }, '[VenvManager] Installing plugin package in editable mode');
      const editable = childProcess.spawn(pipPath, ['install', '-e', pluginDir, '--no-deps'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      editable.stdout.on('data', (data) => {
        const text = data.toString();
        output += text;
        if (progressCallback) progressCallback({ type: 'stdout', data: text });
      });

      editable.stderr.on('data', (data) => {
        const text = data.toString();
        errorOutput += text;
        if (progressCallback) progressCallback({ type: 'stderr', data: text });
      });

      editable.on('close', (editableCode) => {
        if (editableCode !== 0) {
          const error = errorOutput || `Editable install failed with code ${editableCode}`;
          logger.error({ error }, '[VenvManager] Editable install failed');
          return resolve({ success: false, output, error });
        }
        logger.info('[VenvManager] Plugin package installed in editable mode');
        resolve({ success: true, output, error: null });
      });

      editable.on('error', (err) => {
        logger.error({ err: err.message }, '[VenvManager] Editable install spawn error');
        resolve({ success: false, output, error: err.message });
      });
    });

    proc.on('error', (err) => {
      logger.error({ err: err.message }, '[VenvManager] pip spawn error');
      resolve({ success: false, output, error: err.message });
    });
  });
}

/**
 * Install a list of package requirements into the shared venv
 * @param {string[]} packages - List of packages to install
 * @param {Function} progressCallback - Optional callback for progress updates
 * @returns {Promise<{success: boolean, output: string, error: string|null}>}
 */
async function installPackages(packages, progressCallback = null) {
  if (!packages || packages.length === 0) {
    return { success: true, output: 'No packages to install', error: null };
  }

  // Ensure venv exists first
  const venvResult = ensureVenvExists();
  if (!venvResult.success) {
    return { success: false, output: '', error: venvResult.error };
  }

  const pipPath = getVenvPip();
  if (!pipPath) {
    return { success: false, output: '', error: 'pip not found in venv' };
  }

  logger.info({ packages }, '[VenvManager] Installing packages');

  return new Promise((resolve) => {
    const args = ['install', ...packages];
    const proc = childProcess.spawn(pipPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let errorOutput = '';

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      output += text;
      if (progressCallback) progressCallback({ type: 'stdout', data: text });
    });

    proc.stderr.on('data', (data) => {
      const text = data.toString();
      errorOutput += text;
      if (progressCallback) progressCallback({ type: 'stderr', data: text });
    });

    proc.on('close', (code) => {
      if (code === 0) {
        logger.info('[VenvManager] Packages installed successfully');
        resolve({ success: true, output: output || 'Packages installed', error: null });
      } else {
        const error = errorOutput || `pip install failed with code ${code}`;
        logger.error({ error }, '[VenvManager] Package installation failed');
        resolve({ success: false, output, error });
      }
    });

    proc.on('error', (err) => {
      logger.error({ err: err.message }, '[VenvManager] pip spawn error');
      resolve({ success: false, output, error: err.message });
    });
  });
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

const { ipcMain } = require('electron');

function registerVenvIpc() {
  // Get venv status
  ipcMain.handle('venv:status', () => {
    const health = isVenvHealthy();
    return {
      venvPath: getVenvPath(),
      pluginsDir: getUserPluginsDir(),
      exists: health.exists,
      healthy: health.healthy,
      pythonPath: health.pythonPath,
      version: health.version || null,
      error: health.error || null,
    };
  });

  // Ensure venv exists
  ipcMain.handle('venv:ensure', async () => {
    const result = ensureVenvExists();
    return {
      success: result.success,
      pythonPath: result.pythonPath,
      error: result.error,
    };
  });

  // Install requirements from file
  ipcMain.handle('venv:install-requirements', async (event, requirementsPath) => {
    return await installRequirements(requirementsPath);
  });

  // Install packages by name
  ipcMain.handle('venv:install-packages', async (event, packages) => {
    return await installPackages(packages);
  });

  // Recreate venv (useful for troubleshooting)
  ipcMain.handle('venv:recreate', async () => {
    const venvPath = getVenvPath();
    if (fs.existsSync(venvPath)) {
      try {
        fs.rmSync(venvPath, { recursive: true });
      } catch (err) {
        return { success: false, error: `Failed to remove existing venv: ${err.message}` };
      }
    }
    const result = createVenv();
    return {
      success: result.success,
      pythonPath: result.pythonPath,
      error: result.error,
    };
  });
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Paths
  getUserPluginsDir,
  getVenvPath,
  getVenvPython,
  getVenvPip,

  // Venv management
  isVenvHealthy,
  createVenv,
  ensureVenvExists,

  // Installation
  installRequirements,
  installPackages,

  // IPC
  registerVenvIpc,
};
