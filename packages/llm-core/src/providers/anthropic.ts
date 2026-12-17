/**
 * Anthropic Claude provider adapter.
 *
 * Handles Anthropic's message format, streaming, and tool-calling conventions.
 */

import { BaseProvider, type ChatOptions, type CompletionOptions } from './base.js';
import type { ChatMessage, ModelInfo, ToolDefinition } from '../types.js';

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
    | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  >;
}

interface AnthropicTool {
  name: string;
  description: string;
  input_schema: ToolDefinition['parameters'];
}

export class AnthropicProvider extends BaseProvider {
  async chat(opts: ChatOptions): Promise<Response> {
    const { messages, systemMsg } = this.splitMessages(opts.messages);
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      max_tokens: opts.maxTokens ?? 4096,
      temperature: opts.temperature ?? 0.7,
      stream: opts.stream ?? false,
    };
    if (systemMsg) body.system = systemMsg;
    if (opts.topP !== undefined) body.top_p = opts.topP;
    if (opts.tools?.length) {
      body.tools = opts.tools.map((t) => this.toAnthropicTool(t));
      body.tool_choice = { type: 'auto' };
    }

    return fetch(this.url('/v1/messages'), {
      method: 'POST',
      headers: {
        ...this.getHeaders(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: opts.signal ?? AbortSignal.timeout(30000),
    });
  }

  async complete(opts: CompletionOptions): Promise<Response> {
    // Anthropic doesn't have a raw completions endpoint; simulate with a single user message
    return this.chat({
      model: opts.model,
      messages: [{ role: 'user', content: opts.prompt }],
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      topP: opts.topP,
      stream: false,
      signal: opts.signal,
    });
  }

  async models(): Promise<ModelInfo[]> {
    // Anthropic doesn't expose a public models endpoint; return known models
    const known = [
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
      'claude-3-opus-20240229',
      'claude-3-sonnet-20240229',
      'claude-3-haiku-20240307',
    ];
    return known.map((id) => ({
      id,
      name: id,
      provider: this.config.id,
      supportsStreaming: true,
      supportsToolCalls: true,
      supportsVision: id.includes('opus') || id.includes('sonnet'),
    }));
  }

  async ping(): Promise<boolean> {
    try {
      const res = await fetch(this.url('/v1/models'), {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private splitMessages(msgs: ChatMessage[]): {
    messages: AnthropicMessage[];
    systemMsg?: string;
  } {
    const systemMsg = msgs.find((m) => m.role === 'system')?.content;
    const nonSystem = msgs.filter((m) => m.role !== 'system');
    return {
      messages: nonSystem.map((m) => this.toAnthropicMessage(m)),
      systemMsg,
    };
  }

  private toAnthropicMessage(msg: ChatMessage): AnthropicMessage {
    const content: AnthropicMessage['content'] = [];

    if (msg.content) {
      content.push({ type: 'text', text: msg.content });
    }

    if (msg.toolCalls?.length) {
      for (const tc of msg.toolCalls) {
        content.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: JSON.parse(tc.arguments || '{}'),
        });
      }
    }

    if (msg.toolResult) {
      content.push({
        type: 'tool_result',
        tool_use_id: msg.toolResult.toolCallId,
        content: msg.toolResult.content,
        is_error: msg.toolResult.isError,
      });
    }

    return {
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content,
    };
  }

  private toAnthropicTool(tool: ToolDefinition): AnthropicTool {
    return {
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    };
  }
}
