/**
 * @file State manager.
 * @description Centralized state management, persistence, and manifest cache.
 * Handles UI state, services, providers, themes, and manifest caching.
 */

// ============================================

const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');
const globalStore = require('./globalStore');
const internalToolsState = require('./internalToolsState');
const secretStore = require('./secretStore');
const { assertSenderRole } = require('./ipcAuth');

// ============================================================================
// MANIFEST CACHE
// ============================================================================

/**
 * Retrieve a cached manifest by toolId.
 * 
 * @param {string} toolId - Unique tool identifier
 * @returns {Object|null} Cached manifest or null if not found
 */
function getManifest(toolId) {
  const manifest = globalStore.getCachedManifest(toolId);
  if (manifest) {
    return manifest;
  }
  return null;
}

/**
 * Store a manifest in the cache.
 * 
 * @param {string} toolId - Unique tool identifier
 * @param {Object} manifest - Tool manifest object
 * @returns {boolean} True if cached successfully
 */
function cacheManifest(toolId, manifest) {
  if (!toolId || !manifest) {
    logger.warn({ toolId, manifest }, `[Manifest Cache] Invalid arguments`);
    return false;
  }
  
  globalStore.setCachedManifest(toolId, manifest);
  logger.info({ toolId }, `[Manifest Cache] Cached manifest for tool`);
  return true;
}

/**
 * Remove a manifest from the cache.
 * 
 * @param {string} toolId - Unique tool identifier
 * @returns {boolean} True if removed, false if not found
 */
function invalidateManifest(toolId) {
  const existing = globalStore.getCachedManifest(toolId);
  if (existing) {
    globalStore.invalidateManifest(toolId);
    logger.info({ toolId }, `[Manifest Cache] Invalidated manifest for tool`);
    return true;
  }
  return false;
}

/**
 * Get all cached manifest IDs.
 * 
 * @returns {string[]} Array of toolIds
 */
function getCachedManifestIds() {
  return globalStore.getCacheKeys();
}

// ============================================================================
// UI STATE PERSISTENCE
// ============================================================================

let uiStatePath = null;
let uiState = {};

/**
 * Load UI state from disk
 */
function loadUiState() {
  try {
    if (uiStatePath && fs.existsSync(uiStatePath)) {
      uiState = JSON.parse(fs.readFileSync(uiStatePath, 'utf8'));
    }
  } catch (err) {
    logger.warn('[UiState] Could not load:', err.message);
    uiState = {};
  }
}

/**
 * Save UI state to disk
 * @returns {{success: boolean, error?: object}}
 */
function saveUiState() {
  try {
    if (uiStatePath) {
      fs.writeFileSync(uiStatePath, JSON.stringify(uiState, null, 2), 'utf8');
    }
    return { success: true };
  } catch (err) {
    logger.warn('[UiState] Could not save:', err.message);
    return result(codes.STATE_SAVE_FAILED, 'Failed to save UI state', { err: err.message });
  }
}

/**
 * Initialize UI state path
 * @param {string} userDataPath - Path to user data directory
 */
function initUiStatePath(userDataPath) {
  uiStatePath = path.join(userDataPath, 'ui-state.json');
}

/**
 * Get the current workspace ID from UI state
 * @returns {string|null} The current workspace ID or null
 */
function getCurrentWorkspaceId() {
  return uiState.currentWorkspaceId || null;
}

/**
 * Set the current workspace ID in UI state
 * @param {string|null} workspaceId - The workspace ID to set
 */
function setCurrentWorkspaceId(workspaceId) {
  uiState.currentWorkspaceId = workspaceId;
  saveUiState();
}

/**
 * Get the open-tabs UI state (openTabIds + activeTabId).
 * Defaults to a single open tab = current workspace when not yet set.
 * @returns {{openTabIds: string[], activeTabId: string|null}}
 */
function getTabState() {
  const openTabIds = Array.isArray(uiState.openTabIds) ? uiState.openTabIds : [];
  const activeTabId =
    uiState.activeTabId ||
    uiState.currentWorkspaceId ||
    (openTabIds.length ? openTabIds[openTabIds.length - 1] : null);
  return { openTabIds, activeTabId };
}

/**
 * Persist the open-tabs UI state.
 * @param {{openTabIds?: string[], activeTabId?: string|null}} tabState
 */
function setTabState(tabState = {}) {
  if (Array.isArray(tabState.openTabIds)) uiState.openTabIds = tabState.openTabIds;
  if (tabState.activeTabId !== undefined) uiState.activeTabId = tabState.activeTabId;
  saveUiState();
}

// ============================================================================
// SERVICES PERSISTENCE
// ============================================================================

let servicesPath = null;

/**
 * Load services from disk
 * @returns {{success: boolean, error?: object}}
 */
function loadServices() {
  try {
    if (servicesPath && fs.existsSync(servicesPath)) {
      const saved = JSON.parse(fs.readFileSync(servicesPath, 'utf8'));
      globalStore.deserialize({ services: saved || {} });
      logger.info({ count: Object.keys(globalStore.getAllServices()).length }, '[Services] Loaded services from disk');
    }
    return { success: true };
  } catch (err) {
    logger.warn('[Services] Could not load:', err.message);
    globalStore.deserialize({ services: {} });
    return result(codes.STATE_LOAD_FAILED, 'Failed to load services', { err: err.message });
  }
}

/**
 * Check if this is the first run (no tools installed yet)
 * @returns {boolean}
 */
function isFirstRun() {
  try {
    if (servicesPath && fs.existsSync(servicesPath)) {
      const saved = JSON.parse(fs.readFileSync(servicesPath, 'utf8'));
      const count = Object.keys(saved || {}).length;
      return count === 0;
    }
    return true; // No services.json yet = first run
  } catch (err) {
    return true; // Corrupt or missing = treat as first run
  }
}

/**
 * Save services to disk
 * @returns {{success: boolean, error?: object}}
 */
function saveServices() {
  try {
    if (servicesPath) {
      fs.writeFileSync(servicesPath, JSON.stringify(globalStore.getAllServices(), null, 2), 'utf8');
    }
    return { success: true };
  } catch (err) {
    logger.warn('[Services] Could not save:', err.message);
    return result(codes.STATE_SAVE_FAILED, 'Failed to save services', { err: err.message });
  }
}

/**
 * Initialize services path
 * @param {string} userDataPath - Path to user data directory
 */
function initServicesPath(userDataPath) {
  servicesPath = path.join(userDataPath, 'services.json');
}

// ============================================================================
// PROVIDER PERSISTENCE
// ============================================================================

let providersPath = null;
const deferredProviderKeys = new Map();
const providers = require('./providers');

function publicProvider(provider) {
  if (!provider) return provider;
  const hasApiKey = !!provider.apiKey || secretStore.hasSecret('provider', provider.id, 'apiKey');
  const { apiKey, ...rest } = provider;
  return {
    ...rest,
    apiKey: '',
    apiKeyConfigured: hasApiKey
  };
}

function publicProviders() {
  return providers.listProviders().map(publicProvider);
}

/**
 * Load provider endpoints from disk
 * @returns {{success: boolean, error?: object}}
 */
function loadProviderEndpoints() {
  if (!providersPath) return result(codes.STORAGE_ERROR, 'No providers path configured');
  try {
    if (fs.existsSync(providersPath)) {
      const saved = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
      deferredProviderKeys.clear();
      let migratedSecrets = false;
      let migratedProviders = false;
      let migrationFailed = false;
      for (const [id, config] of Object.entries(saved)) {
        const normalizedId = providers.normalizeProviderId ? providers.normalizeProviderId(id) : id;
        if (!normalizedId) {
          migratedProviders = true;
          logger.warn({ providerId: id }, '[App] Ignored invalid saved provider');
          continue;
        }

        const cleanConfig = { ...config };
        let legacyApiKey = '';
        if (cleanConfig.apiKey) {
          try {
            secretStore.setSecret('provider', normalizedId, cleanConfig.apiKey, 'apiKey');
            migratedSecrets = true;
          } catch (err) {
            migrationFailed = true;
            legacyApiKey = cleanConfig.apiKey;
            deferredProviderKeys.set(normalizedId, legacyApiKey);
            logger.warn({ providerId: normalizedId, err: err.message }, '[App] Credential migration deferred');
          }
        }
        delete cleanConfig.apiKey;
        const storedApiKey = legacyApiKey || secretStore.getSecret('provider', normalizedId, 'apiKey');
        const updated = providers.updateProvider(normalizedId, { ...cleanConfig, ...(storedApiKey ? { apiKey: storedApiKey } : {}) });
        if (!updated || normalizedId !== id) migratedProviders = true;
      }
      logger.info('[App] Loaded provider endpoints from disk');
      if (!migrationFailed && (migratedSecrets || migratedProviders)) saveProviderEndpoints();
    }
    return { success: true };
  } catch (err) {
    logger.error({ err }, '[App] Failed to load provider endpoints');
    return result(codes.STATE_LOAD_FAILED, 'Failed to load provider endpoints', { err: err.message });
  }
}

/**
 * Save provider endpoints to disk.
 * Persists all relevant provider configuration so that
 * custom endpoints, API keys, and model lists survive restarts.
 */
function saveProviderEndpoints() {
  if (!providersPath) return;
  try {
    const all = providers.listProviders();
    const toSave = {};
    for (const [id, apiKey] of deferredProviderKeys) {
      secretStore.setSecret('provider', id, apiKey, 'apiKey');
    }
    for (const p of all) {
      toSave[p.id] = {
        endpoint:         p.endpoint,
        apiKeyConfigured: !!p.apiKey || secretStore.hasSecret('provider', p.id, 'apiKey'),
        models:           p.models,
        stream:           p.stream,
        chatCompletionsEndpoint: p.chatCompletionsEndpoint,
        requiresApiKey:   p.requiresApiKey,
        type:             p.type,
        name:             p.name
      };
    }
    fs.writeFileSync(providersPath, JSON.stringify(toSave, null, 2), 'utf8');
    deferredProviderKeys.clear();
  } catch (err) {
    logger.error({ err }, '[App] Failed to save provider endpoints');
    throw err;
  }
}

// ============================================================================
// PROVIDER DEFAULT SETTINGS PERSISTENCE
// ============================================================================

let providerSettingsPath = null;

/**
 * Initialize provider settings path
 * @param {string} userDataPath - Path to user data directory
 */
function initProviderSettingsPath(userDataPath) {
  providerSettingsPath = path.join(userDataPath, 'provider-settings.json');
}

/**
 * Load provider default settings from disk
 * @returns {{success: boolean, error?: object}}
 */
function loadProviderDefaultSettings() {
  if (!providerSettingsPath) return result(codes.STORAGE_ERROR, 'No provider settings path configured');
  try {
    if (fs.existsSync(providerSettingsPath)) {
      const saved = JSON.parse(fs.readFileSync(providerSettingsPath, 'utf8'));
      providers.loadProviderDefaultSettings(saved);
      logger.info('[App] Loaded provider default settings from disk');
    }
    return { success: true };
  } catch (err) {
    logger.error({ err }, '[App] Failed to load provider default settings');
    return result(codes.STATE_LOAD_FAILED, 'Failed to load provider default settings', { err: err.message });
  }
}

/**
 * Save provider default settings to disk.
 * Persists provider-specific default settings (temperature, maxTokens, etc.)
 * so they survive restarts.
 */
function saveProviderDefaultSettings() {
  if (!providerSettingsPath) return;
  try {
    const settings = providers.getAllProviderDefaultSettings();
    fs.writeFileSync(providerSettingsPath, JSON.stringify(settings, null, 2), 'utf8');
    logger.debug('[App] Saved provider default settings to disk');
  } catch (err) {
    logger.error({ err }, '[App] Failed to save provider default settings');
  }
}

/**
 * Initialize providers path
 * @param {string} userDataPath - Path to user data directory
 */
function initProvidersPath(userDataPath) {
  providersPath = path.join(userDataPath, 'providers.json');
  deferredProviderKeys.clear();
}

// ============================================================================
// THEME PERSISTENCE
// ============================================================================

const COHIRA_LIGHT_THEME = {
  '--bg':               '#ffffff',
  '--surface':          '#f5f8fb',
  '--surface2':         '#edf5f7',
  '--border':           '#dbe7ee',
  '--border-strong':    '#b8cbd8',
  '--text':             '#07111f',
  '--text-muted':       '#5b6d80',
  '--text-faint':       '#8292a4',
  '--navy':             '#061b30',
  '--accent':           '#00bfa6',
  '--accent-dark':      '#008f80',
  '--accent-soft':      '#dcfff9',
  '--accent-text':      '#061b30',
  '--warning':          '#ffcb66',
  '--danger':           '#c2414b',
  '--focus-ring':       'rgba(0, 191, 166, 0.28)',
  '--user-bubble-bg':   '#061b30',
  '--user-bubble-text': '#ffffff',
  '--bot-bubble-bg':    '#f5f8fb',
  '--bot-bubble-text':  '#07111f',
};

const COHIRA_DARK_THEME = {
  '--bg':               '#06131f',
  '--surface':          '#092536',
  '--surface2':         '#123a49',
  '--border':           '#1e5968',
  '--border-strong':    '#2b7486',
  '--text':             '#f4fbff',
  '--text-muted':       '#a8c4cc',
  '--text-faint':       '#7fa0aa',
  '--navy':             '#061b30',
  '--accent':           '#00c7b1',
  '--accent-dark':      '#10a795',
  '--accent-soft':      '#113b3f',
  '--accent-text':      '#06131f',
  '--warning':          '#ffcb66',
  '--danger':           '#ff5a5f',
  '--focus-ring':       'rgba(0, 199, 177, 0.32)',
  '--user-bubble-bg':   '#123a49',
  '--user-bubble-text': '#f4fbff',
  '--bot-bubble-bg':    '#092536',
  '--bot-bubble-text':  '#f4fbff',
};

const DEFAULT_THEME_STATE = {
  mode: 'dark',
  vars: {},
};

function normalizeTheme(theme) {
  if (!theme || typeof theme !== 'object') return { ...DEFAULT_THEME_STATE, vars: { ...DEFAULT_THEME_STATE.vars } };
  const looksLikeLegacyVars = Object.keys(theme).some(key => key.startsWith('--'));
  if (looksLikeLegacyVars) {
    return {
      mode: 'light',
      vars: { ...COHIRA_LIGHT_THEME, ...theme },
    };
  }

  const mode = ['light', 'dark', 'system'].includes(theme.mode) ? theme.mode : DEFAULT_THEME_STATE.mode;
  if (mode === 'system') {
    return {
      mode,
      vars: { ...(theme.vars || {}) },
    };
  }
  const fallbackVars = mode === 'dark' ? COHIRA_DARK_THEME : COHIRA_LIGHT_THEME;
  return {
    mode,
    vars: { ...fallbackVars, ...(theme.vars || {}) },
  };
}

let themePath = null;
let currentTheme = {};

/**
 * Load theme from disk. If no theme file exists, sets the default dark theme.
 */
function loadTheme() {
  try {
    if (themePath && fs.existsSync(themePath)) {
      currentTheme = normalizeTheme(JSON.parse(fs.readFileSync(themePath, 'utf8')));
      logger.info('[App] Loaded theme from disk');
    } else {
      currentTheme = normalizeTheme(DEFAULT_THEME_STATE);
      logger.info('[App] No saved theme found — using default Cohira dark theme');
    }
  } catch (err) {
    logger.error({ err }, '[App] Failed to load theme — falling back to default Cohira dark theme');
    currentTheme = normalizeTheme(DEFAULT_THEME_STATE);
  }
}

/**
 * Save theme to disk and broadcast to all windows
 * @param {Object} theme - Theme object
 */
function saveTheme(theme) {
  currentTheme = normalizeTheme(theme);
  try {
    if (!themePath) return result(codes.STORAGE_ERROR, 'Theme path is not configured');
    fs.mkdirSync(path.dirname(themePath), { recursive: true });
    fs.writeFileSync(themePath, JSON.stringify(currentTheme, null, 2), 'utf8');
  } catch (err) {
    logger.error({ err }, '[App] Failed to save theme');
    return result(codes.STATE_SAVE_FAILED, 'Failed to save theme', { err: err.message });
  }
  // Broadcast to all windows
  const { BrowserWindow } = require('electron');
  if (BrowserWindow?.getAllWindows) {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('theme:updated', currentTheme);
    });
  }
  return { success: true, theme: currentTheme };
}

/**
 * Initialize theme path
 * @param {string} userDataPath - Path to user data directory
 */
function initThemePath(userDataPath) {
  themePath = path.join(userDataPath, 'theme.json');
}

// ============================================================================
// IPC HANDLERS
// ============================================================================

/**
 * Register all state-related IPC handlers
 * @param {Object} ipcMain - Electron's ipcMain module
 */
function registerStateHandlers(ipcMain) {
  // Manifest cache handlers
  ipcMain.handle('manifest:get', (event, toolId) => {
    const manifest = getManifest(toolId);
    return { success: true, manifest };
  });

  ipcMain.handle('manifest:cache', (event, toolId, manifest) => {
    const success = cacheManifest(toolId, manifest);
    return { success };
  });

  ipcMain.handle('manifest:invalidate', (event, toolId) => {
    const success = invalidateManifest(toolId);
    return { success };
  });

  ipcMain.handle('manifest:get-all-ids', () => {
    return getCachedManifestIds();
  });

  // Theme handlers
  ipcMain.handle('theme:get', () => currentTheme);
  ipcMain.handle('theme:save', (event, theme) => saveTheme(theme));

  // Tab state handlers (tabbed sessions)
  ipcMain.handle('tabs:get-state', () => getTabState());
  ipcMain.handle('tabs:set-state', (event, tabState) => {
    setTabState(tabState || {});
    return { success: true };
  });

  // Provider handlers
  ipcMain.handle('provider:list', () => publicProviders());
  ipcMain.handle('provider:get', (event, id) => publicProvider(providers.getProvider(id)));
  ipcMain.handle('provider:update', (event, id, config) => { 
    assertSenderRole(event, 'configuration', 'Provider update');
    const updates = { ...(config || {}) };
    if (Object.prototype.hasOwnProperty.call(updates, 'apiKey')) {
      if (updates.apiKey) {
        secretStore.setSecret('provider', id, updates.apiKey, 'apiKey');
      } else {
        secretStore.deleteSecret('provider', id, 'apiKey');
      }
      deferredProviderKeys.delete(id);
      delete updates.apiKey;
    }
    const storedApiKey = secretStore.getSecret('provider', id, 'apiKey');
    providers.updateProvider(id, { ...updates, apiKey: storedApiKey });
    saveProviderEndpoints(); 
    return true; 
  });
  ipcMain.handle('provider:test', async (event, id) => {
    const provider = providers.getProvider(id);
    if (!provider) return { success: false, error: 'Provider not found' };
    try {
      const models = await providers.listModels(id);
      return { success: true, models };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
  
  // Provider default settings handlers
  ipcMain.handle('provider:get-default-settings', (event, id) => {
    return providers.getProviderDefaultSettings(id);
  });
  ipcMain.handle('provider:set-default-settings', (event, id, settings) => {
    providers.setProviderDefaultSettings(id, settings);
    saveProviderDefaultSettings();
    return { success: true };
  });
  ipcMain.handle('provider:get-all-default-settings', () => {
    return providers.getAllProviderDefaultSettings();
  });

  // Internal tools handlers
  internalToolsState.registerIpcHandlers(ipcMain);
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  // Manifest cache
  getManifest,
  cacheManifest,
  invalidateManifest,
  getCachedManifestIds,

  // UI state
  loadUiState,
  saveUiState,
  initUiStatePath,
  uiState,
  getCurrentWorkspaceId,
  setCurrentWorkspaceId,
  getTabState,
  setTabState,
  
  // Services
  loadServices,
  saveServices,
  isFirstRun,
  initServicesPath,
  
  // Providers
  loadProviderEndpoints,
  saveProviderEndpoints,
  initProvidersPath,
  loadProviderDefaultSettings,
  saveProviderDefaultSettings,
  initProviderSettingsPath,
  
  // Theme
  loadTheme,
  saveTheme,
  initThemePath,
  currentTheme,
  
  // IPC
  registerStateHandlers
};
