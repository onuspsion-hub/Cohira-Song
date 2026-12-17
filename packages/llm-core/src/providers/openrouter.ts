/**
 * OpenRouter provider adapter.
 *
 * OpenRouter is OpenAI-compatible but adds its own headers and model routing.
 * We extend OpenAIProvider and layer on OpenRouter-specific behavior.
 */

import { OpenAIProvider } from './openai.js';
import type { ChatOptions } from './base.js';
import type { ModelInfo } from '../types.js';

export class OpenRouterProvider extends OpenAIProvider {
  protected override url(path: string): string {
    const endpoint = path
      .replace(/^\/api\/v1(?=\/|$)/i, '')
      .replace(/^\/v1(?=\/|$)/i, '');
    const base = this.config.baseUrl.replace(/\/+$/, '');

    if (/\/api\/v1$/i.test(base)) {
      return `${base}${endpoint}`;
    }
    if (/\/api$/i.test(base)) {
      return `${base}/v1${endpoint}`;
    }
    if (/\/v1$/i.test(base)) {
      return `${base.replace(/\/v1$/i, '/api/v1')}${endpoint}`;
    }
    return `${base}/api/v1${endpoint}`;
  }

  protected override getHeaders(): Record<string, string> {
    const headers = super.getHeaders();
    // OpenRouter uses its own auth header shape
    if (this.config.apiKey) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }
    // Optional: identify the app
    headers['HTTP-Referer'] = this.config.headers?.['HTTP-Referer'] ?? 'https://cohira.ai';
    headers['X-Title'] = this.config.headers?.['X-Title'] ?? 'Cohira Enterprise';
    return headers;
  }

  async models(): Promise<ModelInfo[]> {
    const res = await fetch(this.url('/v1/models'), {
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        pricing?: { prompt?: string; completion?: string };
      }>;
    };
    return (data.data ?? []).map((m) => ({
      id: m.id,
      name: m.name ?? m.id,
      provider: this.config.id,
      contextWindow: m.context_length,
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
