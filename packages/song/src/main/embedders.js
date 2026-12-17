/**
 * @file Embedding providers.
 * @description Pluggable embedding system with real model support.
 * Providers: Ollama, LM Studio, Fallback (hash-based).
 */

// ============================================
//   - async embed(text) → number[]
//   - async embedBatch(texts) → number[][]
//   - dimension getter
//

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');
const { codes, result, wrap } = require('./errorCodes');

// ============================================
// FALLBACK EMBEDDER (existing sin/cos hash)
// ============================================

/**
 * Hash-based fallback embedder — zero semantic meaning,
 * but keeps the system running when no provider is available.
 * WARNING: Results are deterministic but semantically meaningless.
 * RAG results will be effectively random. Use only as last resort.
 */
class FallbackEmbedder {
  constructor() {
    this._dimension = 384;
    this._warned = false;
  }

  get dimension() {
    return this._dimension;
  }

  async embed(text) {
    if (!this._warned) {
      this._warned = true;
      logger.warn('[Embedder] Using FallbackEmbedder — embeddings are semantically meaningless. RAG results will be unreliable. Configure Ollama or LM Studio for real embeddings.');
    }
    const embedding = new Array(this._dimension).fill(0);
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    for (let i = 0; i < this._dimension; i++) {
      const h = ((hash * (i + 1) * 7) ^ (i * 13)) / 1000;
      embedding[i] = (Math.sin(h) + Math.cos(h * 2)) / 2;
    }
    const magnitude = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    return embedding.map(val => val / magnitude);
  }

  async embedBatch(texts) {
    const embeddings = [];
    for (const text of texts) {
      embeddings.push(await this.embed(text));
    }
    return embeddings;
  }
}

// ============================================
// OLLAMA EMBEDDER
// ============================================

/**
 * Calls Ollama's /api/embeddings endpoint.
 * Request:  POST { model, input }
 * Response: { embedding: [...] }
 */
class OllamaEmbedder {
  constructor(config = {}) {
    this.endpoint = config.endpoint || 'http://localhost:11434';
    this.model = config.model || 'nomic-embed-text';
    this._dimension = null; // discovered at runtime
  }

  get dimension() {
    return this._dimension;
  }

  /**
   * Make an HTTP POST to Ollama's embeddings API.
   */
  _request(body) {
    return new Promise((resolve, reject) => {
      const url = new URL('/api/embeddings', this.endpoint);
      const isHttps = url.protocol === 'https:';
      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        timeout: 30000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      };

      const req = (isHttps ? https : http).request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if (res.statusCode >= 400) {
            reject(wrap(new Error(`Ollama returned ${res.statusCode}: ${data}`), codes.PROVIDER_UNREACHABLE, { endpoint: this.endpoint }));
            return;
          }
          try {
            const parsed = JSON.parse(data);
            resolve(parsed);
          } catch (err) {
            reject(wrap(err, codes.JSON_PARSE_ERROR, { endpoint: this.endpoint }));
          }
        });
      });

      req.on('error', err => {
        reject(wrap(err, codes.CONNECTION_TIMEOUT, { endpoint: this.endpoint }));
      });

      req.on('timeout', () => {
        req.destroy();
        reject(wrap(new Error('Request timed out'), codes.CONNECTION_TIMEOUT, { endpoint: this.endpoint }));
      });

      req.write(body);
      req.end();
    });
  }

  async embed(text) {
    if (!text || text.trim().length === 0) {
      throw new Error('Cannot embed empty text');
    }
    const body = JSON.stringify({ model: this.model, input: text });
    const response = await this._request(body);
    if (!response.embedding) {
      throw new Error('Unexpected Ollama response: missing embedding field');
    }
    if (this._dimension === null) {
      this._dimension = response.embedding.length;
      logger.info({ dimension: this._dimension, model: this.model }, '[Embedder] Discovered embedding dimension');
    }
    return response.embedding;
  }

  async embedBatch(texts) {
    const embeddings = [];
    for (const text of texts) {
      embeddings.push(await this.embed(text));
    }
    return embeddings;
  }

  /**
   * Test connectivity by sending a short probe.
   * @returns {Promise<{ok: boolean, dimension?: number, error?: string}>}
   */
  async testConnection() {
    try {
      const emb = await this.embed('connection test');
      return { ok: true, dimension: emb.length };
    } catch (err) {
      logger.error({ err: err.message }, '[Embedder] Ollama connection test failed');
      return { ok: false, error: err.message };
    }
  }
}

// ============================================
// LM STUDIO EMBEDDER
// ============================================

/**
 * Calls LM Studio's OpenAI-compatible /v1/embeddings endpoint.
 * Request:  POST { model, input }
 * Response: { data: [{ embedding: [...], index: 0 }] }
 */
class LMStudioEmbedder {
  constructor(config = {}) {
    this.endpoint = config.endpoint || 'http://localhost:1234';
    this.model = config.model || 'nomic-embed-text';
    this._dimension = null; // discovered at runtime
  }

  get dimension() {
    return this._dimension;
  }

  _request(body) {
    return new Promise((resolve, reject) => {
      const url = new URL('/v1/embeddings', this.endpoint);
      const isHttps = url.protocol === 'https:';
      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        timeout: 30000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      };

      const req = (isHttps ? https : http).request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if (res.statusCode >= 400) {
            reject(wrap(new Error(`LM Studio returned ${res.statusCode}: ${data}`), codes.PROVIDER_UNREACHABLE, { endpoint: this.endpoint }));
            return;
          }
          try {
            const parsed = JSON.parse(data);
            resolve(parsed);
          } catch (err) {
            reject(wrap(err, codes.JSON_PARSE_ERROR, { endpoint: this.endpoint }));
          }
        });
      });

      req.on('error', err => {
        reject(wrap(err, codes.CONNECTION_TIMEOUT, { endpoint: this.endpoint }));
      });

      req.on('timeout', () => {
        req.destroy();
        reject(wrap(new Error('Request timed out'), codes.CONNECTION_TIMEOUT, { endpoint: this.endpoint }));
      });

      req.write(body);
      req.end();
    });
  }

  async embed(text) {
    if (!text || text.trim().length === 0) {
      throw new Error('Cannot embed empty text');
    }
    const body = JSON.stringify({ model: this.model, input: text });
    const response = await this._request(body);
    if (!response.data || !Array.isArray(response.data) || response.data.length === 0) {
      throw new Error('Unexpected LM Studio response: missing data array');
    }
    const embedding = response.data[0].embedding;
    if (!embedding) {
      throw new Error('Unexpected LM Studio response: missing embedding in data[0]');
    }
    if (this._dimension === null) {
      this._dimension = embedding.length;
      logger.info({ dimension: this._dimension, model: this.model }, '[Embedder] Discovered embedding dimension');
    }
    return embedding;
  }

  async embedBatch(texts) {
    const embeddings = [];
    for (const text of texts) {
      embeddings.push(await this.embed(text));
    }
    return embeddings;
  }

  /**
   * Test connectivity by sending a short probe.
   * @returns {Promise<{ok: boolean, dimension?: number, error?: string}>}
   */
  async testConnection() {
    try {
      const emb = await this.embed('connection test');
      return { ok: true, dimension: emb.length };
    } catch (err) {
      logger.error({ err: err.message }, '[Embedder] LM Studio connection test failed');
      return { ok: false, error: err.message };
    }
  }
}

// ============================================
// EMBEDDER MANAGER
// ============================================

/**
 * Central manager for embedding configuration and provider selection.
 *
 * Config schema (stored in userData/embedder.json):
 * {
 *   "provider": "ollama" | "lmstudio" | "none",
 *   "endpoint": "http://localhost:11434",
 *   "model": "nomic-embed-text",
 *   "dimension": 768
 * }
 */
class EmbedderManager {
  constructor() {
    this._configPath = null;
    this._config = {
      provider: 'none',
      endpoint: '',
      model: 'nomic-embed-text',
      dimension: null
    };
    this._instance = null;
  }

  /**
   * Initialize the manager with a userData path.
   * Loads persisted config if it exists.
   */
  init(userDataPath) {
    this._configPath = path.join(userDataPath, 'embedder.json');
    this._loadConfig();
    this._createInstance();
    logger.info({ config: this._config }, '[Embedder] Manager initialized');
  }

  /**
   * Get the currently configured embedder instance.
   * Always returns something — falls back to hash-based if needed.
   */
  getEmbedder() {
    if (!this._instance) {
      this._createInstance();
    }
    return this._instance;
  }

  /**
   * Read current configuration.
   */
  getConfig() {
    return { ...this._config };
  }

  /**
   * Update and persist configuration. Recreates the embedder instance.
   * @param {Object} updates — partial config object
   */
  setConfig(updates) {
    Object.assign(this._config, updates);
    this._saveConfig();
    this._createInstance();
    logger.info({ config: this._config }, '[Embedder] Configuration updated');
  }

  /**
   * Test the configured provider connection.
   * Falls back gracefully if no provider is reachable.
   */
  async testConnection() {
    const embedder = this.getEmbedder();
    if (embedder instanceof FallbackEmbedder) {
      return { ok: true, provider: 'none', note: 'Using fallback hash-based embedder' };
    }
    return embedder.testConnection();
  }

  /**
   * Fetch available models from the configured provider.
   * Uses the provider's model listing API.
   */
  async fetchModels() {
    const embedder = this.getEmbedder();
    if (embedder instanceof FallbackEmbedder) {
      return [];
    }
    const url = new URL('/api/tags', embedder.endpoint);
    const isHttps = url.protocol === 'https:';
    const options = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname,
      method: 'GET',
      timeout: 5000
    };
    return new Promise((resolve, reject) => {
      const req = (isHttps ? https : http).request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if (res.statusCode >= 400) {
            reject(new Error(`Provider returned ${res.statusCode}`));
            return;
          }
          try {
            const parsed = JSON.parse(data);
            // Handle both Ollama format ({models: [...]}) and OpenAI format ({data: [...]})
            if (parsed.models && Array.isArray(parsed.models)) {
              resolve(parsed.models.map(m => m.name || m.id).filter(Boolean));
            } else if (parsed.data && Array.isArray(parsed.data)) {
              resolve(parsed.data.map(m => m.id || m.name).filter(Boolean));
            } else {
              resolve([]);
            }
          } catch (err) {
            reject(err);
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
      req.end();
    });
  }

  // -- Private methods --

  _loadConfig() {
    if (!this._configPath || !fs.existsSync(this._configPath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this._configPath, 'utf8');
      const saved = JSON.parse(raw);
      Object.assign(this._config, saved);
      logger.info({ config: this._config }, '[Embedder] Loaded persisted config');
    } catch (err) {
      logger.warn({ err: err.message }, '[Embedder] Failed to load config, using defaults');
    }
  }

  _saveConfig() {
    if (!this._configPath) return;
    try {
      const dir = path.dirname(this._configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this._configPath, JSON.stringify(this._config, null, 2), 'utf8');
    } catch (err) {
      logger.error({ err: err.message }, '[Embedder] Failed to save config');
    }
  }

  _createInstance() {
    switch (this._config.provider) {
      case 'ollama':
        this._instance = new OllamaEmbedder({
          endpoint: this._config.endpoint || 'http://localhost:11434',
          model: this._config.model || 'nomic-embed-text'
        });
        break;
      case 'lmstudio':
        this._instance = new LMStudioEmbedder({
          endpoint: this._config.endpoint || 'http://localhost:1234',
          model: this._config.model || 'nomic-embed-text'
        });
        break;
      default:
        this._instance = new FallbackEmbedder();
    }
  }
}

// ============================================
// EXPORTS
// ============================================

const embedderManager = new EmbedderManager();

module.exports = {
  EmbedderManager,
  OllamaEmbedder,
  LMStudioEmbedder,
  FallbackEmbedder,
  embedderManager
};
