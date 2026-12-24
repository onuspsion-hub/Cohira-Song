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

async function getOllamaThinking(model, provider = getProvider('ollama')) {
  if (!provider?.endpoint || typeof model !== 'string' || !model.trim()) {
    throw new Error('An Ollama endpoint and model are required');
  }
  const url = new URL('/api/show', provider.endpoint);
  const client = url.protocol === 'https:' ? https : http;
  const body = JSON.stringify({ model });
  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method: 'POST',
      timeout: 5000,
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {})
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Ollama model information returned ${res.statusCode}`));
          return;
        }
        try {
          const thinking = JSON.parse(data).thinking;
          resolve(thinking && Array.isArray(thinking.values) ? {
            values: thinking.values.filter(value => typeof value === 'boolean' || (typeof value === 'string' && value.length > 0)),
            default: thinking.default
          } : null);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Ollama model information timed out')));
    req.end(body);
  });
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
