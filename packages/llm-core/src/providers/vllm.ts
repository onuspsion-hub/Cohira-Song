/**
 * vLLM provider adapter.
 *
 * vLLM exposes an OpenAI-compatible API.
 * Minor differences in model listing and parameter support.
 */

import { OpenAIProvider } from './openai.js';
import type { ModelInfo } from '../types.js';

export class VLLMProvider extends OpenAIProvider {
  async models(): Promise<ModelInfo[]> {
    const res = await fetch(this.url('/v1/models'), {
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{ id: string } >;
    };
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
}
