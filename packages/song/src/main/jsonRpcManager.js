/**
 * @file JSON-RPC Manager.
 * @description Core JSON-RPC client manager for connecting to generic JSON-RPC 2.0
 * endpoints, discovering methods, and executing tool calls. Supports Bearer token auth.
 */

const { EventEmitter } = require('events');
const { logger } = require('./logger');
const jsonRpcState = require('./jsonRpcState');
const eventBus = require('./eventBus');
const codeview = require('./codeview');
const { WebSocket } = require('ws');

// Results larger than this (in characters) are stashed into a CodeView
// workspace instead of being returned inline, so a single tool call can't
// blow up the model's context window.
const MAX_INLINE_RESULT_CHARS = 8000;

// ============================================================================
// JSON-RPC MANAGER
// ============================================================================

class JsonRpcManager extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);

    /**
     * Map of endpointId -> { client, status, methods, config, connectionError }
     * @type {Map<string, Object>}
     */
    this._endpoints = new Map();

    /**
     * Map of endpointId -> endpoint configuration
     * @type {Map<string, Object>}
     */
    this._configs = new Map();

    /**
     * Map of endpointId -> discovered methods
     * @type {Map<string, Array<Object>>}
     */
    this._methods = new Map();

    /**
     * Map of endpointId -> connection error message
     * @type {Map<string, string>}
     */
    this._errors = new Map();

    /**
     * Map of endpointId -> reconnect timer
     * @type {Map<string, Timeout>}
     */
    this._reconnectTimers = new Map();

    /**
     * Map of endpointId -> WebSocket connection
     * @type {Map<string, WebSocket>}
     */
    this._wsConnections = new Map();

    /**
     * Map of endpointId -> Set of active subscription method names
     * @type {Map<string, Set<string>>}
     */
    this._subscriptions = new Map();

    /**
     * Map of endpointId -> whether endpoint supports WebSocket transport
     * @type {Map<string, boolean>}
     */
    this._supportsWebSocket = new Map();
  }

  /**
   * Initialize manager from persisted state.
   *
   * Endpoints are NOT auto-connected here. They connect lazily when their tool
   * is actually launched (see toolManager.handleLaunch → connectEndpoint), so
   * installed-but-not-running tools don't spam "Connection failed" + reconnect
   * loops at startup.
   */
  async init() {
    const configs = jsonRpcState.loadConfigs();
    for (const config of configs) {
      this._configs.set(config.id, config);
    }
    logger.info({ count: configs.length }, '[JsonRpcManager] Initialized (lazy connect on tool launch)');
  }

  /**
   * Shutdown all connections.
   */
  shutdown() {
    for (const [endpointId, timer] of this._reconnectTimers.entries()) {
      clearTimeout(timer);
    }
    this._reconnectTimers.clear();

    // Close all WebSocket connections
    for (const [endpointId, ws] of this._wsConnections.entries()) {
      try { ws.close(); } catch (_) {}
    }
    this._wsConnections.clear();
    this._subscriptions.clear();
    this._supportsWebSocket.clear();

    for (const endpointId of this._endpoints.keys()) {
      this._setConnectionStatus(endpointId, 'disconnected');
    }
    this._endpoints.clear();
    this._methods.clear();
    this._errors.clear();
  }

  // ════════════════════════════════════════════════════════════
  //  CONFIG CRUD
  // ════════════════════════════════════════════════════════════

  /**
   * Register a new JSON-RPC endpoint.
   * @param {Object} config
   * @returns {{success: boolean, error?: string}}
   */
  addEndpoint(config) {
    try {
      if (!config.id || typeof config.id !== 'string') {
        return { success: false, error: 'Endpoint ID is required' };
      }
      if (!config.name || typeof config.name !== 'string') {
        return { success: false, error: 'Endpoint name is required' };
      }
      if (!config.url || typeof config.url !== 'string') {
        return { success: false, error: 'URL is required' };
      }

      // Normalize config
      const normalized = {
        id: config.id,
        name: config.name,
        url: config.url,
        token: config.token || '',
        headers: config.headers || {},
        methods: config.methods || [],
        enabled: config.enabled !== false,
        autoConnect: config.autoConnect !== false,
        ...(config.toolId ? { toolId: config.toolId } : {}),
        createdAt: Date.now()
      };

      jsonRpcState.saveConfigs([...Array.from(this._configs.values()).filter(item => item.id !== normalized.id), normalized]);
      this._configs.set(normalized.id, normalized);

      logger.info({ endpointId: normalized.id, name: normalized.name }, '[JsonRpcManager] Endpoint added');
      this.emit('endpoint-added', normalized);

      // Auto-connect if enabled
      if (normalized.enabled && normalized.autoConnect) {
        this.connectEndpoint(normalized.id).catch(err => {
          logger.warn({ endpointId: normalized.id, err: err.message }, '[JsonRpcManager] Auto-connect failed after add');
        });
      }

      return { success: true };
    } catch (err) {
      logger.error({ err }, '[JsonRpcManager] Failed to add endpoint');
      return { success: false, error: err.message };
    }
  }

  /**
   * Remove a JSON-RPC endpoint configuration.
   * @param {string} endpointId
   * @returns {{success: boolean, error?: string}}
   */
  async removeEndpoint(endpointId) {
    try {
      await this.disconnectEndpoint(endpointId);
      jsonRpcState.saveConfigs(Array.from(this._configs.values()).filter(item => item.id !== endpointId));
      this._configs.delete(endpointId);

      logger.info({ endpointId }, '[JsonRpcManager] Endpoint removed');
      this.emit('endpoint-removed', endpointId);

      return { success: true };
    } catch (err) {
      logger.error({ endpointId, err }, '[JsonRpcManager] Failed to remove endpoint');
      return { success: false, error: err.message };
    }
  }

  /**
   * Update an existing JSON-RPC endpoint configuration.
   * @param {string} endpointId
   * @param {Object} updates - Partial config updates
   * @returns {{success: boolean, error?: string}}
   */
  async updateEndpoint(endpointId, updates) {
    try {
      const existing = this._configs.get(endpointId);
      if (!existing) {
        return { success: false, error: `Endpoint "${endpointId}" not found` };
      }

      const wasConnected = this.isConnected(endpointId);

      // Disconnect if connection params changed
      const connectionParamsChanged =
        updates.url && updates.url !== existing.url ||
        updates.token && updates.token !== existing.token ||
        (updates.headers && JSON.stringify(updates.headers) !== JSON.stringify(existing.headers));

      if (wasConnected && connectionParamsChanged) {
        await this.disconnectEndpoint(endpointId);
      }

      const updated = { ...existing, ...updates, id: endpointId };
      jsonRpcState.saveConfigs(Array.from(this._configs.values(), item => item.id === endpointId ? updated : item));
      this._configs.set(endpointId, updated);

      logger.info({ endpointId }, '[JsonRpcManager] Endpoint updated');
      this.emit('endpoint-updated', updated);

      // Re-connect if we disconnected and auto-connect is enabled
      if (connectionParamsChanged && updated.enabled && updated.autoConnect) {
        await this.connectEndpoint(endpointId);
      }

      return { success: true };
    } catch (err) {
      logger.error({ endpointId, err }, '[JsonRpcManager] Failed to update endpoint');
      return { success: false, error: err.message };
    }
  }

  /**
   * Get a single endpoint configuration.
   * @param {string} endpointId
   * @returns {Object|null}
   */
  getEndpoint(endpointId) {
    return this._publicConfig(this._configs.get(endpointId));
  }

  /**
   * Get all endpoint configurations with runtime status.
   * @returns {Array<Object>}
   */
  getAllEndpoints() {
    return Array.from(this._configs.values()).map(cfg => ({
      ...this._publicConfig(cfg),
      status: this.getEndpointStatus(cfg.id),
      error: this._errors.get(cfg.id) || null
    }));
  }

  _publicConfig(config) {
    if (!config) return null;
    const { token, ...rest } = config;
    return {
      ...rest,
      token: '',
      tokenConfigured: !!token || rest.tokenConfigured === true
    };
  }

  // ════════════════════════════════════════════════════════════
  //  CONNECTION LIFECYCLE
  // ════════════════════════════════════════════════════════════

  /**
   * Connect to a JSON-RPC endpoint and discover methods.
   * @param {string} endpointId
   * @returns {{success: boolean, error?: string, methods?: Array<Object>}}
   */
  async connectEndpoint(endpointId) {
    const config = this._configs.get(endpointId);
    if (!config) {
      return { success: false, error: `Endpoint "${endpointId}" not found` };
    }

    // Already connected
    if (this.isConnected(endpointId)) {
      return { success: true, methods: this._methods.get(endpointId) || [] };
    }

    this._setConnectionStatus(endpointId, 'connecting');
    this._errors.delete(endpointId);

    try {
      // Attempt rpc.discover
      let methods = [];
      const discoverResult = await this._callJsonRpc(config, 'rpc.discover', {});

      if (discoverResult.success && discoverResult.result && Array.isArray(discoverResult.result.methods)) {
        methods = discoverResult.result.methods.map(m => {
          // Handle both string arrays and object arrays
          if (typeof m === 'string') {
            return {
              name: m,
              description: m,
              schema: { type: 'object', properties: {}, required: [] }
            };
          }
          return {
            name: m.name,
            description: m.description || m.name,
            schema: m.params || m.schema || { type: 'object', properties: {}, required: [] }
          };
        });
        logger.info({ endpointId, methodCount: methods.length }, '[JsonRpcManager] Methods discovered via rpc.discover');
      } else {
        // Fall back to manually defined methods
        methods = (config.methods || []).map(m => ({
          name: m.name,
          description: m.description || m.name,
          schema: m.schema || { type: 'object', properties: {}, required: [] }
        }));
        logger.info({ endpointId, methodCount: methods.length }, '[JsonRpcManager] Using manually defined methods');
      }

      this._methods.set(endpointId, methods);

      // Detect WebSocket support from rpc.discover result
      if (discoverResult.result && discoverResult.result.transport) {
        const transports = Array.isArray(discoverResult.result.transport)
          ? discoverResult.result.transport
          : [discoverResult.result.transport];
        if (transports.some(t => t === 'websocket' || t === 'ws')) {
          this._supportsWebSocket.set(endpointId, true);
          logger.info({ endpointId }, '[JsonRpcManager] Endpoint supports WebSocket');
          // Open WebSocket connection
          this._createWebSocket(endpointId);
        }
      }

      this._setConnectionStatus(endpointId, 'connected');

      logger.info({ endpointId, methodCount: methods.length }, '[JsonRpcManager] Endpoint connected');
      this.emit('endpoint-connected', { endpointId, methodCount: methods.length });
      this.emit('tools-changed', this.getAllTools());

      return { success: true, methods };
    } catch (err) {
      this._setConnectionStatus(endpointId, 'error');
      this._errors.set(endpointId, err.message);

      logger.error({ endpointId, err: err.message }, '[JsonRpcManager] Connection failed');
      this.emit('endpoint-error', { endpointId, error: err.message });

      // Schedule reconnect
      this._scheduleReconnect(endpointId);

      return { success: false, error: err.message };
    }
  }

  /**
   * Disconnect from a JSON-RPC endpoint.
   * @param {string} endpointId
   * @returns {{success: boolean, error?: string}}
   */
  async disconnectEndpoint(endpointId) {
    try {
      const timer = this._reconnectTimers.get(endpointId);
      if (timer) {
        clearTimeout(timer);
        this._reconnectTimers.delete(endpointId);
      }

      // Close WebSocket if open
      const ws = this._wsConnections.get(endpointId);
      if (ws) {
        try { ws.close(); } catch (_) {}
        this._wsConnections.delete(endpointId);
      }
      this._subscriptions.delete(endpointId);

      this._methods.delete(endpointId);
      this._errors.delete(endpointId);
      this._setConnectionStatus(endpointId, 'disconnected');

      logger.info({ endpointId }, '[JsonRpcManager] Endpoint disconnected');
      this.emit('endpoint-disconnected', { endpointId });
      this.emit('tools-changed', this.getAllTools());

      return { success: true };
    } catch (err) {
      logger.error({ endpointId, err }, '[JsonRpcManager] Disconnect failed');
      return { success: false, error: err.message };
    }
  }

  /**
   * Test a JSON-RPC endpoint connection without persisting it.
   * @param {Object} config
   * @returns {{success: boolean, error?: string, methods?: Array<Object>}}
   */
  async testConnection(config) {
    try {
      const existing = config?.id ? this._configs.get(config.id) : null;
      const testConfig = existing && !config.token
        ? { ...config, token: existing.token || '' }
        : config;
      // Attempt rpc.discover
      let methods = [];
      const discoverResult = await this._callJsonRpc(testConfig, 'rpc.discover', {});

      if (discoverResult.success && discoverResult.result && Array.isArray(discoverResult.result.methods)) {
        methods = discoverResult.result.methods.map(m => {
          if (typeof m === 'string') {
            return {
              name: m,
              description: m,
              schema: { type: 'object', properties: {}, required: [] }
            };
          }
          return {
            name: m.name,
            description: m.description || m.name,
            schema: m.params || m.schema || { type: 'object', properties: {}, required: [] }
          };
        });
      } else {
        methods = (testConfig.methods || []).map(m => ({
          name: m.name,
          description: m.description || m.name,
          schema: m.schema || { type: 'object', properties: {}, required: [] }
        }));
      }

      return { success: true, methods };
    } catch (err) {
      logger.warn({ err: err.message }, '[JsonRpcManager] Test connection failed');
      return { success: false, error: err.message };
    }
  }

  // ════════════════════════════════════════════════════════════
  //  METHOD / TOOL OPERATIONS
  // ════════════════════════════════════════════════════════════

  /**
   * List methods from a specific endpoint or all endpoints.
   * @param {string} [endpointId] - Optional endpoint ID filter
   * @returns {Array<Object>} Methods with endpoint metadata
   */
  listMethods(endpointId) {
    if (endpointId) {
      const methods = this._methods.get(endpointId) || [];
      return methods.map(m => ({ ...m, endpointId }));
    }
    return this.getAllTools();
  }

  /**
   * Get all methods from all connected endpoints as flat array.
   * @returns {Array<Object>}
   */
  getAllTools() {
    const tools = [];
    for (const [endpointId, methods] of this._methods.entries()) {
      const config = this._configs.get(endpointId);
      for (const method of methods) {
        // Sanitize endpointId and method name for safe tool naming
        const safeEndpoint = endpointId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeMethod = method.name.replace(/[^a-zA-Z0-9_-]/g, '_');
        tools.push({
          ...method,
          endpointId,
          endpointName: config?.name || endpointId,
          songToolName: `jsonrpc_${safeEndpoint}__${safeMethod}`,
          originalMethodName: method.name  // Preserve original for execution
        });
      }
    }
    return tools;
  }

  // ════════════════════════════════════════════════════════════
  //  TOOL EXECUTION
  // ════════════════════════════════════════════════════════════

  /**
   * Execute a JSON-RPC method call.
   * @param {string} endpointId
   * @param {string} methodName
   * @param {Object} args
   * @returns {{success: boolean, result?: string, error?: string}}
   */
  async executeTool(endpointId, methodName, args, options = {}) {
    options.signal?.throwIfAborted();
    // Resolve sanitized endpointId back to original (e.g., Twx_Proxy → Twx Proxy)
    let originalEndpointId = endpointId;
    for (const [key] of this._configs.entries()) {
      const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (safe === endpointId) {
        originalEndpointId = key;
        break;
      }
    }

    const config = this._configs.get(originalEndpointId);
    if (!config) {
      return { success: false, error: `Endpoint "${endpointId}" not found` };
    }

    // Resolve sanitized method name back to original (e.g., mtc_getCapabilities → mtc.getCapabilities)
    const methods = this._methods.get(originalEndpointId) || [];
    const method = methods.find(m => {
      const safe = m.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      return safe === methodName;
    });
    const originalName = method ? method.name : methodName;

    logger.info({ endpointId: originalEndpointId, methodName: originalName, args }, '[JsonRpcManager] Executing JSON-RPC tool');

    try {
      // Route subscribe/unsubscribe through WebSocket subscription lifecycle
      if (originalName.toLowerCase().includes('subscribe')) {
        return await this.subscribe(originalEndpointId, originalName, args, options);
      }
      if (originalName.toLowerCase().includes('unsubscribe')) {
        return await this.unsubscribe(originalEndpointId, originalName, options);
      }

      const result = await this._callJsonRpc(config, originalName, args, options);
      options.signal?.throwIfAborted();
      if (!result.success) {
        return { success: false, error: result.error };
      }

      // Format result for LLM consumption
      let output = '';
      if (typeof result.result === 'string') {
        output = result.result;
      } else if (result.result !== undefined) {
        output = JSON.stringify(result.result, null, 2);
      } else {
        output = 'Success (no result)';
      }

      // If the result is large, stash it in a CodeView workspace so the model
      // can search/read it on demand instead of consuming the whole context.
      if (output.length > MAX_INLINE_RESULT_CHARS) {
        const wsName = `tool-result-${originalEndpointId}-${Date.now()}`;
        const opened = codeview.cv_open_in_memory(wsName, output);
        if (opened && opened.success) {
          const lineCount = opened.lineCount || 0;
          output = [
            `Result is ${output.length} characters (${lineCount} lines) — too large to inline.`,
            `It has been opened in CodeView workspace "${wsName}".`,
            `Use cv_find("${wsName}", "<pattern>") to search it, or cv_get_lines("${wsName}", start, end) to read a slice.`,
          ].join('\n');
        }
      }

      return { success: true, result: output };
    } catch (err) {
      options.signal?.throwIfAborted();
      logger.error({ endpointId, methodName, err: err.message }, '[JsonRpcManager] Tool execution failed');
      return { success: false, error: err.message };
    }
  }

  // ════════════════════════════════════════════════════════════
  //  STATUS QUERIES
  // ════════════════════════════════════════════════════════════

  /**
   * Check if an endpoint is connected.
   * @param {string} endpointId
   * @returns {boolean}
   */
  isConnected(endpointId) {
    const ep = this._endpoints.get(endpointId);
    return ep && ep.status === 'connected';
  }

  /**
   * Get connection status for an endpoint.
   * @param {string} endpointId
   * @returns {string} 'disconnected' | 'connecting' | 'connected' | 'error'
   */
  getEndpointStatus(endpointId) {
    const ep = this._endpoints.get(endpointId);
    if (ep) return ep.status;
    if (this._errors.has(endpointId)) return 'error';
    return 'disconnected';
  }

  // ════════════════════════════════════════════════════════════
  //  INTERNAL HELPERS
  // ════════════════════════════════════════════════════════════

  /**
   * Perform a JSON-RPC 2.0 HTTP POST call.
   * @private
   * @param {Object} config
   * @param {string} method
   * @param {Object} params
   * @returns {{success: boolean, result?: any, error?: string}}
   */
  async _callJsonRpc(config, method, params, options = {}) {
    options.signal?.throwIfAborted();
    const url = config.url;
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);

    const headers = {
      'Content-Type': 'application/json',
      ...(config.headers || {})
    };

    if (config.token) {
      headers['Authorization'] = `Bearer ${config.token}`;
    }

    const body = JSON.stringify({
      jsonrpc: '2.0',
      method,
      params: params || {},
      id
    });

    logger.debug({ url, method, id }, '[JsonRpcManager] Sending JSON-RPC request');

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${text || response.statusText}`);
    }

    const data = await response.json();

    if (data.error) {
      return {
        success: false,
        error: `JSON-RPC error ${data.error.code}: ${data.error.message}`
      };
    }

    return { success: true, result: data.result };
  }

  // ════════════════════════════════════════════════════════════
  //  WEBSOCKET & SUBSCRIPTION SUPPORT
  // ════════════════════════════════════════════════════════════

  /**
   * Derive WebSocket URL from HTTP URL.
   * @private
   */
  _deriveWsUrl(httpUrl) {
    return httpUrl
      .replace(/^https:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://');
  }

  /**
   * Open a WebSocket connection for push events.
   * @private
   */
  _createWebSocket(endpointId) {
    const config = this._configs.get(endpointId);
    if (!config) return;

    const wsUrl = this._deriveWsUrl(config.url);
    logger.info({ endpointId, wsUrl }, '[JsonRpcManager] Opening WebSocket');

    try {
      const wsOptions = {};
      if (config.token) {
        wsOptions.headers = { Authorization: `Bearer ${config.token}` };
      }
      const ws = new WebSocket(wsUrl, wsOptions);

      ws.on('open', () => {
        logger.info({ endpointId }, '[JsonRpcManager] WebSocket connected');
        this._wsConnections.set(endpointId, ws);
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          // If no 'id' field, it's a server push/notification
          if (!msg.id && msg.method) {
            logger.debug({ endpointId, method: msg.method }, '[JsonRpcManager] WebSocket push received');
            eventBus.pushEvent('jsonrpc', {
              endpointId,
              method: msg.method,
              params: msg.params || {}
            });
          }
        } catch (err) {
          logger.warn({ endpointId, err: err.message }, '[JsonRpcManager] Failed to parse WebSocket message');
        }
      });

      ws.on('close', (code, reason) => {
        logger.info({ endpointId, code, reason: reason?.toString() }, '[JsonRpcManager] WebSocket closed');
        this._wsConnections.delete(endpointId);
        // Reconnect WebSocket after delay
        setTimeout(() => {
          if (this.isConnected(endpointId)) {
            this._createWebSocket(endpointId);
          }
        }, 5000);
      });

      ws.on('error', (err) => {
        logger.warn({ endpointId, err: err.message }, '[JsonRpcManager] WebSocket error');
      });
    } catch (err) {
      logger.error({ endpointId, err: err.message }, '[JsonRpcManager] Failed to create WebSocket');
    }
  }

  /**
   * Subscribe to push events from an endpoint.
   * Called when the model invokes a subscribe tool (e.g., mtc.subscribe).
   * @param {string} endpointId
   * @param {string} method - The subscription method name
   * @param {Object} params - Subscription parameters
   * @returns {{success: boolean, error?: string}}
   */
  async subscribe(endpointId, method, params, options = {}) {
    options.signal?.throwIfAborted();
    const config = this._configs.get(endpointId);
    if (!config) {
      return { success: false, error: `Endpoint "${endpointId}" not found` };
    }

    // Ensure WebSocket is open
    if (!this._wsConnections.has(endpointId) && this._supportsWebSocket.get(endpointId)) {
      this._createWebSocket(endpointId);
      // Wait briefly for connection
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    options.signal?.throwIfAborted();

    const ws = this._wsConnections.get(endpointId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      // Fall back to HTTP POST for subscription
      logger.info({ endpointId, method }, '[JsonRpcManager] Subscribing via HTTP (no WebSocket)');
      const result = await this._callJsonRpc(config, method, params, options);
      if (result.success) {
        // Track subscription even for HTTP
        if (!this._subscriptions.has(endpointId)) {
          this._subscriptions.set(endpointId, new Set());
        }
        this._subscriptions.get(endpointId).add(method);
      }
      return result;
    }

    // Send subscription over WebSocket
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const request = JSON.stringify({
      jsonrpc: '2.0',
      method,
      params: params || {},
      id
    });

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        ws.removeListener('message', handler);
        options.signal?.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(options.signal.reason); };
      const timeout = setTimeout(() => {
        cleanup();
        resolve({ success: false, error: 'Subscription request timed out' });
      }, 10000);

      const handler = (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.id === id) {
            cleanup();
            if (msg.error) {
              resolve({ success: false, error: `JSON-RPC error ${msg.error.code}: ${msg.error.message}` });
            } else {
              // Track subscription
              if (!this._subscriptions.has(endpointId)) {
                this._subscriptions.set(endpointId, new Set());
              }
              this._subscriptions.get(endpointId).add(method);
              logger.info({ endpointId, method }, '[JsonRpcManager] Subscribed');
              resolve({ success: true, result: JSON.stringify(msg.result || 'Subscribed') });
            }
          }
        } catch (_) {}
      };

      ws.on('message', handler);
      options.signal?.addEventListener('abort', abort, { once: true });
      ws.send(request);
    });
  }

  /**
   * Unsubscribe from push events.
   * @param {string} endpointId
   * @param {string} method
   * @returns {{success: boolean, error?: string}}
   */
  async unsubscribe(endpointId, method, options = {}) {
    options.signal?.throwIfAborted();
    const config = this._configs.get(endpointId);
    if (!config) {
      return { success: false, error: `Endpoint "${endpointId}" not found` };
    }

    const subs = this._subscriptions.get(endpointId);
    if (subs) {
      subs.delete(method);
    }

    const ws = this._wsConnections.get(endpointId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      ws.send(JSON.stringify({
        jsonrpc: '2.0',
        method,
        params: {},
        id
      }));
    } else {
      await this._callJsonRpc(config, method, {}, options);
    }

    logger.info({ endpointId, method }, '[JsonRpcManager] Unsubscribed');
    return { success: true };
  }

  /**
   * Set connection status for an endpoint.
   * @private
   */
  _setConnectionStatus(endpointId, status) {
    const ep = this._endpoints.get(endpointId);
    if (ep) {
      ep.status = status;
    } else {
      this._endpoints.set(endpointId, { status, methods: [] });
    }
    this.emit('endpoint-status-changed', { endpointId, status });
  }

  /**
   * Schedule an automatic reconnect attempt.
   * @private
   */
  _scheduleReconnect(endpointId) {
    const config = this._configs.get(endpointId);
    if (!config || !config.enabled) return;

    const existing = this._reconnectTimers.get(endpointId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this._reconnectTimers.delete(endpointId);
      logger.info({ endpointId }, '[JsonRpcManager] Attempting reconnect...');
      this.connectEndpoint(endpointId).catch(err => {
        logger.warn({ endpointId, err: err.message }, '[JsonRpcManager] Reconnect failed');
      });
    }, 5000);

    this._reconnectTimers.set(endpointId, timer);
  }
}

// Singleton instance
const jsonRpcManager = new JsonRpcManager();

module.exports = jsonRpcManager;
