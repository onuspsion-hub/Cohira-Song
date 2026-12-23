# Song Documentation

> **S**hell for **O**rchestrating **N**ext-Gen **G**AIs

Song (Cohira Song) is a Universal Shell for AI-assisted tools — an Electron-based desktop application that serves as a central orchestration hub for running external tools (IDEs, browsers, scripts, databases) and connecting them to AI models.

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Documentation](#documentation)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [License](#license)

## Overview

SONG bridges the gap between AI language models and external tools, enabling:

- **AI-powered tool orchestration**: Launch, manage, and control external applications
- **Conversational AI interface**: Chat with multiple LLM providers with streaming responses
- **RAG (Retrieval-Augmented Generation)**: Document processing and context-aware responses
- **Agentic execution**: AI can execute shell commands, read/write files, search code, and invoke tools

## Key Features

### Multi-Provider LLM Support
- OpenAI (GPT-4, GPT-3.5, Codex)
- Anthropic (Claude)
- Ollama (local models)
- LM Studio
- OpenAI-compatible APIs
- OpenRouter
- vLLM
- Codex (OpenAI's coding agent)

### Document Intelligence
- Upload and process PDF, DOCX, CSV, TXT, HTML, Markdown
- Automatic text chunking with configurable overlap
- Vector similarity search for context-aware responses
- Pluggable embedding providers

### Tool Ecosystem
- **JSON-RPC 2.0 over HTTP** — an external tool is an independent process that listens on
  `127.0.0.1:<port>` and ships a `bridge_context.json` manifest. Song launches it, calls
  `rpc.discover`, and exposes the discovered methods to the model.
- **Three window types**, chosen by the manifest's `windowType` field:
  - `"native"` — a GUI application embedded into Song's tool panel (Blender, FreeCAD, Spyder, OBS)
  - `"webview"` — a `WebContentsView` inside Song's window (web UI tools)
  - `"none"` — a headless tool with no UI
- **MCP servers** — a tool can declare `mcpServers` and Song connects with its native MCP
  client (stdio, SSE, or streamable HTTP). Their tools surface as `mcp_{serverId}_{toolName}`.
- **Async jobs** — long-running work is submitted as a job and reported back over a
  WebSocket push; Song resumes the model when the job finishes.
- **Auto-loaded tool documentation** — place docs in `tooldocs/` and the AI reads them
  automatically via CodeView when the tool is activated
- **Tool notes** — model-documented pitfalls and solutions, stored per-tool and opened
  automatically in CodeView on activation

### Tools are not bundled

Song does not preload tools. Tools are distributed as `.songtool` packages in the
[`tools/` folder](https://github.com/onuspsion-hub/Cohira-Song/tree/main/tools) of the
repository, and users install only the ones they want — from the **External Tools** tab
in Configuration, or by dropping a `.songtool` file on the window.

See [SONG-RPC-TOOL-GUIDE.md](../../../SONG-RPC-TOOL-GUIDE.md) for the full tool contract.

## Installation

### Prerequisites

- Node.js 22.13 or later
- pnpm 11.16.0

### Clone and Install

```bash
pnpm install --frozen-lockfile
```

### Development Mode

```bash
pnpm start
```

### Build Distribution

```bash
pnpm package
```

See the repository [README](../../../README.md) for the per-platform packaging targets
(`package:mac`, `package:linux`, `package:win64`, `make:win64`, `package:macos-arm64`).

## Quick Start

### 1. Pick a provider and model

1. Launch Song
2. Choose a provider in the **Provider** box at the top of the window
3. Choose a model in the **Model** box beside it

If the list is empty, open Configuration (the **⚙** icon) → **Models** tab, pick a
provider, enter its API key or address, and click **Save**.

### 2. Add a tool (optional)

1. Open Configuration → **External Tools** tab
2. Click **Get Tools** to open the tools folder in your browser
3. Download the `.songtool` file you want
4. Click **Add Tool** and drop the file in

### 3. Start Chatting

1. Type a message in the chat input
2. Press Enter or click Send
3. AI will respond with streaming text
4. Open text or code files in CodeView using the document button beside the chat input, or drop files directly onto it. Song prepares a prompt with the file name and size for you to review and send; unsupported formats are added to the input as full paths. Drop supported images onto the image button to attach them to your next message.

### 4. Launch a Tool

1. Select the tool from the dropdown at the top of the window
2. The tool window embeds in the right panel
3. AI can now interact with the tool via JSON-RPC

## Documentation

- **[Architecture](ARCHITECTURE.md)** — System architecture and data flow
- **[API Reference](API.md)** — Orchestrator HTTP API, IPC interface, tool contract
- **[Configuration](CONFIGURATION.md)** — Configuration files and settings
- **[Module Reference](MODULES.md)** — Core modules and their exports
- **[Dynamic Context Map](dynamic_context_map.md)** — What gets injected into the model's context, and where
- **[System Prompt](SYSTEM_PROMPT.md)** — The default system prompt shipped with the app
- **[RPC Tool Guide](../../../SONG-RPC-TOOL-GUIDE.md)** — How to build an external tool

## Architecture

SONG follows a multi-process Electron architecture:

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
## Project Structure

```
song/
├── package.json              # Dependencies and scripts
├── forge.config.js           # Electron Forge configuration
├── index.html                # Main UI (chat sidebar + tool panel)
├── configuration.html        # Settings UI (loads src/renderer/config/)
├── contextDisplay.html       # Context inspector window
├── src/
│   ├── main/                 # Main process modules
│   │   ├── main.js           # Application entry point, IPC registration
│   │   ├── preload.js        # IPC bridge (exposes window.songApi)
│   │   ├── chatView.js       # Chat session management, streaming, tool loop
│   │   ├── providers.js      # LLM provider interface
│   │   ├── workspaces.js     # Workspace storage (history, documents, settings)
│   │   ├── vectorStore.js    # File-based vector database
│   │   ├── sqliteVectorStore.js  # SQLite vector store with FTS5
│   │   ├── embedders.js      # Embedding providers
│   │   ├── documentProcessor.js  # Document text extraction
│   │   ├── chunkingUtils.js  # Text chunking
│   │   ├── toolManager.js    # Tool lifecycle (launch/stop)
│   │   ├── toolInstaller.js  # .songtool install and dependency management
│   │   ├── toolNotes.js      # Model-documented per-tool notes
│   │   ├── jsonRpcManager.js # JSON-RPC 2.0 client (HTTP + WebSocket push)
│   │   ├── jsonRpcState.js   # Persisted JSON-RPC endpoint configs
│   │   ├── mcpManager.js     # MCP client (stdio / SSE / streamable HTTP)
│   │   ├── mcpState.js       # Persisted MCP server configs
│   │   ├── orchestrator.js   # Local HTTP API (port 9000)
│   │   ├── networkManager.js # Orchestrator lifecycle + service registration
│   │   ├── electronBridge.js # JSON window control for Electron-hosted tools
│   │   ├── nativeEmbedding.js    # Native window embedding (Qt/Tk/wx/GTK/UNO)
│   │   ├── windowManager.js  # BrowserWindow management
│   │   ├── webViewManager.js # WebContentsView management
│   │   ├── globalStore.js    # Central state
│   │   ├── stateManager.js   # Persistence layer
│   │   ├── ipcSync.js        # State synchronization + tooldocs auto-loading
│   │   ├── ipcCommands.js    # IPC command routing
│   │   ├── ipcAuth.js        # Sender-window checks for privileged IPC
│   │   ├── secretStore.js    # API key storage
│   │   ├── logger.js         # Logging
│   │   ├── errorCodes.js     # Error codes and result factories
│   │   ├── errorBoundary.js  # Crash protection
│   │   ├── retry.js          # Retry logic
│   │   ├── validation.js     # Input validation
│   │   ├── codexAdapter.js   # Codex SDK wrapper
│   │   ├── codexRuntime.js   # Pinned Codex CLI download and cache
│   │   ├── codeview.js       # Code editor workspace
│   │   ├── localInferenceManager.js  # Managed local runtimes (MLX/vLLM/llama)
│   │   ├── localModelCatalog.js      # Local model discovery
│   │   ├── localMedia.js     # song-media:// allowlist
│   │   ├── imageAttachments.js       # Image attach/vision gating
│   │   ├── researchBrowser.js        # Isolated browser for web tools
│   │   ├── routeResolver.js  # Auto model routing
│   │   ├── requestContext.js # Per-request context (time, etc.)
│   │   ├── conversationSummarizer.js # Rolling summaries for pruned history
│   │   ├── usageMeter.js     # Token usage metering
│   │   ├── usageStore.js     # Usage persistence
│   │   ├── systemPrompt.js   # Loads docs/SYSTEM_PROMPT.md
│   │   ├── internalToolsState.js     # Enable/disable built-in tools
│   │   ├── pluginManager.js  # Plugin discovery
│   │   ├── venvManager.js    # Shared Python venv management
│   │   ├── bundledToolInstaller.js   # Installs bundled-tools/ (currently empty)
│   │   └── tools/            # Tool system
│   │       ├── index.js      # Entry point
│   │       ├── definitions.js    # TOOL_DEFINITIONS + dynamic MCP/JSON-RPC tools
│   │       ├── executor.js       # executeTool dispatcher
│   │       ├── codeviewTools.js  # cv_* tool handlers
│   │       ├── toolInstallTool.js    # install_songtool / activate_tool
│   │       ├── webQueryTool.js       # web_search / web_query / web_research
│   │       ├── reactLoop.js      # ReAct loop
│   │       └── agenticLoop.js    # OpenAI tool_calls loop
│   └── renderer/             # Renderer process modules
│       ├── init.js           # Renderer initialization
│       ├── toolConfigRenderer.js     # Legacy tool config window
│       ├── modelConfigRenderer.js    # Legacy model config window
│       ├── themeConfigRenderer.js    # Legacy theme config window
│       ├── embedderConfigRenderer.js # Legacy embedder config window
│       ├── core/             # Core utilities
│       │   ├── state.js      # Renderer state
│       │   ├── utils.js      # Error formatting, helpers
│       │   ├── dom.js        # DOM references
│       │   └── theme.js      # Theme application
│       ├── ui/               # UI components
│       │   ├── contextMenu.js
│       │   ├── messageRender.js
│       │   ├── messages.js
│       │   ├── streaming.js
│       │   └── chronologicalStream.js
│       ├── tool/             # Tool UI
│       │   ├── webview.js
│       │   ├── toolSelector.js
│       │   └── toolState.js
│       ├── workspace/        # Workspace management
│       │   ├── workspace.js
│       │   └── modelSelector.js
│       ├── tabs/             # Browser-style workspace tabs
│       │   └── tabs.js
│       ├── chat/             # Chat input
│       │   ├── input.js
│       │   └── documentUpload.js
│       ├── ipc/              # IPC listeners
│       │   ├── eventListeners.js
│       │   └── ipcListeners.js
│       ├── config/           # Configuration UI
│       │   ├── init.js
│       │   ├── state.js
│       │   ├── modelsTab.js
│       │   ├── toolsTab.js
│       │   ├── embeddersTab.js
│       │   ├── themeTab.js
│       │   ├── internalToolsTab.js
│       │   ├── libraryTab.js
│       │   ├── sessionsTab.js
│       │   ├── mcpTab.js
│       │   └── jsonRpcTab.js
│       ├── styles/
│       └── utils/
│           └── config-utils.js
├── docs/                     # Documentation
├── scripts/                  # Packaging and smoke-test scripts
└── build-resources/          # Build assets
```

## License

MIT — see the repository [LICENSE](../../../LICENSE).

---

For support, questions, or contributions, see the
[project repository](https://github.com/onuspsion-hub/Cohira-Song).
