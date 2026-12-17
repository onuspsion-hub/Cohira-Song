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
| `shellTools.js` | `src/main/tools/index.js` | Tool definitions and agentic execution |
| `vectorStore.js` | `src/main/vectorStore.js` | File-based vector database |
| `sqliteVectorStore.js` | `src/main/sqliteVectorStore.js` | SQLite-backed vector store with FTS5 |
| `embedders.js` | `src/main/embedders.js` | Text embedding generation |
| `documentProcessor.js` | `src/main/documentProcessor.js` | Document text extraction |
| `chunkingUtils.js` | `src/main/chunkingUtils.js` | Text chunking and extraction |
| `toolManager.js` | `src/main/toolManager.js` | Tool registration and lifecycle |
| `toolInstaller.js` | `src/main/toolInstaller.js` | Tool installation and dependency management |
| `orchestrator.js` | `src/main/orchestrator.js` | REST API server for external tools |
| `tcpBridge.js` | `src/main/tcpBridge.js` | TCP client for tool communication |
| `udpDiscovery.js` | `src/main/udpDiscovery.js` | Tool auto-discovery |
| `nativeEmbedding.js` | `src/main/nativeEmbedding.js` | Native window control (Qt/Tk/wx/GTK/Electron) |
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
| `bundledToolInstaller.js` | `src/main/bundledToolInstaller.js` | Bundled tool installation |
| `pluginManager.js` | `src/main/pluginManager.js` | Plugin discovery and registration |
| `preload.js` | `src/main/preload.js` | IPC bridge (exposes `window.songApi`) |
| `tools/` | `src/main/tools/` | Refactored tool system |
| `tools/index.js` | `src/main/tools/index.js` | Re-exports all tool modules |
| `tools/definitions.js` | `src/main/tools/definitions.js` | 28 TOOL_DEFINITIONS |
| `tools/executor.js` | `src/main/tools/executor.js` | Tool dispatch switch |
| `tools/agenticLoop.js` | `src/main/tools/agenticLoop.js` | OpenAI tool_calls loop |
| `tools/reactLoop.js` | `src/main/tools/reactLoop.js` | ReAct loop |
| `tools/codeviewTools.js` | `src/main/tools/codeviewTools.js` | CodeView handlers |

### Renderer Process

The renderer process runs Chromium with restricted access. All modules live under `src/renderer/`:

| Component | Path | Responsibility |
|-----------|------|--------------|
| `index.html` | `index.html` | Main UI layout (loads `src/renderer/`) |
| `init.js` | `src/renderer/init.js` | Renderer initialization |
| `configuration.html` | `configuration.html` | Settings UI (loads `src/renderer/config/`) |
| `embedderConfig.html` | `embedderConfig.html` | Embedder config window |
| `modelConfig.html` | `modelConfig.html` | Model config window |
| `themeConfig.html` | `themeConfig.html` | Theme config window |
| `toolConfig.html` | `toolConfig.html` | Tool config window |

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
// Key exports
createChatSession(workspaceId)     // Create new chat session
sendMessage(sessionId, message)     // Send message to LLM
streamResponse(sessionId, params)   // Stream LLM response
executeToolCall(toolCall)           // Execute tool and return result
```

Features:
- Multi-session chat management
- Streaming response handling
- Tool call detection and execution
- Message history persistence

### LLM Providers (providers.js)

Unified interface for multiple LLM providers:

```javascript
// Provider configuration structure
{
  name: "openai",
  apiUrl: "https://api.openai.com/v1/chat/completions",
  apiKey: "sk-...",
  model: "gpt-4",
  temperature: 0.7,
  maxTokens: 4096
}

// Usage
await providers.callProvider(provider, messages, onStream);
```

Supported providers:
- OpenAI
- Anthropic
- Ollama
- LM Studio
- OpenAI-compatible APIs
- OpenRouter
- vLLM

### Vector Store (vectorStore.js)

SQLite-based vector database for RAG:

```javascript
// Key operations
await vectorStore.addDocument(workspaceId, document);
await vectorStore.search(workspaceId, query, topK);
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
// Tool structure
{
  id: "uuid",
  name: "My Tool",
  command: "python my_tool.py",
  port: 7331,
  status: "stopped" | "running",
  manifest: { ... }
}

// Operations
await toolManager.launchTool(toolId);
await toolManager.stopTool(toolId);
```

### Orchestrator (orchestrator.js)

REST API server for external integration:

```javascript
// Express server on port 9000
app.post('/api/tools/:id/command', handleCommand);
app.get('/api/status', getStatus);
app.post('/api/chat/message', handleChatMessage);
```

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

Tabbed interface:
- **Models**: Provider configuration
- **External Tools**: Tool registration
- **Embedders**: Embedding configuration
- **Theme**: UI customization
- **Internal Tools**: Built-in tools

## IPC Communication

### Preload Script (preload.js)

Exposes safe APIs to renderer:

```javascript
contextBridge.exposeInMainWorld('songApi', {
  // Chat
  sendMessage: (message) => ipcRenderer.invoke('chat:send', message),
  onStreamChunk: (callback) => ipcRenderer.on('chat:stream-chunk', callback),
  
  // Tools
  launchTool: (toolId) => ipcRenderer.invoke('tool:launch', toolId),
  onToolStatus: (callback) => ipcRenderer.on('tool:status', callback),
  
  // State
  getState: () => ipcRenderer.invoke('state:get'),
  onStateChange: (callback) => ipcRenderer.on('state:change', callback),
  
  // Files
  uploadDocument: (file) => ipcRenderer.invoke('file:upload', file),
});
```

### IPC Channels

| Channel | Direction | Purpose |
|---------|-----------|---------|
| `chat:send` | Renderer → Main | Send chat message |
| `chat:stream-chunk` | Main → Renderer | Stream response chunk |
| `chat:stream-end` | Main → Renderer | Stream complete |
| `tool:launch` | Renderer → Main | Launch tool |
| `tool:stop` | Renderer → Main | Stop tool |
| `tool:status` | Main → Renderer | Tool status update |
| `state:get` | Renderer → Main | Get current state |
| `state:change` | Main → Renderer | State update |
| `file:upload` | Renderer → Main | Upload document |
| `config:save` | Renderer → Main | Save configuration |
| `config:load` | Renderer → Main | Load configuration |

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
// When state changes in main process
ipcSync.emit('state:change', { key, value });

// Renderer receives and updates UI
window.songApi.onStateChange((event, data) => {
  updateUI(data.key, data.value);
});

// Tool activation triggers tooldocs auto-loading
ipcSync.setActiveTool(activeTool);
// 1. Closes previous tool's tooldocs (cv_discard)
// 2. Loads new tool's {workingDir}/tooldocs/ into CodeView
// 3. Emits 'tool-primed' with docs listing for the model
```

## Data Flows

### Chat with RAG

1. User types message in renderer
2. Renderer sends `chat:send` IPC to main
3. Main queries vector store for relevant documents
4. Main builds context with documents
5. Main calls LLM provider with streaming
6. Provider streams tokens back
7. Main sends `chat:stream-chunk` to renderer
8. Renderer displays chunks as they arrive
9. Main persists conversation to workspace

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

1. AI generates tool call in chat response
2. `chatView.js` detects tool call
3. Calls `shellTools.executeTool(toolCall)`
4. Tool is executed (shell command, file operation, etc.)
5. Result formatted and returned to AI
6. AI continues with tool result

### Document Upload

1. User selects file in renderer
2. Renderer sends `file:upload` IPC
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
