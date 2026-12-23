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

| File | Description |
|------|-------------|
| `ui-state.json` | Window bounds, sidebar width, open tabs |
| `providers.json` | LLM provider settings (API keys live in `secrets.json`) |
| `provider-settings.json` | Per-provider default generation settings |
| `services.json` | Installed tools (written by Song) |
| `theme.json` | Theme settings |
| `embedder.json` | Embedding provider config |
| `internal-tools.json` | Which of the 35 built-in tools are enabled |
| `mcp-servers.json` | MCP server configs |
| `jsonrpc-endpoints.json` | JSON-RPC endpoint configs |
| `secrets.json` | Encrypted API keys (`song-vault-key.json` holds the vault key) |
| `workspaces.json` | Workspaces: settings, chat history, documents |
| `data/vectors.db` | SQLite vector store (FTS5 + embeddings) |
| `data/usage.db` | Token usage records |
| `plugins/` | Installed tool directories and the shared Python venv |
| `logs/` | Application logs |

All of these live under `app.getPath('userData')`.

### Configuration Locations by OS

`app.setName('Cohira Song')`, so Electron's `userData` directory is named after
the app:

**Windows:**
```
%APPDATA%/Cohira Song/
```

**macOS:**
```
~/Library/Application Support/Cohira Song/
```

**Linux:**
```
~/.config/Cohira Song/
```

## LLM Provider Configuration

Configure providers in the **Models** tab of Configuration. `providers.json` is a
flat object keyed by provider id.

### Provider Structure

```json
{
  "ollama": {
    "endpoint": "http://127.0.0.1:11434",
    "apiKeyConfigured": false,
    "models": ["llama3.2", "nomic-embed-text"],
    "stream": true,
    "chatCompletionsEndpoint": "/api/chat",
    "requiresApiKey": false,
    "type": "local",
    "name": "Ollama"
  },
  "openai": {
    "endpoint": "https://api.openai.com",
    "apiKeyConfigured": true,
    "models": ["gpt-4o", "gpt-4o-mini"],
    "stream": true,
    "chatCompletionsEndpoint": "/v1/chat/completions",
    "requiresApiKey": true,
    "type": "cloud",
    "name": "OpenAI"
  }
}
```

**API keys are not stored here.** `apiKeyConfigured` is a boolean; the key itself
lives encrypted in `secrets.json`, unlocked by `song-vault-key.json`.

### Provider Definitions

The provider definitions (ids, labels, default endpoints, default models) come from
`packages/llm-core/src/providers/definitions.ts` — 26 definitions, of which Song
shows 25 (`cohira-auto` is hidden). You normally only set the
endpoint and the API key; the rest is filled in from the definition.

| Provider id | Label | Notes |
|-------------|-------|-------|
| `ollama` | Ollama | Native `/api/chat` — the only endpoint that honours `num_ctx` |
| `openai` | OpenAI | |
| `anthropic` | Anthropic | |
| `openrouter` | OpenRouter | |
| `google` | Google AI | |
| `xai`, `deepseek`, `mistral`, `groq`, `together`, `cerebras`, `fireworks`, `perplexity`, `cohere` | — | OpenAI-compatible cloud providers |
| `azure` | Azure OpenAI | |
| `aws` | AWS Bedrock | |
| `copilot` | GitHub Copilot | |
| `lmstudio` | LM Studio | local |
| `vllm` | vLLM | local or remote |
| `llama_cpp` | Llama.cpp | |
| `litellm` | LiteLLM | |
| `localai` | OpenAI API | generic OpenAI-compatible endpoint |
| `cohira-local` | Cohira Local | Song-managed local inference (MLX on Apple Silicon, vLLM/llama-server elsewhere) |
| `codex` | Codex | OpenAI Codex SDK |
| `custom` | Custom | |

`cohira-auto` exists in the definitions but is hidden in Song.

### Ollama thinking

The chat composer has an Ollama **Thinking** selector. Default uses the model's
default, while On, Off, and any model-advertised levels set Ollama's `think`
parameter. Ollama may use its lowest level when thinking cannot be disabled.
The choice is saved per workspace and model. **Show reasoning process** controls
display separately; hiding it does not prevent the model from thinking. Older
Ollama servers without thinking metadata offer Default, On, and Off.

### OpenAI-compatible servers

The **Thinking / Reasoning Effort** selector in Models configuration and the
chat composer's **Thinking** selector share a setting saved per workspace and model.
Default leaves thinking to the server. On/Off (template) send
`chat_template_kwargs.enable_thinking`; Effort choices send `reasoning_effort`.
Choose the option supported by your server and model. OpenAI-compatible servers
may ignore or reject unsupported options, and some models cannot disable thinking.
The separate **Show reasoning process** setting controls display only.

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

### How tools are stored

Tools are **not** hand-edited into `services.json`. They are installed from a
`.songtool` package (or a directory containing `bridge_context.json`), and Song
writes the service record for you.

Installed tool layout:

```
<userData>/plugins/
├── venv/                     # shared Python venv for all tools
└── <toolId>/
    ├── bridge_context.json   # the manifest (required)
    ├── app.py                # entry file (name from manifest.entry)
    ├── requirements.txt      # optional pip deps
    ├── tooldocs/             # optional reference docs
    └── song-env.json         # optional, written by the install hook
```

`services.json` then holds one record per tool:

```json
{
  "blender": {
    "launchCommand": ["<venv-python>", "app.py", "--port", "7332"],
    "workingDir": "<userData>/plugins/blender",
    "uiUrl": null,
    "env": {},
    "manifest": { "id": "blender", "name": "Blender 3D", "…": "…" },
    "port": 7332,
    "status": "stopped"
  }
}
```

### Manifest fields

The manifest is `bridge_context.json`. See
[SONG-RPC-TOOL-GUIDE.md](../../../SONG-RPC-TOOL-GUIDE.md) for the complete table.
The fields you are most likely to set:

| Field | Type | Purpose |
|-------|------|---------|
| `id` | string | Unique tool id, also the endpoint id |
| `name` | string | Display name |
| `entry` | string | Entry file (default `app.py`) |
| `port` | number | Preferred port; Song assigns a free one if taken |
| `windowType` | string | `"native"`, `"webview"`, or `"none"` |
| `env` | object | Environment variables (string values only) |
| `installHook` | string | Script run during install/update |
| `systemPrompt` | string | Replaces the model's system prompt while the tool is active |
| `mcpServers` | array | MCP servers the tool exposes |
| `dockedByDefault` | boolean | Whether a native window docks on launch (default `true`) |

> `services.json` is written by Song. Editing it by hand is not supported — use
> the **External Tools** tab.

## Embedding Configuration

Configure text embedding providers in the **Embedders** tab.

### Embedder Structure

Stored in `embedder.json` in the userData directory:

```json
{
  "provider": "none",
  "endpoint": "",
  "model": "nomic-embed-text",
  "dimension": null
}
```

| Field | Type | Description |
|-------|------|-------------|
| `provider` | string | `"none"` (hash-based fallback), `"ollama"`, `"lmstudio"` |
| `endpoint` | string | Provider base URL, e.g. `http://localhost:11434` |
| `model` | string | Embedding model name |
| `dimension` | number\|null | Vector size; `null` lets the provider decide |

`provider: "none"` uses `FallbackEmbedder`, a hash-based embedder that needs no
external service — useful for getting started with no setup.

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

A workspace is one conversation plus its own model, documents, and settings.
All workspaces live in `workspaces.json` under `userData`.

### Workspace Structure

A workspace record (abridged — see `DEFAULT_WORKSPACE_CONFIG` in
`src/main/workspaces.js` for the full list):

```json
{
  "id": "workspace-uuid",
  "name": "Project Alpha",
  "provider": "ollama",
  "model": "llama3.2",
  "modelSlots": [],
  "activeModelSlotId": null,
  "chatMode": "chat",
  "temperature": 0.5,
  "maxTokens": 4096,
  "numCtx": 65536,
  "historyFraction": 50,
  "topK": 40,
  "topP": 0.9,
  "tools": [],
  "embeddings": "local",
  "similarityThreshold": 0.25,
  "topN": 4,
  "historyLimit": 20,
  "workingDir": null,
  "systemPrompt": "",
  "systemPromptOverride": false,
  "ragMode": "rag",
  "activeToolId": null,
  "conversationSummary": null
}
```

| Field | Meaning |
|-------|---------|
| `provider` / `model` | The active provider and model |
| `modelSlots` / `activeModelSlotId` | Named model slots you can switch between |
| `chatMode` | `"chat"` or `"query"` |
| `historyFraction` | % of `numCtx` kept as the working conversation window (1–100) |
| `ragMode` | `"off"`, `"full"`, `"rag"`, or `"summary"` |
| `activeToolId` | The external tool bound to this workspace |
| `workingDir` | Base directory for the `shell`, `read_file`, … tools |
| `systemPromptOverride` | When true, `systemPrompt` replaces the default prompt |

Chat messages are appended to a `chatMessages` array on the same record.

### System Prompt

By default a workspace uses the shared prompt from `docs/SYSTEM_PROMPT.md`.
Set `systemPromptOverride: true` and fill in `systemPrompt` to replace it for
that workspace only.

## Environment Variables

These are the variables the main process actually reads:

| Variable | Description |
|----------|-------------|
| `LOG_LEVEL` | Pino log level for `app.log` (default `info`) |
| `STREAM_LOG_LEVEL` | Log level for `stream.log` |
| `LOG_DIR` | Override the log directory (default `<userData>/logs`) |
| `LOG_RETENTION_DAYS` | Days to keep rotated logs (default `1`) |
| `DEBUG_MODEL` | Set to `1` to log full model request/response details |
| `OPENAI_API_KEY` | Fallback OpenAI key when none is configured in `secrets.json` |
| `Cohira_ORCHESTRATOR_SECRET` | Fixed bearer token for the Orchestrator API (otherwise random per run) |
| `Cohira_BRIDGE_PORT` | Injected into every tool process by Song (reserved — tools must not set it) |
| `Cohira_BUNDLED_TOOLS_DIR` | Extra search path for bundled tools |
| `Cohira_CODEX_WORKDIR` | Working directory for the Codex CLI |
| `HOPE_SIDECAR_PORT` / `HOPE_SIDECAR_DISABLED` | Optional hope sidecar process |
| `SONG_PACKAGED_SMOKE_TEST` | Used by the packaged smoke test; points at a temp userData dir |

Other provider keys (Anthropic, OpenRouter, …) are also read from the environment
as a fallback — see `envKeyForProvider` in `src/main/providers.js`.

---

For module documentation, see [MODULES.md](MODULES.md).
