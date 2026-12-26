/**
 * @file Preload script.
 * @description Exposes protected methods to the renderer process via contextBridge.
 * Provides the window.songApi interface for IPC communication.
 */

const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods to the renderer process
contextBridge.exposeInMainWorld('songApi', {
  // Service management
  getServices: () => ipcRenderer.invoke('ipc:get-services'),
  registerService: (toolId, manifest) => ipcRenderer.invoke('ipc:register-service', toolId, manifest),
  
  // Active tool management
  getActiveTool: () => ipcRenderer.invoke('ipc:get-active-tool'),
  setActiveTool: (toolId, port, manifest) => ipcRenderer.invoke('ipc:set-active-tool', toolId, port, manifest),
  

  detachNativeTool: (toolId) => ipcRenderer.invoke('native:detach', toolId),
  redockNativeTool: (toolId, bounds) => ipcRenderer.invoke('native:redock', toolId, bounds),
  
  // Workspace management
  getWorkspaces: () => {
    console.log('[Preload] getWorkspaces called');
    return ipcRenderer.invoke('workspace:list');
  },
  createWorkspace: (name, config) => ipcRenderer.invoke('workspace:create', name, config),
  getWorkspace: (id) => ipcRenderer.invoke('workspace:get', id),
  updateWorkspace: (id, updates) => ipcRenderer.invoke('workspace:update', id, updates),
  deleteWorkspace: (id) => ipcRenderer.invoke('workspace:delete', id),
  exportWorkspace: (id) => ipcRenderer.invoke('workspace:export', id),
  importWorkspace: () => ipcRenderer.invoke('workspace:import'),
  
   // Chat management
   sendChatMessage: (workspaceId, content, options) => 
     ipcRenderer.invoke('workspace:chat', workspaceId, content, options),
   getChatHistory: (workspaceId, limit, offset) => 
     ipcRenderer.invoke('workspace:history', workspaceId, limit, offset),
   getLiveMessages: (workspaceId) =>
     ipcRenderer.invoke('workspace:live-messages', workspaceId),
    selectImage: (workspaceId, filePath) =>
      ipcRenderer.invoke('image:select', workspaceId, filePath),
    clearWorkspaceHistory: (workspaceId) =>
      ipcRenderer.invoke('workspace:clear-history', workspaceId),
    confirmDialog: (message) =>
      ipcRenderer.invoke('dialog:confirm', message),
    reloadWindow: () =>
      ipcRenderer.invoke('window:reload'),
    abortChat: (workspaceId) =>
     ipcRenderer.invoke('workspace:abort', workspaceId),
   
  // Document management
  openDocumentInCodeView: (filePaths) =>
    ipcRenderer.invoke('document:open-in-codeview', filePaths),
  uploadDocument: (workspaceId, document) => 
    ipcRenderer.invoke('document:upload', workspaceId, document),
  getDocuments: (workspaceId) => 
    ipcRenderer.invoke('document:list', workspaceId),
  searchDocuments: (workspaceId, query) => 
    ipcRenderer.invoke('document:search', workspaceId, query),
  
  // Document library (Phase 1)
  listDocumentsExtended: (workspaceId) =>
    ipcRenderer.invoke('document:list-extended', workspaceId),
  setDocumentEnabled: (workspaceId, source, enabled) =>
    ipcRenderer.invoke('document:enable', workspaceId, source, enabled),
  deleteDocument: (workspaceId, source) =>
    ipcRenderer.invoke('document:delete', workspaceId, source),
  getDocumentStats: (workspaceId) =>
    ipcRenderer.invoke('document:stats', workspaceId),
  testDocumentSearch: (workspaceId, query) =>
    ipcRenderer.invoke('document:test-search', workspaceId, query),
  
  // Provider management
  listProviders: () => ipcRenderer.invoke('provider:list'),
  getProvider: (id) => ipcRenderer.invoke('provider:get', id),
  updateProvider: (id, config) => ipcRenderer.invoke('provider:update', id, config),
  testProvider: (id) => ipcRenderer.invoke('provider:test', id),
  listModels: (id) => ipcRenderer.invoke('provider:list-models', id),
  getOllamaThinking: (model) => ipcRenderer.invoke('provider:ollama-thinking', model),
  getModelInfo: (providerId, model, options) => ipcRenderer.invoke('provider:model-info', providerId, model, options || {}),
  listLocalModels: (options) => ipcRenderer.invoke('local-models:list', options),
  searchHuggingFaceModels: (options) => ipcRenderer.invoke('huggingface:search-models', options),
  downloadHuggingFaceModel: (options) => ipcRenderer.invoke('huggingface:download-model', options),
  getLocalInferenceStatus: () => ipcRenderer.invoke('local-inference:status'),
  checkLocalInferenceRequirements: (workspaceConfig) => ipcRenderer.invoke('local-inference:requirements', workspaceConfig),
  startLocalInference: (workspaceConfig) => ipcRenderer.invoke('local-inference:start', workspaceConfig),
  stopLocalInference: () => ipcRenderer.invoke('local-inference:stop'),
  testLocalInference: (workspaceConfig) => ipcRenderer.invoke('local-inference:test', workspaceConfig),

  // Provider default settings
  getProviderDefaultSettings: (id) => ipcRenderer.invoke('provider:get-default-settings', id),
  setProviderDefaultSettings: (id, settings) => ipcRenderer.invoke('provider:set-default-settings', id, settings),
  getAllProviderDefaultSettings: () => ipcRenderer.invoke('provider:get-all-default-settings'),

  // Model Configuration window
  openModelConfig: (currentWorkspaceId) => ipcRenderer.invoke('open-model-config', currentWorkspaceId),
  openConfigReview: (payload) => ipcRenderer.invoke('config:review-model', payload),
  onConfigReviewModel: (callback) => {
    ipcRenderer.on('config:review-model', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('config:review-model');
  },
  getActiveWorkspace: () => ipcRenderer.invoke('workspace:get-active'),

  // Theme Configuration window
  openThemeConfig: () => ipcRenderer.invoke('open-theme-config'),
  getTheme:        () => ipcRenderer.invoke('theme:get'),
  saveTheme:       (theme) => ipcRenderer.invoke('theme:save', theme),
  onThemeUpdated:  (cb) => {
    ipcRenderer.on('theme:updated', (event, theme) => cb(theme));
    return () => ipcRenderer.removeAllListeners('theme:updated');
  },

  // Embedder Configuration window
  openEmbedderConfig:     () => ipcRenderer.invoke('open-embedder-config'),
  getEmbedderConfig:      () => ipcRenderer.invoke('embedder:get-config'),
  saveEmbedderConfig:     (config) => ipcRenderer.invoke('embedder:save-config', config),
  testEmbedderConnection: (config) => ipcRenderer.invoke('embedder:test-connection', config),
  fetchEmbedderModels:    (providerId) => ipcRenderer.invoke('embedder:fetch-models', providerId),
  testEmbed:              (text) => ipcRenderer.invoke('embedder:test-embed', text),
  
  // Vector Store operations
  getVectorStoreStats:    () => ipcRenderer.invoke('vectorstore:stats'),
  reindexAll:             () => ipcRenderer.invoke('vectorstore:reindex'),
  clearVectorStore:       () => ipcRenderer.invoke('vectorstore:clear'),
  migrateLegacyData:      () => ipcRenderer.invoke('vectorstore:migrate'),

  // Tool management
  listTools:          ()                                    => ipcRenderer.invoke('tool:list'),
  removeTool:         (toolId)                              => ipcRenderer.invoke('tool:remove', toolId),
  setToolStatus:      (toolId, status)                      => ipcRenderer.invoke('tool:set-status', toolId, status),
  updateToolManifest: (toolId, manifest)                    => ipcRenderer.invoke('tool:update-manifest', toolId, manifest),
  updateToolPort:     (toolId, port)                        => ipcRenderer.invoke('tool:update-port', toolId, port),
  registerTool:       (toolId, port, manifest, status, extra) => ipcRenderer.invoke('tool:register-manual', toolId, port, manifest, status, extra),
  updateToolExtra:    (toolId, extra)                       => ipcRenderer.invoke('tool:update-extra', toolId, extra),
  clearAllTools:      ()                                  => ipcRenderer.invoke('tool:clear-all'),

  // Shell
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:write-text', text),

  // Tool process lifecycle
  launchTool:  (toolId) => ipcRenderer.invoke('tool:launch', toolId),
  stopTool:    (toolId) => ipcRenderer.invoke('tool:stop',   toolId),

  // Plugin management
  listPlugins:      ()          => ipcRenderer.invoke('plugin:list'),
  rescanPlugins:    ()          => ipcRenderer.invoke('plugin:rescan'),
  getPlugin:        (toolId)    => ipcRenderer.invoke('plugin:get', toolId),
  isDiscoveredPlugin: (toolId)  => ipcRenderer.invoke('plugin:is-discovered', toolId),
  validatePlugin:   (dir)       => ipcRenderer.invoke('plugin:validate', dir),
  addExternalPlugin: (dir)      => ipcRenderer.invoke('plugin:add-external', dir),

  // Tool panel bounds for native tool bridge positioning
  setToolPanelBounds: (toolId, bounds, isRightSidebar, sidebarWidth) => ipcRenderer.send('tool-panel:set-bounds', toolId, bounds, isRightSidebar, sidebarWidth),

  // Chat-only sidebar mode
  setChatOnlyMode: (enabled, sidebarWidth) => ipcRenderer.invoke('window:chat-only-mode', enabled, sidebarWidth),

  // WebContentsView control (replaces deprecated <webview> tag)
  webviewLoadUrl:  (url)    => ipcRenderer.invoke('webview:load-url', url),
  webviewShow:     (bounds) => ipcRenderer.invoke('webview:show', bounds),
  webviewHide:     ()       => ipcRenderer.invoke('webview:hide'),
  webviewStop:     ()       => ipcRenderer.invoke('webview:stop'),
  webviewIsVisible: ()      => ipcRenderer.invoke('webview:is-visible'),
  webviewGetBounds: ()      => ipcRenderer.invoke('webview:get-bounds'),
  webviewGetUrl:    ()      => ipcRenderer.invoke('webview:get-url'),

  // URL nav bar — send arbitrary bridge commands and query current URL
  browseNavigate:     (url)   => ipcRenderer.invoke('browse:navigate', url),
  browseGetUrl:       ()      => ipcRenderer.invoke('browse:get-url'),

  // State access (read-only) - Fixed: Use IPC instead of accessing main process globals
   getState: () => ipcRenderer.invoke('ipc:get-state'),

   // Directory browser
   browseDirectory: (options) => ipcRenderer.invoke('browse-directory', options),
   browseFile: (options) => ipcRenderer.invoke('browse-file', options),

   // Current workspace tracking
   setCurrentWorkspace: (workspaceId) => ipcRenderer.invoke('workspace:set-current', workspaceId),

   // Tabbed sessions state
   getTabState: () => ipcRenderer.invoke('tabs:get-state'),
   setTabState: (tabState) => ipcRenderer.invoke('tabs:set-state', tabState),

   // Event listeners for state synchronization
  onActiveToolChanged: (callback) => {
    ipcRenderer.on('active-tool-changed', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('active-tool-changed');
  },
  onDisplayScaleChanged: (callback) => {
    ipcRenderer.on('display:scale-changed', () => callback());
    return () => ipcRenderer.removeAllListeners('display:scale-changed');
  },
  onContextDisplay: (callback) => {
    ipcRenderer.on('context:display', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('context:display');
  },
  onToolStatusUpdated: (callback) => {
    ipcRenderer.on('tool-status-updated', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool-status-updated');
  },
  onServicesUpdated: (callback) => {
    ipcRenderer.on('services-updated', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('services-updated');
  },
  onToolRedocked: (callback) => {
    ipcRenderer.on('tool-redocked', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool-redocked');
  },
  onToolLaunched: (callback) => {
    ipcRenderer.on('tool:launched', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool:launched');
  },
  onToolStopped: (callback) => {
    ipcRenderer.on('tool:stopped', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool:stopped');
  },
  onToolPrimed: (callback) => {
    ipcRenderer.on('tool-primed', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool-primed');
  },
  onChatStream: (callback) => {
    ipcRenderer.on('workspace:chat-stream', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:chat-stream');
  },
  onToolNativeEmbedded: (callback) => {
    ipcRenderer.on('tool:native-embedded', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('tool:native-embedded');
  },
  onToolCallStatus: (callback) => {
    ipcRenderer.on('workspace:tool-call-status', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:tool-call-status');
  },

  // NEW: Chronological streaming events for clean message sequencing
  onAssistantStreamStarted: (callback) => {
    ipcRenderer.on('workspace:assistant-stream-started', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:assistant-stream-started');
  },
  onAssistantStreamEnded: (callback) => {
    ipcRenderer.on('workspace:assistant-stream-ended', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:assistant-stream-ended');
  },
  onToolCallStarted: (callback) => {
    ipcRenderer.on('workspace:tool-call-started', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:tool-call-started');
  },
  onToolCallCompleted: (callback) => {
    ipcRenderer.on('workspace:tool-call-completed', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:tool-call-completed');
  },
  onWorkspaceBusyChanged: (callback) => {
    ipcRenderer.on('workspace:busy-changed', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:busy-changed');
  },

  // WebContentsView events (forwarded from main process)
  onWebviewDidStartLoading: (callback) => {
    ipcRenderer.on('webview:did-start-loading', (_event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('webview:did-start-loading');
  },
  onWebviewDidStopLoading: (callback) => {
    ipcRenderer.on('webview:did-stop-loading', (_event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('webview:did-stop-loading');
  },
  onWebviewDidFinishLoad: (callback) => {
    ipcRenderer.on('webview:did-finish-load', (_event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('webview:did-finish-load');
  },
  onWebviewDidFailLoad: (callback) => {
    ipcRenderer.on('webview:did-fail-load', (_event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('webview:did-fail-load');
  },

  // Config window events
  onWorkspaceActivated: (callback) => {
    ipcRenderer.on('workspace:activated', (event, workspaceId) => callback(workspaceId));
    return () => ipcRenderer.removeAllListeners('workspace:activated');
  },
  onWorkspaceUpdated: (callback) => {
    ipcRenderer.on('workspace:updated', (event, payload) => callback(payload));
    return () => ipcRenderer.removeAllListeners('workspace:updated');
  },

  // Configuration window
  openConfiguration: (tab) => ipcRenderer.invoke('config:open', tab),
  requestConfigInit: () => ipcRenderer.send('config:request-init'),
  onConfigInit: (callback) => {
    ipcRenderer.on('config:init', (event, data) => callback(data));
    return () => ipcRenderer.removeAllListeners('config:init');
  },

  // Internal tools
  getInternalTools: () => ipcRenderer.invoke('internal-tools:get-all'),
  getEnabledInternalTools: () => ipcRenderer.invoke('internal-tools:get-enabled'),
  setInternalToolsEnabled: (tools) => ipcRenderer.invoke('internal-tools:set-enabled', tools),
  onInternalToolsUpdated: (callback) => {
    ipcRenderer.on('internal-tools:updated', (event, tools) => callback(tools));
    return () => ipcRenderer.removeAllListeners('internal-tools:updated');
  },

  // Tool installer
  validateTool: (dir) => ipcRenderer.invoke('tool:validate', dir),
  installTool: (sourceDir, options) => ipcRenderer.invoke('tool:install', sourceDir, options),
  installToolWithProgress: (sourceDir, options) => ipcRenderer.invoke('tool:install-with-progress', sourceDir, options),
  installToolPackage: (packagePath, options) => ipcRenderer.invoke('tool:install-package', packagePath, options),
  installToolPackageWithProgress: (packagePath, options) => ipcRenderer.invoke('tool:install-package-with-progress', packagePath, options),
  uninstallTool: (toolId) => ipcRenderer.invoke('tool:uninstall', toolId),
  listInstalledTools: () => ipcRenderer.invoke('tool:list-installed'),
  onToolInstallProgress: (callback) => {
    ipcRenderer.on('tool:install-progress', (event, progress) => callback(progress));
    return () => ipcRenderer.removeAllListeners('tool:install-progress');
  },
  onToolPackageDropped: (callback) => {
    ipcRenderer.on('tool:package-dropped', (event, packagePath) => callback(packagePath));
    return () => ipcRenderer.removeAllListeners('tool:package-dropped');
  },

  // MCP Server management
  mcpListServers: () => ipcRenderer.invoke('mcp:list-servers'),
  mcpAddServer: (config) => ipcRenderer.invoke('mcp:add-server', config),
  mcpRemoveServer: (serverId) => ipcRenderer.invoke('mcp:remove-server', serverId),
  mcpUpdateServer: (serverId, config) => ipcRenderer.invoke('mcp:update-server', serverId, config),
  mcpConnectServer: (serverId) => ipcRenderer.invoke('mcp:connect-server', serverId),
  mcpDisconnectServer: (serverId) => ipcRenderer.invoke('mcp:disconnect-server', serverId),
  mcpTestServer: (config) => ipcRenderer.invoke('mcp:test-server', config),
  mcpGetServerTools: (serverId) => ipcRenderer.invoke('mcp:get-server-tools', serverId),
  mcpOnToolsChanged: (callback) => {
    ipcRenderer.on('mcp:tools-changed', (event, tools) => callback(tools));
    return () => ipcRenderer.removeAllListeners('mcp:tools-changed');
  },
  mcpOnServerStatusChanged: (callback) => {
    ipcRenderer.on('mcp:server-status-changed', (event, data) => callback(data));
    return () => ipcRenderer.removeAllListeners('mcp:server-status-changed');
  },

  // JSON-RPC endpoint management
  jsonrpcListEndpoints: () => ipcRenderer.invoke('jsonrpc:list-endpoints'),
  jsonrpcAddEndpoint: (config) => ipcRenderer.invoke('jsonrpc:add-endpoint', config),
  jsonrpcRemoveEndpoint: (endpointId) => ipcRenderer.invoke('jsonrpc:remove-endpoint', endpointId),
  jsonrpcUpdateEndpoint: (endpointId, config) => ipcRenderer.invoke('jsonrpc:update-endpoint', endpointId, config),
  jsonrpcConnectEndpoint: (endpointId) => ipcRenderer.invoke('jsonrpc:connect-endpoint', endpointId),
  jsonrpcDisconnectEndpoint: (endpointId) => ipcRenderer.invoke('jsonrpc:disconnect-endpoint', endpointId),
  jsonrpcTestEndpoint: (config) => ipcRenderer.invoke('jsonrpc:test-endpoint', config),
  jsonrpcGetEndpointTools: (endpointId) => ipcRenderer.invoke('jsonrpc:get-endpoint-tools', endpointId),
  jsonrpcExecuteTool: (endpointId, methodName, args) => ipcRenderer.invoke('jsonrpc:execute-tool', endpointId, methodName, args),
  jsonrpcSubscribeEvent: (endpointId, eventName) => ipcRenderer.invoke('jsonrpc:subscribe-event', endpointId, eventName),
  jsonrpcOnToolsChanged: (callback) => {
    ipcRenderer.on('jsonrpc:tools-changed', (event, tools) => callback(tools));
    return () => ipcRenderer.removeAllListeners('jsonrpc:tools-changed');
  },
  jsonrpcOnEndpointStatusChanged: (callback) => {
    ipcRenderer.on('jsonrpc:endpoint-status-changed', (event, data) => callback(data));
    return () => ipcRenderer.removeAllListeners('jsonrpc:endpoint-status-changed');
  },
  jsonrpcOnEvent: (callback) => {
    ipcRenderer.on('jsonrpc:event', (event, data) => callback(data));
    return () => ipcRenderer.removeAllListeners('jsonrpc:event');
  },

  // Push events from external sources (JSON-RPC WebSocket, MCP notifications)
  onPushEvent: (callback) => {
    ipcRenderer.on('workspace:push-event', (event, data) => callback(data));
    return () => ipcRenderer.removeAllListeners('workspace:push-event');
  }
});

// Log for debugging
console.log('[Preload] songApi exposed to renderer');
