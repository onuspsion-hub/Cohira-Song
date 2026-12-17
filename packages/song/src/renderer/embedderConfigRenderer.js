// ====== Cohira — EMBEDDER CONFIG WINDOW RENDERER ======
// Handles all UI logic for the Embedder Configuration window.

console.log('[EmbedderConfig] Renderer loaded');

// ====== STATE ======
let currentProvider = 'none';
let currentConfig = {};

// ====== THEME ======
function themeVarsFromPayload(theme) {
  if (!theme || typeof theme !== 'object') return {};
  if (theme.vars && typeof theme.vars === 'object') return theme.vars;
  return theme;
}

function applyTheme(vars) {
  vars = themeVarsFromPayload(vars);
  if (!vars || typeof vars !== 'object') return;
  const root = document.documentElement;
  Object.entries(vars).forEach(([key, val]) => {
    if (key.startsWith('--')) root.style.setProperty(key, val);
  });
}

async function initTheme() {
  try {
    const theme = await window.songApi.getTheme();
    applyTheme(theme);
    window.songApi.onThemeUpdated(applyTheme);
  } catch (err) {
    console.warn('[EmbedderConfig] Could not load theme:', err.message);
  }
}

// ====== INIT ======
function init() {
  initTheme();
  setupEventListeners();
  loadCurrentConfig();
  loadDbStatus();
  console.log('[EmbedderConfig] UI initialized');
}

// ====== EVENT LISTENERS ======
function setupEventListeners() {
  // Provider radio buttons
  document.querySelectorAll('.provider-option').forEach(option => {
    option.addEventListener('click', () => {
      const provider = option.dataset.provider;
      selectProvider(provider);
    });
  });

  // Fetch Ollama models
  const fetchOllamaBtn = document.getElementById('fetch-ollama-models-btn');
  if (fetchOllamaBtn) {
    fetchOllamaBtn.addEventListener('click', () => fetchModels('ollama'));
  }

  // Fetch LM Studio models
  const fetchLmBtn = document.getElementById('fetch-lm-models-btn');
  if (fetchLmBtn) {
    fetchLmBtn.addEventListener('click', () => fetchModels('lmstudio'));
  }

  // Test connection
  const testConnBtn = document.getElementById('test-connection-btn');
  if (testConnBtn) {
    testConnBtn.addEventListener('click', testConnection);
  }

  // Save configuration
  const saveBtn = document.getElementById('save-config-btn');
  if (saveBtn) {
    saveBtn.addEventListener('click', saveConfiguration);
  }

  // Test embedding
  const testEmbedBtn = document.getElementById('test-embed-btn');
  if (testEmbedBtn) {
    testEmbedBtn.addEventListener('click', testEmbedding);
  }

  // Re-index all
  const reindexBtn = document.getElementById('reindex-btn');
  if (reindexBtn) {
    reindexBtn.addEventListener('click', reindexAll);
  }

  // Clear database
  const clearBtn = document.getElementById('clear-db-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', clearDatabase);
  }

  // Migrate legacy data
  const migrateBtn = document.getElementById('migrate-btn');
  if (migrateBtn) {
    migrateBtn.addEventListener('click', migrateLegacyData);
  }
}

// ====== PROVIDER SELECTION ======
function selectProvider(providerId) {
  currentProvider = providerId;

  // Update radio buttons and visual selection
  document.querySelectorAll('.provider-option').forEach(opt => {
    const selected = opt.dataset.provider === providerId;
    opt.classList.toggle('selected', selected);
    opt.querySelector('input[type="radio"]').checked = selected;
  });

  // Show/hide provider-specific sections
  document.getElementById('ollama-settings').style.display =
    providerId === 'ollama' ? 'block' : 'none';
  document.getElementById('lmstudio-settings').style.display =
    providerId === 'lmstudio' ? 'block' : 'none';

  // Auto-fetch models when switching to a real provider
  if (providerId !== 'none') {
    fetchModels(providerId);
  }
}

// ====== LOAD CURRENT CONFIG ======
async function loadCurrentConfig() {
  try {
    currentConfig = await window.songApi.getEmbedderConfig();
    console.log('[EmbedderConfig] Loaded config:', currentConfig);

    const provider = currentConfig.provider || 'none';
    selectProvider(provider);

    // Populate Ollama fields
    if (currentConfig.ollamaEndpoint) {
      const ep = document.getElementById('ollama-endpoint');
      if (ep) ep.value = currentConfig.ollamaEndpoint;
    }
    if (currentConfig.ollamaModel) {
      const sel = document.getElementById('ollama-model');
      if (sel) sel.value = currentConfig.ollamaModel;
    }

    // Populate LM Studio fields
    if (currentConfig.lmStudioEndpoint) {
      const ep = document.getElementById('lmstudio-endpoint');
      if (ep) ep.value = currentConfig.lmStudioEndpoint;
    }
    if (currentConfig.lmStudioModel) {
      const sel = document.getElementById('lmstudio-model');
      if (sel) sel.value = currentConfig.lmStudioModel;
    }

    showStatus('', '');
  } catch (err) {
    console.error('[EmbedderConfig] Failed to load config:', err);
    showStatus('Failed to load embedder configuration', 'error');
  }
}

// ====== FETCH MODELS ======
async function fetchModels(providerId) {
  const modelSelect = document.getElementById(
    providerId === 'ollama' ? 'ollama-model' : 'lmstudio-model'
  );
  if (!modelSelect) return;

  // Preserve previous selection
  const previousSelection = modelSelect.value;

  modelSelect.innerHTML = '<option value="">Loading…</option>';
  showStatus(`Fetching ${providerId} models…`, '');

  try {
    const models = await window.songApi.fetchEmbedderModels(providerId);
    if (models && models.length > 0) {
      modelSelect.innerHTML = models.map(m => `<option value="${m}">${m}</option>`).join('');
      // Restore previous selection if still available
      if (previousSelection && models.includes(previousSelection)) {
        modelSelect.value = previousSelection;
      }
      showStatus(`✓ Found ${models.length} ${providerId} model(s)`, 'success');
    } else {
      modelSelect.innerHTML = '<option value="">No models found</option>';
      showStatus(`No embedding models found on ${providerId}`, 'warn');
    }
  } catch (err) {
    console.error(`[EmbedderConfig] Failed to fetch ${providerId} models:`, err);
    modelSelect.innerHTML = '<option value="">Error loading models</option>';
    showStatus(`✗ Failed to fetch models: ${err.message}`, 'error');
  }
}

// ====== TEST CONNECTION ======
async function testConnection() {
  showStatus('Testing connection…', '');

  // Build a temporary config from current UI state
  const tempConfig = buildConfigFromUI();

  try {
    const result = await window.songApi.testEmbedderConnection(tempConfig);
    if (result.ok) {
      const dimInfo = result.dimension != null ? ` (${result.dimension}d)` : '';
      const noteInfo = result.note ? ` — ${result.note}` : '';
      showStatus(`✓ Connection successful${dimInfo}${noteInfo}`, 'success');
    } else {
      showStatus(`✗ Connection failed: ${result.error || 'Unknown error'}`, 'error');
    }
  } catch (err) {
    showStatus(`✗ Connection error: ${err.message}`, 'error');
  }
}

// ====== TEST EMBEDDING ======
async function testEmbedding() {
  const inputEl = document.getElementById('test-input');
  const text = inputEl ? inputEl.value.trim() : '';
  if (!text) {
    showStatus('Enter some text to embed', 'error');
    inputEl && inputEl.focus();
    return;
  }

  showStatus('Generating embedding…', '');

  try {
    const result = await window.songApi.testEmbed(text);
    const outputEl = document.getElementById('embedding-output');
    const dimEl = document.getElementById('emb-dimension');
    const tokenEl = document.getElementById('emb-tokens');
    const resultSection = document.getElementById('embedding-result-section');

    if (outputEl) outputEl.textContent = JSON.stringify(result.embedding.slice(0, 20)) + ' …';
    if (dimEl) dimEl.textContent = result.dimension || '—';
    if (tokenEl) tokenEl.textContent = estimateTokens(text);

    resultSection.style.display = 'block';
    showStatus(`✓ Embedded successfully (${result.dimension} dimensions)`, 'success');
  } catch (err) {
    showStatus(`✗ Embedding failed: ${err.message}`, 'error');
  }
}

// ====== SAVE CONFIGURATION ======
async function saveConfiguration() {
  const config = buildConfigFromUI();

  try {
    await window.songApi.saveEmbedderConfig(config);
    currentConfig = config;
    showStatus('✓ Configuration saved', 'success');
    loadDbStatus(); // Refresh DB status after save
  } catch (err) {
    console.error('[EmbedderConfig] Failed to save config:', err);
    showStatus(`✗ Failed to save: ${err.message}`, 'error');
  }
}

// ====== BUILD CONFIG FROM UI ======
function buildConfigFromUI() {
  const provider = currentProvider;
  const config = { provider };

  if (provider === 'ollama') {
    const ep = document.getElementById('ollama-endpoint');
    const model = document.getElementById('ollama-model');
    config.endpoint = ep ? ep.value.trim() : 'http://localhost:11434';
    config.model = model ? model.value : 'nomic-embed-text';
    config.ollamaEndpoint = config.endpoint;
    config.ollamaModel = config.model;
  } else if (provider === 'lmstudio') {
    const ep = document.getElementById('lmstudio-endpoint');
    const model = document.getElementById('lmstudio-model');
    config.endpoint = ep ? ep.value.trim() : 'http://localhost:1234';
    config.model = model ? model.value : 'nomic-embed-text';
    config.lmStudioEndpoint = config.endpoint;
    config.lmStudioModel = config.model;
  }

  // Always persist per-provider settings for later restoration
  if (document.getElementById('ollama-endpoint')) {
    config.ollamaEndpoint = document.getElementById('ollama-endpoint').value.trim();
    config.ollamaModel = document.getElementById('ollama-model').value;
  }
  if (document.getElementById('lmstudio-endpoint')) {
    config.lmStudioEndpoint = document.getElementById('lmstudio-endpoint').value.trim();
    config.lmStudioModel = document.getElementById('lmstudio-model').value;
  }

  return config;
}

// ====== DATABASE STATUS ======
async function loadDbStatus() {
  try {
    const stats = await window.songApi.getVectorStoreStats();
    const badge = document.getElementById('db-status');
    const countEl = document.getElementById('db-doc-count');

    if (stats) {
      if (stats.connected) {
        badge.className = 'status-badge ok';
        badge.textContent = '✓ Connected';
        if (countEl) countEl.textContent = `${stats.documentCount || 0} documents`;
      } else {
        badge.className = 'status-badge warn';
        badge.textContent = '⚠ Not connected';
        if (countEl) countEl.textContent = '—';
      }
    } else {
      badge.className = 'status-badge info';
      badge.textContent = 'ℹ No store initialized';
      if (countEl) countEl.textContent = '—';
    }
  } catch (err) {
    const badge = document.getElementById('db-status');
    if (badge) {
      badge.className = 'status-badge err';
      badge.textContent = '✗ Error';
    }
  }
}

// ====== RE-INDEX ALL ======
async function reindexAll() {
  if (!confirm('Re-index all documents?\nThis will re-embed every document with the current provider.\nExisting embeddings will be replaced.')) return;

  showStatus('Re-indexing… this may take a while.', '');

  try {
    const result = await window.songApi.reindexAll();
    if (result.success) {
      showStatus(`✓ Re-indexed ${result.documentsProcessed || 0} documents`, 'success');
      loadDbStatus();
    } else {
      showStatus(`✗ Re-index failed: ${result.error || 'Unknown error'}`, 'error');
    }
  } catch (err) {
    showStatus(`✗ Re-index error: ${err.message}`, 'error');
  }
}

// ====== CLEAR DATABASE ======
async function clearDatabase() {
  if (!confirm('Clear the entire vector database?\nThis cannot be undone.')) return;

  showStatus('Clearing database…', '');

  try {
    const result = await window.songApi.clearVectorStore();
    if (result.success) {
      showStatus('✓ Database cleared', 'success');
      loadDbStatus();
    } else {
      showStatus(`✗ Failed: ${result.error || 'Unknown error'}`, 'error');
    }
  } catch (err) {
    showStatus(`✗ Error: ${err.message}`, 'error');
  }
}

// ====== MIGRATE LEGACY DATA ======
async function migrateLegacyData() {
  if (!confirm('Migrate legacy JSON collections to SQLite?\nOld files will be archived as .bak.')) return;

  showStatus('Migrating legacy data…', '');

  try {
    const result = await window.songApi.migrateLegacyData();
    if (result.success) {
      showStatus(`✓ Migrated ${result.documentsMigrated || 0} documents`, 'success');
      loadDbStatus();
    } else {
      showStatus(`✗ Migration failed: ${result.error || 'No legacy data found'}`, 'error');
    }
  } catch (err) {
    showStatus(`✗ Migration error: ${err.message}`, 'error');
  }
}

// ====== STATUS HELPER ======
function showStatus(message, type) {
  const status = document.getElementById('config-status');
  if (!status) return;
  status.textContent = message;
  status.className = 'status-message' + (type ? ' ' + type : '');

  if (type === 'success') {
    setTimeout(() => {
      if (status.textContent === message) {
        status.textContent = '';
        status.className = 'status-message';
      }
    }, 6000);
  }
}

// ====== TOKEN ESTIMATOR ======
function estimateTokens(text) {
  // Rough approximation: ~4 chars per token for English
  return Math.max(1, Math.ceil(text.length / 4));
}

// ====== START ======
document.addEventListener('DOMContentLoaded', init);
