# SONG Module Reference

This document provides detailed information about all core modules in SONG.

## Table of Contents

- Entry Points
- State Management
- Chat & AI
- RAG Pipeline
- Tool Management
- UI & Windows
- Utilities

## Entry Points

### src/main/main.js

Application lifecycle coordinator.

**Exports:** None (entry point)

**Key Functions:**
```javascript
// Application lifecycle
app.whenReady().then(createMainWindow);
app.on('window-all-closed', handleWindowsClosed);
app.on('activate', recreateWindow);

// IPC registration
function registerAllIpcHandlers() {
  // Workspace handlers
  ipcMain.handle('workspace:list', handleWorkspaceList);
  ipcMain.handle('workspace:create', handleWorkspaceCreate);
  ipcMain.handle('workspace:chat', handleWorkspaceChat);
  ipcMain.handle('workspace:history', handleWorkspaceHistory);
  
  // Tool handlers
  ipcMain.handle('tool:register-manual', handleToolRegister);
  ipcMain.handle('tool:launch', handleToolLaunch);
  ipcMain.handle('tool:stop', handleToolStop);
  
  // File handlers
  ipcMain.handle('document:upload', handleDocumentUpload);
  ipcMain.handle('document:list', handleDocumentList);
}
```

### package.json

Project configuration and dependencies.

**Key Scripts:**
```json
{
  "scripts": {
    "start": "electron-forge start",
    "package": "electron-forge package",
    "make": "electron-forge make",
    "publish": "electron-forge publish",
    "test": "node src/main/test_fixes.js"
  }
}
```

### src/main/preload.js

IPC bridge exposing safe APIs to renderer.

**Exports:**
```javascript
contextBridge.exposeInMainWorld('songApi', {
  // Workspace
  getWorkspaces: () => ipcRenderer.invoke('workspace:list'),
  createWorkspace: (name, config) => ipcRenderer.invoke('workspace:create', name, config),
  sendChatMessage: (workspaceId, content, options) => 
    ipcRenderer.invoke('workspace:chat', workspaceId, content, options),
  getChatHistory: (workspaceId, limit, offset) => 
    ipcRenderer.invoke('workspace:history', workspaceId, limit, offset),
  
  // Tools
  getServices: () => ipcRenderer.invoke('ipc:get-services'),
  setActiveTool: (toolId, port, manifest) => ipcRenderer.invoke('ipc:set-active-tool', toolId, port, manifest),
  
  // Documents
  openDocumentInCodeView: () => ipcRenderer.invoke('document:open-in-codeview'),
  uploadDocument: (workspaceId, document) => ipcRenderer.invoke('document:upload', workspaceId, document),
  getDocuments: (workspaceId) => ipcRenderer.invoke('document:list', workspaceId),
  
  // Events
  onServicesUpdated: (callback) => ipcRenderer.on('services-updated', callback),
  onActiveToolChanged: (callback) => ipcRenderer.on('active-tool-changed', callback),
  onToolStatusUpdated: (callback) => ipcRenderer.on('tool-status-updated', callback),
});
```

## State Management

### src/main/globalStore.js

Centralized application state singleton.

**Exports:**
```javascript
const globalStore = {
  // Services Domain
  getAllServices(),
  getService(toolId),
  setService(toolId, data),
  removeService(toolId),
  hasService(toolId),
  
  // Process Domain
  getProcess(toolId),
  setProcess(toolId, proc),
  removeProcess(toolId),
  
  // Active Tool Domain
  getActiveTool(),
  setActiveTool(tool),
  isActiveTool(toolId),
  
  // Workspace Domain
  getCurrentWorkspaceId(),
  setCurrentWorkspaceId(id),
  
  // Manifest Cache
  getCachedManifest(toolId),
  setCachedManifest(toolId, manifest),
  
  // Window Domain
  getMainWindow(),
  setMainWindow(window),
  
  // BrowserView Registry
  getBrowserView(toolId),
  setBrowserView(toolId, view),
  
  // Port Management
  getNextAvailablePort(),
  releasePort(port),
};
```

### src/main/stateManager.js

Persistence layer for application state.

**Exports:**
```javascript
// Manifest Cache
getManifest(toolId)
cacheManifest(toolId, manifest)
invalidateManifest(toolId)
getCachedManifestIds()

// UI State
loadUiState()
saveUiState()
initUiStatePath(userDataPath)
getCurrentWorkspaceId()
setCurrentWorkspaceId(id)

// Services
loadServices()
saveServices()
isFirstRun()
initServicesPath(userDataPath)

// Providers
loadProviderEndpoints()
saveProviderEndpoints()
initProvidersPath(userDataPath)
loadProviderDefaultSettings()
saveProviderDefaultSettings()
initProviderSettingsPath(userDataPath)

// Theme
loadTheme()
saveTheme()
initThemePath(userDataPath)
```

### src/main/ipcSync.js

State synchronization between main and renderer. Also handles auto-loading tool documentation into CodeView.

**Exports:**
```javascript
// Event emitters
emitActiveToolChanged(activeTool)
emitServicesUpdated(services)
emitToolStatusUpdated(toolId, status, extra)
emitToolRedocked(toolId)
emitToolPrimed(activeTool)          // Loads tooldocs/ into CodeView before emitting

// State mutators (update + emit)
setActiveTool(activeTool)           // Closes previous tool's tooldocs, loads new ones
updateService(toolId, updates)
registerService(toolId, manifest, port)
unregisterService(toolId)
setToolStatus(toolId, status, extra)

// Tool documentation
loadToolDocs(toolId, workingDir)     // Scan {workingDir}/tooldocs/ and open in CodeView
closeToolDocs(toolId)               // Discard all tool-{toolId}-* CodeView workspaces
```

**Tooldocs Auto-Loading:**
When `emitToolPrimed()` is called, it automatically scans `{workingDir}/tooldocs/` for text files (by extension whitelist), opens each in a CodeView workspace named `tool-{toolId}-{filename}`, and includes the listing in the `tool-primed` payload so the model knows what documentation is available.

**Cleanup:**
When `setActiveTool()` switches to a different tool (or null), it calls `closeToolDocs(previousToolId)` to discard the previous tool's documentation workspaces.

## Chat & AI

### src/main/chatView.js

Chat session management and streaming. Provides ChatView and ChatViewManager classes.

**Exports:**
```javascript
// ChatView class
class ChatView extends EventEmitter {
  constructor(workspaceId)
  getMessages()
  sendMessage(content, options)
  clearMessages()
  addMessage(role, content, metadata)
  updateMessage(messageId, updates)
  on(event, callback)
  destroy()
}

// ChatViewManager class
class ChatViewManager {
  getView(workspaceId)
  closeView(workspaceId)
  closeAllViews()
  on(event, callback)
  getAllViews()
}

// Singleton
const chatViewManager = new ChatViewManager();
module.exports = { ChatView, ChatViewManager, chatViewManager };
```

**Events:**
- `message-added` - New message added
- `message-updated` - Message updated (streaming)
- `tool-call-status` - Tool call status changed

### src/main/providers.js

Unified LLM provider interface.

**Exports:**
```javascript
// Provider management
function registerProvider(config)
function getProvider(id)
function listProviders()
function updateProvider(id, config)

// API calls
async function callProvider(provider, messages, onStream, signal)
async function callOpenAICompatible(provider, messages, onStream, signal)
async function callOllama(provider, messages, onStream, signal)

// Utilities
function estimateTokens(text)
function truncateMessages(messages, maxTokens)
function buildPayload(provider, messages, opts)
```

### src/main/tools/index.js

Tool system entry point. Re-exports all tool definitions, executors, and loops.

**Exports:**
```javascript
const {
  TOOL_DEFINITIONS,      // All tool definitions
  truncateContent,       // Content truncation helper
  executeTool,           // Tool execution dispatcher
  reactLoop,             // ReAct-style loop
  agenticLoop,           // OpenAI tool_calls loop
  getEnabledToolDefinitions  // Filtered by enabled state
} = require('./src/main/tools');
```

### src/main/tools/definitions.js

Tool definitions array.

**Exports:**
```javascript
const TOOL_DEFINITIONS = [
  { type: 'function', function: { name: 'shell', ... } },
  { type: 'function', function: { name: 'read_file', ... } },
  { type: 'function', function: { name: 'write_file', ... } },
  { type: 'function', function: { name: 'list_dir', ... } },
  { type: 'function', function: { name: 'grep', ... } },
  { type: 'function', function: { name: 'discover_bridge_tools', ... } },
  { type: 'function', function: { name: 'bridge_execute', ... } },
  { type: 'function', function: { name: 'turn_lookup', ... } },
  // CodeView tools: cv_open, cv_close, cv_get_content, cv_get_diff, etc.
];

function truncateContent(content, maxLength = 50000)
```

### src/main/tools/executor.js

Tool execution dispatcher.

**Exports:**
```javascript
async function executeTool(name, args, toolContext)
```

### src/main/tools/agenticLoop.js

OpenAI tool_calls schema loop with streaming support.

**Exports:**
```javascript
async function agenticLoop(callOnce, messages, opts)
function getEnabledToolDefinitions()
```

### src/main/codexAdapter.js

Local @openai/codex-sdk wrapper.

**Exports:**
```javascript
async function callCodexAgent(prompt, context, workspace, provider, options)
```

### src/main/conversationSummarizer.js

Conversation summarization for context pruning.

**Exports:**
```javascript
function summarizeConversation(messages, maxLines)
```

### src/main/systemPrompt.js

Default system prompt management.

**Exports:**
```javascript
function getDefaultSystemPrompt()
function getSystemPrompt()
```

## RAG Pipeline

### src/main/vectorStore.js

File-based vector database with pluggable embedding providers.

**Exports:**
```javascript
// Initialization
function initStore(userDataPath)
function initSqliteStore(sqliteDbPath)

// Document operations
async function addDocuments(workspaceId, documents, config)
async function searchDocuments(workspaceId, query, config)
async function deleteDocument(workspaceId, docId)
async function listDocuments(workspaceId)

// Search
async function search(workspaceId, query, options)
// Options: { topK: 5, threshold: 0.7 }

// Utilities
function chunkText(text, options)
function extractText(filePath)
```

### src/main/sqliteVectorStore.js

SQLite-backed vector store with FTS5 for hybrid search.

**Exports:**
```javascript
// Initialization
function initSqliteStore(dbPath)

// Document operations
async function addDocuments(workspaceId, documents, config)
async function searchDocuments(workspaceId, query, config)
async function deleteDocument(workspaceId, docId)
async function listDocuments(workspaceId)

// Search
async function search(workspaceId, query, options)
// Options: { topK: 5, threshold: 0.7 }

// Utilities
function chunkText(text, options)
function extractText(filePath)
```

### src/main/embedders.js

Text embedding generation.

**Exports:**
```javascript
// Provider management
function registerEmbedder(name, config)
function getEmbedder(name)
function setActiveEmbedder(name)

// Embedding generation
async function generateEmbeddings(texts)  // Generate embeddings
async function generateEmbedding(text)    // Generate single embedding

// Providers
async function ollamaEmbed(text, config)
async function lmStudioEmbed(text, config)
async function hashEmbed(text)            // Fallback hash-based
```

### src/main/documentProcessor.js

Document text extraction.

**Exports:**
```javascript
// Processing
async function processDocument(file)      // Process any document
async function extractText(file, type)    // Extract text by type

// Format support
async function extractPDF(buffer)         // Extract from PDF
async function extractDOCX(buffer)        // Extract from DOCX
async function extractCSV(buffer)         // Extract from CSV
async function extractTXT(buffer)         // Extract from TXT
async function extractHTML(buffer)        // Extract from HTML
async function extractMarkdown(buffer)    // Extract from Markdown

// Utilities
function detectMimeType(buffer)           // Detect MIME type
function getFileExtension(filename)       // Get file extension
```

### src/main/chunkingUtils.js

Text chunking utilities.

**Exports:**
```javascript
// Chunking
function chunkText(text, options)         // Chunk text
// Options: { chunkSize: 1000, chunkOverlap: 200 }

// Strategies
function fixedSizeChunking(text, size, overlap)
function semanticChunking(text, options)
function recursiveChunking(text, options)

// Utilities
function estimateTokens(text)             // Estimate token count
function mergeChunks(chunks, maxSize)
function splitByParagraphs(text)
```

## Tool Management

### src/main/tools/

Modular tool system with definitions, executor, and agentic loops.

#### src/main/tools/definitions.js

Tool definitions registry. Contains all tool schemas and descriptions.

**Exports:**
```javascript
const TOOL_DEFINITIONS = [
  // Shell & Filesystem
  { name: 'shell', description: 'Execute shell commands', ... },
  { name: 'read_file', description: 'Read file contents', ... },
  { name: 'write_file', description: 'Write file contents', ... },
  { name: 'list_dir', description: 'List directory contents', ... },
  { name: 'grep', description: 'Search file contents', ... },
  
  // Bridge Tools
  { name: 'discover_bridge_tools', description: 'Discover connected tools', ... },
  { name: 'bridge_execute', description: 'Execute code in a tool', ... },
  
  // CodeView
  { name: 'cv_open', description: 'Open file in CodeView', ... },
  { name: 'cv_replace', description: 'Replace content in CodeView', ... },
  { name: 'cv_insert', description: 'Insert content in CodeView', ... },
  { name: 'cv_save', description: 'Save CodeView file', ... },
  { name: 'cv_close', description: 'Close CodeView file', ... },
  { name: 'cv_get_content', description: 'Get CodeView content', ... },
  
  // Conversation
  { name: 'turn_lookup', description: 'Retrieve compressed conversation turns', ... },
];
```

#### src/main/tools/executor.js

Tool execution engine. Validates arguments, dispatches to handlers, and returns results.

**Exports:**
```javascript
async function executeTool(name, args, context)
function validateArgs(toolDef, args)
function getToolDefinition(name)
```

#### src/main/tools/agenticLoop.js

Agentic tool loop with reasoning and planning.

**Exports:**
```javascript
async function runAgenticLoop(messages, tools, options)
async function planStep(context)
async function executeStep(plan, context)
```

#### src/main/tools/reactLoop.js

ReAct-style reasoning loop.

**Exports:**
```javascript
async function runReactLoop(query, tools, options)
async function reason(context)
async function act(action, context)
async function observe(result, context)
```

#### src/main/tools/codeviewTools.js

CodeView-specific tool handlers.

**Exports:**
```javascript
async function cvOpen(filePath, workspaceName)
async function cvReplace(workspaceName, oldString, newString)
async function cvInsert(workspaceName, content, lineNumber)
async function cvSave(workspaceName)
async function cvClose(workspaceName)
async function cvGetContent(workspaceName)
```

### src/main/pluginManager.js

Plugin manager for tool discovery and lifecycle.

**Exports:**
```javascript
// Discovery
async function discoverPlugins()
async function scanPluginDirectory(dir)

// Lifecycle
async function loadPlugin(pluginId)
async function unloadPlugin(pluginId)
async function reloadPlugin(pluginId)

// Status
function getPluginStatus(pluginId)
function listPlugins()
```

### src/main/toolManager.js

Tool lifecycle management.

**Exports:**
```javascript
// Registration
function registerTool(config)             // Register new tool
function unregisterTool(toolId)           // Remove tool
function getTool(toolId)                  // Get tool by ID
function listTools()                      // List all tools

// Lifecycle
async function launchTool(toolId)         // Launch tool
async function stopTool(toolId)           // Stop tool
async function restartTool(toolId)        // Restart tool

// Status
function getToolStatus(toolId)            // Get tool status
function isToolRunning(toolId)            // Check if running

// Events
function on(event, callback)
function emit(event, data)
```

### src/main/toolInstaller.js

Tool installation and dependency management.

**Exports:**
```javascript
function validateToolDirectory(sourceDir)
async function installTool(sourceDir, options)
async function installDependencies(toolId, requirements)
async function uninstallTool(toolId)
function registerIpcHandlers(ipcMain)
function getUserPluginsDir()
function listInstalledTools()
```

### src/main/bundledToolInstaller.js

Installs tools shipped with the app on first run.

**Exports:**
```javascript
function registerIpcHandler(ipcMain)
async function installBundledTools()
```

### src/main/orchestrator.js

REST API server for external integration.

**Exports:**
```javascript
// Server management
function startServer(port)                // Start API server
function stopServer()                     // Stop API server
function getServerStatus()                // Get server status

// Routes
// GET  /api/status
// POST /api/tools/:id/command
// GET  /api/tools/:id/status
// POST /api/chat/message
// GET  /api/workspaces
// POST /api/workspaces
```

### src/main/tcpBridge.js

TCP client for tool communication.

**Exports:**
```javascript
// Connection
async function connectToTool(toolId, port)
function disconnect(toolId)
function isConnectedCheck(toolId)
function getConnectedPort(toolId)

// Communication
async function sendCommand(toolId, code)
function getPendingCommandCount(toolId)

// Event handling
function on(event, callback)
```

### src/main/udpDiscovery.js

Tool auto-discovery via UDP.

**Exports:**
```javascript
// Discovery
function startDiscovery(port)             // Start listening
function stopDiscovery()                    // Stop listening

// Events
function onBeacon(callback)               // On beacon received
function onToolDiscovered(callback)         // On new tool found

// Utilities
function parseBeacon(data)                  // Parse beacon data
```

### src/main/nativeEmbedding.js

Universal native window embedding for non-web tools. Supports multiple window toolkits:

| Toolkit | Window API | Used By |
|---------|-----------|---------|
| Qt (PyQt5/6, PySide2/6) | `setGeometry()`, `setWindowFlags()` | Blender |
| Tkinter | `geometry()`, `attributes('-topmost')` | Tk apps |
| wxWidgets | `SetSize()`, `Move()` | wx apps |
| GTK (GIMP, etc.) | `move()`, `resize()`, `set_keep_above()` | GIMP |
| UNO (LibreOffice) | `setPosSize()` | LibreOffice |
| Electron | `setBounds()` (JSON commands) | OpenPLC Editor |

**Exports:**
```javascript
// Window control
async function embedNativeWindow(toolId, bounds)
async function releaseNativeWindow(toolId)
async function repositionEmbedded(toolId, bounds, options)
async function sendPositionViaBridge(toolId, bounds)
async function sendDecorationsViaBridge(toolId, hideTitles)
async function sendAlwaysOnTopViaBridge(toolId, enabled)
function registerNativeEmbeddingHandlers(ipcMain)
```

**Window Type Routing:**
The `windowType` field in the manifest determines which embedding path is used:
- `"native"` (default) — Python code via TCP bridge → Qt/Tk/wx/GTK/UNO
- `"electron"` — JSON commands via TCP bridge → `BrowserWindow.setBounds()`
- `"web"` — `WebContentsView` inside SONG's window

### src/main/electronBridge.js

JSON-based window control for Electron tools (like OpenPLC Editor).

**Exports:**
```javascript
async function embed(toolId, bounds)
async function release(toolId)
async function reposition(toolId, bounds)
async function setAlwaysOnTop(toolId, enabled)
async function sendDecorations(toolId, hideTitles)
async function sendWindowCommand(toolId, cmd, data, timeoutMs)
```

**Protocol:**
```json
{"cmd": "window:setBounds", "data": {"x": 100, "y": 100, "width": 800, "height": 600}}
{"cmd": "window:focus", "data": {}}
{"cmd": "window:setAlwaysOnTop", "data": {"enabled": true}}
```

## UI & Windows

### src/main/windowManager.js

BrowserWindow management.

**Exports:**
```javascript
// Window creation
function createWindow(nativeEmbedding)    // Create main window
function createConfigurationWindow(parentWindow)
function createModelConfigWindow(activeWorkspaceId)
function createThemeConfigWindow()
function createEmbedderConfigWindow()

// Window management
function getMainWindow()                  // Get main window
function registerWindowHandlers(ipcMain)

// State
function saveWindowState()                // Save window state
function restoreWindowState()             // Restore window state
```

### src/main/webViewManager.js

WebContentsView management for web tools.

**Exports:**
```javascript
// View management
function createWebView(bounds)            // Create WebContentsView
function destroyWebView()                 // Destroy view
function showWebView()                    // Show view
function hideWebView()                    // Hide view

// Navigation
function loadURL(url)                     // Load URL
function goBack()                         // Navigate back
function goForward()                      // Navigate forward
function reload()                         // Reload page

// Bounds
function setWebViewBounds(bounds)         // Set view bounds
function getWebViewBounds()               // Get view bounds

// IPC
function registerIpc()                    // Register IPC handlers
```

### src/renderer/init.js

Main renderer process initialization.

**Exports:** None (renderer entry point)

**Key Functions:**
```javascript
// Initialization
function init()                           // Initialize renderer
function setupEventListeners()            // Setup DOM listeners
function setupIpcListeners()              // Setup IPC listeners
function setupAutoResize()                // Setup auto-resize
function setupSidebarResize()             // Setup sidebar resize
function loadWorkspaces()                 // Load workspaces
function initTheme()                      // Initialize theme
```

### src/renderer/workspace/workspace.js

Workspace loading and history management.

**Exports:**
```javascript
async function loadWorkspaces()
async function loadWorkspaceHistory(workspaceId, loadMore)
async function handleClearHistory()
async function handleSaveSession()
async function handleLoadSession()
```

### src/renderer/ui/messages.js

Message rendering and display.

**Exports:**
```javascript
function appendMessage(role, content, reasoning, timestamp, meta)
function appendSystemMessage(content, options)
function createMessageElement(role, content, reasoning, timestamp, meta)
function clearMessages()
function scrollToBottom(force)
```

### src/renderer/chat/input.js

Chat input handling.

**Exports:**
```javascript
function setupAutoResize()
async function handleSend()
function handleStop()
```

### src/renderer/tool/toolSelector.js

Tool selector rendering.

**Exports:**
```javascript
function renderToolSelector(tools)
function updateStartStopButtons(tool, overrideStatus)
```

## Utilities

### src/main/logger.js

Structured logging with Pino.

**Exports:**
```javascript
const { logger, childLogger, toolStream, streamLogger } = require('./logger');
const { ensureDirs } = require('./logger');

// Usage
logger.info('Message');
logger.error({ err }, 'Error occurred');
logger.debug({ data }, 'Debug data');
```

### src/main/errorCodes.js

Standardized error codes and result factory.

**Exports:**
```javascript
const codes = {
  // General
  UNKNOWN_ERROR: 'E000',
  INVALID_ARGUMENT: 'E001',
  NOT_FOUND: 'E002',
  
  // Network
  NETWORK_ERROR: 'E100',
  TIMEOUT: 'E101',
  CONNECTION_REFUSED: 'E102',
  
  // Tools
  TOOL_NOT_FOUND: 'E200',
  TOOL_LAUNCH_FAILED: 'E201',
  TOOL_COMMUNICATION_ERROR: 'E202',
  
  // AI
  PROVIDER_ERROR: 'E300',
  RATE_LIMITED: 'E301',
  INVALID_RESPONSE: 'E302',
  
  // Files
  FILE_NOT_FOUND: 'E400',
  PERMISSION_DENIED: 'E401',
  INVALID_FORMAT: 'E402',
};

function result(code, message, details)
function wrap(fn, code, message)
function isErrorResult(result)
function isRetryable(result)
```

### src/main/retry.js

Exponential backoff retry logic.

**Exports:**
```javascript
async function withRetry(fn, options)
// Options: { maxRetries: 3, delay: 1000, backoff: 2 }
```

### src/main/validation.js

Input validation utilities.

**Exports:**
```javascript
function validateToolConfig(config)
function validateProviderConfig(config)
function validateWorkspaceConfig(config)
```

### src/main/errorBoundary.js

Global crash protection.

**Exports:**
```javascript
function registerErrorBoundary()
```

### src/main/codeview.js

Code editor workspace (native).

**Exports:**
```javascript
function cv_open(name, path)
function cv_close(name, options)
function cv_get_content(name)
function cv_get_diff(name)
function cv_write_file(name, content)
function cv_apply_edit(name, oldString, newString)
function cv_info(name)
// ... and more cv_* functions
```

**Exports:**
```javascript
// Validators
function isValidUUID(str)                 // Check UUID format
function isValidPort(num)                 // Check port number
function isValidURL(str)                  // Check URL format
function isValidPath(str)                 // Check path validity

// Sanitizers
function sanitizePath(path)               // Sanitize file path
function sanitizeCommand(cmd)             // Sanitize command

// Schemas
const ProviderSchema = Joi.object({...});
const ToolSchema = Joi.object({...});

// Validation
function validateProvider(config)           // Validate provider config
function validateTool(config)             // Validate tool config
```

---

For tool integration details, see TOOLS.md.
