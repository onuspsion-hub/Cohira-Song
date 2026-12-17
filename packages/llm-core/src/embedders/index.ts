/**
 * Embedders — pluggable embedding backends.
 *
 * Each embedder implements: embed(text) → number[]
 */

import type { EmbedderConfig, Embedding } from '../types.js';

export interface Embedder {
  embed(text: string): Promise<Embedding>;
  embedBatch(texts: string[]): Promise<Embedding[]>;
  dimensions: number;
}

function openAiUrl(baseUrl: string, path: string): string {
  let base = baseUrl.replace(/\/+$/, '');
  if (path.startsWith('/v1/') && /\/v1$/i.test(base)) {
    base = base.replace(/\/v1$/i, '');
  }
  return `${base}${path}`;
}

function jsonHeaders(apiKey?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

/**
 * Factory: get an embedder instance by config.
 */
export function getEmbedder(config: EmbedderConfig): Embedder {
  switch (config.provider) {
    case 'ollama':
      return new OllamaEmbedder(config);
    case 'openai':
      return new OpenAIEmbedder(config);
    case 'lmstudio':
      return new LMStudioEmbedder(config);
    case 'custom':
      return new CustomEmbedder(config);
    default:
      throw new Error(`Unknown embedder provider: ${config.provider}`);
  }
}

// ─── Ollama Embedder ────────────────────────────────────────────────────────

class OllamaEmbedder implements Embedder {
  dimensions: number;
  private config: EmbedderConfig;

  constructor(config: EmbedderConfig) {
    this.config = config;
    this.dimensions = config.dimensions ?? 4096;
  }

  async embed(text: string): Promise<Embedding> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({
        model: this.config.model,
        input: text,
        encoding_format: 'float',
      }),
    });
    if (!res.ok) throw new Error(`Ollama embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data?.[0]?.embedding) throw new Error('Ollama embed response missing embedding');
    return data.data[0].embedding;
  }

  async embedBatch(texts: string[]): Promise<Embedding[]> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({
        model: this.config.model,
        input: texts,
        encoding_format: 'float',
      }),
    });
    if (!res.ok) throw new Error(`Ollama batch embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data) throw new Error('Ollama batch embed response missing data');
    return data.data.map((d) => d.embedding);
  }
}

// ─── OpenAI Embedder ──────────────────────────────────────────────────────────

class OpenAIEmbedder implements Embedder {
  dimensions: number;
  private config: EmbedderConfig;

  constructor(config: EmbedderConfig) {
    this.config = config;
    this.dimensions = config.dimensions ?? 1536;
  }

  async embed(text: string): Promise<Embedding> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({
        model: this.config.model,
        input: text,
        encoding_format: 'float',
      }),
    });
    if (!res.ok) throw new Error(`OpenAI embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data?.[0]?.embedding) throw new Error('OpenAI embed response missing embedding');
    return data.data[0].embedding;
  }

  async embedBatch(texts: string[]): Promise<Embedding[]> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({
        model: this.config.model,
        input: texts,
        encoding_format: 'float',
      }),
    });
    if (!res.ok) throw new Error(`OpenAI batch embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data) throw new Error('OpenAI batch embed response missing data');
    return data.data.map((d) => d.embedding);
  }
}

// ─── LM Studio Embedder ───────────────────────────────────────────────────────

class LMStudioEmbedder implements Embedder {
  dimensions: number;
  private config: EmbedderConfig;

  constructor(config: EmbedderConfig) {
    this.config = config;
    this.dimensions = config.dimensions ?? 4096;
  }

  async embed(text: string): Promise<Embedding> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({ model: this.config.model, input: text }),
    });
    if (!res.ok) throw new Error(`LM Studio embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data?.[0]?.embedding) throw new Error('LM Studio embed response missing embedding');
    return data.data[0].embedding;
  }

  async embedBatch(texts: string[]): Promise<Embedding[]> {
    const res = await fetch(openAiUrl(this.config.baseUrl, '/v1/embeddings'), {
      method: 'POST',
      headers: jsonHeaders(this.config.apiKey),
      body: JSON.stringify({ model: this.config.model, input: texts }),
    });
    if (!res.ok) throw new Error(`LM Studio batch embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    if (!data.data) throw new Error('LM Studio batch embed response missing data');
    return data.data.map((d) => d.embedding);
  }
}

// ─── Custom Embedder ──────────────────────────────────────────────────────────

class CustomEmbedder implements Embedder {
  dimensions: number;
  private config: EmbedderConfig;

  constructor(config: EmbedderConfig) {
    this.config = config;
    this.dimensions = config.dimensions ?? 768;
  }

  async embed(text: string): Promise<Embedding> {
    const res = await fetch(`${this.config.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: this.config.model, input: text }),
    });
    if (!res.ok) throw new Error(`Custom embed failed: ${res.status} ${res.statusText}`);
    const data = (await res.json()) as { embedding?: number[]; data?: Array<{ embedding: number[] }> };
    if (data.embedding) return data.embedding;
    if (data.data?.[0]?.embedding) return data.data[0].embedding;
    throw new Error('Custom embed response missing embedding');
  }

  async embedBatch(texts: string[]): Promise<Embedding[]> {
    const results: Embedding[] = [];
    for (const text of texts) {
      results.push(await this.embed(text));
    }
    return results;
  }
}

/**
 * Fallback embedder: deterministic hash-based embedding.
 * Not semantically meaningful, but useful for testing.
 */
export class HashEmbedder implements Embedder {
  dimensions: number;

  constructor(dimensions = 384) {
    this.dimensions = dimensions;
  }

  async embed(text: string): Promise<Embedding> {
    // Simple hash-based embedding for testing
    const vec = new Array(this.dimensions).fill(0);
    for (let i = 0; i < text.length; i++) {
      vec[i % this.dimensions] += text.charCodeAt(i);
    }
    // Normalize
    const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0));
    return norm > 0 ? vec.map((v) => v / norm) : vec;
  }

  async embedBatch(texts: string[]): Promise<Embedding[]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}
