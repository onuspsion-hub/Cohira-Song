/**
 * @file Conversation summarizer.
 * @description Produces structured, line-numbered summaries of pruned
 * conversation history. Designed to work with the turn_lookup tool so the model
 * can retrieve full text of summarized turns.
 */

// ============================================
// Legacy block summary format:
//   [Synopsis of archive lines 0-7]:
//   User asked about the project structure.
//   Assistant listed files and explained the architecture.
//   User then requested a new feature for the chat system.
//
// The model uses turn_lookup(line_start=0, line_end=7) to
// fetch the original messages from the workspace archive.
//

const { logger } = require('./logger');

// ============================================
// SINGLETON TIKTOKEN ENCODER — created once, reused
// ============================================

let _encoder = null;
let _modelEncoder = null;
let _modelEncoderName = null;

function _getEncoder() {
  if (_encoder) return _encoder;
  try {
    const { get_encoding } = require('tiktoken');
    _encoder = get_encoding('cl100k_base');
  } catch (_) {
    _encoder = false; // mark as unavailable
  }
  return _encoder;
}

// ============================================
// PUBLIC API
// ============================================

/**
 * Summarize a contiguous block of pruned messages.
 *
 * @param {Array} messages - Array of message objects with {role, content, metadata}
 * @param {number} startLine - Archive line number of the first message in this block
 * @param {number} endLine   - Archive line number of the last message in this block
 * @returns {string} A compact, line-referenced summary block
 */
function summarizeBlock(messages, startLine, endLine) {
  if (!messages || messages.length === 0) return '';

  // Group messages into turns (user→assistant+tool calls)
  const turns = _groupIntoTurns(messages);

  const lines = [];
  lines.push(`[Synopsis of archive lines ${startLine}-${endLine}]:`);

  for (const turn of turns) {
    const summary = _summarizeTurn(turn);
    if (summary) lines.push(summary);
  }

  return lines.join('\n');
}

/**
 * Compute a token count for a string using tiktoken when available.
 * @param {string} text
 * @returns {number}
 */
function tokenCount(text) {
  if (!text || typeof text !== 'string') return 0;
  const enc = _getEncoder();
  if (enc) {
    return enc.encode(text).length;
  }
  return Math.ceil(text.length / 4);
}

function modelTokenCount(text, model, { conservativeFallback = false } = {}) {
  if (!text || typeof text !== 'string') return 0;
  if (typeof model === 'string' && model && _modelEncoderName !== model) {
    if (_modelEncoder) _modelEncoder.free();
    _modelEncoder = null;
    _modelEncoderName = model;
    try {
      _modelEncoder = require('tiktoken').encoding_for_model(model);
    } catch (_) {
      _modelEncoder = null;
    }
  }
  if (typeof model === 'string' && model && _modelEncoder) {
    const tokens = _modelEncoder.encode(text, [], []).length;
    return conservativeFallback ? Math.ceil(tokens * 1.1) : tokens;
  }
  const tokens = tokenCount(text);
  return conservativeFallback ? Math.max(tokens, Math.ceil(text.length / 3)) : tokens;
}

function compactRollingSummary(text, maxChars) {
  if (!text || text.length <= maxChars) return text || '';
  const notice = 'Earlier summaries omitted; use turn_lookup to inspect the conversation archive.\n';
  const remaining = Math.max(0, maxChars - notice.length);
  if (remaining === 0) return notice.slice(0, maxChars);
  const tail = text.slice(-remaining);
  const firstNewline = tail.indexOf('\n');
  return notice + (firstNewline >= 0 ? tail.slice(firstNewline + 1) : tail);
}

// ============================================
// INTERNAL HELPERS
// ============================================

/**
 * Group a flat list of messages into logical turns.
 * A turn starts with a user message and includes the assistant
 * response plus any tool calls that follow before the next user message.
 */
function _groupIntoTurns(messages) {
  const turns = [];
  let currentTurn = null;

  for (const msg of messages) {
    // Skip system messages and typing placeholders
    if (msg.role === 'system' && !msg.metadata?.error) continue;
    if (msg.metadata?.typing) continue;

    if (msg.role === 'user') {
      // Start a new turn
      if (currentTurn) turns.push(currentTurn);
      currentTurn = { user: msg, assistant: null, tools: [] };
    } else if (msg.role === 'assistant') {
      if (!currentTurn) currentTurn = { user: null, assistant: null, tools: [] };
      currentTurn.assistant = msg;
    } else if (msg.role === 'tool') {
      if (!currentTurn) currentTurn = { user: null, assistant: null, tools: [] };
      currentTurn.tools.push(msg);
    }
  }

  if (currentTurn) turns.push(currentTurn);
  return turns;
}

/**
 * Summarize a single turn into one compact line.
 *
 * Keeps more of the *key* content than the previous implementation: user turns
 * up to 240 chars, assistant responses up to 480 chars, and tool results keep
 * a short structured preview (name + args + first meaningful line) rather than
 * an arbitrary 60-char slice. Code is collapsed to a short signature instead of
 * being discarded, so technical context survives pruning.
 */
function _summarizeTurn(turn) {
  const parts = [];

  // User message: extract the key ask
  if (turn.user) {
    const userText = _extractGist(turn.user.content, 240);
    parts.push(`User asked: ${userText}`);
  }

  // Assistant message: extract the key response
  if (turn.assistant) {
    const assistantText = _extractGist(turn.assistant.content, 480);
    parts.push(`Assistant responded: ${assistantText}`);
  }

  // Tool calls: summarize each with structured context
  for (const tool of turn.tools) {
    const toolName = tool.metadata?.toolName || 'unknown';
    const toolStatus = tool.metadata?.toolStatus || 'completed';
    const toolArgs = tool.metadata?.toolArgs
      ? ` ${_compactArgs(tool.metadata.toolArgs)}`
      : '';
    const resultPreview = _extractGist(tool.content, 160);
    parts.push(`Tool ${toolName}${toolArgs} (${toolStatus}): ${resultPreview}`);
  }

  return parts.join('\n');
}

/**
 * Compact tool arguments into a short, readable signature (omits large blobs).
 */
function _compactArgs(args) {
  if (args == null) return '';
  let str;
  try {
    str = typeof args === 'string' ? args : JSON.stringify(args);
  } catch (_) {
    str = String(args);
  }
  if (!str) return '';
  // Collapse whitespace; keep signatures short and drop huge inline values.
  str = str.replace(/\s+/g, ' ').trim();
  if (str.length > 120) str = str.slice(0, 119) + '…';
  return str;
}

/**
 * Extract a short gist from message content.
 *
 * Collapses code blocks to a size signature (preserving the language tag and
 * approximate line count so the model knows a code body was discussed), then
 * trims to maxLen. Unlike the old first-sentence-only approach, this keeps the
 * leading substantive prose rather than discarding everything after the first
 * period, which is where technical detail usually lives.
 */
function _extractGist(content, maxLen = 160) {
  if (!content || typeof content !== 'string') return '(empty)';

  // Collapse fenced code blocks to a short signature.
  let cleaned = content.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const lineCount = code ? code.split('\n').length : 0;
    return `[code:${lang || 'text'} ${lineCount} lines]`;
  });

  // Collapse inline code spans to a marker.
  cleaned = cleaned.replace(/`[^`\n]+`/g, '[code]');

  // Collapse runs of whitespace to single spaces (preserve basic paragraph
  // separation as a single space).
  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  // Truncate to maxLen on a word boundary where possible.
  if (cleaned.length > maxLen) {
    const cut = cleaned.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(' ');
    cleaned = (lastSpace > maxLen * 0.5 ? cut.slice(0, lastSpace) : cut) + '…';
  }

  return cleaned;
}

function summarizeArchiveMessage(message) {
  const metadata = { ...message.metadata, ...message };
  const role = message.role || 'unknown';
  const tool = role === 'tool' ? ` ${metadata.toolName || 'unknown'}${metadata.toolArgs ? ` ${_compactArgs(metadata.toolArgs)}` : ''}` : '';
  const interrupted = metadata.interrupted || metadata.streamingCompleted === false ? ' (interrupted)' : '';
  return `${role}${tool}${interrupted}: ${_extractGist(message.content, role === 'assistant' ? 480 : 240)}`;
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  summarizeBlock,
  summarizeArchiveMessage,
  tokenCount,
  modelTokenCount,
  compactRollingSummary
};
