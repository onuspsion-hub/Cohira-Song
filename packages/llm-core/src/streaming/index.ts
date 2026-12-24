/**
 * Streaming module — one function: streamTokens(response) → AsyncIterator<StreamEvent>
 *
 * Consumers never know what provider sent the response.
 * They just iterate over tokens, reasoning, tool calls, and completion events.
 */

import type { StreamEvent, ToolCall } from '../types.js';
export type { StreamEvent };

/**
 * Parse a streaming Response body into an async iterator of StreamEvents.
 *
 * Supports:
 *   - OpenAI-compatible SSE streams
 *   - Anthropic SSE streams
 *   - Ollama streams
 *
 * The response must have a readable body with text/event-stream content.
 */
export async function* streamTokens(response: Response): AsyncGenerator<StreamEvent> {
  if (!response.body) {
    yield { type: 'error', error: new Error('Response has no body') };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentToolCalls: Map<number, PartialToolCall> = new Map();
  let receivedDone = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;

        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') {
          receivedDone = true;
          break;
        }
        if (!data) continue;

        try {
          const parsed = JSON.parse(data);
          const events = parseChunk(parsed, currentToolCalls);
          for (const ev of events) {
            yield ev;
          }
        } catch {
          // Malformed JSON in stream — skip silently
        }
      }

      if (receivedDone) break;
    }

    if (receivedDone) {
      await reader.cancel().catch(() => undefined);
    }

    // Flush any remaining tool calls
    for (const tc of currentToolCalls.values()) {
      if (tc.id && tc.name && tc.arguments) {
        yield {
          type: 'tool_call',
          toolCall: {
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
          },
        };
      }
    }

    yield { type: 'complete', content: '' };
  } catch (err) {
    yield { type: 'error', error: err instanceof Error ? err : new Error(String(err)) };
  } finally {
    reader.releaseLock();
  }
}

// ─── Internal types ─────────────────────────────────────────────────────────

interface PartialToolCall {
  id?: string;
  name?: string;
  arguments?: string;
}

// ─── Chunk parsing ────────────────────────────────────────────────────────────

function parseChunk(
  chunk: unknown,
  toolCalls: Map<number, PartialToolCall>
): StreamEvent[] {
  const events: StreamEvent[] = [];

  if (!chunk || typeof chunk !== 'object') return events;
  const c = chunk as Record<string, unknown>;

  const error = c.error as Record<string, unknown> | string | undefined;
  if (error) {
    const message =
      typeof error === 'string'
        ? error
        : typeof error.message === 'string'
          ? error.message
          : JSON.stringify(error);
    events.push({ type: 'error', error: new Error(message) });
    return events;
  }

  // OpenAI-compatible shape
  const choices = c.choices as Array<Record<string, unknown>> | undefined;
  if (choices && choices.length > 0) {
    const delta = choices[0].delta as Record<string, unknown> | undefined;
    if (delta) {
      // Content token
      if (typeof delta.content === 'string' && delta.content) {
        events.push({ type: 'token', token: delta.content });
      }

      // Reasoning content (e.g., Claude thinking blocks)
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        events.push({ type: 'reasoning', content: delta.reasoning_content });
      }

      // Tool call deltas
      const toolCallDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (toolCallDeltas) {
        for (const tcd of toolCallDeltas) {
          const index = typeof tcd.index === 'number' ? tcd.index : 0;
          let tc = toolCalls.get(index);
          if (!tc) {
            tc = {};
            toolCalls.set(index, tc);
          }

          const id = (tcd.id as string) || (tcd as Record<string, unknown>).id as string;
          if (id) tc.id = id;

          const func = tcd.function as Record<string, unknown> | undefined;
          if (func) {
            if (typeof func.name === 'string') tc.name = func.name;
            if (typeof func.arguments === 'string') {
              tc.arguments = (tc.arguments || '') + func.arguments;
            }
          }

          // If we have a complete tool call, yield it
          if (tc.id && tc.name && tc.arguments) {
            try {
              // Validate arguments parse as JSON
              JSON.parse(tc.arguments);
              events.push({
                type: 'tool_call',
                toolCall: {
                  id: tc.id,
                  name: tc.name,
                  arguments: tc.arguments,
                },
              });
              toolCalls.delete(index);
            } catch {
              // Arguments incomplete — wait for more deltas
            }
          }
        }
      }
    }

  }

  // Usage is often a final frame with choices: []; Anthropic sends cumulative
  // output counters separately from its initial input-token counters.
  const nestedMessage = c.message as Record<string, unknown> | undefined;
  const usage = (c.usage || nestedMessage?.usage) as Record<string, number> | undefined;
  if (usage) events.push({ type: 'usage', promptTokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0 });
  const deltaObject = c.delta as Record<string, unknown> | undefined;
  if (c.type === 'content_block_delta' && deltaObject) {
    if (typeof deltaObject.text === 'string') events.push({ type: 'token', token: deltaObject.text });
    if (typeof deltaObject.thinking === 'string') events.push({ type: 'reasoning', content: deltaObject.thinking });
  }

  // Anthropic shape (non-streaming chunks in SSE)
  if (typeof c.delta === 'string' && c.delta) {
    events.push({ type: 'token', token: c.delta });
  }
  const contentBlock = (c as Record<string, unknown>).content_block as Record<string, unknown> | undefined;
  if (contentBlock && typeof contentBlock.text === 'string') {
    events.push({ type: 'token', token: contentBlock.text });
  }

  // Ollama shape
  const message = (c as Record<string, unknown>).message as Record<string, unknown> | undefined;
  if (message && typeof message.content === 'string' && message.content) {
    events.push({ type: 'token', token: message.content as string });
  }

  return events;
}

/**
 * Collect a full stream into a single string.
 * Useful for non-interactive consumers.
 */
export async function collectStream(
  stream: AsyncIterable<StreamEvent>
): Promise<{ content: string; reasoning: string; toolCalls: ToolCall[]; usage?: { promptTokens: number; completionTokens: number; totalTokens: number } }> {
  let content = '';
  let reasoning = '';
  const toolCalls: ToolCall[] = [];
  let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;

  for await (const ev of stream) {
    switch (ev.type) {
      case 'token':
        content += ev.token;
        break;
      case 'reasoning':
        reasoning += ev.content;
        break;
      case 'tool_call':
        toolCalls.push(ev.toolCall);
        break;
      case 'usage':
        usage = {
          promptTokens: ev.promptTokens || usage?.promptTokens || 0,
          completionTokens: ev.completionTokens,
          totalTokens: ev.totalTokens || (ev.promptTokens || usage?.promptTokens || 0) + ev.completionTokens,
        };
        break;
    }
  }

  return { content, reasoning, toolCalls, usage };
}
