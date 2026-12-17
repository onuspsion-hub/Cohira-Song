/**
 * Chat history management — pure functions for appending, trimming, and formatting.
 */

import type { ChatMessage, HistoryOptions } from '../types.js';

/**
 * Append a message to history, returning a new array.
 */
export function appendMessage(
  history: ChatMessage[],
  message: ChatMessage
): ChatMessage[] {
  return [...history, message];
}

/**
 * Trim history to fit within a message budget.
 */
export function trimHistory(
  history: ChatMessage[],
  opts: HistoryOptions = {}
): ChatMessage[] {
  const { maxMessages, maxTokens } = opts;
  let trimmed = [...history];

  if (maxMessages !== undefined && trimmed.length > maxMessages) {
    // Keep the most recent messages
    trimmed = trimmed.slice(-maxMessages);
  }

  if (maxTokens !== undefined) {
    // Simple token estimation: ~4 chars per token
    let tokenCount = 0;
    let cutoff = 0;
    for (let i = trimmed.length - 1; i >= 0; i--) {
      const msgTokens = Math.ceil(trimmed[i].content.length / 4);
      tokenCount += msgTokens;
      if (tokenCount > maxTokens) {
        cutoff = i + 1;
        break;
      }
    }
    trimmed = trimmed.slice(cutoff);
  }

  return trimmed;
}

/**
 * Format history as a simple conversation string.
 */
export function formatHistory(history: ChatMessage[]): string {
  return history
    .map((m) => `${m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : m.role}: ${m.content}`)
    .join('\n\n');
}

/**
 * Group messages into turns (user → assistant + tools).
 */
export interface Turn {
  user: ChatMessage;
  assistant: ChatMessage;
  toolResults?: ChatMessage[];
}

export function groupIntoTurns(history: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  let current: Partial<Turn> = {};

  for (const msg of history) {
    if (msg.role === 'user') {
      if (current.user && current.assistant) {
        turns.push(current as Turn);
      }
      current = { user: msg };
    } else if (msg.role === 'assistant') {
      current.assistant = msg;
    } else if (msg.role === 'tool' && current.assistant) {
      if (!current.toolResults) current.toolResults = [];
      current.toolResults.push(msg);
    }
  }

  if (current.user && current.assistant) {
    turns.push(current as Turn);
  }

  return turns;
}
