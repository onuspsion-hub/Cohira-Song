/**
 * @file MCP State Persistence.
 * @description Handles loading and saving of MCP server configurations
 * to the user data directory.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { logger } = require('./logger');
const secretStore = require('./secretStore');

// ============================================================================
// PERSISTENCE
// ============================================================================

let mcpConfigPath = null;

/**
 * Initialize the MCP config file path.
 * @param {string} [userDataPath] - Optional override path
 */
function initPath(userDataPath) {
  if (!userDataPath) {
    try {
      userDataPath = app.getPath('userData');
    } catch (err) {
      // Fallback for test environments
      userDataPath = process.cwd();
    }
  }
  mcpConfigPath = path.join(userDataPath, 'mcp-servers.json');
  logger.info({ path: mcpConfigPath }, '[McpState] Initialized path');
}

/**
 * Load MCP server configurations from disk.
 * @returns {Array<Object>} Array of server configs
 */
function loadConfigs() {
  if (!mcpConfigPath) initPath();

  try {
    if (fs.existsSync(mcpConfigPath)) {
      const raw = fs.readFileSync(mcpConfigPath, 'utf8');
      const data = JSON.parse(raw);
      if (Array.isArray(data)) {
        let migratedSecrets = false;
        let migrationFailed = false;
        const hydrated = data.map(config => {
          const clean = { ...config };
          let legacyToken = '';
          if (clean.token) {
            try {
              secretStore.setSecret('mcp-server', clean.id, clean.token, 'token');
              migratedSecrets = true;
            } catch (err) {
              migrationFailed = true;
              legacyToken = clean.token;
              logger.warn({ id: clean.id, err: err.message }, '[McpState] Credential migration deferred');
            }
          }
          delete clean.token;
          const token = legacyToken || secretStore.getSecret('mcp-server', clean.id, 'token');
          return {
            ...clean,
            ...(token ? { token } : {}),
            tokenConfigured: !!token || clean.tokenConfigured === true
          };
        });
        logger.info({ count: data.length }, '[McpState] Loaded configs');
        if (migratedSecrets && !migrationFailed) {
          try {
            saveConfigs(hydrated);
          } catch (err) {
            logger.warn({ err: err.message }, '[McpState] Credential migration cleanup deferred');
          }
        }
        return hydrated;
      }
      logger.warn('[McpState] Invalid format, expected array');
      return [];
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[McpState] Failed to load configs');
  }

  return [];
}

/**
 * Save MCP server configurations to disk.
 * @param {Array<Object>} configs - Array of server configs
 */
function saveConfigs(configs) {
  if (!mcpConfigPath) initPath();

  try {
    const sanitized = (configs || []).map(config => {
      const clean = { ...config };
      if (clean.token) {
        secretStore.setSecret('mcp-server', clean.id, clean.token, 'token');
      }
      const tokenConfigured = !!clean.token || clean.tokenConfigured === true || secretStore.hasSecret('mcp-server', clean.id, 'token');
      delete clean.token;
      return { ...clean, tokenConfigured };
    });
    const temporaryPath = `${mcpConfigPath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(temporaryPath, mcpConfigPath);
    } catch (err) {
      try { fs.unlinkSync(temporaryPath); } catch (_) {}
      throw err;
    }
    logger.debug({ count: configs.length }, '[McpState] Saved configs');
  } catch (err) {
    logger.error({ err: err.message }, '[McpState] Failed to save configs');
    throw err;
  }
}

module.exports = {
  initPath,
  loadConfigs,
  saveConfigs
};
