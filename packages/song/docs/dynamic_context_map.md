# Dynamic Context Map

What gets injected into the model's context, and where in code it happens.

This documents the **live, per-request** context assembly — not the static
`docs/SYSTEM_PROMPT.md` (which is the base prompt). Everything below is added
dynamically at request time.

---

## The two prompt-assembly paths

There are **two** distinct code paths that build the model's prompt, and they
inject **different** things. This is the single most important thing to know:

| Path | Function | Used when |
|------|----------|-----------|
| **Main model path** | `callProvider()` → inline `systemParts` | Normal chat with any LLM provider |
| **Codex path** | `_buildCodexPrompt()` | The `codex` provider (local coding agent) |

They are **not** the same. The Codex path injects the full installed-tools list;
the main path does **not**.

---

## Main model path — `callProvider()` in `src/main/chatView.js`

The system message is assembled from `systemParts` (around line 1990), joined
with `\n\n` into a **single** system message.

| # | What | Source | Code location |
|---|------|--------|---------------|
| 1 | **System prompt** | `docs/SYSTEM_PROMPT.md` (via `systemPrompt.getDefaultSystemPrompt()`) | `systemPrompt.js` |
| 2 | **Team preamble** | `systemPrompt.getTeamPreamble()` — ONLY when a tool-specific prompt is active | `systemPrompt.js` |
| 3 | **Request context** | `requestContext.buildRequestContext()` — current time | `requestContext.js` |
| 4 | **RAG documents** | `context.retrievedDocuments` — `[Document N]` blocks | inline |
| 5 | **Active tool manifest** | `_formatManifest(active)` — the ACTIVE tool only (name, port, description, capabilities, quick_start, methods, tooldocs, tool notes) | `chatView.js` `_formatManifest()` |
| 6 | **Conversation summaries** | `_pruneHistory()` summaries — `[Synopsis of lines N-M]` blocks | inline |

### Key gap: the main path does NOT list installed tools

The main path injects the **active** tool's manifest (item 5), but it does **not**
inject a list of *all installed* tools. So a model in the main path only knows
about the tool that is currently active — it has no awareness of other installed
tools (Blender, ComfyUI, etc.) unless one is active.

This is the likely cause of "the model went hunting for Blender": the model
didn't know Blender was installed because Blender wasn't the active tool, and
the main path never told it.

---

## Codex path — `_buildCodexPrompt()` in `src/main/chatView.js`

| # | What | Source | Code location |
|---|------|--------|---------------|
| 1 | **System prompt** | same as main path | `systemPrompt.js` |
| 2 | **Team preamble** | same as main path | `systemPrompt.js` |
| 3 | **Request context** | same as main path | `requestContext.js` |
| 4 | **RAG documents** | same as main path | inline |
| 5 | **Bridge guidance** | `_formatCodexBridgeGuidance()` — the FULL list of installed bridge tools (id, app name, port, status, description, manifest) + TCP protocol + Blender-specific rule | `chatView.js` `_formatCodexBridgeGuidance()` |
| 6 | **User request** | the prompt | inline |

### The Codex path DOES list installed tools

`_formatCodexBridgeGuidance()` calls `_getBridgeToolEntries()`, which iterates
`globalStore.getAllServices()` and lists every installed bridge tool. This is
the "basic description of installed tools" functionality — but it only runs in
the **Codex** path.

---

## Where the installed-tools data lives

| Data | Source |
|------|--------|
| Service registry | `globalStore.getAllServices()` → `{ toolId: {port, manifest, status, ...} }` |
| Active tool | `globalStore.getActiveTool()` |
| Tool manifest | `bridge_context.json` in each tool's working dir (name, description, capabilities, methods, systemPrompt, quick_start, pre_check) |
| Tool docs | `tooldocs/*.md` in each tool's working dir (auto-loaded into CodeView) |
| Tool notes | `toolNotes.js` → `tool-notes-<toolId>` + `tool-notes-global` |

---

## The likely regression

The "model is aware of installed tools" behavior exists in
`_formatCodexBridgeGuidance()` (Codex path only). If the model is running on a
**non-Codex provider** (e.g. vLLM, Ollama, OpenAI), it goes through the **main
path**, which only injects the *active* tool's manifest — not the installed-tools
list.

So the fix is likely one of:
1. Inject the installed-tools list into the **main** path too (not just Codex).
2. Or add a static "installed tools" section to `docs/SYSTEM_PROMPT.md`.

---

## Files involved

| File | Role |
|------|------|
| `src/main/chatView.js` | `callProvider()` (main path), `_buildCodexPrompt()` (Codex path), `_formatManifest()`, `_formatCodexBridgeGuidance()`, `_getBridgeToolEntries()` |
| `src/main/systemPrompt.js` | `getDefaultSystemPrompt()`, `getTeamPreamble()` |
| `src/main/requestContext.js` | `buildRequestContext()` (time) |
| `src/main/globalStore.js` | `getAllServices()`, `getActiveTool()` |
| `docs/SYSTEM_PROMPT.md` | Static base prompt |
