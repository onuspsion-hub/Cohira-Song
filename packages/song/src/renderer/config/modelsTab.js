/**
 * @file Configuration window models tab module.
 * @description Workspace, provider, and model configuration UI.
 */

// ============================================================
// Models Tab
// ============================================================

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function formatConfigError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (error.message) return error.message;
  try {
    return JSON.stringify(error);
  } catch (_) {
    return String(error);
  }
}

function getProviderDisplayName(providerId) {
  const names = {
    'ollama': 'Ollama',
    'openai': 'OpenAI',
    'anthropic': 'Anthropic',
    'groq': 'Groq',
    'together': 'Together AI',
    'cerebras': 'Cerebras',
    'fireworks': 'Fireworks',
    'perplexity': 'Perplexity',
    'xai': 'xAI',
    'deepseek': 'DeepSeek',
    'mistral': 'Mistral',
    'google': 'Google AI',
    'cohere': 'Cohere',
    'azure': 'Azure OpenAI',
    'aws': 'AWS Bedrock',
    'openrouter': 'OpenRouter',
    'lmstudio': 'LM Studio',
    'localai': 'OpenAI API',
    'vllm': 'vLLM',
    'llama.cpp': 'Llama.cpp',
    'litellm': 'LiteLLM',
    'cohira-local': 'Cohira Local',
    'codex': 'Codex SDK',
    'custom': 'Custom'
  };
  return names[providerId] || providerId || 'No provider';
}

function getModelDisplayName(modelId) {
  if (!modelId) return 'Blank model';
  return String(modelId).split(/[\\/]/).pop() || String(modelId);
}

function setSummaryText(id, value, fallback = 'Not selected') {
  const element = document.getElementById(id);
  if (!element) return;
  const text = value || fallback;
  element.textContent = text;
  element.title = text;
}

function updateModelSummary(workspace = getCurrentWorkspace()) {
  const activeSlot = workspace ? getActiveModelSlot(workspace) : null;
  const selectedModel = activeSlot?.model || workspace?.model || document.getElementById('model-select')?.value || '';
  const selectedProvider = activeSlot?.provider || workspace?.provider || currentProvider || '';

  setSummaryText('model-summary-workspace', workspace?.name, 'Select a workspace');
  setSummaryText('model-summary-provider', getProviderDisplayName(selectedProvider), 'Not selected');
  setSummaryText('model-summary-model', selectedModel ? getModelDisplayName(selectedModel) : '', 'Not selected');
}

function showModelTestStatus(message, type = '') {
  const target = document.getElementById('model-test-status');
  if (!target) {
    showStatus(message, type);
    return;
  }

  target.className = 'model-test-status status-message';
  if (type) target.classList.add(`status-${type}`);
  target.textContent = message;
}

function clearModelTestStatus() {
  const target = document.getElementById('model-test-status');
  if (!target) return;
  target.textContent = '';
  target.className = 'model-test-status';
}

function providerDetails(provider) {
  const defaults = {
    'ollama': { name: 'Ollama', desc: 'Local or network Ollama runtime' },
    'openai': { name: 'OpenAI', desc: 'OpenAI API models' },
    'anthropic': { name: 'Anthropic', desc: 'Claude API models' },
    'groq': { name: 'Groq', desc: 'Fast hosted inference API' },
    'together': { name: 'Together AI', desc: 'Hosted open model APIs' },
    'cerebras': { name: 'Cerebras', desc: 'Fast cloud inference API' },
    'fireworks': { name: 'Fireworks', desc: 'Hosted open model APIs' },
    'perplexity': { name: 'Perplexity', desc: 'Search-grounded hosted models' },
    'xai': { name: 'xAI', desc: 'Grok API models' },
    'deepseek': { name: 'DeepSeek', desc: 'DeepSeek API models' },
    'mistral': { name: 'Mistral', desc: 'Mistral API models' },
    'google': { name: 'Google AI', desc: 'Gemini API models' },
    'cohere': { name: 'Cohere', desc: 'Cohere API models' },
    'azure': { name: 'Azure OpenAI', desc: 'Azure-hosted OpenAI deployments' },
    'aws': { name: 'AWS Bedrock', desc: 'AWS-hosted foundation models' },
    'openrouter': { name: 'OpenRouter', desc: 'Many cloud models through one API key' },
    'lmstudio': { name: 'LM Studio', desc: 'Local or network OpenAI-compatible server' },
    'localai': { name: 'OpenAI API', desc: 'Self-hosted or remote OpenAI-compatible endpoint' },
    'vllm': { name: 'vLLM', desc: 'Local or remote OpenAI-compatible runtime' },
    'llama.cpp': { name: 'Llama.cpp', desc: 'Local or remote GGUF runtime' },
    'litellm': { name: 'LiteLLM', desc: 'OpenAI-compatible routing gateway' },
    'cohira-local': { name: 'Cohira Local', desc: 'Managed local inference from local model files' },
    'codex': { name: 'Codex SDK', desc: 'Local coding agent workflow' },
    'custom': { name: 'Custom', desc: 'Custom OpenAI-compatible endpoint' }
  };
  const fallback = defaults[provider.id] || {};
  return {
    name: fallback.name || provider.name || provider.id,
    desc: fallback.desc || provider.description || ''
  };
}

function providerGroupKey(provider) {
  const id = provider.id;
  if (['cohira-local', 'ollama', 'lmstudio', 'localai', 'vllm'].includes(id)) return 'local';
  if (['codex', 'custom'].includes(id)) return 'advanced';
  if (provider.requiresApiKey || provider.type === 'cloud') return 'cloud';
  return 'advanced';
}

let cohiraLocalModelCatalog = [];
let huggingFaceSearchResults = [];
const DEFAULT_LOCAL_MODEL_ROOT = '~/.cache';

// ====== PER-MODEL GENERATION SETTINGS ======
// Advanced generation settings (temperature/maxTokens/numCtx/topP/topK/
// frequencyPenalty/presencePenalty) are persisted per provider+model so that
// choosing a model recalls the settings last saved for that specific model.
const GEN_SETTING_FIELDS = ['temperature', 'maxTokens', 'numCtx', 'topP', 'topK', 'frequencyPenalty', 'presencePenalty'];
const VISION_LIMIT_DEFAULTS = { visionMaxImages: 8, visionMaxImageMegabytes: 20 };
let openaiApiThinkingRefreshToken = 0;
let openaiApiThinkingSaving = false;
let configModelListLoadToken = 0;
let modelInfoRequestToken = 0;
let currentModelInfo = null;
let currentModelMeta = { providerId: '', model: '', allowSuggestions: false };

function formatTokenCount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  return Math.round(numeric).toLocaleString('en-US');
}

function modelInfoAvailable(info) {
  if (!info || typeof info !== 'object') return false;
  return info.contextLength != null || info.loadedContextLength != null ||
    info.maxOutputTokens != null || typeof info.vision === 'boolean' ||
    typeof info.tools === 'boolean' || info.family || info.parameterSize || info.quantization;
}

function renderModelInfoPanel() {
  const panel = document.getElementById('model-info-panel');
  if (!panel) return;
  panel.innerHTML = '';
  const info = currentModelInfo;
  if (!info || (!modelInfoAvailable(info) && !info.error)) {
    panel.hidden = true;
    return;
  }
  const items = [];
  const addItem = (label, value) => {
    if (value == null || value === '') return;
    items.push(createElement('div', { className: 'model-info-item' }, [
      createElement('div', { className: 'model-info-label' }, label),
      createElement('div', { className: 'model-info-value' }, String(value))
    ]));
  };

  if (info.contextLength != null) addItem('Max context', `${formatTokenCount(info.contextLength)} tokens`);
  if (info.loadedContextLength != null && info.loadedContextLength !== info.contextLength) {
    addItem('Loaded context', `${formatTokenCount(info.loadedContextLength)} tokens`);
  }
  if (info.maxOutputTokens != null) addItem('Max output', `${formatTokenCount(info.maxOutputTokens)} tokens`);
  if (typeof info.vision === 'boolean') addItem('Images', info.vision ? 'Supported' : 'Not supported');
  if (typeof info.tools === 'boolean') addItem('Tool calling', info.tools ? 'Supported' : 'Not supported');
  if (info.thinking) addItem('Thinking', 'Supported');
  if (info.family) addItem('Model type', info.family);
  if (info.parameterSize) addItem('Parameters', info.parameterSize);
  if (info.quantization) addItem('Quantization', info.quantization);

  if (items.length) {
    panel.appendChild(createElement('div', { className: 'model-info-grid' }, items));
  }
  if (!items.length) {
    panel.appendChild(createElement('div', { className: 'model-info-note' },
      'The provider did not report model details (context length and capabilities are unknown).'));
  } else if (info.providerId !== 'cohira-local') {
    panel.appendChild(createElement('div', { className: 'model-info-note' },
      'Reported by the provider. Values may be approximate or limited by server configuration.'));
  }
  panel.hidden = false;
}

function renderContextWindowInfo() {
  const hint = document.getElementById('context-window-info');
  const input = document.getElementById('context-window');
  if (!hint || !input) return;
  hint.innerHTML = '';
  const info = currentModelInfo;
  if (!info || info.contextLength == null) {
    hint.textContent = '';
    return;
  }
  const reported = Number(info.contextLength);
  const current = Number(input.value);
  const maxText = `${formatTokenCount(reported)} tokens`;
  const text = document.createElement('span');
  if (Number.isFinite(current) && current > reported) {
    text.textContent = `Model reports a maximum of ${maxText}; the current value is above that and may be rejected or truncated.`;
  } else {
    text.textContent = `Model reports up to ${maxText}.`;
  }
  hint.appendChild(text);
  if (!Number.isFinite(current) || current !== reported) {
    const useMax = createElement('button', { type: 'button', className: 'inline-link-btn' }, 'Use maximum');
    useMax.addEventListener('click', () => {
      input.value = reported;
      renderContextWindowInfo();
    });
    hint.appendChild(useMax);
  }
}

function applyModelInfoSuggestions() {
  if (!currentModelMeta.allowSuggestions) return;
  const info = currentModelInfo;
  if (!info) return;
  const contextInput = document.getElementById('context-window');
  if (contextInput && info.contextLength != null) {
    contextInput.value = info.contextLength;
  }
  if (info.vision === true) {
    const visionCheckbox = document.getElementById('vision-enabled');
    if (visionCheckbox && !visionCheckbox.checked) visionCheckbox.checked = true;
  }
}

async function refreshModelInfo(providerId, model, options = {}) {
  const token = ++modelInfoRequestToken;
  currentModelInfo = null;
  currentModelMeta = {
    providerId: providerId || '',
    model: model || '',
    allowSuggestions: options.allowSuggestions === true
  };
  renderModelInfoPanel();
  renderContextWindowInfo();

  if (!providerId || !model || typeof window.songApi?.getModelInfo !== 'function') return;
  try {
    const requestOptions = providerId === 'cohira-local' ? { roots: configuredLocalModelRoots() } : {};
    const result = await window.songApi.getModelInfo(providerId, model, requestOptions);
    if (token !== modelInfoRequestToken) return;
    if (result?.success === false) {
      currentModelInfo = { providerId, model, error: result.error?.message || 'Model information unavailable' };
    } else {
      currentModelInfo = result?.info || null;
    }
  } catch (err) {
    if (token !== modelInfoRequestToken) return;
    currentModelInfo = { providerId, model, error: err?.message || String(err) };
  }
  if (token !== modelInfoRequestToken) return;
  applyModelInfoSuggestions();
  renderModelInfoPanel();
  renderContextWindowInfo();
}

function showModelReviewBanner(modelId) {
  const banner = document.getElementById('model-review-banner');
  if (!banner) return;
  banner.textContent = `New model selected${modelId ? `: ${getModelDisplayName(modelId)}` : ''}. Review its settings below, then Save to confirm or adjust them.`;
  banner.hidden = false;
}

function hideModelReviewBanner() {
  const banner = document.getElementById('model-review-banner');
  if (banner) {
    banner.hidden = true;
    banner.textContent = '';
  }
}

async function applyModelReview(payload = {}) {
  if (!payload || (!payload.modelId && !payload.providerId)) return;
  let workspace = getCurrentWorkspace();
  if (!workspace) return;
  if (payload.workspaceId && typeof window.songApi?.getWorkspace === 'function') {
    try {
      const latest = await window.songApi.getWorkspace(payload.workspaceId);
      if (latest) {
        const index = workspaces.findIndex(item => item.id === latest.id);
        if (index >= 0) workspaces[index] = latest;
        workspace = latest;
      }
    } catch (_) { /* keep local copy */ }
  }
  normalizeModelSlots(workspace);
  const selectedModel = workspace.model || getActiveModelSlot(workspace)?.model || '';
  const reviewModel = payload.modelId || '';
  if (reviewModel && reviewModel !== selectedModel) {
    const slot = workspace.modelSlots.find(candidate => candidate.model === reviewModel &&
      (!payload.providerId || candidate.provider === payload.providerId));
    if (slot) {
      await selectModelSlot(slot.id);
    }
  }
  showModelReviewBanner(reviewModel || selectedModel);
  const providerId = payload.providerId || currentProvider || workspace.provider || 'ollama';
  const modelId = reviewModel || selectedModel;
  if (modelId) {
    const saved = getModelGenSettings(workspace, providerId, modelId);
    await refreshModelInfo(providerId, modelId, { allowSuggestions: !saved });
  }
}

function modelGenSettings(workspace = getCurrentWorkspace()) {
  return (workspace && typeof workspace.modelGenSettings === 'object' && workspace.modelGenSettings)
    ? workspace.modelGenSettings
    : {};
}

function genSettingsKey(providerId, model) {
  return `${providerId}::${model || ''}`;
}

function clampedVisionLimit(value, fallback, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.max(1, Math.min(max, Math.floor(numeric)));
}

function readVisionLimitsFromForm(settings = {}) {
  return {
    visionMaxImages: clampedVisionLimit(settings.visionMaxImages, VISION_LIMIT_DEFAULTS.visionMaxImages, 64),
    visionMaxImageMegabytes: clampedVisionLimit(settings.visionMaxImageMegabytes, VISION_LIMIT_DEFAULTS.visionMaxImageMegabytes, 200)
  };
}

function applyVisionLimitsToForm(settings = {}) {
  const limits = readVisionLimitsFromForm(settings);
  const imagesInput = document.getElementById('vision-max-images');
  const megabytesInput = document.getElementById('vision-max-image-mb');
  if (imagesInput) imagesInput.value = limits.visionMaxImages;
  if (megabytesInput) megabytesInput.value = limits.visionMaxImageMegabytes;
}


function getModelGenSettings(workspace = getCurrentWorkspace(), providerId, model) {
  const store = modelGenSettings(workspace);
  return store[genSettingsKey(providerId, model)] || null;
}

function setModelGenSettings(workspace, providerId, model, settings) {
  if (!workspace) return;
  if (!workspace.modelGenSettings || typeof workspace.modelGenSettings !== 'object') {
    workspace.modelGenSettings = {};
  }
  const key = genSettingsKey(providerId, model);
  workspace.modelGenSettings[key] = { ...workspace.modelGenSettings[key], ...settings };
}

async function preserveLatestThinkingSettings(workspace) {
  if (!workspace?.id) return;
  const latest = await window.songApi.getWorkspace(workspace.id);
  const latestSettings = latest?.modelGenSettings || {};
  const merged = { ...latestSettings };
  for (const [key, settings] of Object.entries(workspace.modelGenSettings || {})) {
    merged[key] = { ...latestSettings[key], ...settings };
    const thinkingField = key.startsWith('ollama::') ? 'ollamaThink'
      : key.startsWith('localai::') ? 'openaiApiThinking' : null;
    if (thinkingField) {
      if (Object.prototype.hasOwnProperty.call(latestSettings[key] || {}, thinkingField)) {
        merged[key][thinkingField] = latestSettings[key][thinkingField];
      } else {
        delete merged[key][thinkingField];
      }
    }
  }
  workspace.modelGenSettings = merged;
}

function updateOpenaiApiThinkingControl(providerId, modelId, workspace = getCurrentWorkspace()) {
  const group = document.getElementById('openai-api-thinking-group');
  const select = document.getElementById('openai-api-thinking');
  if (!group || !select) return;
  group.style.display = providerId === 'localai' ? '' : 'none';
  select.disabled = openaiApiThinkingSaving || providerId !== 'localai' || !workspace || !modelId;
  select.value = getModelGenSettings(workspace, 'localai', modelId)?.openaiApiThinking || '';
}

async function refreshOpenaiApiThinkingControl() {
  const token = ++openaiApiThinkingRefreshToken;
  const workspaceId = currentWorkspaceId;
  const workspace = getCurrentWorkspace();
  const modelId = workspace?.model;
  if (openaiApiThinkingSaving || !workspaceId || currentProvider !== 'localai' || !modelId) return;
  try {
    const latest = await window.songApi.getWorkspace(workspaceId);
    if (token !== openaiApiThinkingRefreshToken || currentWorkspaceId !== workspaceId || currentProvider !== 'localai' || getCurrentWorkspace()?.model !== modelId || !latest) return;
    const key = genSettingsKey('localai', modelId);
    const latestSettings = latest.modelGenSettings?.[key];
    if (Object.prototype.hasOwnProperty.call(latestSettings || {}, 'openaiApiThinking')) {
      setModelGenSettings(workspace, 'localai', modelId, { openaiApiThinking: latestSettings.openaiApiThinking });
    } else if (workspace.modelGenSettings?.[key]) {
      delete workspace.modelGenSettings[key].openaiApiThinking;
    }
    updateOpenaiApiThinkingControl('localai', modelId, workspace);
  } catch (error) {
    console.warn('[Config] Failed to refresh thinking setting:', error);
  }
}

async function saveOpenaiApiThinking(event) {
  const select = event.target;
  const workspaceId = currentWorkspaceId;
  const workspace = getCurrentWorkspace();
  const modelId = workspace?.model;
  if (!workspaceId || currentProvider !== 'localai' || !modelId) return;
  const value = select.value || null;
  ++openaiApiThinkingRefreshToken;
  openaiApiThinkingSaving = true;
  select.disabled = true;
  try {
    const latest = await window.songApi.getWorkspace(workspaceId);
    if (!latest || currentWorkspaceId !== workspaceId || currentProvider !== 'localai' || latest.provider !== 'localai' || latest.model !== modelId) return;
    const key = genSettingsKey('localai', modelId);
    const settings = { ...(latest.modelGenSettings || {}) };
    settings[key] = {
      ...Object.fromEntries(GEN_SETTING_FIELDS.map(field => [field, latest[field]])),
      ...settings[key],
      openaiApiThinking: value
    };
    const result = await window.songApi.updateWorkspace(workspaceId, { modelGenSettings: settings });
    if (result?.success === false) throw new Error(result.error?.message || result.error || 'Workspace update failed');
    setModelGenSettings(workspace, 'localai', modelId, { openaiApiThinking: value });
  } catch (error) {
    showStatus('Failed to save thinking setting: ' + formatConfigError(error), 'error');
  } finally {
    openaiApiThinkingSaving = false;
    const activeWorkspace = getCurrentWorkspace();
    updateOpenaiApiThinkingControl(currentProvider, activeWorkspace?.model, activeWorkspace);
    await refreshOpenaiApiThinkingControl();
  }
}

/**
 * Apply per-model gen settings to the form (and workspace flat fields), or
 * clear/fall back to provider defaults when none are saved for this model.
 */
async function applyModelGenSettingsToForm(providerId, model) {
  const workspace = getCurrentWorkspace();
  const saved = getModelGenSettings(workspace, providerId, model);
  let allowSuggestions = false;

  let values;
  if (saved) {
    values = saved;
  } else {
    // No per-model settings saved yet — fall back to provider defaults.
    let providerDefaults = {};
    try {
      providerDefaults = await window.songApi.getProviderDefaultSettings(providerId) || {};
    } catch (err) { /* ignore */ }
    allowSuggestions = true;
    values = {
      temperature: providerDefaults.temperature ?? 0.7,
      maxTokens: providerDefaults.maxTokens ?? 4096,
      numCtx: providerDefaults.numCtx ?? 4096,
      topP: providerDefaults.topP ?? 0.9,
      topK: providerDefaults.topK ?? 40,
      frequencyPenalty: providerDefaults.frequencyPenalty ?? 0,
      presencePenalty: providerDefaults.presencePenalty ?? 0
    };
  }

  document.getElementById('temperature').value = values.temperature ?? 0.7;
  document.getElementById('temp-value').textContent = values.temperature ?? 0.7;
  document.getElementById('max-tokens').value = values.maxTokens ?? 4096;
  document.getElementById('context-window').value = values.numCtx ?? 4096;
  document.getElementById('top-p').value = values.topP ?? 0.9;
  document.getElementById('top-p-value').textContent = values.topP ?? 0.9;
  document.getElementById('top-k').value = values.topK ?? 40;
  document.getElementById('frequency-penalty').value = values.frequencyPenalty ?? 0;
  document.getElementById('frequency-penalty-value').textContent = values.frequencyPenalty ?? 0;
  document.getElementById('presence-penalty').value = values.presencePenalty ?? 0;
  document.getElementById('presence-penalty-value').textContent = values.presencePenalty ?? 0;
  document.getElementById('vision-enabled').checked = values.visionEnabled === true;
  applyVisionLimitsToForm(values);
  await refreshModelInfo(providerId, model, { allowSuggestions });
}

/**
 * Read the current form values into a plain gen-settings object.
 */
function readGenSettingsFromForm() {
  return {
    temperature: parseFloat(document.getElementById('temperature').value),
    maxTokens: parseInt(document.getElementById('max-tokens').value, 10),
    numCtx: parseInt(document.getElementById('context-window').value, 10),
    topP: parseFloat(document.getElementById('top-p').value),
    topK: parseInt(document.getElementById('top-k').value, 10) || null,
    frequencyPenalty: parseFloat(document.getElementById('frequency-penalty').value),
    presencePenalty: parseFloat(document.getElementById('presence-penalty').value),
    visionEnabled: document.getElementById('vision-enabled').checked,
    ...readVisionLimitsFromForm({
      visionMaxImages: document.getElementById('vision-max-images')?.value,
      visionMaxImageMegabytes: document.getElementById('vision-max-image-mb')?.value
    })
  };
}

function createModelSlot(fields = {}) {
  return {
    id: fields.id || `model-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    provider: fields.provider || currentProvider || 'ollama',
    model: fields.model || '',
    label: fields.label || '',
    localInferenceBackend: fields.localInferenceBackend || '',
    localInferenceFormat: fields.localInferenceFormat || '',
    localInferenceTokenizer: fields.localInferenceTokenizer || '',
    supportedBackends: Array.isArray(fields.supportedBackends) ? fields.supportedBackends : [],
    localInferenceChatTemplateArgs: fields.localInferenceChatTemplateArgs || ''
  };
}

function getCurrentWorkspace() {
  return workspaces.find(w => w.id === currentWorkspaceId) || null;
}

function normalizeModelSlots(workspace) {
  if (!workspace) return [];

  if (!Array.isArray(workspace.modelSlots) || workspace.modelSlots.length === 0) {
    workspace.modelSlots = [
      createModelSlot({
        provider: workspace.provider || 'ollama',
        model: workspace.model || ''
      })
    ];
  }

  workspace.modelSlots = workspace.modelSlots
    .filter(Boolean)
    .map(slot => createModelSlot({
      ...slot,
      provider: slot.provider || workspace.provider || 'ollama',
      model: slot.model || ''
    }));

  if (!workspace.modelSlots.some(slot => slot.id === workspace.activeModelSlotId)) {
    workspace.activeModelSlotId = workspace.modelSlots[0]?.id || null;
  }

  syncWorkspaceFromActiveSlot(workspace);
  return workspace.modelSlots;
}

function getActiveModelSlot(workspace = getCurrentWorkspace()) {
  const slots = normalizeModelSlots(workspace);
  return slots.find(slot => slot.id === workspace?.activeModelSlotId) || slots[0] || null;
}

function syncWorkspaceFromActiveSlot(workspace) {
  const activeSlot = workspace?.modelSlots?.find(slot => slot.id === workspace.activeModelSlotId)
    || workspace?.modelSlots?.[0];
  if (!workspace || !activeSlot) return;

  workspace.activeModelSlotId = activeSlot.id;
  workspace.provider = activeSlot.provider || workspace.provider || 'ollama';
  workspace.model = activeSlot.model || '';
  if (workspace.provider === 'cohira-local') {
    workspace.localInferenceModel = activeSlot.model || workspace.localInferenceModel || '';
    workspace.localInferenceBackend = activeSlot.localInferenceBackend || workspace.localInferenceBackend;
    workspace.localInferenceTokenizer = activeSlot.localInferenceTokenizer || workspace.localInferenceTokenizer || '';
    if (activeSlot.localInferenceChatTemplateArgs) {
      workspace.localInferenceChatTemplateArgs = activeSlot.localInferenceChatTemplateArgs;
    }
  }
}

function buildModelSlotWorkspaceUpdate(workspace) {
  normalizeModelSlots(workspace);
  const update = {
    provider: workspace.provider,
    model: workspace.model,
    modelSlots: workspace.modelSlots,
    activeModelSlotId: workspace.activeModelSlotId,
    modelGenSettings: workspace.modelGenSettings || null
  };
  if (workspace.provider === 'cohira-local') {
    update.localInferenceModel = workspace.localInferenceModel || workspace.model || '';
    update.localInferenceBackend = workspace.localInferenceBackend || '';
    update.localInferenceTokenizer = workspace.localInferenceTokenizer || '';
    update.localInferenceChatTemplateArgs = workspace.localInferenceChatTemplateArgs || '';
  }
  return update;
}

async function persistModelSlots(workspace) {
  if (!workspace?.id) return;
  await preserveLatestThinkingSettings(workspace);
  await window.songApi.updateWorkspace(workspace.id, buildModelSlotWorkspaceUpdate(workspace));
}

function setModelSelectValue(modelId) {
  const select = document.getElementById('model-select');
  if (!select) return;

  if (!modelId) {
    select.value = '';
    return;
  }

  if (!Array.from(select.options).some(option => option.value === modelId)) {
    select.appendChild(createElement('option', { value: modelId }, getModelDisplayName(modelId)));
  }
  select.value = modelId;
}

function configuredLocalModelRoots() {
  const rootInput = document.getElementById('local-model-discovery-root');
  const root = rootInput ? rootInput.value.trim() : '';
  return root ? [root] : undefined;
}

function getCohiraLocalCatalogEntry(modelPath) {
  return cohiraLocalModelCatalog.find(model => model.path === modelPath || model.id === modelPath) || null;
}

function applyCohiraLocalEntryToSlot(slot, entry) {
  if (!slot || !entry) return;
  slot.localInferenceBackend = entry.backend || slot.localInferenceBackend || '';
  slot.localInferenceFormat = entry.format || slot.localInferenceFormat || '';
  slot.localInferenceTokenizer = entry.tokenizer || slot.localInferenceTokenizer || '';
  slot.supportedBackends = Array.isArray(entry.supportedBackends) ? entry.supportedBackends : [];
  if (entry.templateArgs) {
    slot.localInferenceChatTemplateArgs = entry.templateArgs;
  }
}

function applyCohiraLocalSectionVisibility(providerId) {
  const section = document.getElementById('cohira-local-settings');
  if (section) {
    section.style.display = providerId === 'cohira-local' ? 'block' : 'none';
  }

  const label = document.getElementById('model-select-label');
  const title = document.getElementById('model-list-title');
  const hint = document.getElementById('model-list-hint');
  const isLocal = providerId === 'cohira-local';
  if (label) label.textContent = isLocal ? 'Local system models' : 'Provider models';
  if (title) title.textContent = isLocal ? 'Local system models' : 'Provider models';
  if (hint) {
    hint.textContent = isLocal
      ? 'Models discovered on this computer from the configured local model directory.'
      : 'Models reported by the selected provider.';
  }
}

function applySelectedLocalModelToWorkspace(workspace, modelPath) {
  if (!workspace || currentProvider !== 'cohira-local') return;
  const entry = getCohiraLocalCatalogEntry(modelPath);
  const activeSlot = getActiveModelSlot(workspace);
  workspace.localInferenceModel = modelPath || '';
  if (entry) {
    applyCohiraLocalEntryToSlot(activeSlot, entry);
    workspace.localInferenceBackend = entry.backend || workspace.localInferenceBackend;
    workspace.localInferenceTokenizer = entry.tokenizer || workspace.localInferenceTokenizer || '';
    if (entry.templateArgs) {
      workspace.localInferenceChatTemplateArgs = entry.templateArgs;
    }
  } else if (activeSlot && activeSlot.model === modelPath) {
    workspace.localInferenceBackend = activeSlot.localInferenceBackend || workspace.localInferenceBackend;
    workspace.localInferenceTokenizer = activeSlot.localInferenceTokenizer || workspace.localInferenceTokenizer || '';
  }
}

function collectCurrentWorkspaceRuntimeConfig() {
  const workspace = getCurrentWorkspace();
  const modelValue = document.getElementById('model-select')?.value || '';
  if (!workspace) return null;

  const activeSlot = getActiveModelSlot(workspace);
  if (activeSlot) {
    activeSlot.provider = currentProvider || activeSlot.provider || workspace.provider || 'ollama';
    activeSlot.model = modelValue;
    applySelectedLocalModelToWorkspace(workspace, modelValue);
    syncWorkspaceFromActiveSlot(workspace);
  }

  return {
    ...workspace,
    provider: workspace.provider || currentProvider,
    model: workspace.model || modelValue,
    modelSlots: workspace.modelSlots || [],
    activeModelSlotId: workspace.activeModelSlotId || null,
    chatMode: document.getElementById('chat-mode')?.value || workspace.chatMode || 'chat',
    temperature: parseFloat(document.getElementById('temperature')?.value || workspace.temperature || 0.7),
    maxTokens: parseInt(document.getElementById('max-tokens')?.value || workspace.maxTokens || 4096, 10),
    numCtx: parseInt(document.getElementById('context-window')?.value || workspace.numCtx || 4096, 10),
    topP: parseFloat(document.getElementById('top-p')?.value || workspace.topP || 0.9),
    topK: parseInt(document.getElementById('top-k')?.value || workspace.topK || 40, 10) || null,
    frequencyPenalty: parseFloat(document.getElementById('frequency-penalty')?.value || workspace.frequencyPenalty || 0),
    presencePenalty: parseFloat(document.getElementById('presence-penalty')?.value || workspace.presencePenalty || 0),
    historyFraction: parseInt(document.getElementById('history-fraction')?.value || workspace.historyFraction || 50, 10),
    workingDir: document.getElementById('working-dir')?.value || workspace.workingDir || null,
    localModelDiscoveryRoot: document.getElementById('local-model-discovery-root')?.value.trim() || null,
    localInferenceModel: currentProvider === 'cohira-local' ? modelValue : (workspace.localInferenceModel || ''),
    localInferenceBackend: workspace.localInferenceBackend,
    localInferenceTokenizer: workspace.localInferenceTokenizer,
    localInferenceCommand: workspace.localInferenceCommand,
    localInferencePort: workspace.localInferencePort,
    localInferenceGpuMemoryUtilization: workspace.localInferenceGpuMemoryUtilization,
    localInferenceDtype: workspace.localInferenceDtype,
    localInferenceTensorParallelSize: workspace.localInferenceTensorParallelSize,
    localInferenceChatTemplateArgs: workspace.localInferenceChatTemplateArgs || '',
    localInferenceGpuLayers: workspace.localInferenceGpuLayers,
    localInferenceThreads: workspace.localInferenceThreads
  };
}

function renderModelSlots() {
  const container = document.getElementById('model-slot-grid');
  if (!container) return;

  const workspace = getCurrentWorkspace();
  container.innerHTML = '';

  if (!workspace) {
    container.appendChild(createElement('div', { className: 'text-muted text-small' }, 'Select a workspace first.'));
    updateModelSummary(null);
    return;
  }

  const slots = normalizeModelSlots(workspace);
  slots.forEach((slot, index) => {
    const isActive = slot.id === workspace.activeModelSlotId;
    const isBlank = !slot.model;
    const card = createElement('button', {
      type: 'button',
      className: `model-slot-card ${isActive ? 'active' : ''} ${isBlank ? 'blank' : ''}`,
      dataset: { slotId: slot.id },
      title: isBlank ? 'Click to configure this model' : 'Click to select this model'
    }, [
      createElement('div', { className: 'model-slot-name' }, slot.label || getModelDisplayName(slot.model)),
      createElement('div', { className: 'model-slot-meta' },
        slot.provider === 'cohira-local' && slot.localInferenceBackend
          ? `${getProviderDisplayName(slot.provider)} · ${slot.localInferenceBackend}${slot.localInferenceFormat ? '/' + slot.localInferenceFormat : ''}`
          : getProviderDisplayName(slot.provider)
      ),
      createElement('div', { className: 'model-slot-hint' },
        isActive ? 'Selected' : `Model ${index + 1}`
      )
    ]);

    card.addEventListener('click', () => selectModelSlot(slot.id));
    container.appendChild(card);
  });

  const addCard = createElement('button', {
    type: 'button',
    className: 'model-slot-card add',
    title: 'Add model to this workspace'
  }, '+ Add model');
  addCard.addEventListener('click', addModelSlot);
  container.appendChild(addCard);
  updateModelSummary(workspace);
}

async function initModelsTab() {
  // Setup event listeners first (these don't depend on data)
  document.getElementById('btn-create-workspace').addEventListener('click', createWorkspace);
  document.getElementById('btn-delete-workspace').addEventListener('click', deleteWorkspace);
  document.getElementById('workspace-select').addEventListener('change', (e) => {
    if (e.target.value) selectWorkspace(e.target.value);
  });
  document.getElementById('btn-refresh-models').addEventListener('click', refreshModels);
  document.getElementById('btn-browse-dir').addEventListener('click', browseWorkingDir);
  document.getElementById('btn-browse-local-model-root')?.addEventListener('click', browseLocalModelRoot);
  document.getElementById('btn-search-huggingface-models')?.addEventListener('click', searchHuggingFaceModels);
  document.getElementById('huggingface-model-search')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchHuggingFaceModels();
    }
  });
  document.getElementById('btn-save-model-config').addEventListener('click', saveModelConfig);
  document.getElementById('btn-test-connection').addEventListener('click', testConnection);
  document.getElementById('btn-save-provider').addEventListener('click', saveProviderSettings);
  document.getElementById('openai-api-thinking')?.addEventListener('change', saveOpenaiApiThinking);
  window.addEventListener('focus', refreshOpenaiApiThinkingControl);

  const localModelRootInput = document.getElementById('local-model-discovery-root');
  if (localModelRootInput) {
    localModelRootInput.addEventListener('input', debounce(async () => {
      await saveLocalModelRoot({ silent: true });
      if (currentProvider === 'cohira-local') {
        await loadModels('cohira-local');
      }
    }, 500));
  }
  
  // Temperature slider
  const tempSlider = document.getElementById('temperature');
  const tempValue = document.getElementById('temp-value');
  tempSlider.addEventListener('input', () => {
    tempValue.textContent = tempSlider.value;
  });

  // Top P slider
  const topPSlider = document.getElementById('top-p');
  const topPValue = document.getElementById('top-p-value');
  if (topPSlider && topPValue) {
    topPSlider.addEventListener('input', () => {
      topPValue.textContent = topPSlider.value;
    });
  }

  // Frequency penalty slider
  const freqPenaltySlider = document.getElementById('frequency-penalty');
  const freqPenaltyValue = document.getElementById('frequency-penalty-value');
  if (freqPenaltySlider && freqPenaltyValue) {
    freqPenaltySlider.addEventListener('input', () => {
      freqPenaltyValue.textContent = freqPenaltySlider.value;
    });
  }

  // Presence penalty slider
  const presPenaltySlider = document.getElementById('presence-penalty');
  const presPenaltyValue = document.getElementById('presence-penalty-value');
  if (presPenaltySlider && presPenaltyValue) {
    presPenaltySlider.addEventListener('input', () => {
      presPenaltyValue.textContent = presPenaltySlider.value;
    });
  }

  // Working context window slider
  const histFracSlider = document.getElementById('history-fraction');
  const histFracValue = document.getElementById('history-fraction-value');
  if (histFracSlider && histFracValue) {
    histFracSlider.addEventListener('input', () => {
      histFracValue.textContent = histFracSlider.value;
    });
  }
  
  // Provider selection
  document.getElementById('provider-grid').addEventListener('change', (e) => {
    if (e.target && e.target.id === 'provider-select' && e.target.value) {
      selectProvider(e.target.value);
    }
  });
  
  // Model selection change
  document.getElementById('model-select').addEventListener('change', async (e) => {
    clearModelTestStatus();
    const workspace = getCurrentWorkspace();
    const activeSlot = getActiveModelSlot(workspace);
    if (workspace && activeSlot) {
      const providerId = currentProvider || activeSlot.provider || workspace.provider || 'ollama';
      const previousModel = activeSlot.model || '';
      // Stash this form's gen settings under the PREVIOUS model before switching.
      if (previousModel) {
        setModelGenSettings(workspace, providerId, previousModel, readGenSettingsFromForm());
      }
      activeSlot.model = e.target.value;
      activeSlot.provider = providerId;
      applySelectedLocalModelToWorkspace(workspace, e.target.value);
      syncWorkspaceFromActiveSlot(workspace);
      updateOpenaiApiThinkingControl(providerId, activeSlot.model, workspace);
      // Restore the newly-selected model's saved gen settings (or provider defaults).
      await applyModelGenSettingsToForm(providerId, e.target.value);
      hideModelReviewBanner();
      renderModelSlots();
      updateModelSummary(workspace);
      try {
        await persistModelSlots(workspace);
        updateOpenaiApiThinkingControl(providerId, activeSlot.model, workspace);
        console.log('[Config] Auto-saved model slot selection:', activeSlot);
      } catch (err) {
        console.error('[Config] Failed to auto-save model slot selection:', err);
        showStatus('Failed to save model selection: ' + formatConfigError(err), 'error');
      }
    }
  });
  
  // Listen for workspace activation from main window
  window.songApi.onWorkspaceActivated((workspaceId) => {
    currentWorkspaceId = workspaceId;
    selectWorkspace(workspaceId);
  });
  
  // Load data in background (don't block UI)
  loadWorkspaces().catch(err => console.error('[Config] Background workspace load failed:', err));
  loadProviders().catch(err => console.error('[Config] Background provider load failed:', err));
}

async function selectWorkspaceWhenReady(workspaceId) {
  console.log('[Config] Waiting for workspaces to load...');
  try {
    // Wait for workspaces with 5 second timeout
    await Promise.race([
      workspacesLoadedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
    ]);
    console.log('[Config] Workspaces loaded, selecting:', workspaceId);
    await selectWorkspace(workspaceId);
  } catch (err) {
    console.warn('[Config] Workspaces load timeout or error:', err.message);
    // Try anyway if we have any workspaces
    if (workspaces.length > 0) {
      await selectWorkspace(workspaceId);
    }
  }
}

async function loadWorkspaces() {
  const select = document.getElementById('workspace-select');
  
  console.log('[Config] loadWorkspaces() starting');
  console.log('[Config] window.songApi exists:', !!window.songApi);
  console.log('[Config] window.songApi.getWorkspaces exists:', !!(window.songApi && window.songApi.getWorkspaces));
  
  try {
    console.log('[Config] Calling getWorkspaces...');
    
    // Check if API exists
    if (!window.songApi) {
      console.error('[Config] window.songApi not available');
      return;
    }
    
    if (!window.songApi.getWorkspaces) {
      console.error('[Config] songApi.getWorkspaces not available. Available methods:', Object.keys(window.songApi));
      return;
    }
    
    const result = await window.songApi.getWorkspaces();
    console.log('[Config] getWorkspaces returned:', result);
    workspaces = (result || []).map(workspace => {
      normalizeModelSlots(workspace);
      return workspace;
    });
    console.log('[Config] Loaded workspaces:', workspaces.length, workspaces.map(w => ({id: w.id, name: w.name, model: w.model})));
    
    renderWorkspaceList();
    
    // Signal that workspaces are loaded
    console.log('[Config] Workspaces loaded, resolving promise');
    resolveWorkspacesLoaded?.();
    
    // Select first workspace if none selected
    if (workspaces.length > 0 && !currentWorkspaceId) {
      selectWorkspace(workspaces[0].id);
    }
  } catch (error) {
    console.error('[Config] Failed to load workspaces:', error);
    showStatus('Failed to load workspaces: ' + error.message, 'error');
  }
}

function renderWorkspaceList() {
  const select = document.getElementById('workspace-select');
  if (!select) {
    console.error('[Config] workspace-select not found');
    return;
  }
  
  const previous = select.value;
  select.innerHTML = '';
  
  const placeholder = createElement('option', { value: '' }, 'Select a workspace...');
  select.appendChild(placeholder);
  
  if (!workspaces || workspaces.length === 0) {
    updateModelSummary(null);
    return;
  }
  
  workspaces.forEach(workspace => {
    const activeSlot = getActiveModelSlot(workspace);
    const option = createElement('option', { value: workspace.id },
      `${workspace.name || 'Unnamed'} — ${getProviderDisplayName(activeSlot?.provider)} · ${getModelDisplayName(activeSlot?.model)}`
    );
    select.appendChild(option);
  });
  
  // Restore selection if it still exists, otherwise fall back to current
  if (previous && workspaces.some(w => w.id === previous)) {
    select.value = previous;
  } else if (currentWorkspaceId && workspaces.some(w => w.id === currentWorkspaceId)) {
    select.value = currentWorkspaceId;
  }
  
  console.log('[Config] Rendered', workspaces.length, 'workspaces');
}

async function selectWorkspace(workspaceId) {
  console.log('[Config] selectWorkspace called:', workspaceId);
  currentWorkspaceId = workspaceId;
  renderWorkspaceList();

  const workspace = workspaces.find(w => w.id === workspaceId);
  if (!workspace) {
    console.warn('[Config] Workspace not found:', workspaceId);
    return;
  }

  normalizeModelSlots(workspace);
  renderModelSlots();
  updateModelSummary(workspace);

  // Workspace data is flat - all config fields are at the top level
  // Use workspace directly as the config source
  let config = workspace || {};
  console.log('[Config] Found workspace:', workspace.name, 'config fields:', {
    provider: config.provider,
    model: config.model,
    chatMode: config.chatMode,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    numCtx: config.numCtx
  });

  // If workspace doesn't have certain settings, try to get provider defaults
  if (config.provider) {
    try {
      console.log('[Config] Loading provider defaults for:', config.provider);
      const providerDefaults = await window.songApi.getProviderDefaultSettings(config.provider);
      console.log('[Config] Provider defaults result:', providerDefaults);
      if (providerDefaults && Object.keys(providerDefaults).length > 0) {
        console.log('[Config] Loaded provider defaults for', config.provider, providerDefaults);
        // Merge provider defaults with workspace config (workspace config takes precedence)
        config = {
          chatMode: providerDefaults.chatMode || 'chat',
          temperature: providerDefaults.temperature ?? 0.7,
          maxTokens: providerDefaults.maxTokens || 4096,
          numCtx: providerDefaults.numCtx || 4096,
          topP: providerDefaults.topP ?? 0.9,
          topK: providerDefaults.topK ?? 40,
          frequencyPenalty: providerDefaults.frequencyPenalty ?? 0,
          presencePenalty: providerDefaults.presencePenalty ?? 0,
          systemPrompt: providerDefaults.systemPrompt || '',
          streamEnabled: providerDefaults.streamEnabled !== false,
          // Override with workspace-specific settings if they exist
          ...config
        };
      } else {
        console.log('[Config] No provider defaults found for:', config.provider);
      }
    } catch (err) {
      console.warn('[Config] Failed to load provider defaults:', err);
    }
  }

  console.log('[Config] Setting form values:', config);

  // Set form values
  document.getElementById('chat-mode').value = config.chatMode || 'chat';
  document.getElementById('temperature').value = config.temperature ?? 0.7;
  document.getElementById('temp-value').textContent = config.temperature ?? 0.7;
  document.getElementById('max-tokens').value = config.maxTokens || 4096;
  document.getElementById('context-window').value = config.numCtx || 4096;
  document.getElementById('top-p').value = config.topP ?? 0.9;
  document.getElementById('top-p-value').textContent = config.topP ?? 0.9;
  document.getElementById('top-k').value = config.topK ?? 40;
  document.getElementById('frequency-penalty').value = config.frequencyPenalty ?? 0;
  document.getElementById('frequency-penalty-value').textContent = config.frequencyPenalty ?? 0;
  document.getElementById('presence-penalty').value = config.presencePenalty ?? 0;
  document.getElementById('presence-penalty-value').textContent = config.presencePenalty ?? 0;
  document.getElementById('history-fraction').value = config.historyFraction ?? 50;
  document.getElementById('history-fraction-value').textContent = config.historyFraction ?? 50;
  document.getElementById('system-prompt').value = config.systemPrompt || '';
  document.getElementById('override-system-prompt').checked = config.systemPromptOverride || false;
  document.getElementById('working-dir').value = config.workingDir || '';
  const localRootInput = document.getElementById('local-model-discovery-root');
  if (localRootInput) {
    localRootInput.value = config.localModelDiscoveryRoot || '';
  }
  document.getElementById('enable-debug').checked = config.debug || false;
  document.getElementById('show-reasoning').checked = config.showReasoning || false;
  document.getElementById('enable-streaming').checked = config.streamEnabled !== false;
  document.getElementById('allow-remote-images').checked = config.allowRemoteImages === true;
  const savedModelSettings = getModelGenSettings(workspace, config.provider, config.model) || {};
  document.getElementById('vision-enabled').checked = savedModelSettings.visionEnabled === true;
  applyVisionLimitsToForm(savedModelSettings);
  document.getElementById('context-display').checked = !!config.contextDisplay;

  // Wait for providers to be loaded before selecting
  const activeSlot = getActiveModelSlot(workspace);
  if (activeSlot?.provider || config.provider) {
    console.log('[Config] Waiting for providers to load for:', activeSlot?.provider || config.provider);
    await waitForProvidersAndSelect(activeSlot?.provider || config.provider, activeSlot?.model || config.model);
  } else {
    console.log('[Config] No provider configured for workspace');
  }

  renderModelSlots();
  updateModelSummary(workspace);

  updateOpenaiApiThinkingControl(workspace.provider, workspace.model, workspace);
  await refreshOpenaiApiThinkingControl();

  const activeSlotForInfo = getActiveModelSlot(workspace);
  const infoProvider = activeSlotForInfo?.provider || workspace.provider || currentProvider || 'ollama';
  const infoModel = activeSlotForInfo?.model || workspace.model || '';
  if (infoModel) {
    await refreshModelInfo(infoProvider, infoModel, { allowSuggestions: false });
  } else {
    currentModelInfo = null;
    renderModelInfoPanel();
    renderContextWindowInfo();
  }

  console.log('[Config] selectWorkspace completed for:', workspaceId);
}

// Helper to wait for providers to load then select provider and model
async function waitForProvidersAndSelect(providerId, modelId) {
  console.log('[Config] waitForProvidersAndSelect:', providerId, modelId);
  // Wait up to 3 seconds for providers to load
  for (let i = 0; i < 30; i++) {
    console.log('[Config] Checking providers, current count:', providers.length);
    if (providers.length > 0) {
      console.log('[Config] Providers loaded, selecting:', providerId);
      // Providers loaded, now select
      await selectProvider(providerId, { skipSlotUpdate: true });

      // Wait for models to load then select the model
      await waitForModelsAndSelect(modelId);
      return;
    }
    await new Promise(r => setTimeout(r, 100));
  }
  console.warn('[Config] Timeout waiting for providers to load');
}

// Helper to wait for models to load then select
async function waitForModelsAndSelect(modelId) {
  if (!modelId) {
    console.log('[Config] No modelId provided, skipping model selection');
    return;
  }

  console.log('[Config] waitForModelsAndSelect:', modelId);

  const modelSelect = document.getElementById('model-select');
  
  // Wait up to 10 seconds for models to populate (increased timeout)
  for (let i = 0; i < 100; i++) {
    // Check if models are loaded (select has options other than loading/default)
    const options = Array.from(modelSelect.options);
    const hasModels = options.some(opt => opt.value && opt.value !== '' && !opt.textContent.includes('Loading'));
    
    console.log('[Config] Model select options:', options.map(opt => ({value: opt.value, text: opt.textContent})));
    console.log('[Config] Has models:', hasModels);

    if (hasModels) {
      // Try to select the model
      console.log('[Config] Setting model select value to:', modelId);
      setModelSelectValue(modelId);
      console.log('[Config] Model select value after setting:', modelSelect.value);
      if (modelSelect.value === modelId) {
        console.log('[Config] Selected model:', modelId);
        return;
      } else {
        console.log('[Config] Failed to select model. Available options:', options.map(opt => opt.value));
      }
    }
    await new Promise(r => setTimeout(r, 100));
  }
  console.warn('[Config] Timeout waiting for models to load or model not found:', modelId);
}

async function selectModelSlot(slotId) {
  const workspace = getCurrentWorkspace();
  if (!workspace) {
    showStatus('Select a workspace first', 'warning');
    return;
  }

  normalizeModelSlots(workspace);
  const slot = workspace.modelSlots.find(s => s.id === slotId);
  if (!slot) return;

  workspace.activeModelSlotId = slot.id;
  syncWorkspaceFromActiveSlot(workspace);
  renderModelSlots();
  renderWorkspaceList();

  try {
    await persistModelSlots(workspace);
  } catch (error) {
    showStatus('Failed to select model card: ' + formatConfigError(error), 'error');
    return;
  }

  await selectProvider(slot.provider || 'ollama', { skipSlotUpdate: true });
  setModelSelectValue(slot.model || '');
  const selectedProvider = slot.provider || currentProvider || workspace.provider || 'ollama';
  const savedSettings = getModelGenSettings(workspace, selectedProvider, slot.model || '');
  await refreshModelInfo(selectedProvider, slot.model || '', { allowSuggestions: !savedSettings });
  renderModelSlots();
  updateModelSummary(workspace);
}

async function addModelSlot() {
  const workspace = getCurrentWorkspace();
  if (!workspace) {
    showStatus('Select a workspace before adding a model', 'warning');
    return;
  }

  normalizeModelSlots(workspace);
  const slot = createModelSlot({
    provider: currentProvider || workspace.provider || 'ollama',
    model: ''
  });

  workspace.modelSlots.push(slot);
  workspace.activeModelSlotId = slot.id;
  syncWorkspaceFromActiveSlot(workspace);
  renderModelSlots();
  renderWorkspaceList();

  try {
    await persistModelSlots(workspace);
    await selectProvider(slot.provider, { skipSlotUpdate: true });
    setModelSelectValue('');
    updateModelSummary(workspace);
    showStatus('Blank model card added', 'success');
  } catch (error) {
    showStatus('Failed to add model card: ' + formatConfigError(error), 'error');
  }
}

async function createWorkspace() {
  const name = await promptDialog('Enter workspace name:');
  if (!name) return;

  // Try to get default provider settings for new workspace
  let defaultProvider = 'ollama';
  let defaultConfig = {
    provider: defaultProvider,
    model: '',
    chatMode: 'chat',
    temperature: 0.7,
    maxTokens: 4096,
    numCtx: 4096
  };

  // If there's a current provider selected, use its defaults
  if (currentProvider) {
    try {
      const providerDefaults = await window.songApi.getProviderDefaultSettings(currentProvider);
      if (providerDefaults && Object.keys(providerDefaults).length > 0) {
        defaultConfig = {
          ...defaultConfig,
          provider: currentProvider,
          chatMode: providerDefaults.chatMode || 'chat',
          temperature: providerDefaults.temperature ?? 0.7,
          maxTokens: providerDefaults.maxTokens || 4096,
          numCtx: providerDefaults.numCtx || 4096,
          systemPrompt: providerDefaults.systemPrompt || '',
          streamEnabled: providerDefaults.streamEnabled !== false
        };
      }
    } catch (err) {
      console.warn('[Config] Failed to load provider defaults for new workspace:', err);
    }
  }

  try {
    const newWorkspace = await window.songApi.createWorkspace(name, defaultConfig);
    
    workspaces.push(newWorkspace);
    renderWorkspaceList();
    selectWorkspace(newWorkspace.id);
    showStatus('Workspace created', 'success');
  } catch (error) {
    showStatus('Failed to create workspace: ' + error.message, 'error');
  }
}

async function deleteWorkspace() {
  if (!currentWorkspaceId) {
    showStatus('No workspace selected', 'warning');
    return;
  }
  
  const workspace = workspaces.find(w => w.id === currentWorkspaceId);
  if (!workspace) return;
  
  const confirmed = await confirmDialog(`Delete workspace "${workspace.name}"?`);
  if (!confirmed) return;
  
  try {
    await window.songApi.deleteWorkspace(currentWorkspaceId);
    workspaces = workspaces.filter(w => w.id !== currentWorkspaceId);
    currentWorkspaceId = null;
    renderWorkspaceList();
    
    if (workspaces.length > 0) {
      selectWorkspace(workspaces[0].id);
    }
    
    showStatus('Workspace deleted', 'success');
  } catch (error) {
    showStatus('Failed to delete workspace: ' + error.message, 'error');
  }
}

async function loadProviders() {
  console.log('[Config] loadProviders() starting');
  try {
    console.log('[Config] Calling listProviders...');
    providers = await window.songApi.listProviders() || [];
    console.log('[Config] Providers loaded:', providers.length, providers);
    renderProviderGrid();
    resolveProvidersLoaded?.();
  } catch (error) {
    console.error('[Config] Failed to load providers:', error);
    showStatus('Failed to load providers: ' + error.message, 'error');
    resolveProvidersLoaded?.(); // Resolve anyway so we don't hang
  }
}

function renderProviderGrid() {
  const container = document.getElementById('provider-grid');
  if (!container) return;
  container.innerHTML = '';
  container.classList.add('provider-group-list');
  
  console.log('[Config] Rendering provider grid, providers:', providers, 'currentProvider:', currentProvider);

  const uniqueProviders = [];
  const seen = new Set();
  providers.forEach(provider => {
    if (!provider?.id || seen.has(provider.id)) return;
    seen.add(provider.id);
    uniqueProviders.push(provider);
  });

  const groups = [
    { key: 'local', title: 'Local and network runtimes' },
    { key: 'cloud', title: 'Cloud APIs' },
    { key: 'advanced', title: 'Advanced and routing' }
  ];

  const select = createElement('select', { className: 'form-select', id: 'provider-select' }, [
    createElement('option', { value: '' }, 'Select a provider...')
  ]);

  groups.forEach(group => {
    const groupProviders = uniqueProviders.filter(provider => providerGroupKey(provider) === group.key);
    if (!groupProviders.length) return;

    const optgroup = createElement('optgroup', { label: group.title });
    groupProviders.forEach(provider => {
      const info = providerDetails(provider);
      const option = createElement('option', { value: provider.id }, info.name);
      if (provider.id === currentProvider) option.selected = true;
      optgroup.appendChild(option);
    });
    select.appendChild(optgroup);
  });

  container.appendChild(select);
  
  console.log('[Config] Rendered provider grid, currentProvider:', currentProvider);
}

async function selectProvider(providerId, options = {}) {
  console.log('[Config] selectProvider called:', providerId);
  const previousProvider = currentProvider;
  currentProvider = providerId;
  clearModelTestStatus();

  if (!options.skipSlotUpdate) {
    const workspace = getCurrentWorkspace();
    const activeSlot = getActiveModelSlot(workspace);
    if (workspace && activeSlot) {
      const providerChanged = activeSlot.provider !== providerId;
      activeSlot.provider = providerId;
      syncWorkspaceFromActiveSlot(workspace);
      renderModelSlots();
      renderWorkspaceList();
      updateModelSummary(workspace);
      try {
        if (providerChanged && providerId === 'codex') showStatus('Preparing Codex...', 'info');
        await persistModelSlots(workspace);
        if (providerChanged && providerId === 'codex') showStatus('Codex is ready', 'success');
      } catch (error) {
        if (providerChanged && providerId === 'codex') {
          await loadWorkspaces();
        }
        currentProvider = previousProvider;
        showStatus('Failed to save provider selection: ' + formatConfigError(error), 'error');
        return;
      }
    }
  }
  
  // Update UI
  const providerSelect = document.getElementById('provider-select');
  if (providerSelect) {
    providerSelect.value = providerId;
  }
  
  // Show provider settings
  const providerSettingsSection = document.getElementById('provider-settings-section');
  const apiKeyGroup = document.getElementById('api-key-group');
  
  // Show/hide API key based on provider.
  // Cloud providers require a key; OpenAI-compatible and custom endpoints
  // (e.g. the "OpenAI API" / localai provider) OPTIONALLY accept a bearer
  // token, so expose the field for them even when a key is not required.
  const selectedProvider = providers.find(provider => provider.id === providerId);
  const optionalKeyFormat = selectedProvider?.apiFormat === 'openai-compatible' || selectedProvider?.apiFormat === 'custom';
  const needsApiKey = selectedProvider?.requiresApiKey === true || selectedProvider?.type === 'cloud' || optionalKeyFormat;
  apiKeyGroup.style.display = needsApiKey ? 'block' : 'none';
  providerSettingsSection.style.display = 'block';
  applyCohiraLocalSectionVisibility(providerId);
  const workspace = getCurrentWorkspace();
  updateOpenaiApiThinkingControl(providerId, workspace?.model, workspace);
  
  // Load provider settings
  await loadProviderSettings(providerId);
  
  // Load models
  await loadModels(providerId);
  updateModelSummary(getCurrentWorkspace());
  await refreshOpenaiApiThinkingControl();
}

async function loadProviderSettings(providerId) {
  try {
    const provider = await window.songApi.getProvider(providerId);
    if (provider) {
      document.getElementById('provider-endpoint').value = provider.endpoint || '';
      const apiKeyInput = document.getElementById('api-key');
      apiKeyInput.value = '';
      apiKeyInput.dataset.configured = provider.apiKeyConfigured ? 'true' : 'false';
      apiKeyInput.placeholder = provider.apiKeyConfigured ? 'API key configured - leave blank to keep' : 'Enter API key';
    }
  } catch (error) {
    console.error('Failed to load provider settings:', error);
  }
}

async function saveProviderSettings() {
  if (!currentProvider) {
    showStatus('No provider selected', 'warning');
    return;
  }
  
  try {
    const apiKeyInput = document.getElementById('api-key');
    const config = {
      endpoint: document.getElementById('provider-endpoint').value
    };
    if (apiKeyInput.value || apiKeyInput.dataset.configured !== 'true') {
      config.apiKey = apiKeyInput.value;
    }
    await window.songApi.updateProvider(currentProvider, config);
    
    showStatus('Provider settings saved', 'success');
  } catch (error) {
    showStatus('Failed to save provider settings: ' + error.message, 'error');
  }
}

async function loadModels(providerId) {
  if (!providerId) return false;
  const token = ++configModelListLoadToken;
  const loadingWorkspaceId = currentWorkspaceId;
  const isCurrent = () => token === configModelListLoadToken && currentProvider === providerId && currentWorkspaceId === loadingWorkspaceId;
  
  console.log('[Config] Loading models for provider:', providerId);
  clearModelTestStatus();
  
  const select = document.getElementById('model-select');
  select.innerHTML = '<option value="">Loading models...</option>';
  select.disabled = true;

  if (providerId === 'cohira-local') {
    const workspace = workspaces.find(w => w.id === currentWorkspaceId);
    const configuredModel = workspace?.localInferenceModel || workspace?.model || '';
    try {
      const result = await window.songApi.listLocalModels({ roots: configuredLocalModelRoots() });
      if (!isCurrent()) return false;
      if (result && result.success === false) {
        const errorMsg = formatConfigError(result.error);
        select.innerHTML = '<option value="">No local models loaded</option>';
        select.disabled = false;
        showStatus(`Failed to scan local models: ${errorMsg}`, 'error');
        setModelSelectValue(getActiveModelSlot()?.model || configuredModel);
        renderModelSlots();
        updateModelSummary(workspace);
        return false;
      }

      cohiraLocalModelCatalog = result.models || [];
      select.innerHTML = '<option value="">Select a local model...</option>';

      cohiraLocalModelCatalog.forEach(model => {
        const sizeGb = model.sizeBytes ? ` ${(model.sizeBytes / 1024 / 1024 / 1024).toFixed(1)} GB` : '';
        const compatible = Array.isArray(model.supportedBackends) && model.supportedBackends.length > 1
          ? ` supports ${model.supportedBackends.join('/')}`
          : '';
        const label = `${model.name} [${model.backend}/${model.format}]${sizeGb}${compatible}`;
        select.appendChild(createElement('option', { value: model.path }, label));
      });

      select.disabled = false;
      const selectedModel = getActiveModelSlot()?.model || configuredModel;
      setModelSelectValue(selectedModel);
      applySelectedLocalModelToWorkspace(workspace, selectedModel);
      renderModelSlots();
      updateModelSummary(workspace);

      if (cohiraLocalModelCatalog.length === 0) {
        const root = document.getElementById('local-model-discovery-root')?.value.trim() || DEFAULT_LOCAL_MODEL_ROOT;
        showStatus(`No local models found in ${root}`, 'warning');
        return false;
      }

      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      select.innerHTML = '<option value="">No local models loaded</option>';
      select.disabled = false;
      showStatus(`Failed to scan local models: ${formatConfigError(error)}`, 'error');
      setModelSelectValue(getActiveModelSlot()?.model || configuredModel);
      renderModelSlots();
      updateModelSummary(workspace);
      return false;
    }
  }
  
  try {
    const result = await window.songApi.listModels(providerId);
    if (!isCurrent()) return false;
    console.log('[Config] Model list result for', providerId, ':', result);
    
    // Check if the result indicates an error
    if (result && result.success === false) {
      const errorMsg = formatConfigError(result.error);
      console.error('[Configuration] Failed to load models:', errorMsg);
      select.innerHTML = '<option value="">No models loaded</option>';
      select.disabled = false;
      showStatus(`Failed to load models from ${providerId}: ${errorMsg}`, 'error');
      setModelSelectValue(getActiveModelSlot()?.model || '');
      renderModelSlots();
      updateModelSummary(getCurrentWorkspace());
      return false;
    }
    
    // Extract models from successful response
    const models = result.models || result || [];
    console.log('[Config] Extracted models:', models);
    select.innerHTML = '<option value="">Select a model...</option>';
    
    models.forEach(model => {
      const option = createElement('option', { value: model.id || model }, 
        typeof model === 'string' ? model : (model.name || model.id)
      );
      select.appendChild(option);
    });
    
    console.log('[Config] Model select options after loading:', Array.from(select.options).map(opt => ({value: opt.value, text: opt.textContent})));
    
    select.disabled = false;
    const workspace = getCurrentWorkspace();
    const slot = getActiveModelSlot(workspace);
    const selected = slot?.model || '';
    const available = models.some(model => (typeof model === 'string' ? model : model.id || model.name) === selected);
    if (selected && !available && slot) {
      slot.model = '';
      syncWorkspaceFromActiveSlot(workspace);
      await persistModelSlots(workspace);
      if (!isCurrent()) return false;
    }
    setModelSelectValue(available ? selected : '');
    renderModelSlots();
    updateModelSummary(getCurrentWorkspace());
    return true;
  } catch (error) {
    if (!isCurrent()) return false;
    console.error('[Configuration] Failed to load models:', error);
    select.innerHTML = '<option value="">No models loaded</option>';
    select.disabled = false;
    showStatus(`Failed to load models from ${providerId}: ${formatConfigError(error)}`, 'error');
    setModelSelectValue(getActiveModelSlot()?.model || '');
    renderModelSlots();
    updateModelSummary(getCurrentWorkspace());
    return false;
  }
}

async function refreshModels() {
  if (!currentProvider) {
    showStatus('No provider selected', 'warning');
    return;
  }
  
  const loaded = await loadModels(currentProvider);
  if (loaded) {
    showStatus('Models refreshed', 'success');
  }
}

async function browseWorkingDir() {
  try {
    const result = await window.songApi.browseDirectory();
    if (result && result.path) {
      document.getElementById('working-dir').value = result.path;
    }
  } catch (error) {
    showStatus('Failed to browse directory: ' + error.message, 'error');
  }
}

async function saveLocalModelRoot(options = {}) {
  const workspace = getCurrentWorkspace();
  if (!workspace) return;

  const rootValue = document.getElementById('local-model-discovery-root')?.value.trim() || null;
  workspace.localModelDiscoveryRoot = rootValue;
  try {
    await window.songApi.updateWorkspace(workspace.id, { localModelDiscoveryRoot: rootValue });
    if (!options.silent) {
      showStatus('Local model directory saved', 'success');
    }
  } catch (error) {
    showStatus('Failed to save local model directory: ' + formatConfigError(error), 'error');
  }
}

async function browseLocalModelRoot() {
  const currentRoot = document.getElementById('local-model-discovery-root')?.value.trim() || DEFAULT_LOCAL_MODEL_ROOT;
  try {
    const result = await window.songApi.browseDirectory({
      title: 'Select Local Model Directory',
      defaultPath: currentRoot,
      showHiddenFiles: true
    });
    if (result && result.path) {
      const input = document.getElementById('local-model-discovery-root');
      if (input) input.value = result.path;
      await saveLocalModelRoot({ silent: true });
      if (currentProvider === 'cohira-local') {
        await loadModels('cohira-local');
      }
    }
  } catch (error) {
    showStatus('Failed to browse local model directory: ' + formatConfigError(error), 'error');
  }
}

function formatModelSize(bytes) {
  const size = Number(bytes || 0);
  if (!Number.isFinite(size) || size <= 0) return '';
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

function renderHuggingFaceResults(models = []) {
  const container = document.getElementById('huggingface-model-results');
  if (!container) return;

  container.innerHTML = '';

  if (!models.length) {
    container.appendChild(createElement('div', { className: 'model-download-empty' }, 'No matching Hugging Face models found.'));
    return;
  }

  models.forEach(model => {
    const repoId = model.id || model.modelId;
    if (!repoId) return;

    const meta = [
      model.pipelineTag || model.pipeline_tag || 'model',
      model.downloads ? `${model.downloads.toLocaleString()} downloads` : '',
      model.likes ? `${model.likes.toLocaleString()} likes` : ''
    ].filter(Boolean).join(' · ');

    const button = createElement('button', {
      type: 'button',
      className: 'btn btn-small'
    }, 'Download');
    button.addEventListener('click', () => downloadHuggingFaceModel(repoId, button));

    container.appendChild(createElement('div', { className: 'model-download-result' }, [
      createElement('div', { className: 'model-download-info' }, [
        createElement('div', { className: 'model-download-name', title: repoId }, repoId),
        createElement('div', { className: 'model-download-meta' }, meta || 'Public Hugging Face model')
      ]),
      button
    ]));
  });
}

async function searchHuggingFaceModels() {
  const input = document.getElementById('huggingface-model-search');
  const container = document.getElementById('huggingface-model-results');
  const query = input?.value.trim() || '';

  if (!query) {
    showStatus('Enter a Hugging Face model search term first', 'warning');
    input?.focus();
    return;
  }

  if (container) {
    container.innerHTML = '<div class="model-download-empty">Searching Hugging Face...</div>';
  }

  try {
    const result = await window.songApi.searchHuggingFaceModels({ query, limit: 12 });
    if (result?.success === false) {
      throw new Error(formatConfigError(result.error));
    }

    huggingFaceSearchResults = result.models || [];
    renderHuggingFaceResults(huggingFaceSearchResults);
    showStatus(`Found ${huggingFaceSearchResults.length} Hugging Face model${huggingFaceSearchResults.length === 1 ? '' : 's'}`, 'success');
  } catch (error) {
    if (container) {
      container.innerHTML = `<div class="model-download-empty status-error">Hugging Face search failed: ${escapeHtml(formatConfigError(error))}</div>`;
    }
    showStatus('Hugging Face search failed: ' + formatConfigError(error), 'error');
  }
}

async function downloadHuggingFaceModel(repoId, button) {
  const root = document.getElementById('local-model-discovery-root')?.value.trim() || DEFAULT_LOCAL_MODEL_ROOT;
  const originalText = button?.textContent || 'Download';

  if (button) {
    button.disabled = true;
    button.textContent = 'Downloading...';
  }

  try {
    const result = await window.songApi.downloadHuggingFaceModel({ repoId, root });
    if (result?.success === false) {
      throw new Error(formatConfigError(result.error));
    }

    const downloadedSize = formatModelSize(result.totalBytes);
    const fileSummary = `${result.files || 0} file${result.files === 1 ? '' : 's'}${downloadedSize ? `, ${downloadedSize}` : ''}`;
    showStatus(`Downloaded ${repoId} (${fileSummary}). Refreshing local models.`, 'success');

    if (currentProvider === 'cohira-local') {
      await loadModels('cohira-local');
      if (result.path) {
        const workspace = getCurrentWorkspace();
        const activeSlot = getActiveModelSlot(workspace);
        setModelSelectValue(result.path);
        if (workspace && activeSlot) {
          activeSlot.provider = 'cohira-local';
          activeSlot.model = result.path;
          applySelectedLocalModelToWorkspace(workspace, result.path);
          syncWorkspaceFromActiveSlot(workspace);
          await persistModelSlots(workspace);
          renderWorkspaceList();
          renderModelSlots();
          updateModelSummary(workspace);
        }
      }
    }
  } catch (error) {
    showStatus(`Failed to download ${repoId}: ${formatConfigError(error)}`, 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

async function saveModelConfig() {
  if (!currentWorkspaceId) {
    showStatus('No workspace selected', 'warning');
    return;
  }

  const modelValue = document.getElementById('model-select').value;
  console.log('[Config] Saving model config. Model select value:', modelValue);

  const workspace = getCurrentWorkspace();
  const activeSlot = getActiveModelSlot(workspace);
  if (workspace && activeSlot) {
    activeSlot.provider = currentProvider || activeSlot.provider || workspace.provider || 'ollama';
    activeSlot.model = modelValue;
    applySelectedLocalModelToWorkspace(workspace, modelValue);
    syncWorkspaceFromActiveSlot(workspace);
  }

  // Save per-model generation settings under the current provider+model.
  const genProvider = workspace?.provider || currentProvider;
  const genModel = workspace?.model || modelValue;
  if (workspace && genProvider && genModel) {
    setModelGenSettings(workspace, genProvider, genModel, readGenSettingsFromForm());
  }

  const config = {
    provider: workspace?.provider || currentProvider,
    model: workspace?.model || modelValue,
    modelSlots: workspace?.modelSlots || [],
    activeModelSlotId: workspace?.activeModelSlotId || null,
    modelGenSettings: workspace?.modelGenSettings || null,
    chatMode: document.getElementById('chat-mode').value,
    temperature: parseFloat(document.getElementById('temperature').value),
    maxTokens: parseInt(document.getElementById('max-tokens').value),
    numCtx: parseInt(document.getElementById('context-window').value),
    topP: parseFloat(document.getElementById('top-p').value),
    topK: parseInt(document.getElementById('top-k').value) || null,
    frequencyPenalty: parseFloat(document.getElementById('frequency-penalty').value),
    presencePenalty: parseFloat(document.getElementById('presence-penalty').value),
    historyFraction: parseInt(document.getElementById('history-fraction').value, 10),
    systemPrompt: document.getElementById('system-prompt').value,
    systemPromptOverride: document.getElementById('override-system-prompt').checked,
    workingDir: document.getElementById('working-dir').value,
    localModelDiscoveryRoot: document.getElementById('local-model-discovery-root')?.value.trim() || null,
    localInferenceModel: currentProvider === 'cohira-local' ? modelValue : (workspace?.localInferenceModel || ''),
    localInferenceBackend: workspace?.localInferenceBackend,
    localInferenceTokenizer: workspace?.localInferenceTokenizer || '',
    localInferenceChatTemplateArgs: workspace?.localInferenceChatTemplateArgs || '',
    debug: document.getElementById('enable-debug').checked,
    showReasoning: document.getElementById('show-reasoning').checked,
    streamEnabled: document.getElementById('enable-streaming').checked,
    allowRemoteImages: document.getElementById('allow-remote-images').checked,
    contextDisplay: document.getElementById('context-display').checked
  };
  Object.keys(config).forEach(key => {
    if (config[key] === undefined) {
      delete config[key];
    }
  });

  console.log('[Config] Saving config:', config);

  try {
    await preserveLatestThinkingSettings(workspace);
    config.modelGenSettings = workspace?.modelGenSettings || null;
    await window.songApi.updateWorkspace(currentWorkspaceId, config);

    hideModelReviewBanner();
    // Update local state - workspace data is flat, update directly
    const updatedWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
    if (updatedWorkspace) {
      Object.assign(updatedWorkspace, config);
      normalizeModelSlots(updatedWorkspace);
    }

    // Also save as provider default settings (excluding model and workspace-specific settings)
    if (currentProvider) {
      const providerDefaults = {
        chatMode: config.chatMode,
        temperature: config.temperature,
        maxTokens: config.maxTokens,
        numCtx: config.numCtx,
        topP: config.topP,
        topK: config.topK,
        frequencyPenalty: config.frequencyPenalty,
        presencePenalty: config.presencePenalty,
        systemPrompt: config.systemPrompt,
        streamEnabled: config.streamEnabled,
        contextDisplay: config.contextDisplay
      };
      await window.songApi.setProviderDefaultSettings(currentProvider, providerDefaults);
      console.log('[Config] Saved provider default settings for', currentProvider);
    }

    renderWorkspaceList();
    renderModelSlots();
    updateModelSummary(updatedWorkspace || workspace);
    showStatus('Configuration saved', 'success');
  } catch (error) {
    showStatus('Failed to save configuration: ' + formatConfigError(error), 'error');
  }
}

async function testConnection() {
  if (!currentProvider) {
    const message = 'Choose a provider before testing.';
    showStatus(message, 'warning');
    showModelTestStatus(message, 'warning');
    return;
  }

  const button = document.getElementById('btn-test-connection');
  const originalText = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = currentProvider === 'cohira-local' ? 'Testing Cohira Local...' : 'Testing...';
  }

  const testingMessage = currentProvider === 'cohira-local'
    ? 'Testing Cohira Local runtime. This may start the local model server...'
    : `Testing ${getProviderDisplayName(currentProvider)} connection...`;
  showStatus(testingMessage, 'info');
  showModelTestStatus(testingMessage, 'info');

  try {
    if (currentProvider === 'cohira-local') {
      const config = collectCurrentWorkspaceRuntimeConfig();
      if (!config) {
        const message = 'Select a workspace before testing Cohira Local.';
        showStatus(message, 'warning');
        showModelTestStatus(message, 'warning');
        return;
      }
      if (!config.localInferenceModel && !config.model) {
        const message = 'Select a Cohira Local model before testing.';
        showStatus(message, 'warning');
        showModelTestStatus(message, 'warning');
        return;
      }

      await window.songApi.updateWorkspace(currentWorkspaceId, {
        provider: config.provider,
        model: config.model,
        modelSlots: config.modelSlots,
        activeModelSlotId: config.activeModelSlotId,
        localModelDiscoveryRoot: config.localModelDiscoveryRoot,
        localInferenceModel: config.localInferenceModel,
        localInferenceBackend: config.localInferenceBackend,
        localInferenceTokenizer: config.localInferenceTokenizer,
        localInferenceCommand: config.localInferenceCommand,
        localInferencePort: config.localInferencePort,
        localInferenceGpuMemoryUtilization: config.localInferenceGpuMemoryUtilization,
        localInferenceDtype: config.localInferenceDtype,
        localInferenceTensorParallelSize: config.localInferenceTensorParallelSize,
        localInferenceChatTemplateArgs: config.localInferenceChatTemplateArgs,
        localInferenceGpuLayers: config.localInferenceGpuLayers,
        localInferenceThreads: config.localInferenceThreads
      });

      const result = await window.songApi.testLocalInference(config);
      if (result.success && result.test?.success) {
        const rawOk = result.test.rawOk ? ' response verified' : ' runtime responded';
        const message = `Cohira Local test passed:${rawOk} at ${result.test.endpoint}`;
        showStatus(message, 'success');
        showModelTestStatus(message, 'success');
      } else {
        const message = 'Cohira Local test failed: ' + formatConfigError(result.error || result.test);
        showStatus(message, 'error');
        showModelTestStatus(message, 'error');
      }
      return;
    }

    const result = await window.songApi.testProvider(currentProvider);
    if (result.success) {
      const message = `${getProviderDisplayName(currentProvider)} connection test passed.`;
      showStatus(message, 'success');
      showModelTestStatus(message, 'success');
    } else {
      const message = `${getProviderDisplayName(currentProvider)} connection test failed: ${formatConfigError(result.error)}`;
      showStatus(message, 'error');
      showModelTestStatus(message, 'error');
    }
  } catch (error) {
    const message = `${getProviderDisplayName(currentProvider)} connection test failed: ${formatConfigError(error)}`;
    showStatus(message, 'error');
    showModelTestStatus(message, 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText || 'Test Connection';
    }
  }
}
