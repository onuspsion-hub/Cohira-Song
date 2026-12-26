/**
 * @file modelSelector.js
 * @description Provider and model selectors in the Universal Shell header.
 */

let shellModelLoadToken = 0;
let shellThinkingLoadToken = 0;
let shellWorkspaceSyncToken = 0;
let shellSelectorSaving = false;
let shellLocalModelCatalog = [];
let shellSelectorWorkspaceId = null;

const SHELL_PROVIDER_NAMES = {
  'ollama': 'Ollama',
  'openai': 'OpenAI',
  'anthropic': 'Anthropic',
  'openrouter': 'OpenRouter',
  'lmstudio': 'LM Studio',
  'localai': 'OpenAI API',
  'vllm': 'vLLM',
  'cohira-local': 'Cohira Local',
  'codex': 'Codex SDK',
  'custom': 'Custom'
};

const SHELL_PROVIDER_ALIASES = {
  'song-local': 'cohira-local',
  'song_local': 'cohira-local',
  'song local': 'cohira-local',
  'lm-studio': 'lmstudio',
  'lm studio': 'lmstudio',
  'local-ai': 'localai',
  'local ai': 'localai',
  'llamacpp': 'llama_cpp',
  'llama.cpp': 'llama_cpp',
  'anthropic-claude': 'anthropic',
  'anthropic claude': 'anthropic',
  'codex-sdk': 'codex',
  'codex sdk': 'codex'
};

const SHELL_BLOCKED_PROVIDER_IDS = new Set(['', 'provider', 'providers', 'cohira-auto', 'select-provider', 'select provider']);

function setupModelSelectors() {
  if (shellProviderSelectorEl) {
    shellProviderSelectorEl.addEventListener('change', handleShellProviderChange);
  }

  if (shellModelSelectorEl) {
    shellModelSelectorEl.addEventListener('change', handleShellModelChange);
  }
  document.getElementById('shell-thinking-selector')?.addEventListener('change', handleShellThinkingChange);
}

async function initializeShellModelSelectors() {
  await loadShellProviders();
}

async function loadShellProviders() {
  if (!shellProviderSelectorEl || !window.songApi?.listProviders) return;

  try {
    shellProviders = normalizeShellProviderList(await window.songApi.listProviders() || []);
    renderShellProviders(shellProviders);
  } catch (err) {
    console.warn('[Renderer] Could not load providers for shell selector:', err);
    shellProviderSelectorEl.innerHTML = '<option value="">Providers unavailable</option>';
  }
}

function renderShellProviders(providers) {
  if (!shellProviderSelectorEl) return;

  shellProviderSelectorEl.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Provider';
  placeholder.disabled = true;
  placeholder.hidden = true;
  shellProviderSelectorEl.appendChild(placeholder);

  providers.forEach(provider => {
    const providerId = normalizeShellProviderId(provider.id);
    if (!providerId) return;

    const option = document.createElement('option');
    option.value = providerId;
    option.textContent = shellProviderLabel(provider, providerId);
    shellProviderSelectorEl.appendChild(option);
  });
}

async function syncShellSelectorsToWorkspace(workspaceId) {
  const syncToken = ++shellWorkspaceSyncToken;
  shellSelectorWorkspaceId = null;
  setShellSelectorDisabled(true);

  if (!workspaceId || !window.songApi?.getWorkspace) {
    shellCurrentWorkspace = null;
    refreshShellThinking(null, '', '');
    return;
  }

  try {
    if (!shellProviders.length) {
      await loadShellProviders();
    }
    if (syncToken !== shellWorkspaceSyncToken || workspaceId !== currentWorkspaceId) return;

    const workspace = await window.songApi.getWorkspace(workspaceId);
    if (syncToken !== shellWorkspaceSyncToken || workspaceId !== currentWorkspaceId) return;
    shellCurrentWorkspace = workspace || null;

    if (!workspace) {
      refreshShellThinking(null, '', '');
      return;
    }

    shellSelectorWorkspaceId = workspaceId;
    normalizeShellModelSlots(workspace);
    const activeSlot = getShellActiveModelSlot(workspace);
    const providerId = normalizeShellProviderId(activeSlot?.provider || workspace.provider || 'ollama') || 'ollama';
    const modelId = activeSlot?.model || workspace.model || shellFallbackModelForProvider(workspace, providerId) || '';

    setShellSelectorDisabled(false);
    if (shellProviderSelectorEl) {
      ensureShellProviderOption(providerId);
      shellProviderSelectorEl.value = providerId;
    }
    await loadShellModels(providerId, modelId, workspace);
  } catch (err) {
    if (syncToken !== shellWorkspaceSyncToken || workspaceId !== currentWorkspaceId) return;
    console.warn('[Renderer] Failed to sync model selectors:', err);
    if (shellModelSelectorEl) {
      shellModelSelectorEl.innerHTML = '<option value="">Models unavailable</option>';
      shellModelSelectorEl.disabled = true;
    }
  }
}

async function handleShellProviderChange() {
  const workspaceId = currentWorkspaceId;
  if (shellSelectorSaving || !workspaceId || shellSelectorWorkspaceId !== workspaceId || !shellProviderSelectorEl) return;

  try {
    const providerId = normalizeShellProviderId(shellProviderSelectorEl.value);
    if (!providerId) return;

    const workspace = await getShellWorkspace(workspaceId);
    if (!workspace) return;

    normalizeShellModelSlots(workspace);

    const currentSlot = getShellActiveModelSlot(workspace);
    let targetSlot = currentSlot?.provider === providerId ? currentSlot
      : workspace.modelSlots.find(slot => slot.provider === providerId && slot.model === (workspace.model || ''));
    if (!targetSlot) {
      targetSlot = createShellModelSlot(providerId, workspace.model || '');
      if (!workspace.modelSlots.some(slot => slot.id === targetSlot.id)) {
        workspace.modelSlots.push(targetSlot);
      }
      targetSlot.provider = providerId;
    }

    workspace.activeModelSlotId = targetSlot.id;
    workspace.provider = providerId;
    workspace.model = targetSlot.model || '';

    await restoreShellGenSettings(workspace, providerId, workspace.model);
    if (providerId === 'codex') appendSystemMessage('Preparing Codex...');
    await saveShellWorkspaceModelSelection(workspace);
    if (workspaceId !== currentWorkspaceId) return;
    await loadShellModels(providerId, workspace.model, workspace);
    appendSystemMessage(`Provider: ${shellProviderSelectorEl.options[shellProviderSelectorEl.selectedIndex].text}`);
  } catch (err) {
    console.warn('[Renderer] Provider selection failed:', err);
    if (workspaceId === currentWorkspaceId) await syncShellSelectorsToWorkspace(workspaceId);
  }
}

async function handleShellModelChange() {
  const workspaceId = currentWorkspaceId;
  if (shellSelectorSaving || !workspaceId || shellSelectorWorkspaceId !== workspaceId || !shellModelSelectorEl || !shellProviderSelectorEl) return;

  try {
    const providerId = normalizeShellProviderId(shellProviderSelectorEl.value);
    const modelId = shellModelSelectorEl.value || '';
    const workspace = await getShellWorkspace(workspaceId);
    if (!workspace) return;

    const selectedProviderId = providerId || normalizeShellProviderId(workspace.provider || 'ollama') || 'ollama';

    normalizeShellModelSlots(workspace);
    const activeSlot = getShellActiveModelSlot(workspace) || createShellModelSlot(selectedProviderId, modelId);
    if (!workspace.modelSlots.some(slot => slot.id === activeSlot.id)) {
      workspace.modelSlots.push(activeSlot);
    }

    activeSlot.provider = selectedProviderId;
    activeSlot.model = modelId;
    workspace.activeModelSlotId = activeSlot.id;
    workspace.provider = selectedProviderId;
    workspace.model = modelId;
    applyShellCohiraLocalModelRuntime(workspace, activeSlot, modelId);

    const seenBefore = !!shellGenSettingsFor(workspace, selectedProviderId, modelId);

    await restoreShellGenSettings(workspace, selectedProviderId, modelId);
    await saveShellWorkspaceModelSelection(workspace);
    if (workspaceId !== currentWorkspaceId) return;
    refreshShellThinking(shellCurrentWorkspace, selectedProviderId, modelId);
    appendSystemMessage(modelId ? `Model: ${shellModelLabel(modelId)}` : 'Model cleared');

    // A model this workspace has never saved settings for is still using
    // guessed defaults. Open Configuration so the user reviews it before
    // using it blind.
    if (modelId && !seenBefore && window.songApi?.openConfigReview) {
      await window.songApi.openConfigReview({ workspaceId, providerId: selectedProviderId, modelId });
    }
  } catch (err) {
    console.warn('[Renderer] Model selection failed:', err);
    if (workspaceId === currentWorkspaceId) await syncShellSelectorsToWorkspace(workspaceId);
  }
}

async function getShellWorkspace(workspaceId = currentWorkspaceId) {
  if (shellCurrentWorkspace?.id === workspaceId) {
    return { ...shellCurrentWorkspace, modelSlots: cloneShellSlots(shellCurrentWorkspace.modelSlots) };
  }

  const workspace = await window.songApi.getWorkspace(workspaceId);
  if (workspaceId === currentWorkspaceId) shellCurrentWorkspace = workspace || null;
  return workspace ? { ...workspace, modelSlots: cloneShellSlots(workspace.modelSlots) } : null;
}

async function loadShellModels(providerId, selectedModel = '', workspace = shellCurrentWorkspace) {
  if (!shellModelSelectorEl) return;
  const token = ++shellModelLoadToken;
  const isCurrent = () => token === shellModelLoadToken && workspace?.id === currentWorkspaceId && normalizeShellProviderId(shellProviderSelectorEl?.value) === providerId;

  shellModelSelectorEl.disabled = true;
  shellModelSelectorEl.innerHTML = '<option value="">Loading models...</option>';

  const modelOptions = new Map();
  let loaded = false;

  try {
    if (providerId === 'cohira-local') {
      const roots = workspace?.localModelDiscoveryRoot ? [workspace.localModelDiscoveryRoot] : undefined;
      const result = await window.songApi.listLocalModels({ roots });
      if (result?.success === false) {
        throw new Error(result.error?.message || 'Failed to scan local models');
      }
      shellLocalModelCatalog = result.models || [];
      shellLocalModelCatalog.forEach(model => {
        const sizeGb = model.sizeBytes ? ` ${(model.sizeBytes / 1024 / 1024 / 1024).toFixed(1)} GB` : '';
        const compatible = Array.isArray(model.supportedBackends) && model.supportedBackends.length > 1
          ? ` supports ${model.supportedBackends.join('/')}`
          : '';
        modelOptions.set(model.path, `${model.name} [${model.backend}/${model.format}]${sizeGb}${compatible}`);
      });
      if (workspace && selectedModel) {
        const activeSlot = getShellActiveModelSlot(workspace);
        if (activeSlot && activeSlot.provider === 'cohira-local') {
          applyShellCohiraLocalModelRuntime(workspace, activeSlot, selectedModel);
        }
      }
    } else {
      shellLocalModelCatalog = [];
      const result = await window.songApi.listModels(providerId);
      if (result?.success === false) {
        throw new Error(result.error?.message || 'Failed to load models');
      }
      (result.models || result || []).forEach(model => {
        const value = typeof model === 'string' ? model : (model.id || model.name || '');
        if (value) {
          modelOptions.set(value, typeof model === 'string' ? model : (model.name || model.id || value));
        }
      });
    }
    loaded = true;
  } catch (err) {
    if (!isCurrent()) return;
    console.warn(`[Renderer] Failed to load models for ${providerId}:`, err);
    appendSystemMessage(`Model list unavailable for ${providerId}: ${formatUserError(err)}`, true);
    configuredShellModelsForProvider(workspace, providerId).forEach(model => modelOptions.set(model, shellModelLabel(model)));
  }

  if (!isCurrent()) return;

  if (loaded && selectedModel && !modelOptions.has(selectedModel)) {
    selectedModel = '';
    const activeSlot = getShellActiveModelSlot(workspace);
    if (activeSlot?.provider === providerId) activeSlot.model = '';
    workspace.model = '';
    await saveShellWorkspaceModelSelection(workspace);
    if (!isCurrent()) return;
  }
  renderShellModels(modelOptions, selectedModel);
  refreshShellThinking(workspace, providerId, selectedModel);
}

async function refreshShellThinking(workspace, providerId, modelId) {
  const token = ++shellThinkingLoadToken;
  const group = document.getElementById('shell-thinking-group');
  const select = document.getElementById('shell-thinking-selector');
  if (!group || !select) return;
  group.hidden = providerId !== 'ollama' && providerId !== 'localai';
  select.disabled = true;
  if (group.hidden || !workspace || !modelId) return;

  let thinking = null;
  if (providerId === 'ollama') {
    select.innerHTML = '<option value="">Loading...</option>';
    try {
      const result = await window.songApi.getOllamaThinking(modelId);
      if (result?.success) thinking = result.thinking;
    } catch (err) {
      console.warn('[Renderer] Could not load Ollama thinking controls:', err);
    }
  }
  if (token !== shellThinkingLoadToken) return;

  select.innerHTML = '';
  const addOption = (value, label) => {
    const option = document.createElement('option');
    option.value = value === null ? '' : JSON.stringify(value);
    option.textContent = label;
    select.appendChild(option);
  };
  addOption(null, 'Default');
  const unsupported = providerId === 'ollama' && thinking?.values?.length === 1 && thinking.values[0] === false;
  if (providerId === 'localai') {
    addOption('template_on', 'On (template)');
    addOption('template_off', 'Off (template)');
    ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].forEach(level => addOption(`effort_${level}`, `Effort: ${level}`));
  } else if (!unsupported) {
    addOption(false, 'Off');
    addOption(true, 'On');
    (thinking?.values || []).filter(value => typeof value === 'string').forEach(value => addOption(value, value));
  }
  const savedSettings = shellGenSettingsFor(workspace, providerId, modelId);
  const saved = providerId === 'ollama' ? savedSettings?.ollamaThink : savedSettings?.openaiApiThinking;
  const savedValue = saved == null ? '' : JSON.stringify(saved);
  if (savedValue && !Array.from(select.options).some(option => option.value === savedValue)) {
    addOption(saved, `${String(saved)} (unavailable)`);
  }
  select.value = savedValue;
  // data-tip (not .title) so Song's own tooltip shows — the native title
  // would appear a second later on top of it.
  select.dataset.tip = providerId === 'localai'
    ? 'Choose a control supported by your server and model; unsupported options may be ignored or rejected'
    : unsupported ? 'This model reports no thinking support' : 'Ollama thinking: off may select the lowest level for models that cannot disable thinking';
  select.setAttribute('aria-label', providerId === 'localai' ? 'OpenAI API thinking' : 'Ollama thinking');
  select.disabled = unsupported && !savedValue;
}

async function handleShellThinkingChange(event) {
  const workspaceId = currentWorkspaceId;
  const modelId = shellModelSelectorEl?.value;
  const providerId = shellProviderSelectorEl?.value;
  if (!workspaceId || !modelId || !['ollama', 'localai'].includes(providerId)) return;
  const value = event.target.value ? JSON.parse(event.target.value) : null;
  try {
    const workspace = await window.songApi.getWorkspace(workspaceId);
    if (!workspace || workspaceId !== currentWorkspaceId || workspace.provider !== providerId || workspace.model !== modelId) return;
    const key = `${providerId}::${modelId}`;
    const field = providerId === 'ollama' ? 'ollamaThink' : 'openaiApiThinking';
    const settings = { ...(workspace.modelGenSettings || {}) };
    settings[key] = {
      temperature: workspace.temperature,
      maxTokens: workspace.maxTokens,
      numCtx: workspace.numCtx,
      topP: workspace.topP,
      topK: workspace.topK,
      frequencyPenalty: workspace.frequencyPenalty,
      presencePenalty: workspace.presencePenalty,
      ...settings[key],
      [field]: value
    };
    const result = await window.songApi.updateWorkspace(workspaceId, { modelGenSettings: settings });
    if (result?.success === false) throw new Error(result.error?.message || result.error || 'Workspace update failed');
    if (workspaceId === currentWorkspaceId) shellCurrentWorkspace = result?.workspace || { ...workspace, modelGenSettings: settings };
  } catch (err) {
    if (workspaceId === currentWorkspaceId) {
      appendSystemMessage(`Could not save thinking setting: ${formatUserError(err)}`, true);
      await syncShellSelectorsToWorkspace(workspaceId);
    }
  }
}

function renderShellModels(modelOptions, selectedModel) {
  if (!shellModelSelectorEl) return;

  shellModelSelectorEl.innerHTML = '<option value="">Select Model</option>';
  if (selectedModel && !modelOptions.has(selectedModel)) {
    modelOptions.set(selectedModel, shellModelLabel(selectedModel));
  }

  Array.from(modelOptions.entries())
    .sort((a, b) => a[1].localeCompare(b[1]))
    .forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      shellModelSelectorEl.appendChild(option);
    });

  shellModelSelectorEl.value = selectedModel || '';
  shellModelSelectorEl.disabled = false;
}

async function saveShellWorkspaceModelSelection(workspace) {
  shellSelectorSaving = true;
  try {
    const activeSlot = getShellActiveModelSlot(workspace);
    const updates = {
      provider: workspace.provider,
      model: workspace.model || '',
      modelSlots: workspace.modelSlots || [],
      activeModelSlotId: workspace.activeModelSlotId || activeSlot?.id || null,
      modelGenSettings: workspace.modelGenSettings || null,
      // Persist restored per-model generation settings so request-time code
      // (which reads these flat fields) uses the chosen model's settings.
      temperature: workspace.temperature,
      maxTokens: workspace.maxTokens,
      numCtx: workspace.numCtx,
      topP: workspace.topP,
      topK: workspace.topK,
      frequencyPenalty: workspace.frequencyPenalty,
      presencePenalty: workspace.presencePenalty
    };

    if (workspace.provider === 'cohira-local') {
      updates.localInferenceModel = workspace.model || '';
      updates.localInferenceBackend = workspace.localInferenceBackend || '';
      updates.localInferenceTokenizer = workspace.localInferenceTokenizer || '';
      updates.localInferenceChatTemplateArgs = workspace.localInferenceChatTemplateArgs || '';
    }

    const result = await window.songApi.updateWorkspace(workspace.id, updates);
    if (result?.success === false) {
      throw new Error(result.error?.message || result.error || 'Workspace update failed');
    }
    if (workspace.id === currentWorkspaceId) {
      shellCurrentWorkspace = result?.workspace || { ...workspace, ...updates };
    }
  } catch (err) {
    if (workspace.id === currentWorkspaceId) {
      appendSystemMessage(`Could not save model selection: ${formatUserError(err)}`, true);
    }
    throw err;
  } finally {
    shellSelectorSaving = false;
  }
}

function normalizeShellModelSlots(workspace) {
  if (!workspace) return [];
  const originalProvider = normalizeShellProviderId(workspace.provider || 'ollama') || 'ollama';
  const originalModel = workspace.model || '';
  if (!Array.isArray(workspace.modelSlots) || workspace.modelSlots.length === 0) {
    workspace.modelSlots = [createShellModelSlot(originalProvider, originalModel || shellFallbackModelForProvider(workspace, originalProvider))];
  }

  workspace.modelSlots = workspace.modelSlots.filter(Boolean).map(slot => ({
    id: slot.id || `model-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    provider: normalizeShellProviderId(slot.provider || originalProvider) || originalProvider,
    model: slot.model || '',
    label: slot.label || '',
    localInferenceBackend: slot.localInferenceBackend || '',
    localInferenceFormat: slot.localInferenceFormat || '',
    localInferenceTokenizer: slot.localInferenceTokenizer || '',
    supportedBackends: Array.isArray(slot.supportedBackends) ? slot.supportedBackends : [],
    localInferenceChatTemplateArgs: slot.localInferenceChatTemplateArgs || ''
  }));

  if (!workspace.modelSlots.some(slot => slot.id === workspace.activeModelSlotId)) {
    workspace.activeModelSlotId = workspace.modelSlots[0]?.id || null;
  }

  const activeSlot = getShellActiveModelSlot(workspace);

  if (activeSlot) {
    workspace.provider = activeSlot.provider || originalProvider;
    workspace.model = activeSlot.model || '';
    applyShellCohiraLocalModelRuntime(workspace, activeSlot, workspace.model);
  }

  return workspace.modelSlots;
}

function createShellModelSlot(provider, model) {
  return {
    id: `model-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    provider: normalizeShellProviderId(provider || 'ollama') || 'ollama',
    model: model || '',
    label: '',
    localInferenceBackend: '',
    localInferenceFormat: '',
    localInferenceTokenizer: '',
    supportedBackends: [],
    localInferenceChatTemplateArgs: ''
  };
}

function getShellActiveModelSlot(workspace) {
  if (!workspace) return null;
  return (workspace.modelSlots || []).find(slot => slot.id === workspace.activeModelSlotId)
    || (workspace.modelSlots || [])[0]
    || null;
}

// ====== PER-MODEL GENERATION SETTINGS ======
const SHELL_GEN_FIELDS = ['temperature', 'maxTokens', 'numCtx', 'topP', 'topK', 'frequencyPenalty', 'presencePenalty'];

function shellModelGenSettings(workspace) {
  return (workspace && typeof workspace.modelGenSettings === 'object' && workspace.modelGenSettings)
    ? workspace.modelGenSettings
    : {};
}

function shellGenSettingsFor(workspace, providerId, model) {
  const store = shellModelGenSettings(workspace);
  return store[`${providerId}::${model || ''}`] || null;
}

/**
 * Restore saved per-model generation settings into the workspace flat fields
 * (which request-time code reads). Falls back to provider defaults when none
 * are saved for this specific model, and no-ops if neither exists.
 */
async function restoreShellGenSettings(workspace, providerId, model) {
  const saved = shellGenSettingsFor(workspace, providerId, model);

  let values = null;
  if (saved) {
    values = saved;
  } else if (window.songApi?.getProviderDefaultSettings) {
    try {
      const defaults = await window.songApi.getProviderDefaultSettings(providerId);
      if (defaults && Object.keys(defaults).length > 0) {
        values = {
          temperature: defaults.temperature,
          maxTokens: defaults.maxTokens,
          numCtx: defaults.numCtx,
          topP: defaults.topP,
          topK: defaults.topK,
          frequencyPenalty: defaults.frequencyPenalty,
          presencePenalty: defaults.presencePenalty
        };
      }
    } catch (err) { /* ignore */ }
  }

  if (!values) return;

  if (values.temperature != null) workspace.temperature = values.temperature;
  if (values.maxTokens != null) workspace.maxTokens = values.maxTokens;
  if (values.numCtx != null) workspace.numCtx = values.numCtx;
  if (values.topP != null) workspace.topP = values.topP;
  if (values.topK != null) workspace.topK = values.topK;
  if (values.frequencyPenalty != null) workspace.frequencyPenalty = values.frequencyPenalty;
  if (values.presencePenalty != null) workspace.presencePenalty = values.presencePenalty;
}

function configuredShellModelsForProvider(workspace, providerId) {
  const normalizedProviderId = normalizeShellProviderId(providerId);
  const models = new Set();
  (workspace?.modelSlots || []).forEach(slot => {
    if (normalizeShellProviderId(slot?.provider) === normalizedProviderId && slot.model) {
      models.add(slot.model);
    }
  });
  if (normalizeShellProviderId(workspace?.provider) === normalizedProviderId && workspace.model) {
    models.add(workspace.model);
  }
  if (normalizedProviderId === 'cohira-local' && workspace?.localInferenceModel) {
    models.add(workspace.localInferenceModel);
  }
  return Array.from(models);
}

function shellFallbackModelForProvider(workspace, providerId) {
  if (!workspace || !providerId) return '';
  if (providerId === 'cohira-local') {
    return workspace.localInferenceModel || '';
  }
  return '';
}

function getShellCohiraLocalCatalogEntry(modelPath) {
  return shellLocalModelCatalog.find(model => model.path === modelPath || model.id === modelPath) || null;
}

function applyShellCohiraLocalModelRuntime(workspace, slot, modelId) {
  if (!workspace || workspace.provider !== 'cohira-local' || !slot || slot.provider !== 'cohira-local') return;

  const entry = getShellCohiraLocalCatalogEntry(modelId);
  workspace.localInferenceModel = modelId || '';

  if (entry) {
    slot.localInferenceBackend = entry.backend || slot.localInferenceBackend || '';
    slot.localInferenceFormat = entry.format || slot.localInferenceFormat || '';
    slot.localInferenceTokenizer = entry.tokenizer || slot.localInferenceTokenizer || '';
    slot.supportedBackends = Array.isArray(entry.supportedBackends) ? entry.supportedBackends : [];
    if (entry.templateArgs) {
      slot.localInferenceChatTemplateArgs = entry.templateArgs;
      workspace.localInferenceChatTemplateArgs = entry.templateArgs;
    }
  }

  workspace.localInferenceBackend = slot.localInferenceBackend || workspace.localInferenceBackend || '';
  workspace.localInferenceTokenizer = slot.localInferenceTokenizer || workspace.localInferenceTokenizer || '';
}

function cloneShellSlots(slots) {
  return Array.isArray(slots) ? slots.map(slot => ({ ...slot })) : [];
}

function ensureShellProviderOption(providerId) {
  const normalizedProviderId = normalizeShellProviderId(providerId);
  if (!shellProviderSelectorEl || !normalizedProviderId) return;
  if (Array.from(shellProviderSelectorEl.options).some(option => option.value === normalizedProviderId)) return;

  const option = document.createElement('option');
  option.value = normalizedProviderId;
  option.textContent = SHELL_PROVIDER_NAMES[normalizedProviderId] || normalizedProviderId;
  shellProviderSelectorEl.appendChild(option);
}

function normalizeShellProviderId(providerId) {
  const raw = String(providerId || '').trim();
  const key = raw.toLowerCase();
  if (!raw || SHELL_BLOCKED_PROVIDER_IDS.has(key)) return '';
  return SHELL_PROVIDER_ALIASES[key] || raw;
}

function normalizeShellProviderList(providers) {
  const seen = new Set();
  return (providers || []).reduce((normalizedProviders, provider) => {
    const providerId = normalizeShellProviderId(provider?.id);
    if (!providerId || seen.has(providerId)) return normalizedProviders;
    seen.add(providerId);
    normalizedProviders.push({
      ...provider,
      id: providerId,
      name: shellProviderLabel(provider, providerId)
    });
    return normalizedProviders;
  }, []);
}

function shellProviderLabel(provider, providerId) {
  const rawLabel = String(provider?.name || SHELL_PROVIDER_NAMES[providerId] || providerId || '').trim();
  if (/^song local$/i.test(rawLabel)) return 'Cohira Local';
  if (/^codex$/i.test(rawLabel) && providerId === 'codex') return 'Codex SDK';
  if (/^provider$/i.test(rawLabel)) return SHELL_PROVIDER_NAMES[providerId] || providerId;
  return rawLabel || SHELL_PROVIDER_NAMES[providerId] || providerId;
}

function shellModelLabel(modelId) {
  if (!modelId) return 'Select Model';
  return String(modelId).split(/[\\/]/).pop() || String(modelId);
}

function setShellSelectorDisabled(disabled) {
  if (shellProviderSelectorEl) shellProviderSelectorEl.disabled = !!disabled;
  if (shellModelSelectorEl) shellModelSelectorEl.disabled = !!disabled;
}
