/**
 * Prompt building — assemble system prompt, history, and context into messages.
 */

import type { ChatMessage, ChatRole, PromptConfig, ToolDefinition } from '../types.js';

/**
 * Build a message array from components.
 *
 * Order: system → context → history → user message
 */
export function buildPrompt(config: PromptConfig): ChatMessage[] {
  const messages: ChatMessage[] = [];

  // System prompt
  if (config.system) {
    messages.push({ role: 'system', content: config.system });
  }

  // Injected context (e.g., RAG chunks)
  if (config.context) {
    messages.push({ role: 'system', content: `Context:\n${config.context}` });
  }

  // Existing conversation history
  for (const msg of config.messages) {
    messages.push(msg);
  }

  return messages;
}

/**
 * Build a simple system + user prompt.
 */
export function buildSimplePrompt(system: string, user: string): ChatMessage[] {
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * Format tools for inclusion in a system prompt (for models without native tool support).
 */
export function formatToolsAsText(tools: ToolDefinition[]): string {
  return tools
    .map(
      (t) =>
        `## ${t.name}\n${t.description}\nParameters: ${JSON.stringify(t.parameters)}`
    )
    .join('\n\n');
}

/**
 * Estimate token count for a message array.
 * Uses a simple heuristic: ~4 characters per token.
 */
export function estimateTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    // Base tokens per message (format overhead)
    total += 4;
    total += Math.ceil(msg.content.length / 4);
    if (msg.name) total += Math.ceil(msg.name.length / 4);
    if (msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        total += Math.ceil(tc.name.length / 4);
        total += Math.ceil(tc.arguments.length / 4);
      }
    }
  }
  return total;
}

/**
 * Fit messages to a token budget by trimming history from the front.
 */
export function fitToBudget(
  messages: ChatMessage[],
  budget: number,
  preserveSystem = true
): ChatMessage[] {
  const systemMessages = preserveSystem
    ? messages.filter((m) => m.role === 'system')
    : [];
  const nonSystem = messages.filter((m) => m.role !== 'system');

  let trimmed = [...nonSystem];
  while (estimateTokens([...systemMessages, ...trimmed]) > budget && trimmed.length > 1) {
    // Remove oldest non-system message
    trimmed.shift();
  }

  return [...systemMessages, ...trimmed];
}
