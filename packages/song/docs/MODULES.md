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
    "start": "…/electron-forge.js start",
    "test": "node src/main/test_fixes.js && node src/main/test_vision.js",
    "package": "…/electron-forge.js package && node scripts/smoke-packaged-song.mjs",
    "package:mac": "… --platform=darwin --arch=arm64 …",
    "package:linux": "… --platform=linux --arch=x64 …",
    "package:win64": "… --platform=win32 --arch=x64 …",
    "make:win64": "… make --platform=win32 --arch=x64",
    "publish": "…/electron-forge.js publish"
  }
}
```

The root workspace `package.json` adds `build`, `build:core`, `test`, `lint`, and
the `package:*` / `make:win64` wrappers. See the repository README.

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
  releasePort(toolId),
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

// Module-private helpers (not exported, called internally by setActiveTool)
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
  preserveInterruptedTurn(workspace, options, errResult, reasonLabel)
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
- `message-added` — new message added
- `message-updated` — message updated (streaming)
- `message-edited` / `cleared`
- `assistant-stream-started` / `assistant-stream-chunk` / `assistant-stream-ended`
- `tool-call-started` / `tool-call-status` / `tool-call-completed`
- `busy-changed` — a turn started or finished

### src/main/providers.js

Unified LLM provider interface.

**Exports:**
```javascript
getProvider, listProviders, listModels, getOllamaThinking,
updateProvider, normalizeProviderId, validateProviderConfig,
getProviderDefaultSettings, setProviderDefaultSettings,
getAllProviderDefaultSettings, loadProviderDefaultSettings,
setProviderState, getProviderState,
onProviderUpdated, onProviderStateChanged
```

Provider definitions (25) come from `@song-swarm/llm-core/providers`.
Actual provider calls live in `chatView.js` `callProvider()`.

> The `src/main/tools/` modules are documented under [Tool Management](#tool-management).

### src/main/codexAdapter.js

Local @openai/codex-sdk wrapper.

**Exports:**
```javascript
DEFAULT_CODEX_MODELS, callCodexProvider, createThread,
resumeThread, getOrCreateThread, getThreadId, …
```

### src/main/conversationSummarizer.js

Conversation summarization for context pruning.

**Exports:**
```javascript
summarizeBlock, summarizeArchiveMessage, tokenCount,
modelTokenCount, compactRollingSummary
```

### src/main/systemPrompt.js

Default system prompt management.

**Exports:**
```javascript
getDefaultSystemPrompt()   // reads docs/SYSTEM_PROMPT.md (cached)
isDefaultPrompt(prompt)
getTeamPreamble()          // short identity preamble used with tool prompts
```

If `docs/SYSTEM_PROMPT.md` is missing, `getDefaultSystemPrompt()` falls back to a
single-line string. The packaged build must therefore ship that file — see the
`ignore` list in `forge.config.js`.

## RAG Pipeline

### src/main/vectorStore.js

File-based vector database with pluggable embedding providers.

**Exports:**
```javascript
// Chunking
chunkText, extractText

// JSON store (legacy)
VectorStore, VectorStoreManager, vectorStoreManager

// SQLite store
SqliteVectorStore, SqliteVectorStoreManager, initSqliteStore,
getActiveManager, migrateJsonToSqlite, serializeEmbedding, deserializeEmbedding

// Convenience functions (delegate to the active manager)
search(workspaceId, query, topK, threshold)
addDocuments(workspaceId, docs)
listDocuments(workspaceId)
setDocumentEnabled(workspaceId, source, enabled)
deleteDocument(workspaceId, source)
getDocumentStats(workspaceId)
```

### src/main/sqliteVectorStore.js

SQLite-backed vector store with FTS5 for hybrid (vector + keyword) search.

**Exports:**
```javascript
SqliteVectorStore, SqliteVectorStoreManager,
migrateJsonToSqlite, cosineSimilarity,
serializeEmbedding, deserializeEmbedding
```

### src/main/embedders.js

Text embedding generation.

**Exports:**
```javascript
EmbedderManager, OllamaEmbedder, LMStudioEmbedder,
FallbackEmbedder, embedderManager
```

`FallbackEmbedder` is the hash-based default that needs no external service.

### src/main/documentProcessor.js

Document text extraction (PDF, DOCX, CSV, TXT, HTML, Markdown).

**Exports:**
```javascript
DocumentProcessor, processor,
processDocument(input, options), processBatch(documents, options),
extractText(buffer, type), detectType(fileName), getSupportedTypes()
```

### src/main/chunkingUtils.js

**Exports:**
```javascript
chunkText, extractText
```

## Tool Management

### src/main/tools/

The tool system: definitions, dispatch, and the agentic loop.
`src/main/shellTools.js` is a 7-line backward-compatible shim that re-exports
`./tools` — new code should require `./tools` directly.

#### src/main/tools/index.js

**Exports:**
```javascript
module.exports = {
  TOOL_DEFINITIONS,
  truncateContent,
  executeTool,
  reactLoop,
  agenticLoop,
  getEnabledToolDefinitions
};
```

#### src/main/tools/definitions.js

The 35 built-in tool definitions plus the dynamic MCP and JSON-RPC generators.

**Exports:**
```javascript
const TOOL_DEFINITIONS          // 35 built-in tools
function getAllToolDefinitions() // static + MCP + JSON-RPC
function truncateContent(content, maxLength = 50000)
```

The built-ins: `shell`, `read_file`, `image_open`, `write_file`, `list_dir`, `grep`,
`web_search`, `web_query`, `web_research`, `current_time`, `turn_index`, `turn_lookup`,
`install_songtool`, `activate_tool`, `update_songtool`, and the 20 `cv_*` CodeView
tools (`cv_open`, `cv_close`, `cv_discard`, `cv_list_workspaces`, `cv_get_line`,
`cv_get_lines`, `cv_set_line`, `cv_insert_after`, `cv_insert_before`, `cv_delete_line`,
`cv_find`, `cv_replace`, `cv_get_content`, `cv_get_diff`, `cv_write_file`,
`cv_apply_edit`, `cv_get_context`, `cv_save`, `cv_reset`, `cv_info`).

#### src/main/tools/executor.js

Dispatch by name prefix and then by switch.

**Exports:**
```javascript
async function executeTool(name, args, toolContext)
```

#### src/main/tools/agenticLoop.js

OpenAI `tool_calls` loop with streaming. Up to 200 rounds.

**Exports:**
```javascript
async function agenticLoop(callOnce, messages, opts)
function getEnabledToolDefinitions()   // filtered by internalToolsState
```

#### src/main/tools/reactLoop.js

ReAct-style loop, used when `opts.useReact` is set.

**Exports:**
```javascript
async function reactLoop(callOnce, messages, toolContext)
```

#### src/main/tools/codeviewTools.js

Handlers for the 20 `cv_*` CodeView tools.

**Exports:**
```javascript
toolCvOpen, toolCvClose, toolCvDiscard, toolCvListWorkspaces,
toolCvGetLine, toolCvGetLines, toolCvSetLine, toolCvInsertAfter,
toolCvInsertBefore, toolCvDeleteLine, toolCvFind, toolCvReplace,
toolCvGetContent, toolCvGetDiff, toolCvWriteFile, toolCvApplyEdit,
toolCvGetContext, toolCvSave, toolCvReset, toolCvInfo
```

#### src/main/tools/toolInstallTool.js

**Exports:**
```javascript
toolInstallSongtool, toolUpdateSongtool, toolActivateTool
```

#### src/main/tools/webQueryTool.js

**Exports:**
```javascript
toolWebSearch, toolWebResearch, toolWebQuery,
parseSearchResults, buildResearchSearchQuery, buildResearchFetchQuery
```

### src/main/pluginManager.js

Plugin manager for tool discovery and lifecycle.

**Exports:**
```javascript
// Discovery
MANIFEST_NAME, getUserPluginsDir,
scanPlugins, discoverAndRegister, rescan,
getPlugin, getAllPlugins, isDiscovered,
resolveVenvPython
```

### src/main/toolManager.js

Tool lifecycle management.

**Exports:**
```javascript
initToolIpc, listTools, buildLaunchEnvironment,
handleLaunch, handleStop
```

`handleLaunch` is idempotent: if a tracked process or a listener on the assigned
port already exists, Song connects to it instead of spawning a second process.
`handleStop` sends termination to the tracked process and force-kills after a
timeout.

### src/main/toolInstaller.js

Tool installation and dependency management.

**Exports:**
```javascript
validateToolDirectory, installTool, installToolPackage, updateTool,
installDependencies, runInstallHook, validateLaunchEnv, readResolvedToolEnv,
getToolLaunchEnv, uninstallTool, registerIpcHandlers, getUserPluginsDir,
listInstalledTools, registerToolMcpServers, unregisterToolMcpServers,
PACKAGE_EXTENSION
```

### src/main/bundledToolInstaller.js

Installs tools shipped in `bundled-tools/` on first run.

> **Currently unused.** `bundled-tools/` contains only `.gitkeep`, and Song no
> longer calls this on startup or wires its IPC handler. Tools are installed
> individually from the public `tools/` folder instead. The module is kept in
> the tree but nothing references it.

**Exports:**
```javascript
registerIpcHandler(ipcMain)
installBundledTools()
discoverBundledTools()
```

### src/main/orchestrator.js

Local HTTP API on `127.0.0.1:9000` for tool lifecycle. Plain Node `http` server —
not Express. Mutating routes require a bearer token (`getSecret()`).

**Exports:**
```javascript
function startOrchestratorServer(port = 9000)
function stopOrchestratorServer()
function handleGetServices(res)
function handleStartTool(toolId, res)
function handleStopTool(toolId, res)
function getProcessRegistry()
function getSecret()                      // Orchestrator bearer token
```

**Routes:**
```
GET  /services               → list registered services
POST /services               → register a service (auth)
GET  /health                 → { status, uptime }
GET  /codeview/workspaces    → CodeView workspace info
GET  /codeview/content?name= → one CodeView workspace's content
POST /start?id=…             → launch a tool (auth)
POST /stop?id=…              → stop a tool (auth)
WS   /codeview/ws            → { type: "codeview-changed" } broadcasts
```

### src/main/jsonRpcManager.js

JSON-RPC 2.0 client for external tools. Discovers methods via `rpc.discover`,
executes them over HTTP, and opens a WebSocket for server pushes when the tool
advertises `"transport": ["http", "websocket"]`. Results larger than 8 000 chars
are stashed into a CodeView workspace.

**Key methods:** `init()`, `shutdown()`, `addEndpoint()`, `removeEndpoint()`,
`connectEndpoint()`, `disconnectEndpoint()`, `executeTool()`, `getAllTools()`

### src/main/mcpManager.js

MCP client. Connects to stdio, SSE, and streamable-HTTP servers and exposes their
tools as `mcp_{serverId}_{toolName}`. Tools may declare their own `mcpServers`
in `bridge_context.json`; those are connected lazily when the tool launches.

**Key methods:** `init()`, `shutdown()`, `addServer()`, `removeServer()`,
`connectServer()`, `disconnectServer()`, `getAllServers()`, `getAllTools()`

### src/main/nativeEmbedding.js

Universal native window embedding for non-web tools. Supports multiple window toolkits:

| Toolkit | Window API | Used By |
|---------|-----------|---------|
| Qt (PyQt5/6, PySide2/6) | `setGeometry()`, `setWindowFlags()` | Blender |
| Tkinter | `geometry()`, `attributes('-topmost')` | Tk apps |
| wxWidgets | `SetSize()`, `Move()` | wx apps |
| GTK | `move()`, `resize()`, `set_keep_above()` | GTK apps |
| UNO (LibreOffice) | `setPosSize()` | LibreOffice |
| Electron | `setBounds()` (JSON commands) | Electron-hosted tools |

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

JSON-based window control for Electron-hosted tools.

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

Renderer modules are plain scripts loaded by `<script>` tags in the HTML files,
not ES modules — functions are global, not exported.

**Functions:**
```javascript
switchWorkspace(workspaceId, opts)
renderInFlightTurn(workspaceId)
loadWorkspaces()
handleClearHistory()
handleSaveSession()
handleLoadSession()
```

### src/renderer/ui/messages.js

Message rendering and display.

**Functions:**
```javascript
appendMessage(role, content, reasoning, _toolCallFlag, timestamp, metadata)
appendSystemMessage(content, isError)
createMessageElement(role, content, reasoning, timestamp, metadata)
buildEmptyChatGuide()      // empty-workspace "Start here" guide
removeEmptyChatGuide()
clearMessages()
```

### src/renderer/chat/input.js

Chat input handling.

**Functions:**
```javascript
sendCommand(content)
handleSend()
stopCommand()
setupAutoResize()
attachImage(filePath) / attachDroppedImages(files)
```

### src/renderer/tool/toolSelector.js

Tool selector rendering.

**Functions:**
```javascript
renderToolSelector(tools)
updateStartStopButtons(tool, overrideStatus, isEmbedded)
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
codes        // flat map of string codes, e.g. WORKSPACE_NOT_FOUND
result(code, message, details)   // → { success:false, error:{code,message,details,timestamp} }
wrap(err, code, context)         // → Error with .code, .context, original stack
isErrorResult(value)
isRetryable(err)
```

Codes are the same string on both sides, e.g. `codes.WORKSPACE_NOT_FOUND ===
'WORKSPACE_NOT_FOUND'`. The renderer maps them to user-facing text in
`src/renderer/core/utils.js` (`rendererErrorMap`).

### src/main/retry.js

Exponential backoff retry logic.

**Exports:**
```javascript
withRetry(fn, options), sleep(ms)
```

### src/main/validation.js

Input validation utilities.

**Exports:**
```javascript
validateActiveTool, validateJsonRpcEndpoint, registerValidationHandlers(ipcMain)
```

### src/main/errorBoundary.js

Global crash protection.

Registered as a side effect when `main.js` requires it — there is no exported
setup function. Exports only `reset()` to clear the uncaught-exception counter
after a recovery.

### src/main/codeview.js

The CodeView in-memory editor workspace store. Every `cv_*` tool handler in
`tools/codeviewTools.js` is a thin wrapper over these functions.

**Exports:**
```javascript
CodeView, WorkspaceManager,
isSupportedTextFile, getSupportedTextExtensions()

cv_open, cv_open_in_memory, cv_close, cv_discard, cv_list_workspaces,
cv_get_line, cv_get_lines, cv_set_line, cv_insert_after, cv_insert_before,
cv_delete_line, cv_find, cv_replace, cv_get_content, cv_get_diff,
cv_write_file, cv_apply_edit, cv_get_context, cv_save, cv_reset, cv_info
```

Emits `codeview-changed` on the event bus; the orchestrator broadcasts it to
`/codeview/ws` subscribers.

---

For tool integration details, see [SONG-RPC-TOOL-GUIDE.md](../../../SONG-RPC-TOOL-GUIDE.md).
