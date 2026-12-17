/**
 * @file secretStore.js
 * @description Local secret persistence for provider and tool credentials.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { logger } = require('./logger');

let safeStorageBackend = null;
try {
  safeStorageBackend = require('electron').safeStorage;
} catch (_err) {
  safeStorageBackend = null;
}

let userDataPath = null;
let secretsPath = null;
let vaultKeyPath = null;
let secrets = {};
let loadError = null;
let secretToolAvailableCache = null;
let commandRunner = spawnSync;
let platform = process.platform;

const BACKENDS = {
  SAFE_STORAGE: 'electron-safe-storage',
  LINUX_SECRET_TOOL: 'linux-secret-tool',
  Cohira_VAULT: 'song-vault-local-key',
  PLAINTEXT: 'plaintext-fallback'
};

function init(nextUserDataPath) {
  userDataPath = nextUserDataPath;
  secretsPath = path.join(userDataPath, 'secrets.json');
  vaultKeyPath = path.join(userDataPath, 'song-vault-key.json');
  load();
}

function load() {
  loadError = null;
  if (!secretsPath || !fs.existsSync(secretsPath)) {
    secrets = {};
    return;
  }
  try {
    const loaded = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw new Error('Invalid credentials file format');
    secrets = loaded;
  } catch (err) {
    logger.warn({ err: err.message }, '[SecretStore] Failed to load secrets');
    secrets = {};
    loadError = err;
  }
}

function ensureWritable() {
  if (!secretsPath) throw new Error('Cannot modify credentials: secret storage has not been initialized.');
  if (loadError) throw new Error(`Cannot modify credentials because ${secretsPath} could not be loaded: ${loadError.message}`);
}

function ensureParentDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function chmodOwnerOnly(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (_err) {
    // Best effort; Windows and some filesystems may not support POSIX modes.
  }
}

function save() {
  ensureWritable();
  const temporaryPath = `${secretsPath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    ensureParentDir(secretsPath);
    fs.writeFileSync(temporaryPath, JSON.stringify(secrets, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodOwnerOnly(temporaryPath);
    fs.renameSync(temporaryPath, secretsPath);
  } catch (err) {
    logger.error({ err: err.message }, '[SecretStore] Failed to save secrets');
    try { fs.unlinkSync(temporaryPath); } catch (_) {}
    throw new Error(`Failed to save credentials: ${err.message}`);
  }
}

function safeStorageAvailable() {
  return !!safeStorageBackend &&
    typeof safeStorageBackend.isEncryptionAvailable === 'function' &&
    safeStorageBackend.isEncryptionAvailable();
}

function encryptionAvailable() {
  return safeStorageAvailable() &&
    !(platform === 'linux' && typeof safeStorageBackend.getSelectedStorageBackend === 'function' &&
      safeStorageBackend.getSelectedStorageBackend() === 'basic_text');
}

function runSecretTool(args, input = '') {
  return commandRunner('secret-tool', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 5000
  });
}

function linuxSecretToolAvailable() {
  if (platform !== 'linux') return false;
  if (secretToolAvailableCache !== null) return secretToolAvailableCache;
  try {
    const result = runSecretTool(['--version']);
    secretToolAvailableCache = result.status === 0;
  } catch (_err) {
    secretToolAvailableCache = false;
  }
  return secretToolAvailableCache;
}

function storageMode() {
  if (encryptionAvailable()) return BACKENDS.SAFE_STORAGE;
  if (linuxSecretToolAvailable()) return BACKENDS.LINUX_SECRET_TOOL;
  return null;
}

function keyFor(namespace, id, field = 'value') {
  return `${namespace}:${id}:${field}`;
}

function attributesFor(namespace, id, field) {
  return {
    application: 'song',
    namespace: String(namespace),
    id: String(id),
    field: String(field)
  };
}

function secretToolArgs(command, attrs) {
  const args = [command];
  if (command === 'store') {
    args.push('--label', `Song ${attrs.namespace} ${attrs.id} ${attrs.field}`);
  }
  Object.entries(attrs).forEach(([name, value]) => {
    args.push(name, value);
  });
  return args;
}

function storeInLinuxKeyring(namespace, id, field, value) {
  const attrs = { ...attributesFor(namespace, id, field), application: 'song-v2', version: crypto.randomBytes(16).toString('hex') };
  const result = runSecretTool(secretToolArgs('store', attrs), value);
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'secret-tool store failed').trim());
  }
  return {
    encoding: BACKENDS.LINUX_SECRET_TOOL,
    attributes: attrs,
    updatedAt: Date.now()
  };
}

function readFromLinuxKeyring(record) {
  const attrs = record.attributes;
  if (!attrs) return '';
  const result = runSecretTool(secretToolArgs('lookup', attrs));
  if (result.status !== 0) return '';
  return String(result.stdout || '').replace(/\n$/, '');
}

function deleteFromLinuxKeyring(record) {
  if (!record || record.encoding !== BACKENDS.LINUX_SECRET_TOOL || !record.attributes) return;
  try {
    runSecretTool(secretToolArgs('clear', record.attributes));
  } catch (err) {
    logger.warn({ err: err.message }, '[SecretStore] Failed to clear Linux keyring secret');
  }
}

function getVaultKey() {
  if (!vaultKeyPath) throw new Error('Secret store has not been initialized');
  ensureParentDir(vaultKeyPath);
  if (fs.existsSync(vaultKeyPath)) {
    const raw = JSON.parse(fs.readFileSync(vaultKeyPath, 'utf8'));
    if (raw?.encoding === 'base64' && raw?.key) {
      const key = Buffer.from(raw.key, 'base64');
      if (key.length === 32) return key;
    }
    throw new Error('Invalid Song vault key file');
  }

  throw new Error('Song vault key file is missing');
}

function decryptWithVault(record) {
  const key = getVaultKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(record.value, 'base64')),
    decipher.final()
  ]);
  return plaintext.toString('utf8');
}

function setSecret(namespace, id, value, field = 'value') {
  ensureWritable();
  const key = keyFor(namespace, id, field);
  const text = String(value || '');
  if (!text) {
    deleteSecret(namespace, id, field);
    return;
  }

  const existing = secrets[key];
  const mode = storageMode();
  if (!mode) throw new Error('Cannot save credentials: secure storage is unavailable. Unlock or configure the operating system credential store and try again.');
  try {
    if (mode === BACKENDS.SAFE_STORAGE) {
      secrets[key] = {
        encoding: BACKENDS.SAFE_STORAGE,
        value: safeStorageBackend.encryptString(text).toString('base64'),
        updatedAt: Date.now()
      };
    } else if (mode === BACKENDS.LINUX_SECRET_TOOL) {
      secrets[key] = storeInLinuxKeyring(namespace, id, field, text);
    }
  } catch (err) {
    throw new Error(`Cannot save credentials using secure storage: ${err.message}`);
  }
  try {
    save();
  } catch (err) {
    if (mode === BACKENDS.LINUX_SECRET_TOOL) deleteFromLinuxKeyring(secrets[key]);
    if (existing) secrets[key] = existing;
    else delete secrets[key];
    throw err;
  }
  deleteFromLinuxKeyring(existing);
}

function getSecret(namespace, id, field = 'value') {
  const record = secrets[keyFor(namespace, id, field)];
  if (!record) return '';

  if (record.encoding === BACKENDS.PLAINTEXT) {
    return String(record.value || '');
  }
  if (record.encoding === BACKENDS.Cohira_VAULT) {
    try {
      return decryptWithVault(record);
    } catch (err) {
      logger.warn({ namespace, id, field, err: err.message }, '[SecretStore] Failed to decrypt Song vault secret');
      return '';
    }
  }
  if (record.encoding === BACKENDS.LINUX_SECRET_TOOL) {
    return readFromLinuxKeyring(record);
  }
  if (record.encoding !== BACKENDS.SAFE_STORAGE) return '';
  if (!safeStorageAvailable()) {
    logger.warn({ namespace, id, field }, '[SecretStore] Encrypted secret cannot be read because safeStorage is unavailable');
    return '';
  }
  try {
    return safeStorageBackend.decryptString(Buffer.from(record.value, 'base64'));
  } catch (err) {
    logger.warn({ namespace, id, field, err: err.message }, '[SecretStore] Failed to decrypt secret');
    return '';
  }
}

function hasSecret(namespace, id, field = 'value') {
  return !!secrets[keyFor(namespace, id, field)];
}

function deleteSecret(namespace, id, field = 'value') {
  ensureWritable();
  const key = keyFor(namespace, id, field);
  const existing = secrets[key];
  delete secrets[key];
  try {
    save();
  } catch (err) {
    if (existing) secrets[key] = existing;
    throw err;
  }
  deleteFromLinuxKeyring(existing);
}

module.exports = {
  deleteSecret,
  getSecret,
  hasSecret,
  init,
  setSecret,
  storageMode,
  _private: {
    BACKENDS,
    keyFor,
    setCommandRunnerForTest(runner) {
      commandRunner = runner || spawnSync;
      secretToolAvailableCache = null;
    },
    setPlatformForTest(nextPlatform) {
      platform = nextPlatform || process.platform;
      secretToolAvailableCache = null;
    },
    setSafeStorageBackendForTest(backend) {
      safeStorageBackend = backend;
    }
  }
};
