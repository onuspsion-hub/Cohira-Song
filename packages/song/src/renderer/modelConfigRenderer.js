// ====== Cohira — MODEL CONFIG WINDOW RENDERER ======
// Handles all UI logic for the standalone Model Configuration window.

console.log('[ModelConfig] Model configuration renderer loaded');

// ====== STATE ======
let currentWorkspaceId = null;
let pendingWorkspaceId = null; // Store workspace ID that arrives before loadWorkspaces completes
let cohiraLocalModelCatalog = [];
let modelPickerOpen = false;
let modelPickerLoadToken = 0;
const DEFAULT_LOCAL_MODEL_ROOT = '~/.cache/huggingface/hub';

// Initial workspace ID will be received via IPC from main window
let initialWorkspaceId = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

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
    console.warn('[ModelConfig] Could not load theme:', err.message);
  }
}

// ====== INIT ======
function init() {
  console.log('[ModelConfig] init() starting');
  initTheme();
  setupEventListeners();
  // Load workspaces - initialWorkspaceId will be populated via IPC
  // Wrap in setTimeout to ensure IPC listener is registered first
  setTimeout(() => {
    loadWorkspaces().then(() => {
      // After workspaces load, check if we received an initial workspace via IPC
      if (initialWorkspaceId) {
        tryToSelectWorkspace(initialWorkspaceId);
      }
    });
  }, 0);
  loadProviders();
  console.log('[ModelConfig] UI initialized');
}

// ====== EVENT LISTENERS ======
function setupEventListeners() {
  // Listen for workspace selection from main window via IPC
  if (window.songApi && window.songApi.onWorkspaceActivated) {
    window.songApi.onWorkspaceActivated((workspaceId) => {
      console.log(`[ModelConfig] Workspace activated via IPC: ${workspaceId}`);
      initialWorkspaceId = workspaceId; // Store for use during load
      // Try to select immediately if workspaces already loaded
      tryToSelectWorkspace(workspaceId).then(selected => {
        if (selected) {
          console.log(`[ModelConfig] Workspace auto-selected: ${workspaceId}`);
        } else {
          console.log(`[ModelConfig] Failed to auto-select workspace: ${workspaceId}`);
        }
      });
    });
  }
  const providerSelect    = document.getElementById('provider-select');
  const temperatureSlider = document.getElementById('temperature-slider');
  const temperatureValue  = document.getElementById('temperature-value');
  const refreshModelsBtn  = document.getElementById('refresh-models-btn');
  const testConnectionBtn = document.getElementById('test-connection-btn');
  const saveConfigBtn     = document.getElementById('save-config-btn');
  const workspaceSelector = document.getElementById('workspace-selector');
  const browseWorkingDirBtn = document.getElementById('browse-working-dir-btn');
  const browseLocalModelBtn = document.getElementById('browse-local-model-btn');
  const browseLocalModelRootBtn = document.getElementById('browse-local-model-root-btn');
  const localBackendSelect = document.getElementById('local-inference-backend');
  const modelSelect = document.getElementById('model-select');
  const localRuntimeStartBtn = document.getElementById('local-runtime-start-btn');
  const localRuntimeTestBtn = document.getElementById('local-runtime-test-btn');
  const localRuntimeStopBtn = document.getElementById('local-runtime-stop-btn');
  const currentModelCard = document.getElementById('current-model-card');
  const addModelCardBtn = document.getElementById('add-model-card-btn');

  // Browse working directory
  if (browseWorkingDirBtn) {
    browseWorkingDirBtn.addEventListener('click', async () => {
      try {
        const result = await window.songApi.browseDirectory();
        if (result && result.path) {
          const workingDirInput = document.getElementById('working-dir');
          if (workingDirInput) {
            workingDirInput.value = result.path;
            updateWorkingDirWarning();
          }
        }
      } catch (err) {
        console.error('[ModelConfig] Browse directory failed:', err);
        showStatus(`✗ Browse failed: ${err.message}`, 'error');
      }
    });
  }

  // Working directory input — show warning when empty
  const workingDirInput = document.getElementById('working-dir');
  if (workingDirInput) {
    workingDirInput.addEventListener('input', updateWorkingDirWarning);
    workingDirInput.addEventListener('blur', updateWorkingDirWarning);
  }

  if (browseLocalModelBtn) {
    browseLocalModelBtn.addEventListener('click', async () => {
      try {
        const result = await window.songApi.browseFile({
          title: 'Select Local Model',
          filters: [
            { name: 'Model Files', extensions: ['gguf', 'safetensors', 'bin'] },
            { name: 'All Files', extensions: ['*'] }
          ]
        });
        if (result && result.path) {
          const modelInput = document.getElementById('local-inference-model');
          if (modelInput) {
            modelInput.value = result.path;
            syncCohiraLocalModelOption();
            await refreshLocalRuntimeStatus();
          }
        }
      } catch (err) {
        console.error('[ModelConfig] Browse model failed:', err);
        showStatus(`✗ Browse failed: ${err.message}`, 'error');
      }
    });
  }

  if (browseLocalModelRootBtn) {
    browseLocalModelRootBtn.addEventListener('click', async () => {
      try {
        const currentRoot = document.getElementById('local-model-discovery-root')?.value.trim() || DEFAULT_LOCAL_MODEL_ROOT;
        const result = await window.songApi.browseDirectory({
          title: 'Select Model Discovery Directory',
          defaultPath: currentRoot,
          showHiddenFiles: true
        });
        if (result && result.path) {
          const rootInput = document.getElementById('local-model-discovery-root');
          if (rootInput) rootInput.value = result.path;
          const providerId = providerSelect ? providerSelect.value : '';
          if (providerId === 'cohira-local') {
            await loadModelsForProvider('cohira-local', true);
            await refreshLocalRuntimeStatus();
          }
        }
      } catch (err) {
        console.error('[ModelConfig] Browse model directory failed:', err);
        showStatus(`✗ Browse failed: ${err.message}`, 'error');
      }
    });
  }

  if (localBackendSelect) {
    localBackendSelect.addEventListener('change', async () => {
      applyLocalBackendDefaults(localBackendSelect.value, false);
      await refreshLocalRuntimeStatus();
    });
  }

  const localModelInput = document.getElementById('local-inference-model');
  if (localModelInput) {
    localModelInput.addEventListener('input', syncCohiraLocalModelOption);
    localModelInput.addEventListener('change', refreshLocalRuntimeStatus);
  }

  const localModelRootInput = document.getElementById('local-model-discovery-root');
  if (localModelRootInput) {
    localModelRootInput.addEventListener('change', () => {
      const providerId = providerSelect ? providerSelect.value : '';
      if (providerId === 'cohira-local') {
        loadModelsForProvider('cohira-local', true);
        refreshLocalRuntimeStatus();
      }
    });
  }

  if (modelSelect) {
    modelSelect.addEventListener('change', async () => {
      const providerId = providerSelect ? providerSelect.value : '';
      if (providerId === 'cohira-local') {
        applyCohiraLocalCatalogSelection(modelSelect.value);
        await refreshLocalRuntimeStatus();
      } else {
        renderModelCards(modelSelect.value);
      }
    });
  }

  if (currentModelCard) {
    currentModelCard.addEventListener('click', () => setModelPickerVisible(true));
  }
  if (addModelCardBtn) {
    addModelCardBtn.addEventListener('click', () => setModelPickerVisible(true));
  }

  if (localRuntimeStartBtn) {
    localRuntimeStartBtn.addEventListener('click', startLocalRuntime);
  }
  if (localRuntimeTestBtn) {
    localRuntimeTestBtn.addEventListener('click', testLocalRuntime);
  }
  if (localRuntimeStopBtn) {
    localRuntimeStopBtn.addEventListener('click', stopLocalRuntime);
  }

  // Provider change — show/hide conditional fields and reload models
  if (providerSelect) {
    providerSelect.addEventListener('change', async (e) => {
      await handleProviderChange(e.target.value);
    });
  }

  // Gear icon — endpoint popover
  const gearBtn        = document.getElementById('endpoint-gear-btn');
  const popover        = document.getElementById('endpoint-popover');
  const popoverInput   = document.getElementById('endpoint-popover-input');
  const popoverSave    = document.getElementById('endpoint-popover-save');
  const popoverCancel  = document.getElementById('endpoint-popover-cancel');

  // Providers that have a configurable endpoint (local ones)
  const LOCAL_PROVIDERS = ['ollama', 'cohira-local', 'lmstudio', 'localai', 'vllm', 'custom'];

  if (gearBtn && popover) {
    gearBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const providerId = providerSelect ? providerSelect.value : 'ollama';

      // Only show for local/endpoint providers
      if (!LOCAL_PROVIDERS.includes(providerId)) {
        showStatus('Endpoint configuration is only for local providers', 'error');
        return;
      }

      // Pre-fill with current endpoint
      try {
        const provider = await window.songApi.getProvider(providerId);
        if (popoverInput) popoverInput.value = (provider && provider.endpoint) || 'http://localhost:11434';
      } catch (_) {
        if (popoverInput) popoverInput.value = 'http://localhost:11434';
      }

      popover.style.display = popover.style.display === 'none' ? 'block' : 'none';
      if (popover.style.display === 'block' && popoverInput) popoverInput.focus();
    });
  }

  if (popoverSave) {
    popoverSave.addEventListener('click', async () => {
      const providerId = providerSelect ? providerSelect.value : 'ollama';
      const newEndpoint = popoverInput ? popoverInput.value.trim() : '';
      if (!newEndpoint) { showStatus('Enter a valid URL', 'error'); return; }
      try {
        await window.songApi.updateProvider(providerId, { endpoint: newEndpoint });
        showStatus('✓ Server address saved', 'success');
        if (popover) popover.style.display = 'none';
        // Also update the visible endpoint input if shown
        const epInput = document.getElementById('provider-endpoint');
        if (epInput) epInput.value = newEndpoint;
      } catch (err) {
        showStatus(`✗ Failed to save: ${err.message}`, 'error');
      }
    });
  }

  if (popoverCancel) {
    popoverCancel.addEventListener('click', () => {
      if (popover) popover.style.display = 'none';
    });
  }

  // Close popover on outside click
  document.addEventListener('click', (e) => {
    if (popover && popover.style.display === 'block') {
      if (!popover.contains(e.target) && e.target !== gearBtn) {
        popover.style.display = 'none';
      }
    }
  });

  // Live temperature display
  if (temperatureSlider && temperatureValue) {
    temperatureSlider.addEventListener('input', (e) => {
      temperatureValue.textContent = e.target.value;
    });
  }

  // Top P slider
  const topPSlider = document.getElementById('top-p-slider');
  const topPValue  = document.getElementById('top-p-value');
  if (topPSlider && topPValue) {
    topPSlider.addEventListener('input', (e) => {
      topPValue.textContent = e.target.value;
    });
  }

  // Frequency penalty slider
  const freqPenaltySlider = document.getElementById('freq-penalty-slider');
  const freqPenaltyValue  = document.getElementById('freq-penalty-value');
  if (freqPenaltySlider && freqPenaltyValue) {
    freqPenaltySlider.addEventListener('input', (e) => {
      freqPenaltyValue.textContent = e.target.value;
    });
  }

  // Presence penalty slider
  const presPenaltySlider = document.getElementById('pres-penalty-slider');
  const presPenaltyValue  = document.getElementById('pres-penalty-value');
  if (presPenaltySlider && presPenaltyValue) {
    presPenaltySlider.addEventListener('input', (e) => {
      presPenaltyValue.textContent = e.target.value;
    });
  }

  // Refresh model list
  if (refreshModelsBtn) {
    refreshModelsBtn.addEventListener('click', () => {
      const providerId = providerSelect ? providerSelect.value : 'ollama';
      loadModelsForProvider(providerId, true);
    });
  }

  // Test connection
  if (testConnectionBtn) {
    testConnectionBtn.addEventListener('click', testProviderConnection);
  }

  // Save configuration
  if (saveConfigBtn) {
    saveConfigBtn.addEventListener('click', saveWorkspaceConfiguration);
  }

  // Workspace selector
  if (workspaceSelector) {
    workspaceSelector.addEventListener('change', (e) => {
      const workspaceId = e.target.value;
      const deleteBtn = document.getElementById('delete-workspace-btn');
      if (deleteBtn) deleteBtn.disabled = !workspaceId;
      if (workspaceId) switchWorkspace(workspaceId);
    });
  }

  // Create workspace
  const createWorkspaceBtn = document.getElementById('create-workspace-btn');
  const newWorkspaceName   = document.getElementById('new-workspace-name');
  if (createWorkspaceBtn) {
    createWorkspaceBtn.addEventListener('click', createWorkspace);
  }
  if (newWorkspaceName) {
    newWorkspaceName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') createWorkspace();
    });
  }

  // Delete workspace
  const deleteWorkspaceBtn = document.getElementById('delete-workspace-btn');
  if (deleteWorkspaceBtn) {
    deleteWorkspaceBtn.addEventListener('click', deleteWorkspace);
  }
}

// ====== PROVIDER CHANGE ======
async function handleProviderChange(providerId) {
  const requiresEndpoint = ['custom', 'openai', 'anthropic'].includes(providerId);
  const requiresApiKey   = ['openai', 'anthropic', 'openrouter'].includes(providerId);
  const isCodex          = providerId === 'codex';
  const isCohiraLocal      = providerId === 'cohira-local';

  const endpointSection = document.getElementById('provider-endpoint-section');
  const apiKeySection   = document.getElementById('api-key-section');
  const codexBanner     = document.getElementById('codex-banner');
  const codexSandboxSection = document.getElementById('codex-sandbox-section');
  const localInferenceSection = document.getElementById('local-inference-section');

  if (endpointSection) endpointSection.style.display = requiresEndpoint ? 'block' : 'none';
  if (apiKeySection)   apiKeySection.style.display   = requiresApiKey   ? 'block' : 'none';
  if (codexBanner)     codexBanner.style.display     = isCodex        ? 'block' : 'none';
  if (codexSandboxSection) codexSandboxSection.style.display = isCodex ? 'block' : 'none';
  if (localInferenceSection) localInferenceSection.style.display = isCohiraLocal ? 'block' : 'none';

  if (isCohiraLocal) {
    const backendSelect = document.getElementById('local-inference-backend');
    applyLocalBackendDefaults(backendSelect ? backendSelect.value : '', true);
    syncCohiraLocalModelOption();
  }

  await loadModelsForProvider(providerId);
  if (isCohiraLocal) {
    await refreshLocalRuntimeStatus();
  }
}

function defaultLocalBackend() {
  const platform = navigator.platform || '';
  const ua = navigator.userAgent || '';
  return /Mac/i.test(platform) && /arm64|Apple/i.test(ua) ? 'mlx' : 'vllm';
}

function applyLocalBackendDefaults(backend, onlyIfEmpty = true) {
  const normalized = backend || defaultLocalBackend();
  const backendSelect = document.getElementById('local-inference-backend');
  const commandInput = document.getElementById('local-inference-command');
  const portInput = document.getElementById('local-inference-port');

  if (backendSelect && !backendSelect.value) backendSelect.value = normalized;

  const defaults = {
    mlx: { command: 'mlx_lm.server', port: 8080 },
    vllm: { command: 'vllm', port: 8000 },
    llama: { command: 'llama-server', port: 8091 }
  };
  const selected = defaults[backendSelect ? backendSelect.value : normalized] || defaults.vllm;

  if (commandInput && (!onlyIfEmpty || !commandInput.value.trim())) {
    commandInput.value = selected.command;
  }
  if (portInput && (!onlyIfEmpty || !portInput.value)) {
    portInput.value = selected.port;
  }
}

function localModelLabel(value) {
  if (!value) return '';
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

function selectedModelValue() {
  const providerSelect = document.getElementById('provider-select');
  if (providerSelect && providerSelect.value === 'cohira-local') {
    return document.getElementById('local-inference-model')?.value.trim() || '';
  }
  return document.getElementById('model-select')?.value || '';
}

function selectedModelMeta(modelValue) {
  if (!modelValue) return 'Click Add Model to choose one';
  const providerId = document.getElementById('provider-select')?.value || '';
  if (providerId === 'cohira-local') {
    const entry = cohiraLocalModelCatalog.find(model => model.path === modelValue || model.id === modelValue);
    if (entry) return `${entry.backend}/${entry.format}`;
    return 'Cohira Local';
  }
  return providerId ? `Provider: ${providerId}` : 'Selected model';
}

function setModelPickerVisible(visible) {
  modelPickerOpen = !!visible;
  const panel = document.getElementById('model-picker-panel');
  if (panel) panel.classList.toggle('open', modelPickerOpen);
  renderModelCards();
}

function setModelPickerError(message) {
  const errorEl = document.getElementById('model-picker-error');
  if (!errorEl) return;
  if (message) {
    errorEl.textContent = message;
    errorEl.classList.add('visible');
  } else {
    errorEl.textContent = '';
    errorEl.classList.remove('visible');
  }
}

function renderModelCards(modelValue = selectedModelValue()) {
  const currentCard = document.getElementById('current-model-card');
  const addCard = document.getElementById('add-model-card-btn');
  if (!currentCard || !addCard) return;

  const titleEl = currentCard.querySelector('.model-card-title');
  const metaEl = currentCard.querySelector('.model-card-meta');
  const hasModel = !!modelValue;

  currentCard.classList.toggle('selected', hasModel);
  currentCard.classList.toggle('empty', !hasModel);
  addCard.classList.toggle('selected', modelPickerOpen && !hasModel);

  if (titleEl) titleEl.textContent = hasModel ? localModelLabel(modelValue) : 'No model selected';
  if (metaEl) metaEl.textContent = selectedModelMeta(modelValue);
}

function backendDefaultPort(backend) {
  if (backend === 'mlx') return 8080;
  if (backend === 'llama') return 8091;
  return 8000;
}

function configuredLocalModelRoots() {
  const rootInput = document.getElementById('local-model-discovery-root');
  const root = rootInput ? rootInput.value.trim() : '';
  return root ? [root] : undefined;
}

function collectCohiraLocalWorkspaceConfig() {
  const localModelInput = document.getElementById('local-inference-model');
  const localModelValue = localModelInput ? localModelInput.value.trim() : '';
  const backendSelect = document.getElementById('local-inference-backend');
  const commandInput = document.getElementById('local-inference-command');
  const portInput = document.getElementById('local-inference-port');

  return {
    id: currentWorkspaceId || 'model-config-preview',
    provider: 'cohira-local',
    model: localModelValue,
    localInferenceBackend: backendSelect ? backendSelect.value : 'vllm',
    localModelDiscoveryRoot: document.getElementById('local-model-discovery-root')?.value.trim() || null,
    localInferenceModel: localModelValue,
    localInferenceCommand: commandInput ? commandInput.value.trim() : '',
    localInferencePort: portInput ? parseInt(portInput.value, 10) || null : null,
    localInferenceGpuMemoryUtilization: document.getElementById('local-inference-gpu-memory')?.value.trim() || '',
    localInferenceDtype: document.getElementById('local-inference-dtype')?.value.trim() || '',
    localInferenceTensorParallelSize: document.getElementById('local-inference-tensor-parallel')?.value.trim() || '',
    localInferenceChatTemplateArgs: document.getElementById('local-inference-template-args')?.value.trim() || '',
    localInferenceGpuLayers: document.getElementById('local-inference-gpu-layers')?.value.trim() || '',
    localInferenceThreads: document.getElementById('local-inference-threads')?.value.trim() || '',
    maxTokens: parseInt(document.getElementById('max-tokens')?.value || '4096', 10) || 4096,
    numCtx: parseInt(document.getElementById('num-ctx')?.value || '4096', 10) || 4096,
    temperature: parseFloat(document.getElementById('temperature-slider')?.value || '0'),
    workingDir: document.getElementById('working-dir')?.value || ''
  };
}

function setLocalRuntimeButtons(disabled) {
  ['local-runtime-start-btn', 'local-runtime-test-btn', 'local-runtime-stop-btn'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = !!disabled;
  });
}

function renderLocalRuntimeStatus(status = {}, requirements = null, test = null) {
  const statusEl = document.getElementById('local-runtime-status');
  const detailsEl = document.getElementById('local-runtime-details');
  const reqEl = document.getElementById('local-runtime-requirements');
  if (!statusEl) return;

  const state = status.status || 'stopped';
  const healthyText = status.healthy ? ' healthy' : '';
  const strong = statusEl.querySelector('strong');
  if (strong) {
    const next = strong.nextSibling;
    if (next && next.nodeType === Node.TEXT_NODE) {
      next.textContent = ` ${state}${healthyText}`;
    } else {
      strong.insertAdjacentText('afterend', ` ${state}${healthyText}`);
    }
  }

  if (detailsEl) {
    const details = [
      status.backend ? `backend: ${status.backend}` : '',
      status.endpoint ? `endpoint: ${status.endpoint}` : '',
      status.model ? `model: ${localModelLabel(status.model)}` : '',
      status.lastError ? `last error: ${status.lastError}` : '',
      test && test.content ? `test: ${test.content}` : ''
    ].filter(Boolean);
    detailsEl.textContent = details.join(' | ');
  }

  if (reqEl) {
    if (!requirements) {
      reqEl.textContent = '';
    } else if (requirements.ok) {
      reqEl.textContent = requirements.commandPath
        ? `runtime command found: ${requirements.commandPath}`
        : 'runtime requirements look valid';
    } else {
      reqEl.textContent = (requirements.errors || []).join(' ');
    }
  }
}

async function refreshLocalRuntimeStatus() {
  const providerSelect = document.getElementById('provider-select');
  if (providerSelect && providerSelect.value !== 'cohira-local') return;

  try {
    const config = collectCohiraLocalWorkspaceConfig();
    const [statusResult, requirementsResult] = await Promise.all([
      window.songApi.getLocalInferenceStatus(),
      window.songApi.checkLocalInferenceRequirements(config)
    ]);
    renderLocalRuntimeStatus(
      statusResult?.status || { status: 'unknown' },
      requirementsResult?.requirements || null
    );
  } catch (err) {
    renderLocalRuntimeStatus({ status: 'error', lastError: err.message });
  }
}

async function startLocalRuntime() {
  setLocalRuntimeButtons(true);
  renderLocalRuntimeStatus({ status: 'starting' }, null);
  try {
    const result = await window.songApi.startLocalInference(collectCohiraLocalWorkspaceConfig());
    if (!result.success) {
      showStatus(`✗ Local runtime failed: ${result.error?.message || 'Unknown error'}`, 'error');
      renderLocalRuntimeStatus(result.status || { status: 'error', lastError: result.error?.message });
      return;
    }
    renderLocalRuntimeStatus(result.status || { status: 'running' });
    showStatus('✓ Local runtime started', 'success');
  } catch (err) {
    showStatus(`✗ Local runtime failed: ${err.message}`, 'error');
    renderLocalRuntimeStatus({ status: 'error', lastError: err.message });
  } finally {
    setLocalRuntimeButtons(false);
    await refreshLocalRuntimeStatus();
  }
}

async function stopLocalRuntime() {
  setLocalRuntimeButtons(true);
  try {
    const result = await window.songApi.stopLocalInference();
    renderLocalRuntimeStatus(result.status || { status: 'stopped' });
    showStatus(result.success ? '✓ Local runtime stopped' : `✗ Stop failed: ${result.error?.message || 'Unknown error'}`, result.success ? 'success' : 'error');
  } catch (err) {
    showStatus(`✗ Stop failed: ${err.message}`, 'error');
  } finally {
    setLocalRuntimeButtons(false);
    await refreshLocalRuntimeStatus();
  }
}

async function testLocalRuntime() {
  setLocalRuntimeButtons(true);
  renderLocalRuntimeStatus({ status: 'testing' }, null);
  try {
    const result = await window.songApi.testLocalInference(collectCohiraLocalWorkspaceConfig());
    if (!result.success) {
      showStatus(`✗ Local test failed: ${result.error?.message || 'Unknown error'}`, 'error');
      renderLocalRuntimeStatus(result.status || { status: 'error', lastError: result.error?.message });
      return;
    }
    renderLocalRuntimeStatus(result.status || { status: 'running' }, null, result.test);
    showStatus(result.test?.rawOk ? '✓ Local test succeeded' : '✓ Local runtime responded', 'success');
  } catch (err) {
    showStatus(`✗ Local test failed: ${err.message}`, 'error');
    renderLocalRuntimeStatus({ status: 'error', lastError: err.message });
  } finally {
    setLocalRuntimeButtons(false);
  }
}

function applyCohiraLocalCatalogSelection(modelPath) {
  if (!modelPath) {
    renderModelCards('');
    return;
  }

  const entry = cohiraLocalModelCatalog.find(model => model.path === modelPath || model.id === modelPath);
  const modelInput = document.getElementById('local-inference-model');
  if (modelInput) modelInput.value = modelPath;

  if (!entry) {
    syncCohiraLocalModelOption({ preserveCatalog: true });
    return;
  }

  const backendSelect = document.getElementById('local-inference-backend');
  if (backendSelect) backendSelect.value = entry.backend || backendSelect.value || defaultLocalBackend();
  applyLocalBackendDefaults(entry.backend, false);

  const portInput = document.getElementById('local-inference-port');
  if (portInput && !portInput.value) portInput.value = backendDefaultPort(entry.backend);

  const templateArgsInput = document.getElementById('local-inference-template-args');
  if (templateArgsInput) templateArgsInput.value = entry.templateArgs || '';
  setModelPickerError('');
  renderModelCards(modelPath);
}

function syncCohiraLocalModelOption(options = {}) {
  const providerSelect = document.getElementById('provider-select');
  if (!providerSelect || providerSelect.value !== 'cohira-local') return;

  const modelInput = document.getElementById('local-inference-model');
  const modelSelect = document.getElementById('model-select');
  if (!modelInput || !modelSelect) return;

  const modelValue = modelInput.value.trim();
  if (options.preserveCatalog && cohiraLocalModelCatalog.length > 0) {
    const exists = Array.from(modelSelect.options).some(opt => opt.value === modelValue);
    if (!exists && modelValue) {
      const option = document.createElement('option');
      option.value = modelValue;
      option.textContent = localModelLabel(modelValue);
      modelSelect.appendChild(option);
    }
    if (modelValue) modelSelect.value = modelValue;
    renderModelCards(modelValue);
    return;
  }

  if (!modelValue) {
    modelSelect.innerHTML = '<option value="">Enter a model path or repo below</option>';
    renderModelCards('');
    return;
  }

  modelSelect.innerHTML = `<option value="${escapeHtml(modelValue)}">${escapeHtml(localModelLabel(modelValue))}</option>`;
  modelSelect.value = modelValue;
  renderModelCards(modelValue);
}

// ====== LOAD PROVIDERS ======
async function loadProviders() {
  try {
    const providers = await window.songApi.listProviders();
    console.log('[ModelConfig] Loaded ' + providers.length + ' providers');
  } catch (err) {
    console.error('[ModelConfig] Failed to load providers:', err);
  }
}

// ====== CREATE WORKSPACE ======
async function createWorkspace() {
  const nameInput = document.getElementById('new-workspace-name');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name) {
    showStatus('Enter a name for the new workspace', 'error');
    nameInput && nameInput.focus();
    return;
  }

  try {
    const id = await window.songApi.createWorkspace(name, {});
    if (nameInput) nameInput.value = '';
    showStatus(`✓ Workspace "${name}" created`, 'success');
    await loadWorkspaces(id); // reload and select the new one
  } catch (err) {
    console.error('[ModelConfig] Failed to create workspace:', err);
    showStatus(`✗ Failed to create: ${err.message}`, 'error');
  }
}

// ====== DELETE WORKSPACE ======
async function deleteWorkspace() {
  if (!currentWorkspaceId) return;

  const selector = document.getElementById('workspace-selector');
  const name = selector
    ? (selector.options[selector.selectedIndex] || {}).text || currentWorkspaceId
    : currentWorkspaceId;

  if (!confirm(`Delete workspace "${name}"?\nThis cannot be undone.`)) return;

  try {
    await window.songApi.deleteWorkspace(currentWorkspaceId);
    currentWorkspaceId = null;
    const deleteBtn = document.getElementById('delete-workspace-btn');
    if (deleteBtn) deleteBtn.disabled = true;
    showStatus(`✓ Workspace "${name}" deleted`, 'success');
    await loadWorkspaces();
  } catch (err) {
    console.error('[ModelConfig] Failed to delete workspace:', err);
    showStatus(`✗ Failed to delete: ${err.message}`, 'error');
  }
}

// ====== LOAD MODELS ======
async function loadModelsForProvider(providerId, forceRefresh = false) {
  const select = document.getElementById('model-select');
  if (!select) return;
  const token = ++modelPickerLoadToken;
  const loadingWorkspaceId = currentWorkspaceId;
  const isCurrent = () => token === modelPickerLoadToken && currentWorkspaceId === loadingWorkspaceId && document.getElementById('provider-select')?.value === providerId;

  if (providerId === 'cohira-local') {
    select.innerHTML = '<option value="">Scanning local models...</option>';
    try {
      const result = await window.songApi.listLocalModels({ roots: configuredLocalModelRoots() });
      if (!isCurrent()) return;
      if (result && result.success === false) {
        const errorMsg = result.error?.message || 'Failed to scan local models';
        select.innerHTML = '<option value="">No models loaded</option>';
        setModelPickerError(errorMsg);
        return;
      }

      cohiraLocalModelCatalog = result.models || [];
      const currentModel = document.getElementById('local-inference-model')?.value.trim() || '';
      setModelPickerError('');

      if (cohiraLocalModelCatalog.length > 0) {
        select.innerHTML = '<option value="">Select a local model...</option>';
        cohiraLocalModelCatalog.forEach(model => {
          const option = document.createElement('option');
          option.value = model.path;
          const sizeGb = model.sizeBytes ? ` ${(model.sizeBytes / 1024 / 1024 / 1024).toFixed(1)} GB` : '';
          option.textContent = `${model.name} [${model.backend}/${model.format}]${sizeGb}`;
          select.appendChild(option);
        });

        if (currentModel) {
          syncCohiraLocalModelOption({ preserveCatalog: true });
        } else {
          renderModelCards('');
        }
      } else {
        setModelPickerError('No local models found in the configured discovery directory.');
        syncCohiraLocalModelOption();
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('[ModelConfig] Failed to scan local models:', err);
      select.innerHTML = '<option value="">No models loaded</option>';
      setModelPickerError(err.message || 'Failed to scan local models');
    }
    return;
  }

  // Save the currently selected model before refreshing
  const previousSelection = select.value;
  const preserveSelection = () => {
    if (!previousSelection) return;
    const option = document.createElement('option');
    option.value = previousSelection; option.textContent = previousSelection;
    select.appendChild(option); select.value = previousSelection;
  };

  select.innerHTML = '<option value="">Loading...</option>';

  try {
    const result = await window.songApi.listModels(providerId);
    if (!isCurrent()) return;
    
    // Check if the result indicates an error
    if (result && result.success === false) {
      const errorMsg = result.error?.message || 'Unknown error';
      console.error('[ModelConfig] Failed to load models:', errorMsg);
      select.innerHTML = '<option value="">No models loaded</option>';
      setModelPickerError(`Could not load models from ${providerId}: ${errorMsg}`);
      preserveSelection();
      renderModelCards(previousSelection);
      return;
    }
    
    // Extract models from successful response
    const models = result.models || [];
    if (models && models.length > 0) {
      select.innerHTML = '<option value="">Select a model</option>';
      models.forEach(model => {
        const option = document.createElement('option');
        option.value = typeof model === 'string' ? model : model.id || model.name;
        option.textContent = typeof model === 'string' ? model : model.name || model.id;
        select.appendChild(option);
      });
      setModelPickerError('');
      // Restore the previous selection if it still exists in the new list
      if (previousSelection && models.some(model => (typeof model === 'string' ? model : model.id || model.name) === previousSelection)) {
        select.value = previousSelection;
      }
      renderModelCards(select.value);
    } else {
      select.innerHTML = '<option value="">No models available</option>';
      setModelPickerError('No models were returned by this provider.');
      renderModelCards('');
    }
  } catch (err) {
    if (!isCurrent()) return;
    console.error('[ModelConfig] Failed to load models:', err);
    select.innerHTML = '<option value="">No models loaded</option>';
    setModelPickerError(`Could not load models from ${providerId}: ${err.message || 'Failed to load models'}`);
    preserveSelection();
    renderModelCards(previousSelection);
  }
}

// ====== TEST CONNECTION ======
async function testProviderConnection() {
  const providerId = document.getElementById('provider-select').value;
  const endpointInput = document.getElementById('provider-endpoint');
  const modelSelect = document.getElementById('model-select');

  if (providerId === 'cohira-local') {
    await testLocalRuntime();
    return;
  }

  // Save the current model selection before the test results overwrite the list
  const previousSelection = modelSelect ? modelSelect.value : '';

  showStatus('Testing connection…', '');

  try {
    const result = await window.songApi.testProvider(providerId);
    if (result.success) {
      const modelList = result.models && result.models.length > 0
        ? ` — ${result.models.length} model(s) available`
        : '';
      showStatus(`✓ Connection successful${modelList}`, 'success');

      // Populate model list from test result if we got models back
      if (result.models && result.models.length > 0 && modelSelect) {
        modelSelect.innerHTML = result.models.map(m => `<option value="${m}">${m}</option>`).join('');
        // Restore the previously selected model if it still exists in the new list
        if (previousSelection && result.models.includes(previousSelection)) {
          modelSelect.value = previousSelection;
        }
      }
    } else {
      showStatus(`✗ Connection failed: ${result.error || 'Unknown error'}`, 'error');
    }
  } catch (err) {
    showStatus(`✗ Connection error: ${err.message}`, 'error');
  }
}

// ====== SAVE CONFIGURATION ======
async function saveWorkspaceConfiguration() {
   if (!currentWorkspaceId) {
     showStatus('Please select a workspace first', 'error');
     return;
   }

   const providerSelect = document.getElementById('provider-select');
   const providerId = providerSelect ? providerSelect.value : 'ollama';
   const apiKeyInput = document.getElementById('api-key');
   const apiKey = apiKeyInput ? apiKeyInput.value.trim() : '';
   const localModelInput = document.getElementById('local-inference-model');
   const localModelValue = localModelInput ? localModelInput.value.trim() : '';

   // Save API key to provider configuration (persists per-provider, not per-workspace)
   if (['openai', 'anthropic', 'openrouter'].includes(providerId) && apiKey) {
     try {
       await window.songApi.updateProvider(providerId, { apiKey });
     } catch (err) {
       console.error('[ModelConfig] Failed to save provider API key:', err);
       showStatus(`Failed to save provider API key: ${err.message}`, 'error');
       return;
     }
   }

 const config = {
       provider:     providerId,
       model:        providerId === 'cohira-local' ? localModelValue : document.getElementById('model-select').value,
       chatMode:     document.getElementById('chat-mode-select').value,
       temperature:  parseFloat(document.getElementById('temperature-slider').value),
       maxTokens:    parseInt(document.getElementById('max-tokens').value, 10),
       numCtx:       parseInt(document.getElementById('num-ctx').value, 10) || 4096,
       topP:         parseFloat(document.getElementById('top-p-slider').value),
       topK:         parseInt(document.getElementById('top-k').value, 10) || null,
       frequencyPenalty: parseFloat(document.getElementById('freq-penalty-slider').value),
       presencePenalty:  parseFloat(document.getElementById('pres-penalty-slider').value),
        systemPrompt: document.getElementById('system-prompt').value || '',
        systemPromptOverride: !!(document.getElementById('system-prompt').value || '').trim(),
       workingDir:   document.getElementById('working-dir').value || '',
       debug:        document.getElementById('debug-logging')?.checked || false,
       showReasoning: document.getElementById('show-reasoning')?.checked || false,
       streamEnabled: document.getElementById('stream-enabled')?.checked ?? true,
       contextDisplay: document.getElementById('context-display')?.checked ?? false
     };

   if (providerId === 'cohira-local') {
     const backendSelect = document.getElementById('local-inference-backend');
     const commandInput = document.getElementById('local-inference-command');
     const portInput = document.getElementById('local-inference-port');
     config.localInferenceBackend = backendSelect ? backendSelect.value : 'vllm';
     config.localModelDiscoveryRoot = document.getElementById('local-model-discovery-root')?.value.trim() || null;
     config.localInferenceModel = localModelValue;
     config.localInferenceCommand = commandInput ? commandInput.value.trim() : '';
     config.localInferencePort = portInput ? parseInt(portInput.value, 10) || null : null;
     config.localInferenceGpuMemoryUtilization = document.getElementById('local-inference-gpu-memory')?.value.trim() || '';
     config.localInferenceDtype = document.getElementById('local-inference-dtype')?.value.trim() || '';
     config.localInferenceTensorParallelSize = document.getElementById('local-inference-tensor-parallel')?.value.trim() || '';
     config.localInferenceChatTemplateArgs = document.getElementById('local-inference-template-args')?.value.trim() || '';
     config.localInferenceGpuLayers = document.getElementById('local-inference-gpu-layers')?.value.trim() || '';
     config.localInferenceThreads = document.getElementById('local-inference-threads')?.value.trim() || '';
   }

   // Codex SDK: disable Cohira shell tools and save sandbox setting.
   if (providerId === 'codex') {
     config.enableTools = false;
     const codexSandboxSelect = document.getElementById('codex-sandbox-select');
     if (codexSandboxSelect) {
       config.codexSandbox = codexSandboxSelect.value;
     }
     showStatus('✓ Codex SDK selected — Cohira shell tools disabled', 'success');
   } else {
     // Restore tools for non-Codex providers (default enabled)
     config.enableTools = true;
   }

   // Persist custom provider endpoint if applicable
   const providerEndpoint = document.getElementById('provider-endpoint');
   if (config.provider === 'custom' && providerEndpoint && providerEndpoint.value) {
     try {
       await window.songApi.updateProvider('custom', {
         endpoint: providerEndpoint.value,
         name: 'Custom Provider'
       });
     } catch (err) {
       console.error('[ModelConfig] Failed to update custom provider:', err);
     }
   }

   try {
     await window.songApi.updateWorkspace(currentWorkspaceId, config);
     showStatus('✓ Configuration saved', 'success');
   } catch (err) {
     console.error('[ModelConfig] Failed to save config:', err);
     showStatus(`✗ Failed to save: ${err.message}`, 'error');
   }
}

// ====== LOAD CURRENT CONFIG FOR WORKSPACE ======
async function loadCurrentConfig() {
  if (!currentWorkspaceId) return;

  try {
    const workspace = await window.songApi.getWorkspace(currentWorkspaceId);
    if (!workspace) return;

    const providerSelect    = document.getElementById('provider-select');
    const modelSelect       = document.getElementById('model-select');
    const chatModeSelect    = document.getElementById('chat-mode-select');
    const temperatureSlider = document.getElementById('temperature-slider');
    const temperatureValue  = document.getElementById('temperature-value');
    const maxTokens         = document.getElementById('max-tokens');
    const numCtx            = document.getElementById('num-ctx');
    const systemPrompt      = document.getElementById('system-prompt');
    const apiKeyInput       = document.getElementById('api-key');

    if (providerSelect)    providerSelect.value    = workspace.provider    || 'ollama';
    if (chatModeSelect)    chatModeSelect.value    = workspace.chatMode    || 'chat';
    if (temperatureSlider) temperatureSlider.value = workspace.temperature || 0.7;
    if (temperatureValue)  temperatureValue.textContent = workspace.temperature || 0.7;
    if (maxTokens)         maxTokens.value         = workspace.maxTokens  || 2048;
    if (numCtx)            numCtx.value            = workspace.numCtx     || 4096;

    // Load new sampling parameters
    const topPSlider = document.getElementById('top-p-slider');
    const topPValue  = document.getElementById('top-p-value');
    if (topPSlider) topPSlider.value = workspace.topP ?? 0.9;
    if (topPValue)  topPValue.textContent = workspace.topP ?? 0.9;

    const topKInput = document.getElementById('top-k');
    if (topKInput) topKInput.value = workspace.topK ?? 40;

    const freqPenaltySlider = document.getElementById('freq-penalty-slider');
    const freqPenaltyValue  = document.getElementById('freq-penalty-value');
    if (freqPenaltySlider) freqPenaltySlider.value = workspace.frequencyPenalty ?? 0;
    if (freqPenaltyValue)  freqPenaltyValue.textContent = workspace.frequencyPenalty ?? 0;

    const presPenaltySlider = document.getElementById('pres-penalty-slider');
    const presPenaltyValue  = document.getElementById('pres-penalty-value');
    if (presPenaltySlider) presPenaltySlider.value = workspace.presencePenalty ?? 0;
    if (presPenaltyValue)  presPenaltyValue.textContent = workspace.presencePenalty ?? 0;

    if (systemPrompt)      systemPrompt.value      = workspace.systemPrompt || '';

    // Load API key from provider configuration (per-provider persistence)
    if (apiKeyInput) {
      const provider = await window.songApi.getProvider(workspace.provider || 'ollama');
      if (provider && provider.apiKey) {
        apiKeyInput.value = provider.apiKey;
      } else {
        apiKeyInput.value = '';
      }
    }

    const debugLogging = document.getElementById('debug-logging');
    if (debugLogging) debugLogging.checked = !!workspace.debug;

    const showReasoning = document.getElementById('show-reasoning');
    if (showReasoning) showReasoning.checked = !!workspace.showReasoning;

    const streamEnabled = document.getElementById('stream-enabled');
    if (streamEnabled) streamEnabled.checked = workspace.streamEnabled !== false;

    const contextDisplay = document.getElementById('context-display');
    if (contextDisplay) contextDisplay.checked = !!workspace.contextDisplay;

    const workingDirInput = document.getElementById('working-dir');
    if (workingDirInput) {
      workingDirInput.value = workspace.workingDir || '';
      updateWorkingDirWarning();
    }

    // Restore Codex sandbox setting
    const codexSandboxSelect = document.getElementById('codex-sandbox-select');
    if (codexSandboxSelect) {
      codexSandboxSelect.value = workspace.codexSandbox || 'workspace_write';
    }

    const localBackendSelect = document.getElementById('local-inference-backend');
    if (localBackendSelect) localBackendSelect.value = workspace.localInferenceBackend || defaultLocalBackend();
    applyLocalBackendDefaults(localBackendSelect ? localBackendSelect.value : '', true);

    const localModelRootInput = document.getElementById('local-model-discovery-root');
    if (localModelRootInput) localModelRootInput.value = workspace.localModelDiscoveryRoot || '';

    const localModelInput = document.getElementById('local-inference-model');
    if (localModelInput) localModelInput.value = workspace.localInferenceModel || (workspace.provider === 'cohira-local' ? workspace.model || '' : '');

    const localCommandInput = document.getElementById('local-inference-command');
    if (localCommandInput && workspace.localInferenceCommand) localCommandInput.value = workspace.localInferenceCommand;

    const localPortInput = document.getElementById('local-inference-port');
    if (localPortInput && workspace.localInferencePort) localPortInput.value = workspace.localInferencePort;

    const gpuMemoryInput = document.getElementById('local-inference-gpu-memory');
    if (gpuMemoryInput) gpuMemoryInput.value = workspace.localInferenceGpuMemoryUtilization || '';

    const dtypeInput = document.getElementById('local-inference-dtype');
    if (dtypeInput) dtypeInput.value = workspace.localInferenceDtype || '';

    const tensorParallelInput = document.getElementById('local-inference-tensor-parallel');
    if (tensorParallelInput) tensorParallelInput.value = workspace.localInferenceTensorParallelSize || '';

    const templateArgsInput = document.getElementById('local-inference-template-args');
    if (templateArgsInput) templateArgsInput.value = workspace.localInferenceChatTemplateArgs || '';

    const gpuLayersInput = document.getElementById('local-inference-gpu-layers');
    if (gpuLayersInput) gpuLayersInput.value = workspace.localInferenceGpuLayers || '';

    const threadsInput = document.getElementById('local-inference-threads');
    if (threadsInput) threadsInput.value = workspace.localInferenceThreads || '';

    // Show/hide conditional sections based on provider
    if (providerSelect) await handleProviderChange(providerSelect.value);

    // Load models for the selected provider, then restore selected model
    await loadModelsForProvider(providerSelect ? providerSelect.value : 'ollama');
    
    // Restore the selected model after models are loaded
    // Need to wait a tick for the DOM to update
    if (modelSelect && workspace.model) {
      // Check if the model exists in the loaded options
      const modelExists = Array.from(modelSelect.options).some(opt => opt.value === workspace.model);
      if (modelExists) {
        modelSelect.value = workspace.model;
        renderModelCards(workspace.model);
      } else {
        console.warn(`[ModelConfig] Model "${workspace.model}" not found in available models for provider "${workspace.provider}"`);
        renderModelCards(workspace.provider === 'cohira-local' ? (workspace.localInferenceModel || workspace.model) : '');
      }
    } else {
      renderModelCards();
    }

    showStatus('', '');
  } catch (err) {
    console.error('[ModelConfig] Failed to load current config:', err);
    showStatus('Failed to load workspace configuration', 'error');
  }
}

// ====== TRY TO SELECT WORKSPACE ======
async function tryToSelectWorkspace(workspaceId) {
  console.log(`[ModelConfig] tryToSelectWorkspace called: ${workspaceId}`);
  const selector = document.getElementById('workspace-selector');
  if (!selector) {
    console.log('[ModelConfig] tryToSelectWorkspace: no selector element found');
    return false;
  }

  console.log(`[ModelConfig] Looking for option value="${workspaceId}"`);
  // Check if the workspace exists in the dropdown
  const option = selector.querySelector(`option[value="${workspaceId}"]`);
  if (option) {
    selector.value = workspaceId;
    const deleteBtn = document.getElementById('delete-workspace-btn');
    if (deleteBtn) deleteBtn.disabled = false;
    switchWorkspace(workspaceId);
    console.log(`[ModelConfig] Successfully selected workspace: ${workspaceId}`);
    return true;
  }
  
  // Workspace not found - maybe workspaces aren't loaded yet
  // Only load if we have more than the default placeholder option
  if (selector.options.length <= 1) {
    console.log(`[ModelConfig] tryToSelectWorkspace: Workspaces not loaded yet, trying loadWorkspaces with selectId`);
    await loadWorkspaces(workspaceId);
    // After loadWorkspaces completes, it will call switchWorkspace if the ID is valid
    return currentWorkspaceId === workspaceId;
  }
  
  console.log(`[ModelConfig] tryToSelectWorkspace: Workspace not found in options`);
  return false;
}

// ====== LOAD WORKSPACES ======
async function loadWorkspaces(selectId = null) {
  try {
    console.log('[ModelConfig] loadWorkspaces called with selectId:', selectId);
    const workspaces = await window.songApi.getWorkspaces();
    console.log('[ModelConfig] Got workspaces:', workspaces.length, Array.isArray(workspaces) ? 'array' : typeof workspaces);
    
    const selector = document.getElementById('workspace-selector');
    const deleteBtn = document.getElementById('delete-workspace-btn');
    
    if (!selector) {
      console.error('[ModelConfig] No workspace-selector element found!');
      return;
    }
    
    // Populate the dropdown
    const optionsHtml = '<option value="">Select Workspace</option>' +
      workspaces.map(w => `<option value="${w.id}">${w.name}</option>`).join('');
    selector.innerHTML = optionsHtml;
    
    console.log('[ModelConfig] Dropdown populated with', selector.options.length, 'options');

    // Determine which workspace to select
    // Priority: 1) explicitly passed selectId, 2) initialWorkspaceId, 3) pendingWorkspaceId, 4) currentWorkspaceId, 5) default
    let targetId = selectId;
    
    // Check for initial workspace from main window (first load)
    if (!targetId && initialWorkspaceId) {
      const ws = workspaces.find(w => w.id === initialWorkspaceId);
      if (ws) {
        console.log(`[ModelConfig] Auto-selecting initial workspace: ${ws.name}`);
        targetId = initialWorkspaceId;
      }
    }
    
    if (!targetId && currentWorkspaceId && workspaces.find(w => w.id === currentWorkspaceId)) {
      targetId = currentWorkspaceId;
    }
    if (!targetId) {
      if (workspaces.length === 1) {
        targetId = workspaces[0].id;
      } else if (workspaces.length > 0) {
        const defaultWs = workspaces.find(w =>
          w.name.toLowerCase().includes('default') ||
          w.name.toLowerCase().includes('main')
        );
        if (defaultWs) targetId = defaultWs.id;
      }
    }

    if (targetId) {
      selector.value = targetId;
      if (deleteBtn) deleteBtn.disabled = false;
      switchWorkspace(targetId);
    } else {
      if (deleteBtn) deleteBtn.disabled = true;
    }
    
    console.log('[ModelConfig] loadWorkspaces complete, targetId:', targetId);
  } catch (err) {
    console.error('[ModelConfig] Failed to load workspaces:', err);
  }
}

// ====== SWITCH WORKSPACE ======
function switchWorkspace(workspaceId) {
  console.log(`[ModelConfig] switchWorkspace called: ${workspaceId}`);
  currentWorkspaceId = workspaceId;
  loadCurrentConfig();
  updateActiveProfileUI();
}

// ====== WORKING DIRECTORY WARNING ======
function updateWorkingDirWarning() {
  const workingDirInput = document.getElementById('working-dir');
  const warningEl = document.getElementById('working-dir-warning');
  if (!workingDirInput || !warningEl) return;

  const isEmpty = !workingDirInput.value.trim();
  warningEl.style.display = isEmpty ? 'block' : 'none';
}

// ====== ACTIVE PROFILE DISPLAY ======
function updateActiveProfileUI() {
  const profileDisplay = document.getElementById('active-profile-name');
  const workspaceSelector = document.getElementById('workspace-selector');
  
  if (profileDisplay && workspaceSelector) {
    const selectedOption = workspaceSelector.options[workspaceSelector.selectedIndex];
    if (selectedOption && selectedOption.value) {
      const workspaceName = selectedOption.text;
      profileDisplay.textContent = workspaceName;
      profileDisplay.title = `Active Profile: ${workspaceName}`;
      profileDisplay.classList.remove('empty');
    } else {
      profileDisplay.textContent = 'No workspace selected';
      profileDisplay.title = 'Select a workspace to see active profile';
      profileDisplay.classList.add('empty');
    }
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

// ====== START ======
document.addEventListener('DOMContentLoaded', init);
