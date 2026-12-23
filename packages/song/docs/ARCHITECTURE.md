# SONG Architecture

This document describes the system architecture, component interactions, and data flows within SONG.

## Table of Contents

- [High-Level Architecture](#high-level-architecture)
- [Process Model](#process-model)
- [Main Process Components](#main-process-components)
- [Renderer Process Components](#renderer-process-components)
- [IPC Communication](#ipc-communication)
- [State Management](#state-management)
- [Data Flows](#data-flows)
- [Security Model](#security-model)

## High-Level Architecture

SONG is built on Electron, which provides a multi-process architecture:

```
┌─────────────────────────────────────────────────────────────┐
│                    MAIN PROCESS (Node.js)                    │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │ main.js     │  │chatView.js  │  │   orchestrator.js   │  │
│  │ (Lifecycle) │  │ (Chat Mgmt) │  │   (REST API:9000)   │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│         All under src/main/                                  │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼ IPC (Preload Bridge)
┌─────────────────────────────────────────────────────────────┐
│                  RENDERER PROCESS (Browser)                  │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │ index.html  │  │ init.js      │  │ configuration.html  │  │
│  │ (Main UI)   │  │ (Renderer)  │  │ (Settings UI)       │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│         All under src/renderer/                              │
└─────────────────────────────────────────────────────────────┘
```

## Process Model

### Main Process

The main process runs Node.js and has full access to system resources. All modules live under `src/main/`:

| Component | Path | Responsibility |
|-----------|------|--------------|
| `main.js` | `src/main/main.js` | Application lifecycle, window creation, IPC registration |
| `chatView.js` | `src/main/chatView.js` | Chat session management, streaming responses |
| `providers.js` | `src/main/providers.js` | Unified LLM provider interface |
| `tools/` | `src/main/tools/` | Tool definitions, dispatch, and the agentic loop |
| `vectorStore.js` | `src/main/vectorStore.js` | File-based vector database |
| `sqliteVectorStore.js` | `src/main/sqliteVectorStore.js` | SQLite-backed vector store with FTS5 |
| `embedders.js` | `src/main/embedders.js` | Text embedding generation |
| `documentProcessor.js` | `src/main/documentProcessor.js` | Document text extraction |
| `chunkingUtils.js` | `src/main/chunkingUtils.js` | Text chunking and extraction |
| `toolManager.js` | `src/main/toolManager.js` | Tool registration and lifecycle |
| `toolInstaller.js` | `src/main/toolInstaller.js` | Tool installation and dependency management |
| `orchestrator.js` | `src/main/orchestrator.js` | Local HTTP API (port 9000) for tool/service state |
| `networkManager.js` | `src/main/networkManager.js` | Orchestrator lifecycle and service registration |
| `jsonRpcManager.js` | `src/main/jsonRpcManager.js` | JSON-RPC 2.0 client (HTTP + WebSocket push) |
| `jsonRpcState.js` | `src/main/jsonRpcState.js` | Persisted JSON-RPC endpoint configs |
| `mcpManager.js` | `src/main/mcpManager.js` | MCP client (stdio / SSE / streamable HTTP) |
| `mcpState.js` | `src/main/mcpState.js` | Persisted MCP server configs |
| `nativeEmbedding.js` | `src/main/nativeEmbedding.js` | Native window control (Qt/Tk/wx/GTK/UNO) |
| `electronBridge.js` | `src/main/electronBridge.js` | JSON-based window control for Electron tools |
| `windowManager.js` | `src/main/windowManager.js` | BrowserWindow management |
| `webViewManager.js` | `src/main/webViewManager.js` | WebContentsView management |
| `globalStore.js` | `src/main/globalStore.js` | Centralized application state |
| `stateManager.js` | `src/main/stateManager.js` | Persistence layer |
| `ipcSync.js` | `src/main/ipcSync.js` | State synchronization |
| `ipcCommands.js` | `src/main/ipcCommands.js` | IPC command routing |
| `logger.js` | `src/main/logger.js` | Logging |
| `errorCodes.js` | `src/main/errorCodes.js` | Error handling |
| `errorBoundary.js` | `src/main/errorBoundary.js` | Crash protection |
| `retry.js` | `src/main/retry.js` | Retry logic |
| `validation.js` | `src/main/validation.js` | Input validation |
| `codexAdapter.js` | `src/main/codexAdapter.js` | Codex SDK wrapper |
| `codeview.js` | `src/main/codeview.js` | Code editor workspace |
| `conversationSummarizer.js` | `src/main/conversationSummarizer.js` | Conversation summarization |
| `systemPrompt.js` | `src/main/systemPrompt.js` | Default system prompt |
| `internalToolsState.js` | `src/main/internalToolsState.js` | Internal tools enable/disable |
| `venvManager.js` | `src/main/venvManager.js` | Python venv management |
| `bundledToolInstaller.js` | `src/main/bundledToolInstaller.js` | Installs `bundled-tools/` (ships empty; unused) |
| `pluginManager.js` | `src/main/pluginManager.js` | Plugin discovery and registration |
| `preload.js` | `src/main/preload.js` | IPC bridge (exposes `window.songApi`) |
| `tools/` | `src/main/tools/` | Refactored tool system |
| `tools/index.js` | `src/main/tools/index.js` | Re-exports all tool modules |
| `tools/definitions.js` | `src/main/tools/definitions.js` | 35 built-in TOOL_DEFINITIONS + dynamic MCP/JSON-RPC tools |
| `tools/executor.js` | `src/main/tools/executor.js` | Tool dispatch switch |
| `tools/agenticLoop.js` | `src/main/tools/agenticLoop.js` | OpenAI tool_calls loop |
| `tools/reactLoop.js` | `src/main/tools/reactLoop.js` | ReAct loop |
| `tools/codeviewTools.js` | `src/main/tools/codeviewTools.js` | CodeView handlers |
| `tools/toolInstallTool.js` | `src/main/tools/toolInstallTool.js` | `install_songtool` / `activate_tool` handlers |
| `tools/webQueryTool.js` | `src/main/tools/webQueryTool.js` | `web_search` / `web_query` / `web_research` |
| `ipcAuth.js` | `src/main/ipcAuth.js` | Sender-window checks for privileged IPC |
| `secretStore.js` | `src/main/secretStore.js` | API key storage |
| `toolNotes.js` | `src/main/toolNotes.js` | Model-documented per-tool notes |
| `localInferenceManager.js` | `src/main/localInferenceManager.js` | Managed local runtimes (MLX / vLLM / llama-server) |
| `localModelCatalog.js` | `src/main/localModelCatalog.js` | Local model discovery |
| `localMedia.js` | `src/main/localMedia.js` | `song-media://` allowlist |
| `imageAttachments.js` | `src/main/imageAttachments.js` | Image attach and vision gating |
| `researchBrowser.js` | `src/main/researchBrowser.js` | Isolated browser for web tools |
| `routeResolver.js` | `src/main/routeResolver.js` | Auto model routing |
| `requestContext.js` | `src/main/requestContext.js` | Per-request context (current time) |
| `codexRuntime.js` | `src/main/codexRuntime.js` | Pinned Codex CLI download and cache |
| `usageMeter.js` | `src/main/usageMeter.js` | Token usage metering |
| `usageStore.js` | `src/main/usageStore.js` | Usage persistence |

### Renderer Process

The renderer process runs Chromium with restricted access. All modules live under `src/renderer/`:

| Component | Path | Responsibility |
|-----------|------|--------------|
| `index.html` | `index.html` | Main UI: chat sidebar + tool panel |
| `configuration.html` | `configuration.html` | Settings UI (10 tabs, loads `src/renderer/config/`) |
| `contextDisplay.html` | `contextDisplay.html` | Context inspector window |
| `init.js` | `src/renderer/init.js` | Renderer initialization |
| `config/*Tab.js` | `src/renderer/config/` | One module per settings tab |
| `ui/*.js` | `src/renderer/ui/` | Message rendering, streaming, chronological bubbles |
| `workspace/*.js` | `src/renderer/workspace/` | Workspace switching + provider/model selectors |
| `tool/*.js` | `src/renderer/tool/` | Tool selector, tool state, embedded webview |
| `chat/*.js` | `src/renderer/chat/` | Chat input and document/image upload |
| `tabs/tabs.js` | `src/renderer/tabs/tabs.js` | Browser-style workspace tabs |

> `modelConfig.html`, `embedderConfig.html`, `themeConfig.html`, and
> `toolConfig.html` are legacy single-purpose windows. Nothing loads them today —
> the `open-model-config` / `open-theme-config` / `open-embedder-config` IPC
> handlers all open `configuration.html` on the matching tab instead.

## Main Process Components

### Application Lifecycle (main.js)

```javascript
// Entry point that coordinates all modules
app.whenReady().then(() => {
  createMainWindow();
  initializeServices();
  registerIpcHandlers();
});
```

Responsibilities:
- Window creation and management
- IPC handler registration
- Service initialization
- Application menu setup
- Protocol handling

### Chat Management (chatView.js)

Core chat functionality:

```javascript
// exports: { ChatView, ChatViewManager, chatViewManager }
// One ChatView per workspace; ChatViewManager owns the map of them.
const view = chatViewManager.getView(workspaceId);
await view.sendMessage(content, options);      // runs one full turn
await view.streamResponse(prompt, ctx, ws, provider, options);
```

Features:
- One `ChatView` per workspace, all owned by `ChatViewManager`
- Streaming response handling with chronological assistant bubbles
- Tool-call detection and execution via `tools/agenticLoop.js`
- Message history persistence and pruning with rolling summaries
- Abort support (`workspace:abort`)

### LLM Providers (providers.js)

Unified interface for multiple LLM providers:

Provider definitions live in `packages/llm-core/src/providers/definitions.ts`.
`providers.js` wraps them for the main process.

```javascript
// Key exports: getProvider, listProviders, listModels, updateProvider, ...
const provider = providers.getProvider('ollama');
const models   = await providers.listModels('ollama');
```

Supported providers (25 definitions): OpenAI, Anthropic, Google AI, xAI, DeepSeek,
Mistral, Groq, Together, Cerebras, Fireworks, Perplexity, Cohere, Azure OpenAI,
AWS Bedrock, OpenRouter, GitHub Copilot, Ollama, LM Studio, vLLM, llama.cpp,
LiteLLM, Cohira Local (managed local inference), Codex (Codex SDK), Custom.
`cohira-auto` exists in the definitions but is hidden in Song.

### Vector Store (vectorStore.js)

SQLite-based vector database for RAG:

```javascript
// Key operations
await vectorStore.search(workspaceId, query, topK);
await vectorStore.addDocument(workspaceId, document);
await vectorStore.deleteDocument(workspaceId, docId);
```

Features:
- Document chunking with overlap
- Similarity search using cosine distance
- Workspace isolation
- Metadata storage

### Tool Management (toolManager.js)

External tool lifecycle management:

```javascript
// A service record in globalStore, keyed by toolId
{
  toolId: "blender",
  launchCommand: ["<venv-python>", "app.py", "--port", "7332"],
  workingDir: "<userData>/plugins/blender",
  uiUrl: null,
  manifest: { /* bridge_context.json */ },
  port: 7332,
  status: "stopped" | "launching" | "running" | "idle" | "error"
}

// Operations (exported from toolManager.js)
await toolManager.handleLaunch(toolId);
await toolManager.handleStop(toolId);
toolManager.listTools();
```

### Orchestrator (orchestrator.js)

REST API server for external integration:

A plain Node `http` server on `127.0.0.1:9000` (not Express). Real routes:

```javascript
GET  /services              // list registered services
POST /services              // register a service (auth required)
GET  /health                // { status: "ok", uptime }
GET  /codeview/workspaces   // CodeView workspace info
GET  /codeview/content?name=…
POST /start?id=…            // launch a tool (auth required)
POST /stop?id=…             // stop a tool (auth required)
```

See [API.md](API.md) for request and response shapes.

## Renderer Process Components

### Main UI (index.html)

Layout structure:
- Left sidebar: Chat interface
  - Status pill (provider connection)
  - Collapsible system prompt
  - Message history (scrollable)
  - Chat input with upload button
- Right panel: Tool view
  - Embedded tool window or placeholder

### Chat UI (src/renderer/)

Responsibilities split across modules:
- `src/renderer/init.js` — Renderer initialization, event setup
- `src/renderer/workspace/workspace.js` — Workspace loading and history
- `src/renderer/ui/messages.js` — Message rendering (Markdown support)
- `src/renderer/chat/input.js` — Chat input handling
- `src/renderer/tool/toolSelector.js` — Tool selector rendering

Features:
- Streaming text animation
- Tool call visualization
- File upload handling
- Event listener management

### Settings UI (configuration.html)

Ten tabs, rendered by `src/renderer/config/*Tab.js`:

- **Models** — provider, model, and generation settings
- **Embedders** — embedding provider for RAG
- **Theme** — UI customization
- **Library** — per-workspace documents and RAG settings
- **Sessions** — export/import conversations
- **External Tools** — install, launch, and configure tools
- **Internal Tools** — enable/disable the 35 built-in tools
- **MCP Servers** — MCP client configuration
- **JSON-RPC** — JSON-RPC endpoint configuration

## IPC Communication

### Preload Script (preload.js)

Exposes safe APIs to renderer as `window.songApi` (~149 methods):

```javascript
contextBridge.exposeInMainWorld('songApi', {
  // Chat
  sendChatMessage: (workspaceId, content, options) =>
    ipcRenderer.invoke('workspace:chat', workspaceId, content, options),
  onChatStream: (callback) =>
    ipcRenderer.on('workspace:chat-stream', (event, payload) => callback(payload)),

  // Tools
  launchTool: (toolId) => ipcRenderer.invoke('tool:launch', toolId),
  stopTool:   (toolId) => ipcRenderer.invoke('tool:stop', toolId),
  onToolStatusUpdated: (cb) => ipcRenderer.on('tool-status-updated', (e, p) => cb(p)),

  // Workspaces
  getWorkspaces: () => ipcRenderer.invoke('workspace:list'),
  getWorkspace:  (id) => ipcRenderer.invoke('workspace:get', id),

  // Documents
  uploadDocument: (workspaceId, document) =>
    ipcRenderer.invoke('document:upload', workspaceId, document),
});
```

### IPC Channels

Channels are namespaced by area. The full list lives in the `ipcMain.handle(...)`
calls under `src/main/` and in `src/main/preload.js`.

Renderer → Main (a representative sample):

| Channel | Purpose |
|---------|---------|
| `workspace:chat` | Send a chat message and stream the reply |
| `workspace:history` | Load conversation history for a workspace |
| `workspace:create` / `:update` / `:delete` | Workspace CRUD |
| `workspace:abort` | Cancel an in-flight turn |
| `document:upload` / `:list` / `:search` | Document library |
| `tool:list-installed` / `:launch` / `:stop` | Tool lifecycle |
| `tool:install-package` | Install a `.songtool` package |
| `provider:list` / `:update` / `:list-models` | Provider configuration |
| `jsonrpc:list-endpoints` / `:execute-tool` | JSON-RPC endpoints |
| `mcp:list-servers` / `:connect-server` | MCP servers |
| `theme:get` / `:save` | Theme settings |
| `window:chat-only-mode` | Collapse to chat-only layout |

Main → Renderer:

| Channel | Purpose |
|---------|---------|
| `workspace:chat-stream` | New or updated message in a workspace |
| `workspace:assistant-stream-started` / `-ended` | Chronological turn boundaries |
| `workspace:tool-call-started` / `-completed` | Tool-call bubble lifecycle |
| `active-tool-changed` | The active tool changed |
| `tool-primed` | A tool activated; its docs are now in CodeView |
| `tool-status-updated` | Tool process status changed |
| `services-updated` | The installed-tool list changed |
| `tool:package-install-result` | Outcome of a `.songtool` install |
| `config:init` / `config:switch-tab` | Configuration window handshake |
| `jsonrpc:event` / `workspace:push-event` | Async push from a tool |

## State Management

### Global Store (globalStore.js)

Centralized singleton state:

```javascript
const globalStore = {
  // Services
  services: new Map(),
  
  // Processes
  processes: new Map(),
  
  // Active tool
  activeTool: null,
  
  // Workspaces
  workspaces: new Map(),
  
  // Windows
  mainWindow: null,
  configWindow: null,
  
  // Chat
  currentSession: null,
  
  // Methods
  get(key), set(key, value), subscribe(callback)
};
```

### Persistence (stateManager.js)

Saves state to disk:

| File | Location | Content |
|------|----------|---------|
| `ui-state.json` | `app.getPath('userData')` | Window bounds, sidebar state |
| `services.json` | `app.getPath('userData')` | Registered tools |
| `providers.json` | `app.getPath('userData')` | LLM provider configs |
| `theme.json` | `app.getPath('userData')` | Theme settings |
| `workspaces/` | `data/vector_store/workspaces/` | Chat history, documents |

### Synchronization (ipcSync.js)

Ensures UI consistency and handles tool documentation auto-loading:

```javascript
// Every mutation broadcasts a named event to all windows, e.g.
ipcSync.updateService(toolId, { status: 'running' });   // → 'services-updated'
ipcSync.emitActiveToolChanged(activeTool);              // → 'active-tool-changed'

// Renderer subscribes with the matching on* helper
window.songApi.onServicesUpdated((tools) => renderToolSelector(tools));

// Tool activation triggers tooldocs auto-loading
ipcSync.setActiveTool(activeTool);
// 1. Closes previous tool's tooldocs (cv_discard)
// 2. Loads new tool's {workingDir}/tooldocs/ into CodeView
// 3. Emits 'tool-primed' with docs listing for the model
```

## Data Flows

### Chat with RAG

1. User types a message in the renderer
2. Renderer sends `workspace:chat` IPC to main
3. `chatView.js` resolves the route, then builds context (RAG search, system
   prompt, active-tool manifest, installed-tools list, conversation summaries)
4. `callProvider()` calls the LLM provider with streaming
5. `tools/agenticLoop.js` runs the tool-call loop (up to 200 rounds)
6. Provider streams tokens back; main emits `workspace:chat-stream` per chunk
7. Renderer displays chunks as they arrive
8. Main persists the conversation to the workspace

### Tool Activation with Documentation

1. User selects a tool in the UI
2. Renderer sends `ipc:set-active-tool` IPC to main
3. Main calls `ipcSync.setActiveTool()`:
   - Discards previous tool's tooldocs via `closeToolDocs()`
   - Scans `{workingDir}/tooldocs/` for text files
   - Opens each in CodeView as `tool-{toolId}-{filename}`
   - Emits `tool-primed` with docs listing
4. Renderer receives `tool-primed`, appends system message with:
   - Tool capabilities, quick start, examples
   - Auto-loaded documentation listing with workspace names and line counts
5. Model sees the system message and can `cv_get_content("tool-{toolId}-{filename}")` to read docs
6. User sends a message — model has full tool context + documentation

### Tool Execution

1. AI generates a tool call in its response
2. `tools/agenticLoop.js` collects the calls for the round
3. `tools/executor.js` `executeTool(name, args, ctx)` dispatches by name
   - built-ins (`shell`, `read_file`, `cv_*`, …) hit the switch
   - `mcp_*` goes to `mcpManager`
   - `jsonrpc_*` goes to `jsonRpcManager`
4. The result is stringified and appended as a `tool` message
5. The loop calls the model again with the result, up to 200 rounds

### Document Upload

1. User selects file in renderer
2. Renderer sends `document:upload` IPC
3. Main reads file and detects MIME type
4. `documentProcessor.js` extracts text
5. Text chunked using `chunkingUtils.js`
6. `embedders.js` generates embeddings
7. Chunks stored in `vectorStore.js`
8. Renderer shows upload complete

## Security Model

### Network Security

- **Loopback Only**: All services bind to `127.0.0.1`
- **No External Exposure**: Tools cannot be accessed from network
- **IPC Isolation**: Renderer cannot access Node.js APIs directly

### Process Isolation

- **Context Isolation**: Preload script is the only bridge
- **Sandbox**: Renderer runs in Chromium sandbox
- **CSP**: Content Security Policy restricts script sources

### Data Security

- **Local Storage**: All data stored locally
- **No Cloud Upload**: Documents stay on local machine
- **API Key Storage**: Keys stored in local config (not transmitted)

---

For implementation details, see MODULES.md.
