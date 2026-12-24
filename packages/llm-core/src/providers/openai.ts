/**
 * OpenAI-compatible provider adapter.
 *
 * Covers: OpenAI, Copilot, vLLM, Groq, Together, Cerebras, Fireworks,
 * Perplexity, xAI, DeepSeek, Mistral, LiteLLM, OpenRouter, LMStudio.
 *
 * Any provider with a /v1/chat/completions endpoint works here.
 */

import { BaseProvider, type ChatOptions, type CompletionOptions } from './base.js';
import type { ChatMessage, ModelInfo, ToolCall, ToolDefinition } from '../types.js';

interface OpenAIMessage {
  role: string;
  content: string;
  name?: string;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAIStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: 'function';
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export class OpenAIProvider extends BaseProvider {
  async chat(opts: ChatOptions): Promise<Response> {
    const body = this.buildChatBody(opts);
    return fetch(this.url('/v1/chat/completions'), {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
      signal: opts.signal ?? AbortSignal.timeout(30000),
    });
  }

  async complete(opts: CompletionOptions): Promise<Response> {
    const body = {
      model: opts.model,
      prompt: opts.prompt,
      temperature: opts.temperature ?? 0.7,
      max_tokens: opts.maxTokens,
      top_p: opts.topP,
      stream: false,
    };
    return fetch(this.url('/v1/completions'), {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
      signal: opts.signal ?? AbortSignal.timeout(30000),
    });
  }

  async models(): Promise<ModelInfo[]> {
    const res = await fetch(this.url('/v1/models'), {
      headers: this.getHeaders(),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id: string } > };
    return (data.data ?? []).map((m) => ({
      id: m.id,
      name: m.id,
      provider: this.config.id,
      supportsStreaming: true,
      supportsToolCalls: true,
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

  private buildChatBody(opts: ChatOptions): Record<string, unknown> {
    const body: Record<string, unknown> = {
      ...(opts.extraBody || {}),
      model: opts.model,
      messages: opts.messages.map((m) => this.toOpenAIMessage(m)),
      temperature: opts.temperature ?? 0.7,
      stream: opts.stream ?? false,
    };
    if (opts.stream) body.stream_options = { include_usage: true };
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (opts.topP !== undefined) body.top_p = opts.topP;
    if (opts.stop?.length) body.stop = opts.stop;
    if (opts.tools?.length) {
      body.tools = opts.tools.map((t) => this.toOpenAITool(t));
      body.tool_choice = 'auto';
    }
    return body;
  }

  private toOpenAIMessage(msg: ChatMessage): OpenAIMessage {
    const out: OpenAIMessage = {
      role: msg.role === 'tool' ? 'tool' : msg.role,
      content: msg.content,
    };
    if (msg.name) out.name = msg.name;
    if (msg.toolCalls?.length) {
      out.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments },
      }));
    }
    if (msg.toolResult) {
      out.tool_call_id = msg.toolResult.toolCallId;
    }
    return out;
  }

  private toOpenAITool(tool: ToolDefinition): Record<string, unknown> {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    };
  }
}
