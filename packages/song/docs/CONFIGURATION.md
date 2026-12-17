# SONG Configuration Guide

This document describes all configuration options and settings available in SONG.

## Table of Contents

- [Configuration Files](#configuration-files)
- [LLM Provider Configuration](#llm-provider-configuration)
- [Tool Registration](#tool-registration)
- [Embedding Configuration](#embedding-configuration)
- [Theme Configuration](#theme-configuration)
- [Workspace Configuration](#workspace-configuration)
- [Environment Variables](#environment-variables)

## Configuration Files

Configuration is stored in the user's data directory:

| File | Location | Description |
|------|----------|-------------|
| `ui-state.json` | `app.getPath('userData')` | Window state, sidebar width |
| `providers.json` | `app.getPath('userData')` | LLM provider settings |
| `services.json` | `app.getPath('userData')` | Registered tools |
| `theme.json` | `app.getPath('userData')` | Theme settings |
| `workspaces/` | `data/vector_store/workspaces/` | Workspace data |

### Configuration Locations by OS

**Windows:**
```
%APPDATA%/song/
```

**macOS:**
```
~/Library/Application Support/song/
```

**Linux:**
```
~/.config/song/
```

## LLM Provider Configuration

Configure LLM providers in the **Models** tab of Settings or by editing `providers.json`.

### Provider Structure

```json
{
  "providers": [
    {
      "id": "provider-uuid",
      "name": "OpenAI",
      "type": "openai",
      "apiUrl": "https://api.openai.com/v1/chat/completions",
      "apiKey": "sk-...",
      "model": "gpt-4",
      "temperature": 0.7,
      "maxTokens": 4096,
      "topP": 1.0,
      "frequencyPenalty": 0,
      "presencePenalty": 0,
      "enabled": true
    }
  ],
  "activeProvider": "provider-uuid"
}
```

### Provider Types

#### OpenAI

```json
{
  "type": "openai",
  "apiUrl": "https://api.openai.com/v1/chat/completions",
  "apiKey": "sk-...",
  "model": "gpt-4",
  "temperature": 0.7,
  "maxTokens": 4096
}
```

**Supported Models:**
- `gpt-4`
- `gpt-4-turbo`
- `gpt-3.5-turbo`

#### Anthropic

```json
{
  "type": "anthropic",
  "apiUrl": "https://api.anthropic.com/v1/messages",
  "apiKey": "sk-ant-...",
  "model": "claude-3-opus-20240229",
  "temperature": 0.7,
  "maxTokens": 4096
}
```

**Supported Models:**
- `claude-3-opus-20240229`
- `claude-3-sonnet-20240229`
- `claude-3-haiku-20240307`

#### Ollama

```json
{
  "type": "ollama",
  "apiUrl": "http://localhost:11434/api/chat",
  "model": "llama2",
  "temperature": 0.7
}
```

**Note:** No API key required for local Ollama.

The chat composer has an Ollama **Thinking** selector. Default uses the model's
default, while On, Off, and any model-advertised levels set Ollama's `think`
parameter. Ollama may use its lowest level when thinking cannot be disabled.
The choice is saved per workspace and model. **Show reasoning process** controls
display separately; hiding it does not prevent the model from thinking. Older
Ollama servers without thinking metadata offer Default, On, and Off.

#### LM Studio

```json
{
  "type": "lmstudio",
  "apiUrl": "http://localhost:1234/v1/chat/completions",
  "model": "local-model",
  "temperature": 0.7
}
```

#### OpenAI API

The **Thinking / Reasoning Effort** selector in Models configuration and the
chat composer's **Thinking** selector share a setting saved per workspace and model.
Default leaves thinking to the server. On/Off (template) send
`chat_template_kwargs.enable_thinking`; Effort choices send `reasoning_effort`.
Choose the option supported by your server and model. OpenAI-compatible servers
may ignore or reject unsupported options, and some models cannot disable thinking.
The separate **Show reasoning process** setting controls display only.

```json
{
  "type": "localai",
  "apiUrl": "http://localhost:8080/v1/chat/completions",
  "model": "ggml-model",
  "apiKey": "optional"
}
```

#### OpenRouter

```json
{
  "type": "openrouter",
  "apiUrl": "https://openrouter.ai/api/v1/chat/completions",
  "apiKey": "sk-or-...",
  "model": "anthropic/claude-3-opus",
  "temperature": 0.7
}
```

#### vLLM

```json
{
  "type": "vllm",
  "apiUrl": "http://192.168.5.90:8000/v1/chat/completions",
  "model": "meta-llama/Llama-2-70b-chat-hf",
  "temperature": 0.7
}
```

### Sampling Parameters

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| `temperature` | number | 0.7 | 0.0 – 2.0 | Randomness of output. Lower = more deterministic. |
| `maxTokens` | number | 4096 | 1 – 32768 | Maximum tokens to generate. |
| `topP` | number | 1.0 | 0.0 – 1.0 | Nucleus sampling cutoff. 1.0 = disabled. |
| `topK` | number | 50 | 1 – 100 | Top-k sampling. Only sample from top K tokens. |
| `frequencyPenalty` | number | 0 | -2.0 – 2.0 | Penalize repeated tokens. |
| `presencePenalty` | number | 0 | -2.0 – 2.0 | Penalize new topic repetition. |

These are set per-provider in the Models configuration tab.

## Tool Registration

Register external tools in the **External Tools** tab or by editing `services.json`.

### Tool Structure

```json
{
  "services": [
    {
      "id": "tool-uuid",
      "name": "My Tool",
      "command": "python /path/to/tool.py",
      "port": 7331,
      "autoLaunch": false,
      "manifest": {
        "name": "My Tool",
        "version": "1.0.0",
        "capabilities": ["execute_code", "read_file"],
        "languages": ["python", "javascript"]
      }
    }
  ]
}
```

### Tool Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique identifier (UUID) |
| `name` | string | Yes | Display name |
| `command` | string | Yes | Launch command |
| `port` | number | Yes | TCP port for communication |
| `autoLaunch` | boolean | No | Auto-launch on startup |
| `manifest` | object | No | Tool capabilities |
| `windowType` | string | No | Window embedding type: `"native"`, `"electron"`, or `"web"` (default: `"native"`) |

### Example Tools

#### Python Tool (Native Window)

```json
{
  "id": "python-tool-uuid",
  "name": "Python Environment",
  "command": "python /home/user/tools/python_bridge.py",
  "port": 7331,
  "autoLaunch": true,
  "windowType": "native"
}
```

#### Web Browser Tool (Web Embedding)

```json
{
  "id": "browser-tool-uuid",
  "name": "Web Browser",
  "command": "python /home/user/tools/browser_bridge.py",
  "port": 7332,
  "autoLaunch": false,
  "windowType": "web"
}
```

#### OpenPLC Editor (Electron Bridge)

```json
{
  "id": "openplc-editor-uuid",
  "name": "OpenPLC Editor",
  "command": "python /home/user/tools/openplc_bridge.py",
  "port": 7333,
  "autoLaunch": false,
  "windowType": "electron"
}
```

## Embedding Configuration

Configure text embedding providers in the **Embedders** tab.

### Embedder Structure

```json
{
  "embedders": {
    "active": "ollama",
    "providers": {
      "ollama": {
        "apiUrl": "http://localhost:11434/api/embeddings",
        "model": "nomic-embed-text",
        "enabled": true
      },
      "lmstudio": {
        "apiUrl": "http://localhost:1234/v1/embeddings",
        "model": "text-embedding-ada-002",
        "enabled": false
      }
    },
    "chunkSize": 1000,
    "chunkOverlap": 200,
    "dimensions": 768
  }
}
```

### Chunking Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `chunkSize` | number | 1000 | Characters per chunk |
| `chunkOverlap` | number | 200 | Overlap between chunks |
| `dimensions` | number | 768 | Embedding vector dimensions |

## Theme Configuration

Customize the UI appearance in the **Theme** tab or by editing `theme.json`.

### Theme Structure

```json
{
  "theme": {
    "name": "Dark",
    "colors": {
      "primary": "#007acc",
      "secondary": "#1e1e1e",
      "background": "#121212",
      "surface": "#1e1e1e",
      "text": "#d4d4d4",
      "textMuted": "#808080",
      "border": "#333333",
      "success": "#4ec9b0",
      "warning": "#cca700",
      "error": "#f48771",
      "info": "#75beff"
    },
    "fonts": {
      "family": "system-ui, sans-serif",
      "size": 14,
      "lineHeight": 1.5
    },
    "spacing": {
      "xs": 4,
      "sm": 8,
      "md": 16,
      "lg": 24,
      "xl": 32
    },
    "borderRadius": {
      "sm": 4,
      "md": 8,
      "lg": 12
    }
  }
}
```

### Built-in Themes

- **Dark** (default)
- **Light**
- **High Contrast**

## Workspace Configuration

Workspaces are configured per-workspace and stored in `data/vector_store/workspaces/`.

### Workspace Structure

```json
{
  "id": "workspace-uuid",
  "name": "Project Alpha",
  "createdAt": "2024-01-15T10:30:00Z",
  "updatedAt": "2024-01-15T14:20:00Z",
  "systemPrompt": "You are a helpful assistant...",
  "provider": "provider-uuid",
  "documents": [
    {
      "id": "doc-uuid",
      "name": "document.pdf",
      "type": "application/pdf",
      "chunks": 12,
      "uploadedAt": "2024-01-15T11:00:00Z"
    }
  ],
  "chatHistory": [
    {
      "id": "msg-uuid",
      "role": "user",
      "content": "Hello!",
      "timestamp": "2024-01-15T10:35:00Z"
    }
  ]
}
```

### System Prompt

Configure the AI's behavior per-workspace:

```json
{
  "systemPrompt": "You are an expert Python developer. Help with code review, debugging, and best practices. Be concise and provide code examples."
}
```

## Environment Variables

SONG recognizes the following environment variables:

| Variable | Description |
|----------|-------------|
| `SONG_LOG_LEVEL` | Logging level (debug, info, warn, error) |
| `SONG_DATA_DIR` | Override data directory |
| `SONG_CONFIG_DIR` | Override config directory |
| `SONG_ORCHESTRATOR_PORT` | Orchestrator API port (default: 9000) |
| `SONG_DISCOVERY_PORT` | UDP discovery port (default: 7399) |
| `OPENAI_API_KEY` | OpenAI API key |
| `ANTHROPIC_API_KEY` | Anthropic API key |

### Example .env file

```bash
SONG_LOG_LEVEL=debug
SONG_DATA_DIR=/custom/data/path
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
```

---

For module documentation, see MODULES.md.
