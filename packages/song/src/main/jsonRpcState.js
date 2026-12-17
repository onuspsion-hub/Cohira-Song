/**
 * @file JSON-RPC State Persistence.
 * @description Handles loading and saving of JSON-RPC endpoint configurations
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

let jsonRpcConfigPath = null;

/**
 * Initialize the JSON-RPC config file path.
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
  jsonRpcConfigPath = path.join(userDataPath, 'jsonrpc-endpoints.json');
  logger.info({ path: jsonRpcConfigPath }, '[JsonRpcState] Initialized path');
}

/**
 * Load JSON-RPC endpoint configurations from disk.
 * @returns {Array<Object>} Array of endpoint configs
 */
function loadConfigs() {
  if (!jsonRpcConfigPath) initPath();

  try {
    if (fs.existsSync(jsonRpcConfigPath)) {
      const raw = fs.readFileSync(jsonRpcConfigPath, 'utf8');
      const data = JSON.parse(raw);
      if (Array.isArray(data)) {
        let migratedSecrets = false;
        let migrationFailed = false;
        const hydrated = data.map(config => {
          const clean = { ...config };
          let legacyToken = '';
          if (clean.token) {
            try {
              secretStore.setSecret('jsonrpc-endpoint', clean.id, clean.token, 'token');
              migratedSecrets = true;
            } catch (err) {
              migrationFailed = true;
              legacyToken = clean.token;
              logger.warn({ id: clean.id, err: err.message }, '[JsonRpcState] Credential migration deferred');
            }
          }
          delete clean.token;
          const token = legacyToken || secretStore.getSecret('jsonrpc-endpoint', clean.id, 'token');
          return {
            ...clean,
            ...(token ? { token } : {}),
            tokenConfigured: !!token || clean.tokenConfigured === true
          };
        });
        logger.info({ count: data.length }, '[JsonRpcState] Loaded configs');
        if (migratedSecrets && !migrationFailed) {
          try {
            saveConfigs(hydrated);
          } catch (err) {
            logger.warn({ err: err.message }, '[JsonRpcState] Credential migration cleanup deferred');
          }
        }
        return hydrated;
      }
      logger.warn('[JsonRpcState] Invalid format, expected array');
      return [];
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[JsonRpcState] Failed to load configs');
  }

  return [];
}

/**
 * Save JSON-RPC endpoint configurations to disk.
 * @param {Array<Object>} configs - Array of endpoint configs
 */
function saveConfigs(configs) {
  if (!jsonRpcConfigPath) initPath();

  try {
    const sanitized = (configs || []).map(config => {
      const clean = { ...config };
      if (clean.token) {
        secretStore.setSecret('jsonrpc-endpoint', clean.id, clean.token, 'token');
      }
      const tokenConfigured = !!clean.token || clean.tokenConfigured === true || secretStore.hasSecret('jsonrpc-endpoint', clean.id, 'token');
      delete clean.token;
      return { ...clean, tokenConfigured };
    });
    const temporaryPath = `${jsonRpcConfigPath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(temporaryPath, jsonRpcConfigPath);
    } catch (err) {
      try { fs.unlinkSync(temporaryPath); } catch (_) {}
      throw err;
    }
    logger.debug({ count: configs.length }, '[JsonRpcState] Saved configs');
  } catch (err) {
    logger.error({ err: err.message }, '[JsonRpcState] Failed to save configs');
    throw err;
  }
}

module.exports = {
  initPath,
  loadConfigs,
  saveConfigs
};
