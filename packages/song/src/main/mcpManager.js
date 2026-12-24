/**
 * @file MCP Manager.
 * @description Core MCP client manager for connecting to MCP servers,
 * discovering tools, and executing tool calls. Supports stdio, SSE, and
 * streamable-HTTP transports.
 */

const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { logger } = require('./logger');
const { withRetry } = require('./retry');
const mcpState = require('./mcpState');
const eventBus = require('./eventBus');

// Resolve through the SDK package exports so source, pnpm workspaces, and
// packaged Electron bundles all load from their actual dependency location.
const { Client } = require('@modelcontextprotocol/sdk/client');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// ============================================================================
// COMMAND RESOLUTION
// ============================================================================

/**
 * Resolve a bare command name (e.g. "uvx") to an absolute path.
 *
 * Electron apps launched from a GUI do NOT inherit the user's shell PATH, so a
 * bare `uvx` in a stdio MCP config can fail with `spawn uvx ENOENT` even though
 * it works in a terminal. We resolve common launcher commands against a set of
 * well-known locations (plus the current PATH) so tool-declared stdio servers
 * keep working when SONG is started from the desktop.
 *
 * @param {string} command - The command to resolve.
 * @returns {string} The resolved command (absolute path if found, else the input).
 */
function getCommandCandidates(command, options = {}) {
  const platform = options.platform || process.platform;
  const homedir = options.homedir || os.homedir();
  const env = options.env || process.env;

  if (platform === 'win32') {
    const pathApi = path.win32;
    const pathext = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .filter(Boolean)
      .map(extension => extension.toLowerCase());
    const names = [command, ...pathext.map(extension => `${command}${extension}`)];
    const directories = [
      pathApi.join(homedir, '.local', 'bin'),
      pathApi.join(homedir, '.cargo', 'bin'),
      pathApi.join(homedir, 'bin'),
    ];

    for (const directory of [
      env.LOCALAPPDATA && pathApi.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
      env.LOCALAPPDATA && pathApi.join(env.LOCALAPPDATA, 'Programs', 'uv'),
      env.APPDATA && pathApi.join(env.APPDATA, 'Python', 'Scripts'),
      env.ChocolateyInstall && pathApi.join(env.ChocolateyInstall, 'bin'),
      pathApi.join('C:\\ProgramData', 'chocolatey', 'bin'),
    ]) {
      if (directory) directories.push(directory);
    }

    return [...new Set(directories.flatMap(directory => names.map(name => pathApi.join(directory, name))))];
  }

  return [
    path.join(homedir, '.local', 'bin', command),
    path.join(homedir, '.cargo', 'bin', command),
    path.join(homedir, 'bin', command),
    `/usr/local/bin/${command}`,
    `/opt/homebrew/bin/${command}`,
  ];
}

function resolveCommand(command, options = {}) {
  if (!command || typeof command !== 'string') return command;
  // Already absolute, or contains a path separator — leave it alone.
  if (path.isAbsolute(command) || path.win32.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return command;
  }

  const platform = options.platform || process.platform;
  const exists = options.exists || (candidate => fs.existsSync(candidate));
  const spawn = options.spawn || require('child_process').spawnSync;

  for (const candidate of getCommandCandidates(command, options)) {
    try {
      if (exists(candidate)) {
        logger.debug({ command, resolved: candidate }, '[McpManager] Resolved command to absolute path');
        return candidate;
      }
    } catch (_) {}
  }

  const locator = platform === 'win32' ? 'where.exe' : 'which';
  try {
    const result = spawn(locator, [command], { encoding: 'utf8', windowsHide: true });
    if (result.status === 0 && result.stdout && result.stdout.trim()) {
      const resolved = result.stdout.trim().split(/\r?\n/)[0].trim();
      logger.debug({ command, resolved, locator }, '[McpManager] Resolved command via PATH lookup');
      return resolved;
    }
  } catch (_) {}

  return command;
}

// ============================================================================
// MCP MANAGER
// ============================================================================

class McpManager extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);

    /**
     * Map of serverId -> { client, transport, status, tools, config, connectionError }
     * @type {Map<string, Object>}
     */
    this._connections = new Map();

    /**
     * Map of serverId -> server configuration
     * @type {Map<string, Object>}
     */
    this._configs = new Map();

    /**
     * Map of serverId -> discovered tools
     * @type {Map<string, Array<Object>>}
     */
    this._tools = new Map();

    /**
     * Map of serverId -> connection error message
     * @type {Map<string, string>}
     */
    this._errors = new Map();

    /**
     * Map of serverId -> reconnect timer
     * @type {Map<string, NodeJS.Timeout>}
     */
    this._reconnectTimers = new Map();

    this._initialized = false;
  }

  // ════════════════════════════════════════════════════════════
  //  LIFECYCLE
  // ════════════════════════════════════════════════════════════

  /**
   * Initialize the MCP manager. Loads persisted configs and optionally auto-connects.
   */
  async init() {
    if (this._initialized) return;

    logger.info('[McpManager] Initializing...');

    const configs = mcpState.loadConfigs();
    for (const config of configs) {
      this._configs.set(config.id, config);
      if (config.enabled !== false && config.autoConnect !== false) {
        // Auto-connect in background — don't block init
        this.connectServer(config.id).catch(err => {
          logger.warn({ serverId: config.id, err: err.message }, '[McpManager] Auto-connect failed');
        });
      }
    }

    this._initialized = true;
    logger.info({ count: this._configs.size }, '[McpManager] Initialized');
  }

  /**
   * Gracefully disconnect all MCP servers. Call on app quit.
   */
  async shutdown() {
    logger.info('[McpManager] Shutting down...');

    // Clear all reconnect timers
    for (const [serverId, timer] of this._reconnectTimers.entries()) {
      clearTimeout(timer);
      this._reconnectTimers.delete(serverId);
    }

    const disconnectPromises = [];
    for (const serverId of this._connections.keys()) {
      disconnectPromises.push(this.disconnectServer(serverId));
    }

    await Promise.all(disconnectPromises);
    this._connections.clear();
    this._tools.clear();
    this._errors.clear();
    this._initialized = false;

    logger.info('[McpManager] Shutdown complete');
  }

  // ════════════════════════════════════════════════════════════
  //  SERVER CONFIG MANAGEMENT
  // ════════════════════════════════════════════════════════════

  /**
   * Add a new MCP server configuration.
   * @param {Object} config - Server configuration
   * @param {string} config.id - Unique server identifier
   * @param {string} config.name - Human-readable name
   * @param {string} config.transport - 'stdio', 'sse', or 'streamable-http'
   * @param {string} [config.command] - Command to spawn (stdio only)
   * @param {string[]} [config.args] - Arguments for command (stdio only)
   * @param {Object} [config.env] - Environment variables (stdio only)
   * @param {string} [config.url] - Endpoint URL (sse / streamable-http only)
   * @param {boolean} [config.enabled=true] - Whether server is enabled
   * @param {boolean} [config.autoConnect=true] - Auto-connect on startup
   * @returns {{success: boolean, error?: string}}
   */
  addServer(config) {
    try {
      if (!config.id || typeof config.id !== 'string') {
        return { success: false, error: 'Server ID is required' };
      }
      if (!config.name || typeof config.name !== 'string') {
        return { success: false, error: 'Server name is required' };
      }
      if (!config.transport || !['stdio', 'sse', 'streamable-http'].includes(config.transport)) {
        return { success: false, error: 'Transport must be "stdio", "sse", or "streamable-http"' };
      }
      if (config.transport === 'stdio' && !config.command) {
        return { success: false, error: 'Command is required for stdio transport' };
      }
      if ((config.transport === 'sse' || config.transport === 'streamable-http') && !config.url) {
        return { success: false, error: 'URL is required for SSE/streamable-http transport' };
      }

      // Normalize config
      const normalized = {
        id: config.id,
        name: config.name,
        transport: config.transport,
        command: config.command || '',
        args: config.args || [],
        env: config.env || {},
        url: config.url || '',
        token: config.token || '',
        enabled: config.enabled !== false,
        autoConnect: config.autoConnect !== false,
        // Owning tool (set when a tool declares this server in its manifest).
        toolId: config.toolId || '',
        createdAt: Date.now()
      };

      mcpState.saveConfigs([...Array.from(this._configs.values()).filter(item => item.id !== normalized.id), normalized]);
      this._configs.set(normalized.id, normalized);

      logger.info({ serverId: normalized.id, name: normalized.name }, '[McpManager] Server added');
      this.emit('server-added', normalized);

      // Auto-connect if enabled
      if (normalized.enabled && normalized.autoConnect) {
        this.connectServer(normalized.id).catch(err => {
          logger.warn({ serverId: normalized.id, err: err.message }, '[McpManager] Auto-connect failed after add');
        });
      }

      return { success: true };
    } catch (err) {
      logger.error({ err }, '[McpManager] Failed to add server');
      return { success: false, error: err.message };
    }
  }

  /**
   * Remove an MCP server configuration.
   * @param {string} serverId
   * @returns {{success: boolean, error?: string}}
   */
  async removeServer(serverId) {
    try {
      await this.disconnectServer(serverId);
      mcpState.saveConfigs(Array.from(this._configs.values()).filter(item => item.id !== serverId));
      this._configs.delete(serverId);

      logger.info({ serverId }, '[McpManager] Server removed');
      this.emit('server-removed', serverId);

      return { success: true };
    } catch (err) {
      logger.error({ serverId, err }, '[McpManager] Failed to remove server');
      return { success: false, error: err.message };
    }
  }

  /**
   * Update an existing MCP server configuration.
   * @param {string} serverId
   * @param {Object} updates - Partial config updates
   * @returns {{success: boolean, error?: string}}
   */
  async updateServer(serverId, updates) {
    try {
      const existing = this._configs.get(serverId);
      if (!existing) {
        return { success: false, error: `Server "${serverId}" not found` };
      }

      const wasConnected = this.isConnected(serverId);

      // Disconnect if transport or connection params changed
      const connectionParamsChanged =
        updates.transport && updates.transport !== existing.transport ||
        updates.command && updates.command !== existing.command ||
        updates.url && updates.url !== existing.url ||
        updates.token && updates.token !== existing.token ||
        (updates.args && JSON.stringify(updates.args) !== JSON.stringify(existing.args));

      if (wasConnected && connectionParamsChanged) {
        await this.disconnectServer(serverId);
      }

      const updated = { ...existing, ...updates, id: serverId };
      mcpState.saveConfigs(Array.from(this._configs.values(), item => item.id === serverId ? updated : item));
      this._configs.set(serverId, updated);

      logger.info({ serverId }, '[McpManager] Server updated');
      this.emit('server-updated', updated);

      // Re-connect if we disconnected and auto-connect is enabled
      if (connectionParamsChanged && updated.enabled && updated.autoConnect) {
        await this.connectServer(serverId);
      }

      return { success: true };
    } catch (err) {
      logger.error({ serverId, err }, '[McpManager] Failed to update server');
      return { success: false, error: err.message };
    }
  }

  /**
   * Get a single server configuration.
   * @param {string} serverId
   * @returns {Object|null}
   */
  getServer(serverId) {
    return this._publicConfig(this._configs.get(serverId));
  }

  /**
   * Get all server configurations with runtime status.
   * @returns {Array<Object>}
   */
  getAllServers() {
    return Array.from(this._configs.values()).map(config => ({
      ...this._publicConfig(config),
      status: this.getServerStatus(config.id),
      error: this._errors.get(config.id) || null,
      toolCount: (this._tools.get(config.id) || []).length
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

  /**
   * Get the raw (internal) config for a server, including token and toolId.
   * Used by the tool installer to detect whether a tool-declared server is
   * already registered.
   * @param {string} serverId
   * @returns {Object|null}
   */
  getRawConfig(serverId) {
    return this._configs.get(serverId) || null;
  }

  // ════════════════════════════════════════════════════════════
  //  CONNECTION MANAGEMENT
  // ════════════════════════════════════════════════════════════

  /**
   * Connect to an MCP server.
   * @param {string} serverId
   * @returns {{success: boolean, error?: string, tools?: Array<Object>}}
   */
  async connectServer(serverId) {
    const config = this._configs.get(serverId);
    if (!config) {
      return { success: false, error: `Server "${serverId}" not found` };
    }

    // Already connected
    if (this.isConnected(serverId)) {
      logger.debug({ serverId }, '[McpManager] Already connected');
      return { success: true, tools: this._tools.get(serverId) || [] };
    }

    // Already connecting
    const existing = this._connections.get(serverId);
    if (existing && existing.status === 'connecting') {
      return { success: false, error: 'Already connecting' };
    }

    this._setConnectionStatus(serverId, 'connecting');
    this._errors.delete(serverId);

    try {
      logger.info({ serverId, transport: config.transport }, '[McpManager] Connecting...');

      const transport = this._createTransport(config);
      const client = new Client({ name: 'song-mcp-client', version: '0.2.0' });

      await client.connect(transport);

      // Register notification handler for push events from MCP server
      try {
        if (typeof client.setNotificationHandler === 'function') {
          client.setNotificationHandler((notification) => {
            logger.debug({ serverId, method: notification.method }, '[McpManager] MCP notification received');
            eventBus.pushEvent('mcp', {
              serverId,
              method: notification.method,
              params: notification.params || {}
            });
          });
        }
      } catch (err) {
        logger.warn({ serverId, err: err.message }, '[McpManager] Failed to set notification handler');
      }

      // Discover tools
      const toolsResult = await client.listTools();
      const tools = toolsResult.tools || [];
      this._tools.set(serverId, tools);

      this._connections.set(serverId, {
        client,
        transport,
        status: 'connected',
        config
      });

      logger.info({ serverId, toolCount: tools.length }, '[McpManager] Connected');
      this.emit('server-connected', { serverId, tools });
      this.emit('tools-changed', this.getAllTools());

      // Set up disconnect handler
      if (transport.onclose !== undefined) {
        transport.onclose = () => {
          this._handleDisconnect(serverId);
        };
      }

      return { success: true, tools };
    } catch (err) {
      this._errors.set(serverId, err.message);
      this._setConnectionStatus(serverId, 'error');

      logger.error({ serverId, err: err.message }, '[McpManager] Connection failed');
      this.emit('server-error', { serverId, error: err.message });

      // Schedule reconnect if enabled
      this._scheduleReconnect(serverId);

      return { success: false, error: err.message };
    }
  }

  /**
   * Disconnect from an MCP server.
   * @param {string} serverId
   * @returns {{success: boolean, error?: string}}
   */
  async disconnectServer(serverId) {
    const conn = this._connections.get(serverId);
    if (!conn) {
      return { success: true }; // Already disconnected
    }

    // Clear reconnect timer
    const timer = this._reconnectTimers.get(serverId);
    if (timer) {
      clearTimeout(timer);
      this._reconnectTimers.delete(serverId);
    }

    try {
      this._setConnectionStatus(serverId, 'disconnected');

      if (conn.transport) {
        await conn.transport.close();
      }
    } catch (err) {
      logger.warn({ serverId, err: err.message }, '[McpManager] Disconnect error (non-fatal)');
    }

    this._connections.delete(serverId);
    this._tools.delete(serverId);
    this._errors.delete(serverId);

    logger.info({ serverId }, '[McpManager] Disconnected');
    this.emit('server-disconnected', { serverId });
    this.emit('tools-changed', this.getAllTools());

    return { success: true };
  }

  /**
   * Test a server configuration without persisting it.
   * @param {Object} config - Server configuration to test
   * @returns {{success: boolean, error?: string, tools?: Array<Object>}}
   */
  async testServer(config) {
    try {
      const existing = config?.id ? this._configs.get(config.id) : null;
      const testConfig = existing && !config.token
        ? { ...config, token: existing.token || '' }
        : config;
      const transport = this._createTransport(testConfig);
      const client = new Client({ name: 'song-mcp-test-client', version: '0.2.0' });

      await client.connect(transport);

      const toolsResult = await client.listTools();
      const tools = toolsResult.tools || [];

      await transport.close();

      return { success: true, tools };
    } catch (err) {
      logger.warn({ err: err.message }, '[McpManager] Test connection failed');
      return { success: false, error: err.message };
    }
  }

  /**
   * Check if a server is connected.
   * @param {string} serverId
   * @returns {boolean}
   */
  isConnected(serverId) {
    const conn = this._connections.get(serverId);
    return conn && conn.status === 'connected';
  }

  /**
   * Get connection status for a server.
   * @param {string} serverId
   * @returns {string} 'disconnected' | 'connecting' | 'connected' | 'error'
   */
  getServerStatus(serverId) {
    const conn = this._connections.get(serverId);
    if (conn) return conn.status;
    if (this._errors.has(serverId)) return 'error';
    return 'disconnected';
  }

  // ════════════════════════════════════════════════════════════
  //  TOOL OPERATIONS
  // ════════════════════════════════════════════════════════════

  /**
   * List tools from a specific server or all servers.
   * @param {string} [serverId] - Optional server ID filter
   * @returns {Array<Object>} Tools with server metadata
   */
  listTools(serverId) {
    if (serverId) {
      const tools = this._tools.get(serverId) || [];
      return tools.map(t => ({ ...t, serverId }));
    }

    return this.getAllTools();
  }

  /**
   * Get all tools from all connected servers.
   * @returns {Array<Object>}
   */
  getAllTools() {
    const allTools = [];
    for (const [sid, tools] of this._tools.entries()) {
      for (const tool of tools) {
        allTools.push({
          ...tool,
          serverId: sid,
          // Generate a unique tool name for the AI
          songToolName: `mcp_${sid}_${tool.name}`
        });
      }
    }
    return allTools;
  }

  /**
   * Execute an MCP tool.
   * @param {string} serverId
   * @param {string} toolName
   * @param {Object} args - Tool arguments
   * @returns {Promise<{success: boolean, result?: any, error?: string}>}
   */
  async executeTool(serverId, toolName, args, options = {}) {
    options.signal?.throwIfAborted();
    const conn = this._connections.get(serverId);
    if (!conn || !conn.client) {
      return { success: false, error: `Server "${serverId}" is not connected` };
    }

    try {
      logger.info({ serverId, toolName, args }, '[McpManager] Executing tool');

      const result = await conn.client.callTool({
        name: toolName,
        arguments: args
      }, undefined, { signal: options.signal });
      options.signal?.throwIfAborted();

      logger.debug({ serverId, toolName }, '[McpManager] Tool executed successfully');

      // Extract text content from result
      let output = '';
      if (result.content && Array.isArray(result.content)) {
        output = result.content
          .filter(c => c.type === 'text')
          .map(c => c.text)
          .join('\n');
      } else if (result.result !== undefined) {
        output = String(result.result);
      } else {
        output = JSON.stringify(result);
      }

      return { success: true, result: output };
    } catch (err) {
      options.signal?.throwIfAborted();
      logger.error({ serverId, toolName, err: err.message }, '[McpManager] Tool execution failed');
      return { success: false, error: err.message };
    }
  }

  // ════════════════════════════════════════════════════════════
  //  INTERNAL HELPERS
  // ════════════════════════════════════════════════════════════

  /**
   * Create a transport instance from config.
   * @private
   */
  _createTransport(config) {
    if (config.transport === 'stdio') {
      return new StdioClientTransport({
        command: resolveCommand(config.command),
        args: config.args || [],
        env: { ...process.env, ...config.env }
      });
    }

    if (config.transport === 'sse') {
      const opts = {};
      if (config.token) {
        opts.authProvider = {
          tokens: () => ({ access_token: config.token })
        };
      }
      return new SSEClientTransport(new URL(config.url), opts);
    }

    if (config.transport === 'streamable-http') {
      const opts = {};
      if (config.token) {
        opts.authProvider = {
          tokens: () => ({ access_token: config.token })
        };
      }
      return new StreamableHTTPClientTransport(new URL(config.url), opts);
    }

    throw new Error(`Unknown transport: ${config.transport}`);
  }

  /**
   * Set connection status for a server.
   * @private
   */
  _setConnectionStatus(serverId, status) {
    const conn = this._connections.get(serverId);
    if (conn) {
      conn.status = status;
    } else {
      this._connections.set(serverId, { status, client: null, transport: null });
    }
  }

  /**
   * Handle unexpected disconnect.
   * @private
   */
  _handleDisconnect(serverId) {
    logger.warn({ serverId }, '[McpManager] Unexpected disconnect');

    const conn = this._connections.get(serverId);
    if (conn) {
      conn.status = 'disconnected';
    }

    this._tools.delete(serverId);
    this.emit('server-disconnected', { serverId });
    this.emit('tools-changed', this.getAllTools());

    // Schedule reconnect
    this._scheduleReconnect(serverId);
  }

  /**
   * Schedule an automatic reconnect attempt.
   * @private
   */
  _scheduleReconnect(serverId) {
    const config = this._configs.get(serverId);
    if (!config || !config.enabled) return;

    // Clear existing timer
    const existing = this._reconnectTimers.get(serverId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this._reconnectTimers.delete(serverId);
      logger.info({ serverId }, '[McpManager] Attempting reconnect...');
      this.connectServer(serverId).catch(err => {
        logger.warn({ serverId, err: err.message }, '[McpManager] Reconnect failed');
      });
    }, 5000);

    this._reconnectTimers.set(serverId, timer);
  }
}

// Singleton instance
const mcpManager = new McpManager();
mcpManager.resolveCommand = resolveCommand;
mcpManager.getCommandCandidates = getCommandCandidates;

module.exports = mcpManager;
