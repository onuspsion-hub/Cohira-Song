# Conversation Context & Memory Fixes

Status: In progress

## Current Archive Behavior

Pruned messages remain in the workspace archive. `turn_index` returns bounded,
paginated message summaries and archive line numbers; `turn_lookup` retrieves
the corresponding full message content in character pages, including line
breaks. Both tools use the unfiltered archive and work after a restart. Index
search filters the requested page, so continue with the returned next line to
search later pages. Interrupted messages are identified in the index.

Pruning folds chronological, line-referenced synopses into the bounded
`conversationSummary` workspace field and includes it in subsequent prompts.
Interrupted turns add a short note, and request-only pruning adds an omission
notice. These changes can invalidate the prompt prefix when they occur. When an
existing configuration has `turn_lookup` enabled, `turn_index`
is enabled on upgrade; it can subsequently be disabled in internal tool settings.
Removing old messages can still invalidate a prefix cache depending on the server.
History pruning starts when the configured history limit is exceeded and targets
70% of that limit. Whole messages and the latest tool exchange are preserved, so
the retained amount can differ from the target. A request can also be pruned
earlier when its system prompt, tools, or reserved output fill the context budget.

The phases below record the rolling-summary implementation alongside the archive
index behavior above.

## Problem

The model occasionally "loses the thread" during long conversations. Root cause
is a set of correctness bugs in how conversation history is pruned, summarized,
and reassembled across requests (and restarts).

## Root causes

1. **Line-number drift.** `_pruneHistory()` computes `archiveStart`/`archiveEnd`
   via `fullArchive.length - this.messages.length`, which assumes `this.messages`
   is an exact tail of the archive. Each prune removes `keepFrom` messages but
   adds a summary message that is *not* written to the archive, so the working
   set length diverges from the archive by +1 per prune. After a few prunes,
   `turn_lookup(line_start, line_end)` resolves to the wrong turns.

2. **Summaries lost on restart.** Summary messages live only in `this.messages`
   and are never persisted to `workspace.chatHistory`. On restart both the
   pruned messages *and* their summaries are gone from context.

3. **Hidden-tool filtering breaks the tail invariant.** `loadHistory()` calls
   `getChatHistory(id, 50)` *without* `includeHidden`, so hidden/placeholder
   tool messages are filtered out of the working set, while `turn_lookup` and
   `_pruneHistory` read the unfiltered archive. The working set is therefore
   not a true tail of the archive.

4. **Lossy gist.** `_extractGist` keeps only the first sentence (80/120 chars)
   plus 60-char tool previews; code blocks collapse to `[code block]`. Little
   actionable detail survives pruning.

5. **Interrupted turns dropped.** `_isReusableHistoryMessage()` excludes
   interrupted / incomplete / error messages, so aborted work vanishes from the
   model's context on the next turn.

6. **Summary bloat.** Every prune appends a new summary block; all accumulated
   summaries are re-injected into the system prompt forever, never merged.

7. **Tool messages never dropped.** The backward history-assembly loop always
   `unshift`s tool results even once the budget is exhausted, deferring overflow
   handling to placeholder-stashing and crowding out real history.

## Resolution plan

> **Status: implemented.** Phases 1–5 done; see "Implementation notes" below.

### Phase 1 — Archive becomes the single source of truth (fixes #1, #2, #3)

- **A.** Stamp a stable `archiveIndex` on every persisted message in
  `workspaces.addChatMessage()` (append-only, never shifts).
- **B.** Persist the conversation summary as a rolling **workspace field**
  (`conversationSummary`) — *not* as synthetic archive entries — so it survives
  restart without polluting the raw archive that `turn_lookup` reads.
- **C.** Derive `archiveStart`/`archiveEnd` from stamped `archiveIndex` values,
  never from array length arithmetic.
- **D.** Load history with `includeHidden: true` so the working set matches the
  archive coordinate space; UI display filtering is unaffected (the renderer
  path in `messages.js` drives what is shown).

### Phase 2 — Summarizer quality (fixes #4)

- Raise caps, extract key content instead of first sentence, collapse code
  blocks to short signatures, preserve tool name/args + structured result
  preview, keep line references for `turn_lookup`.

### Phase 3 — Preserve interrupted-turn context (fixes #5)

- Convert partial/interrupted turns into a compact system summary note instead
  of dropping them, so the model remains aware of aborted work.

### Phase 4 — Bound cumulative summaries (fixes #6)

- Fold prior summary range into each new summary (rolling window) instead of
  accumulating blocks; cap summary tokens to a fraction of `numCtx`.

### Phase 5 — Tool-message budget correctness (fixes #7)

- Stop `unshift`ing tool results past the budget; stash-and-placeholder the
  oldest oversized tool runs (existing CodeView mechanism).

### Phase 6 — Verification

- Use the Context Display window + `_pruneHistory` debug logs to confirm:
  `turn_lookup` resolves correctly, summaries survive restart, summary quality,
  no abrupt gaps after abort, bounded system prompt.
- The `prompt-prefix` entries in `stream.log` compare consecutive provider
  requests within a chat view. `commonMessages` and `firstChangedRole` locate
  the first changed message; `systemChanged`, `toolsChanged`, `settingsChanged`,
  and `providerChanged` identify other changes. These entries contain no prompt
  text. Comparisons ignore JSON object key order while preserving array order;
  `serializationOrderChanged` flags raw ordering differences that could still
  affect a server's chat template. A preserved message prefix does not guarantee
  a server cache hit.
- For the OpenAI API connector (`localai`), raw assistant reasoning is retained
  in history and replayed only to the same provider, endpoint, and model. Other
  providers do not receive it. Endpoints must accept `reasoning_content` in
  assistant messages when they return reasoning.
- The accompanying `prompt-cache-usage` entries report provider input and cached
  tokens when supplied; `null` means the provider did not report that value. Logs
  are in `packages/song/src/main/logs` in development or Electron's per-user logs
  directory in packaged builds (`LOG_DIR` overrides both).
- `assistant-replay` compares the preceding tool-call response with the assistant
  message in the next request, reporting only field names, counts, and mismatch
  flags. Streaming tool-call fields are assembled from API deltas; the diagnostic
  cannot see the server's original generated tokens or chat-template rendering.

## Order of implementation

1. Phase 1 (A–D) — foundational; validate with restart + `turn_lookup`.
2. Phase 4 — summary folding interacts with Phase 1 persistence.
3. Phase 5 — small, isolated.
4. Phase 2 — summarizer quality.
5. Phase 3 — interrupted-turn context.
6. Phase 6 — verification at each milestone.

## Implementation notes

- **Rolling summary.** `workspace.conversationSummary` is updated on pruning,
  persists across restarts, and is included in provider requests. Archive lines
  are also summarized on demand by `turn_index`.
- **`clearChatHistory`** also resets `conversationSummary` to `null`.
- **Phase 5** was already effectively handled by the existing stash-and-placeholder
  logic in the backward assembly loop and `_fitPayloadToBudget`; no further change
  was needed beyond confirming behavior.

## Server Verification

- Measure cache reuse after old messages are pruned on the target server.

