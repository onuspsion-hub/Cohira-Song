/**
 * @file Provider system.
 * @description Unified interface for multiple LLM providers.
 * Supports: OpenAI, Anthropic, Ollama, LM Studio, OpenAI-compatible API endpoints, Custom.
 */

// ============================================

const { EventEmitter } = require('events');
const https = require('https');
const http = require('http');
const { logger } = require('./logger');
const { codes, result, wrap, isErrorResult, isRetryable } = require('./errorCodes');
const { withRetry } = require('./retry');
const {
  listProviderDefinitions,
  getProviderDefinition
} = require('@song-swarm/llm-core/providers');

// ============================================
// PROVIDER DEFAULT SETTINGS
// ============================================
// Provider-specific default settings that persist across workspaces

const providerDefaultSettings = {
  // Format: providerId -> { temperature, maxTokens, numCtx, chatMode, systemPrompt, ... }
};

// ============================================
// PROVIDER CONFIGURATIONS
// ============================================

function envKeyForProvider(providerId) {
  const envNames = {
    openai: 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    groq: 'GROQ_API_KEY',
    together: 'TOGETHER_API_KEY',
    cerebras: 'CEREBRAS_API_KEY',
    fireworks: 'FIREWORKS_API_KEY',
    perplexity: 'PERPLEXITY_API_KEY',
    xai: 'XAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    google: 'GOOGLE_API_KEY',
    cohere: 'COHERE_API_KEY',
    azure: 'AZURE_OPENAI_API_KEY',
    aws: 'AWS_ACCESS_KEY_ID',
    copilot: 'GITHUB_TOKEN',
  };
  const envName = envNames[providerId];
  return envName ? process.env[envName] || '' : '';
}

function providerFromDefinition(definition) {
  return {
    id: definition.id,
    name: definition.label,
    type: definition.kind,
    endpoint: definition.defaultBaseUrl || '',
    models: Array.isArray(definition.defaultModels) ? [...definition.defaultModels] : [],
    stream: definition.supportsStreaming !== false,
    requiresApiKey: definition.requiresApiKey,
    chatCompletionsEndpoint: definition.chatCompletionsEndpoint || '/v1/chat/completions',
    modelsEndpoint: definition.modelsEndpoint || '/v1/models',
    apiFormat: definition.apiFormat,
    apiKey: envKeyForProvider(definition.id),
    managedLocalInference: definition.managedLocalInference === true,
    localBackends: Array.isArray(definition.localBackends) ? [...definition.localBackends] : undefined,
    localInferenceBackend: definition.defaultLocalBackend || undefined,
    supportsToolCalls: definition.supportsToolCalls !== false,
  };
}

const SONG_HIDDEN_PROVIDER_IDS = new Set([
  // Cohira Enterprise can use router providers; Song presents explicit model choices.
  'cohira-auto'
]);

const providers = Object.fromEntries(
  listProviderDefinitions()
    .filter((definition) => !SONG_HIDDEN_PROVIDER_IDS.has(definition.id))
    .map((definition) => [definition.id, providerFromDefinition(definition)])
);

const PROVIDER_ALIASES = Object.freeze({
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
});

const BLOCKED_PROVIDER_IDS = new Set([
  '',
  'provider',
  'providers',
  'cohira-auto',
  'select-provider',
  'select provider'
]);

function normalizeProviderId(providerId) {
  const raw = String(providerId || '').trim();
  const key = raw.toLowerCase();
  if (!raw || BLOCKED_PROVIDER_IDS.has(key)) return '';
  return PROVIDER_ALIASES[key] || raw;
}

function normalizeProviderConfig(providerId, config = {}) {
  const normalized = { ...config };
  const name = String(normalized.name || '').trim();

  if (/^song local$/i.test(name)) {
    normalized.name = 'Cohira Local';
  } else if (/^codex$/i.test(name) && providerId === 'codex') {
    normalized.name = 'Codex SDK';
  } else if (/^provider$/i.test(name)) {
    delete normalized.name;
  }

  return normalized;
}

// ============================================
// PROVIDER STATE
// ============================================

const providerStates = new Map();
const emitter = new EventEmitter();
emitter.setMaxListeners(20);

// ============================================
// PROVIDER MANAGEMENT
// ============================================

/**
 * Get provider configuration by ID
 * @param {string} providerId
 * @returns {Object|null}
 */
function getProvider(providerId) {
  const normalizedId = normalizeProviderId(providerId);
  return normalizedId ? providers[normalizedId] || null : null;
}

/**
 * List all available providers
 * @returns {Array}
 */
function listProviders() {
  const seen = new Set();
  return Object.values(providers).filter(provider => {
    const normalizedId = normalizeProviderId(provider?.id);
    if (!normalizedId || normalizedId !== provider.id || seen.has(normalizedId)) return false;
    seen.add(normalizedId);
    return true;
  });
}

/**
 * List available models for a provider
 * @param {string} providerId
 * @returns {Promise<Array>}
 */
async function listModels(providerId) {
  const provider = getProvider(providerId);
  if (!provider) {
    throw wrap(new Error(`Provider not found: ${providerId}`), codes.PROVIDER_NOT_FOUND, { providerId });
  }

  // Query the authenticated Codex runtime on each refresh.
  if (provider.apiFormat === 'codex-sdk') {
    const models = await require('./codexAdapter').listAvailableModels(provider);
    provider.models = models;
    return models;
  }

  // Cohira-managed local inference starts on demand when a chat is sent.
  // Model discovery is configuration-driven because MLX/vLLM can use either
  // local paths or Hugging Face repo IDs before the runtime exists.
  if (provider.managedLocalInference || provider.apiFormat === 'managed-local') {
    return provider.models || [];
  }

  if (provider.apiFormat === 'router') {
    return provider.models || ['auto'];
  }

  // OpenAI-compatible providers expose a common model-list endpoint; Ollama's
  // native /api/tags returns {models:[...]} which fetchModels also parses.
  if (provider.modelsEndpoint && provider.endpoint && (provider.apiFormat === 'openai-compatible' || provider.apiFormat === 'ollama')) {
    try {
      const models = await fetchModels(provider);
      provider.models = models;
      return models;
    } catch (err) {
      logger.error({ providerId, err: err.message }, `[Provider] Failed to fetch models`);
      throw wrap(err, codes.MODEL_FETCH_FAILED, { providerId });
    }
  }

  return provider.models;
}

// ============================================
// MODEL METADATA
// ============================================
// Best-effort discovery of context length, modalities, and model details from
// the provider. Adapters swallow individual failures and return only what the
// server actually reported; nothing here blocks model selection or saving.

const MODEL_INFO_CACHE_TTL_MS = 5 * 60 * 1000;
const MODEL_INFO_FAILURE_TTL_MS = 30 * 1000;
const modelInfoCache = new Map();

function positiveNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function httpRequestJson(url, { method = 'GET', body = null, headers = {}, timeoutMs = 4000, apiKey = '' } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = url instanceof URL ? url : new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const requestHeaders = { Accept: 'application/json', ...headers };
    if (payload != null) {
      requestHeaders['Content-Type'] = 'application/json';
      requestHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    if (apiKey && !requestHeaders.Authorization && !requestHeaders['x-api-key']) {
      requestHeaders.Authorization = `Bearer ${apiKey}`;
    }
    const req = client.request(parsed, { method, timeout: timeoutMs, headers: requestHeaders }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Request failed with status ${res.statusCode}`));
          return;
        }
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (err) {
          reject(new Error(`Invalid JSON response: ${err.message}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.end(payload == null ? undefined : payload);
  });
}

async function fetchOllamaShow(model, provider = getProvider('ollama')) {
  if (!provider?.endpoint || typeof model !== 'string' || !model.trim()) {
    throw new Error('An Ollama endpoint and model are required');
  }
  return httpRequestJson(new URL('/api/show', provider.endpoint), {
    method: 'POST',
    body: { model },
    timeoutMs: 5000,
    apiKey: provider.apiKey
  });
}

async function getOllamaThinking(model, provider = getProvider('ollama')) {
  if (!provider?.endpoint || typeof model !== 'string' || !model.trim()) {
    throw new Error('An Ollama endpoint and model are required');
  }
  const show = await fetchOllamaShow(model, provider);
  const thinking = show?.thinking;
  return thinking && Array.isArray(thinking.values) ? {
    values: thinking.values.filter(value => typeof value === 'boolean' || (typeof value === 'string' && value.length > 0)),
    default: thinking.default
  } : null;
}

function parseOllamaModelInfo(show) {
  if (!show || typeof show !== 'object') return {};
  const modelInfo = show.model_info && typeof show.model_info === 'object' ? show.model_info : {};
  const architecture = typeof modelInfo['general.architecture'] === 'string'
    ? modelInfo['general.architecture']
    : '';
  let contextLength = architecture ? positiveNumber(modelInfo[`${architecture}.context_length`]) : null;
  if (contextLength == null) {
    for (const [key, value] of Object.entries(modelInfo)) {
      if (!/\.context_length$/.test(key) || /(?:vision|clip|projector|audio)/i.test(key)) continue;
      contextLength = positiveNumber(value);
      if (contextLength != null) break;
    }
  }
  const capabilities = Array.isArray(show.capabilities) ? show.capabilities.map(String) : null;
  const details = show.details && typeof show.details === 'object' ? show.details : {};
  const thinking = show.thinking && Array.isArray(show.thinking.values) ? {
    values: show.thinking.values.filter(value => typeof value === 'boolean' || (typeof value === 'string' && value.length > 0)),
    default: show.thinking.default
  } : null;
  return {
    contextLength,
    vision: capabilities ? capabilities.includes('vision') : null,
    tools: capabilities ? capabilities.includes('tools') : null,
    thinking,
    family: typeof details.family === 'string' ? details.family : null,
    parameterSize: typeof details.parameter_size === 'string' ? details.parameter_size : null,
    quantization: typeof details.quantization_level === 'string' ? details.quantization_level : null
  };
}

async function fetchOllamaModelInfo(model, provider) {
  const show = await fetchOllamaShow(model, provider);
  return parseOllamaModelInfo(show);
}

function parseLmStudioModelInfo(entry) {
  if (!entry || typeof entry !== 'object') return {};
  const type = typeof entry.type === 'string' ? entry.type.toLowerCase() : '';
  return {
    contextLength: positiveNumber(entry.max_context_length) ?? positiveNumber(entry.loaded_context_length),
    loadedContextLength: positiveNumber(entry.loaded_context_length),
    vision: type === 'vlm' ? true : (type === 'llm' ? false : null),
    family: typeof entry.arch === 'string' ? entry.arch : null,
    quantization: typeof entry.quantization === 'string' ? entry.quantization : null
  };
}

async function fetchLmStudioModelInfo(model, provider) {
  if (!provider?.endpoint) throw new Error('An LM Studio endpoint is required');
  try {
    const entry = await httpRequestJson(new URL(`/api/v0/models/${encodeURIComponent(model)}`, provider.endpoint), {
      timeoutMs: 3000,
      apiKey: provider.apiKey
    });
    return parseLmStudioModelInfo(entry);
  } catch (_) {
    const payload = await httpRequestJson(new URL('/api/v0/models', provider.endpoint), {
      timeoutMs: 3000,
      apiKey: provider.apiKey
    });
    const entries = Array.isArray(payload?.data) ? payload.data : [];
    const entry = entries.find(item => item?.id === model || item?.name === model);
    return parseLmStudioModelInfo(entry);
  }
}

async function fetchLlamaCppModelInfo(model, provider) {
  if (!provider?.endpoint) throw new Error('A Llama.cpp endpoint is required');
  const modelsPath = provider.modelsEndpoint || getProviderDefinition(provider.id)?.modelsEndpoint || '/v1/models';
  const [modelsResult, propsResult] = await Promise.allSettled([
    httpRequestJson(new URL(modelsPath, provider.endpoint), { timeoutMs: 3000, apiKey: provider.apiKey }),
    httpRequestJson(new URL('/props', provider.endpoint), { timeoutMs: 3000, apiKey: provider.apiKey })
  ]);
  if (modelsResult.status === 'rejected' && propsResult.status === 'rejected') {
    throw modelsResult.reason;
  }
  let contextLength = null;
  let loadedContextLength = null;
  let vision = null;
  let family = null;
  if (propsResult.status === 'fulfilled') {
    const props = propsResult.value || {};
    loadedContextLength = positiveNumber(props.default_generation_settings?.n_ctx) ?? positiveNumber(props.n_ctx);
    if (typeof props.modalities?.vision === 'boolean') vision = props.modalities.vision;
  }
  if (modelsResult.status === 'fulfilled') {
    const payload = modelsResult.value || {};
    const entries = Array.isArray(payload.data) ? payload.data
      : (Array.isArray(payload.models) ? payload.models : []);
    const entry = entries.find(item => (item?.id || item?.model || item?.name) === model) || {};
    const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta : {};
    contextLength = positiveNumber(meta.n_ctx_train) ?? positiveNumber(entry.n_ctx_train) ?? positiveNumber(entry.context_length);
    family = typeof meta.general?.architecture === 'string'
      ? meta.general.architecture
      : (typeof meta.architecture === 'string' ? meta.architecture : null);
    if (typeof meta.vision === 'boolean' && vision == null) vision = meta.vision;
  }
  if (contextLength == null && loadedContextLength != null) contextLength = loadedContextLength;
  return { contextLength, loadedContextLength, vision, family };
}

async function fetchVllmModelInfo(model, provider) {
  if (!provider?.endpoint) throw new Error('A vLLM endpoint is required');
  const modelsPath = provider.modelsEndpoint || getProviderDefinition(provider.id)?.modelsEndpoint || '/v1/models';
  const payload = await httpRequestJson(new URL(modelsPath, provider.endpoint), {
    timeoutMs: 4000,
    apiKey: provider.apiKey
  });
  const entries = Array.isArray(payload?.data) ? payload.data
    : (Array.isArray(payload?.models) ? payload.models : []);
  const entry = entries.find(item => (item?.id || item?.model || item?.name) === model) || {};
  return {
    contextLength: positiveNumber(entry.max_model_len) ?? positiveNumber(entry.context_length) ?? positiveNumber(entry.max_context_length),
    maxOutputTokens: positiveNumber(entry.max_tokens) ?? positiveNumber(entry.max_output_tokens),
    vision: typeof entry.vision === 'boolean' ? entry.vision : null,
    tools: typeof entry.tools === 'boolean' ? entry.tools : null,
    family: typeof entry.architecture === 'string' ? entry.architecture : null,
    quantization: typeof entry.quantization === 'string' ? entry.quantization : null
  };
}

function parseOpenRouterModelInfo(entry) {
  if (!entry || typeof entry !== 'object') return {};
  const modalities = Array.isArray(entry.architecture?.input_modalities)
    ? entry.architecture.input_modalities.map(String)
    : null;
  const parameters = Array.isArray(entry.supported_parameters)
    ? entry.supported_parameters.map(String)
    : null;
  return {
    contextLength: positiveNumber(entry.context_length) ?? positiveNumber(entry.top_provider?.context_length),
    maxOutputTokens: positiveNumber(entry.top_provider?.max_completion_tokens),
    vision: modalities ? modalities.includes('image') : null,
    tools: parameters ? parameters.includes('tools') : null,
    family: typeof entry.architecture?.modality === 'string' ? entry.architecture.modality : null,
    quantization: typeof entry.quantization === 'string' ? entry.quantization : null
  };
}

async function fetchOpenRouterModelInfo(model, provider) {
  if (!provider?.endpoint) throw new Error('An OpenRouter endpoint is required');
  const modelsPath = provider.modelsEndpoint || '/api/v1/models';
  const payload = await httpRequestJson(new URL(modelsPath, provider.endpoint), {
    timeoutMs: 5000,
    apiKey: provider.apiKey,
    headers: { 'HTTP-Referer': 'https://cohira.local', 'X-Title': 'Cohira' }
  });
  const entries = Array.isArray(payload?.data) ? payload.data : [];
  const entry = entries.find(item => item?.id === model || item?.canonical_slug === model);
  return parseOpenRouterModelInfo(entry);
}

async function fetchOpenAICompatibleModelInfo(model, provider) {
  if (!provider?.endpoint) throw new Error('A provider endpoint is required');
  const modelsPath = provider.modelsEndpoint || getProviderDefinition(provider.id)?.modelsEndpoint || '/v1/models';
  const payload = await httpRequestJson(new URL(modelsPath, provider.endpoint), {
    timeoutMs: 4000,
    apiKey: provider.apiKey
  });
  const entries = Array.isArray(payload?.data) ? payload.data
    : (Array.isArray(payload?.models) ? payload.models : []);
  const entry = entries.find(item => (item?.id || item?.model || item?.name) === model);
  if (!entry) return {};
  const modalities = Array.isArray(entry.architecture?.input_modalities)
    ? entry.architecture.input_modalities.map(String)
    : (Array.isArray(entry.modalities) ? entry.modalities.map(String) : null);
  const parameters = Array.isArray(entry.supported_parameters) ? entry.supported_parameters.map(String) : null;
  return {
    contextLength: positiveNumber(entry.max_model_len) ?? positiveNumber(entry.context_length) ??
      positiveNumber(entry.max_context_length) ?? positiveNumber(entry.context_window) ??
      positiveNumber(entry.max_position_embeddings),
    maxOutputTokens: positiveNumber(entry.max_completion_tokens) ?? positiveNumber(entry.max_output_tokens),
    vision: modalities ? modalities.includes('image') : null,
    tools: parameters ? parameters.includes('tools') : null,
    family: typeof entry.architecture === 'string' ? entry.architecture
      : (typeof entry.arch === 'string' ? entry.arch : null),
    quantization: typeof entry.quantization === 'string' ? entry.quantization : null
  };
}

async function fetchCohiraLocalModelInfo(model, provider, options = {}) {
  const localModelCatalog = require('./localModelCatalog');
  return localModelCatalog.readLocalModelInfo(model, { roots: options.roots });
}

function modelInfoAdapterFor(provider) {
  if (!provider) return null;
  switch (provider.id) {
    case 'ollama': return fetchOllamaModelInfo;
    case 'lmstudio': return fetchLmStudioModelInfo;
    case 'llama_cpp': return fetchLlamaCppModelInfo;
    case 'vllm': return fetchVllmModelInfo;
    case 'openrouter': return fetchOpenRouterModelInfo;
    case 'cohira-local': return fetchCohiraLocalModelInfo;
    default:
      if (provider.apiFormat === 'managed-local') return fetchCohiraLocalModelInfo;
      if (provider.apiFormat === 'openai-compatible') return fetchOpenAICompatibleModelInfo;
      return null;
  }
}

function emptyModelInfo(providerId, model) {
  return {
    providerId,
    model,
    contextLength: null,
    loadedContextLength: null,
    maxOutputTokens: null,
    vision: null,
    tools: null,
    thinking: null,
    family: null,
    parameterSize: null,
    quantization: null,
    source: providerId,
    error: null
  };
}

async function getModelInfo(providerId, model, options = {}) {
  const normalizedId = normalizeProviderId(providerId) || providerId;
  const provider = getProvider(normalizedId);
  if (!provider) {
    throw wrap(new Error(`Provider not found: ${providerId}`), codes.PROVIDER_NOT_FOUND, { providerId });
  }
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('A model is required');
  }
  const modelName = model.trim();
  const roots = Array.isArray(options.roots) ? options.roots.filter(Boolean) : [];
  const rootsKey = normalizedId === 'cohira-local' && roots.length ? `::roots=${roots.join('|')}` : '';
  const cacheKey = `${normalizedId}::${modelName}${rootsKey}`;
  const now = Date.now();
  const cached = modelInfoCache.get(cacheKey);
  if (!options.refresh && cached && cached.expiresAt > now) {
    return cached.info;
  }
  const info = emptyModelInfo(normalizedId, modelName);
  let found = false;
  try {
    const adapter = modelInfoAdapterFor(provider);
    if (adapter) {
      const partial = await adapter(modelName, provider, { ...options, roots });
      if (partial) {
        found = true;
        Object.assign(info, partial, { providerId: normalizedId, model: modelName, source: normalizedId });
      }
    }
  } catch (err) {
    info.error = err?.message || String(err);
    logger.debug({ providerId: normalizedId, model: modelName, err: info.error }, '[Provider] Model info lookup failed');
  }
  const ttl = info.error || !found ? MODEL_INFO_FAILURE_TTL_MS : MODEL_INFO_CACHE_TTL_MS;
  modelInfoCache.set(cacheKey, { info, expiresAt: now + ttl });
  return info;
}

function clearModelInfoCache(providerId) {
  if (!providerId) {
    modelInfoCache.clear();
    return;
  }
  const normalizedId = normalizeProviderId(providerId) || providerId;
  for (const key of Array.from(modelInfoCache.keys())) {
    if (key.startsWith(`${normalizedId}::`)) modelInfoCache.delete(key);
  }
}

/**
 * Fetch models from providers
 * Retries with exponential backoff on transient network failures.
 * @param {Object} provider
 * @returns {Promise<Array>}
 */
async function fetchModels(provider) {
   return withRetry(async () => {
      return new Promise((resolve, reject) => {
        const modelPath = provider.modelsEndpoint || getProviderDefinition(provider.id)?.modelsEndpoint || '/v1/models';
        const url = new URL(modelPath, provider.endpoint);
        const useHttps = url.protocol === 'https:';

        const options = {
          hostname: url.hostname,
          port: url.port || (useHttps ? 443 : 80),
          path: url.pathname + (url.search || ''),
          method: 'GET',
          timeout: 5000,
          headers: {}
        };

        // Add API key header for providers that require it
        if (provider.apiKey) {
          if (provider.id === 'anthropic') {
            options.headers['x-api-key'] = provider.apiKey;
            options.headers['anthropic-version'] = '2023-06-01';
          } else {
            options.headers['Authorization'] = `Bearer ${provider.apiKey}`;
          }
        }

        // Add OpenRouter-specific headers
        if (provider.id === 'openrouter') {
          options.headers['HTTP-Referer'] = 'https://cohira.local';
          options.headers['X-Title'] = 'Cohira';
        }

        const req = (useHttps ? https : http).request(options, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.models && Array.isArray(parsed.models)) {
                // Ollama format
                const modelNames = parsed.models.map(m => m.name || m.model || m.id).filter(Boolean);
                resolve(modelNames);
              } else if (parsed.data && Array.isArray(parsed.data)) {
                // OpenAI-compatible format (LM Studio, vLLM, OpenAI API, OpenAI, OpenRouter)
                const modelNames = parsed.data.map(m => m.id || m.model || m.name).filter(Boolean);
                resolve(modelNames);
              } else {
                resolve([]);
              }
            } catch (err) {
              logger.error({ err: err.message }, `[Provider] Error parsing models response`);
              reject(wrap(err, codes.JSON_PARSE_ERROR, { endpoint: provider.endpoint }));
            }
          });
        });

        req.on('error', (err) => {
          logger.error({ endpoint: provider.endpoint, err: err.message }, `[Provider] Error fetching models`);
          reject(wrap(err, codes.PROVIDER_UNREACHABLE, { endpoint: provider.endpoint }));
        });

        req.on('timeout', () => {
          req.destroy();
          reject(wrap(new Error('Request timed out'), codes.CONNECTION_TIMEOUT, { endpoint: provider.endpoint }));
        });

        req.end();
      });
}, {
      maxRetries: 2,
      backoffMs: 1000,
      timeoutMs: 10000,
      operation: `fetchModels/${provider.id}`,
    });
  }

/**
 * Update or register a custom provider
 * @param {string} providerId
 * @param {Object} config
 */
function updateProvider(providerId, config) {
  const normalizedId = normalizeProviderId(providerId);
  if (!normalizedId) {
    logger.warn({ providerId }, '[Provider] Ignored invalid provider update');
    return null;
  }

  const normalizedConfig = normalizeProviderConfig(normalizedId, config);

  if (!providers[normalizedId]) {
    logger.warn({ providerId, normalizedId }, '[Provider] Ignored update for unknown provider');
    return null;
  }

  Object.assign(providers[normalizedId], normalizedConfig);
  clearModelInfoCache(normalizedId);
  emitter.emit('provider-updated', normalizedId);
  return providers[normalizedId];
}

/**
 * Validate provider configuration
 * @param {string} providerId
 * @param {Object} config
 * @returns {Object} { valid, errors }
 */
function validateProviderConfig(providerId, config) {
  const errors = [];

  if (!providerId) {
    errors.push('Provider ID is required');
  }

  if (config.endpoint && !config.endpoint.startsWith('http')) {
    errors.push('Endpoint must start with http:// or https://');
  }

  if (config.models && !Array.isArray(config.models)) {
    errors.push('Models must be an array');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

// ============================================
// PROVIDER DEFAULT SETTINGS MANAGEMENT
// ============================================

/**
 * Get default settings for a provider
 * @param {string} providerId
 * @returns {Object} Default settings for the provider
 */
function getProviderDefaultSettings(providerId) {
  return providerDefaultSettings[providerId] || {};
}

/**
 * Set default settings for a provider
 * @param {string} providerId
 * @param {Object} settings - Settings to save (temperature, maxTokens, numCtx, chatMode, systemPrompt, etc.)
 */
function setProviderDefaultSettings(providerId, settings) {
  if (!providerDefaultSettings[providerId]) {
    providerDefaultSettings[providerId] = {};
  }
  Object.assign(providerDefaultSettings[providerId], settings);
  emitter.emit('provider-defaults-changed', providerId, providerDefaultSettings[providerId]);
}

/**
 * Get all provider default settings
 * @returns {Object} All provider default settings
 */
function getAllProviderDefaultSettings() {
  return { ...providerDefaultSettings };
}

/**
 * Load all provider default settings (called on startup)
 * @param {Object} settings - Settings loaded from disk
 */
function loadProviderDefaultSettings(settings) {
  Object.assign(providerDefaultSettings, settings);
}

// ============================================
// PROVIDER STATE MANAGEMENT
// ============================================

function setProviderState(providerId, state) {
  providerStates.set(providerId, {
    ...providerStates.get(providerId),
    ...state,
    updatedAt: Date.now()
  });
  emitter.emit('provider-state-changed', providerId, state);
}

function getProviderState(providerId) {
  return providerStates.get(providerId) || {};
}

// ============================================
// EVENTS
// ============================================

function onProviderUpdated(callback) {
  emitter.on('provider-updated', callback);
  return () => emitter.off('provider-updated', callback);
}

function onProviderStateChanged(callback) {
  emitter.on('provider-state-changed', callback);
  return () => emitter.off('provider-state-changed', callback);
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  // Provider configurations
  getProvider,
  listProviders,
  listModels,
  getModelInfo,
  clearModelInfoCache,
  getOllamaThinking,
  updateProvider,
  normalizeProviderId,
  validateProviderConfig,

  // Provider default settings
  getProviderDefaultSettings,
  setProviderDefaultSettings,
  getAllProviderDefaultSettings,
  loadProviderDefaultSettings,

  // Provider state
  setProviderState,
  getProviderState,

  // Events
  onProviderUpdated,
  onProviderStateChanged,

  // Internal for testing/debugging
  _providers: providers,
  _providerStates: providerStates
};
