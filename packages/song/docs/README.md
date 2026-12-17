# SONG Documentation

> **S**hell for **O**rchestrating **N**ext-Gen **G**AIs

SONG is a Universal Shell for AI-assisted tools — an Electron-based desktop application that serves as a central orchestration hub for running external tools (IDEs, browsers, scripts, databases) and connecting them to AI models.

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Documentation](#documentation)
- [Architecture](#architecture)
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
- **Three embedding patterns** for different tool types:
  - **Native Bridge** — Python code via TCP → Qt/Tk/wx/GTK window control (Blender, LibreOffice, GIMP)
  - **Web Embedding** — `WebContentsView` inside SONG's window (web UI tools)
  - **Electron Bridge** — JSON commands via TCP → `BrowserWindow.setBounds()` (OpenPLC Editor, future Electron tools)
- Native window embedding for desktop applications (Qt, Tk, wxWidgets, GTK)
- Web-based tool embedding via Electron BrowserViews
- Bridge Protocol for external tool integration
- UDP auto-discovery for tools
- **Auto-loaded tool documentation** — place docs in `tooldocs/` and the AI reads them automatically via CodeView
- **Tool notes** — model-documented pitfalls and solutions, stored per-tool and opened automatically in CodeView on activation
- **Bundled tools** — pre-built integrations for Blender, LibreOffice, OpenPLC, GIMP

### Bundled Tools

SONG ships with pre-built integrations for popular applications:

| Tool | Type | Description |
|------|------|-------------|
| **Blender** | Native (Qt) | 3D modeling, animation, rendering |
| **LibreOffice** | Native (UNO) | Document editing (Writer, Calc, Impress) |
| **OpenPLC Editor** | Electron Bridge | Industrial PLC programming |
| **GIMP** | Native (GTK) | Image editing, photo retouching |

Each bundled tool lives in `bundled-tools/{tool}_song_tool/` with its own launcher, manifest, and documentation.

## Installation

### Prerequisites

- Node.js 18+ 
- npm or yarn
- Git

### Clone and Install

```bash
git clone <repository-url>
cd song
npm install
```

### Development Mode

```bash
npm start
```

### Build Distribution

```bash
npm run make
```

## Quick Start

### 1. Configure LLM Provider

1. Launch SONG
2. Click the status pill (top-left) or open Settings
3. Go to **Models** tab
4. Select a workspace from the picklist (or create one with the **+** button)
5. Select your provider and enter API credentials
6. Click **Save**

### 2. Register a Tool

1. Open Settings
2. Go to **External Tools** tab
3. Click **Add Tool**
4. Enter tool details:
   - Name: `My Tool`
   - Launch Command: `python my_tool.py`
   - Port: `7331`
5. Click **Save**

### 3. Start Chatting

1. Type a message in the chat input
2. Press Enter or click Send
3. AI will respond with streaming text
4. Open text or code files in CodeView using the document button beside the chat input, or drop files directly onto it. SONG prepares a prompt with the file name and size for you to review and send; unsupported formats are added to the input as full paths. Drop supported images onto the image button to attach them to your next message.

### 4. Launch a Tool

1. Click the tool name in the sidebar
2. The tool window embeds in the right panel
3. AI can now interact with the tool via commands

## Documentation

- **Architecture** - System architecture and data flow
- **[API Reference](API.md)** - REST API and Bridge Protocol
- **Configuration** - Configuration options and settings
- **[Module Reference](MODULES.md)** - Core modules and APIs
- **[Tool Integration](TOOLS.md)** - Creating and integrating tools
- **Development** - Development setup and contribution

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
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for detailed architecture documentation.

## Project Structure

```
song/
├── package.json              # Dependencies and scripts
├── forge.config.js           # Electron Forge configuration
├── shellTools.js             # Backward-compatible shim → src/main/tools/
├── index.html                # Main UI (loads src/renderer/)
├── configuration.html        # Settings UI (loads src/renderer/config/)
├── modelConfig.html          # Model config window
├── embedderConfig.html       # Embedder config window
├── themeConfig.html          # Theme config window
├── toolConfig.html           # Tool config window
├── src/
│   ├── main/                 # Main process modules
│   │   ├── main.js           # Application entry point
│   │   ├── preload.js        # IPC bridge (exposes window.songApi)
│   │   ├── chatView.js       # Chat session management
│   │   ├── providers.js      # LLM provider interface
│   │   ├── shellTools.js     # Tool definitions and execution
│   │   ├── vectorStore.js    # Vector database
│   │   ├── sqliteVectorStore.js  # SQLite vector store
│   │   ├── embedders.js      # Embedding providers
│   │   ├── documentProcessor.js  # Document parsing
│   │   ├── chunkingUtils.js  # Text chunking
│   │   ├── toolManager.js    # Tool lifecycle
│   │   ├── toolInstaller.js  # Tool installation
│   │   ├── bundledToolInstaller.js
│   │   ├── orchestrator.js   # REST API server
│   │   ├── tcpBridge.js      # TCP client for tools
│   │   ├── udpDiscovery.js   # Tool discovery
│   │   ├── electronBridge.js   # JSON-based window control for Electron tools
│   │   ├── nativeEmbedding.js    # Native window control (Qt/Tk/wx/GTK/Electron)
│   │   ├── windowManager.js  # BrowserWindow management
│   │   ├── webViewManager.js # WebContentsView management
│   │   ├── globalStore.js    # Central state
│   │   ├── stateManager.js   # Persistence layer
│   │   ├── ipcSync.js        # State synchronization
│   │   ├── ipcCommands.js    # IPC command routing
│   │   ├── logger.js         # Logging
│   │   ├── errorCodes.js     # Error handling
│   │   ├── errorBoundary.js  # Crash protection
│   │   ├── retry.js          # Retry logic
│   │   ├── validation.js     # Input validation
│   │   ├── codexAdapter.js   # Codex SDK wrapper
│   │   ├── codeview.js       # Code editor workspace
│   │   ├── toolNotes.js      # Model-documented tool notes store
│   │   ├── conversationSummarizer.js
│   │   ├── systemPrompt.js   # Default system prompt
│   │   ├── internalToolsState.js
│   │   ├── venvManager.js    # Python venv management
│   │   ├── test_fixes.js     # Smoke tests
│   │   └── tools/            # Tool system (extracted from shellTools.js)
│   │       ├── index.js      # Entry point
│   │       ├── definitions.js    # TOOL_DEFINITIONS
│   │       ├── executor.js       # executeTool dispatcher
│   │       ├── codeviewTools.js  # cv_* tool handlers
│   │       ├── reactLoop.js      # ReAct loop
│   │       └── agenticLoop.js   # OpenAI tool_calls loop
│   └── renderer/             # Renderer process modules
│       ├── init.js           # Renderer initialization
│       ├── embedderConfigRenderer.js
│       ├── modelConfigRenderer.js
│       ├── themeConfigRenderer.js
│       ├── toolConfigRenderer.js
│       ├── core/             # Core utilities
│       │   ├── state.js      # Renderer state
│       │   ├── utils.js      # Utility functions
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
│       │   └── workspace.js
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
│       │   └── sessionsTab.js
│       └── utils/
│           └── config-utils.js
├── docs/                     # Documentation
├── logs/                     # Application logs
├── storage/                  # Configuration storage
├── bundled-tools/            # Bundled tool packages
└── build-resources/          # Build assets
```

## License

[License information]

---

For support, questions, or contributions, please refer to the project repository or documentation.
