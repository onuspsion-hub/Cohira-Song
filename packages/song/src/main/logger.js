/**
 * @file Logger.
 * @description Pino-based logger with file rotation and AppImage detection.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const pino = require('pino');

// Check if running in AppImage or packaged app
const isAppImage = !!process.env.APPIMAGE;
let electronApp = null;
try {
  ({ app: electronApp } = require('electron'));
} catch (error) {
  electronApp = null;
}

const isPackaged = isAppImage || !!electronApp?.isPackaged || __dirname.includes('app.asar');

/**
 * Resolve a writable log directory for dev and packaged builds.
 *
 * Packaged Electron apps cannot write beside `app.asar`, so installed macOS,
 * Linux, and Windows builds must use Electron's per-user logs path. The
 * fallback keeps AppImage or non-Electron startup paths writable as well.
 */
function resolveLogDir() {
  if (process.env.LOG_DIR) return process.env.LOG_DIR;
  if (isPackaged) {
    try {
      if (electronApp?.getPath) return electronApp.getPath('logs');
    } catch (error) {
      // Fall through to a user-writable default if Electron paths are unavailable.
    }
    return path.join(os.homedir(), '.song', 'logs');
  }
  return path.join(__dirname, 'logs');
}

const LOG_DIR = resolveLogDir();
const TOOLS_DIR = path.join(LOG_DIR, 'tools');
const RETENTION_DAYS = parseInt(process.env.LOG_RETENTION_DAYS || '1', 10);

function ensureDirs() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
  if (!fs.existsSync(TOOLS_DIR)) fs.mkdirSync(TOOLS_DIR, { recursive: true });
}

/**
 * Rotate stale logs at startup without blocking app launch on cleanup errors.
 */
function rotateAndClean() {
  try {
    // Rotate main app.log if present and non-empty
    const appLog = path.join(LOG_DIR, 'app.log');
    if (fs.existsSync(appLog)) {
      const stats = fs.statSync(appLog);
      if (stats.size > 0) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(LOG_DIR, `app-${ts}.log`);
        try { fs.renameSync(appLog, target); } catch (e) { /* best-effort */ }
      }
    }

    // Rotate stream.log if present and non-empty
    const streamLog = path.join(LOG_DIR, 'stream.log');
    if (fs.existsSync(streamLog)) {
      const stats = fs.statSync(streamLog);
      if (stats.size > 0) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(LOG_DIR, `stream-${ts}.log`);
        try { fs.renameSync(streamLog, target); } catch (e) { /* best-effort */ }
      }
    }

    // Rotate per-tool logs: move any toolId.log to toolId-<ts>.log if non-empty
    const files = fs.readdirSync(TOOLS_DIR);
    for (const f of files) {
      if (!f.endsWith('.log')) continue;
      const full = path.join(TOOLS_DIR, f);
      const stats = fs.statSync(full);
      if (stats.size > 0) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(TOOLS_DIR, f.replace(/\.log$/, `-${ts}.log`));
        try { fs.renameSync(full, target); } catch (e) { /* best-effort */ }
      }
    }

    // Clean old logs older than retention
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const scan = (dir) => {
      const entries = fs.readdirSync(dir);
      for (const name of entries) {
        const p = path.join(dir, name);
        try {
          const st = fs.statSync(p);
          if (st.isDirectory()) { scan(p); continue; }
          if (st.mtimeMs < cutoff) {
            try { fs.unlinkSync(p); } catch (e) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
      }
    };
    scan(LOG_DIR);
  } catch (e) {
    // Avoid throwing during startup
    // eslint-disable-next-line no-console
    console.error('[logger] rotateAndClean failed:', e && e.message);
  }
}

ensureDirs();
// Rotate existing logs and clean older than retention on startup
rotateAndClean();

const baseLogPath = path.join(LOG_DIR, 'app.log');

const logger = pino(
  { level: process.env.LOG_LEVEL || 'info' },
  pino.destination({ dest: baseLogPath, sync: false })
);

const streamLogPath = path.join(LOG_DIR, 'stream.log');
const streamLogger = pino(
  { level: process.env.STREAM_LOG_LEVEL || 'info' },
  pino.destination({ dest: streamLogPath, sync: false })
);

function childLogger(bindings = {}) {
  return logger.child(bindings);
}

/**
 * Create a per-tool append stream for Universal Shell bridge diagnostics.
 */
function toolStream(toolId) {
  const fn = path.join(TOOLS_DIR, `${toolId}.log`);
  const stream = fs.createWriteStream(fn, { flags: 'a' });
  return stream;
}

module.exports = {
  logger,
  streamLogger,
  childLogger,
  ensureDirs,
  LOG_DIR,
  TOOLS_DIR,
  toolStream
};
