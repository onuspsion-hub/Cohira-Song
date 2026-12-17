/**
 * In-memory vector store — for testing and small datasets.
 *
 * Uses brute-force cosine similarity. No persistence.
 */

import type { VectorStore } from './base.js';
import type { Chunk, Embedding, SearchResult, RetrievalOptions } from '../types.js';

interface StoredChunk {
  chunk: Chunk;
  embedding: Embedding;
}

export class MemoryVectorStore implements VectorStore {
  private chunks: StoredChunk[] = [];

  async addChunks(chunks: Chunk[], embeddings: Embedding[]): Promise<void> {
    if (chunks.length !== embeddings.length) {
      throw new Error('Chunks and embeddings must have the same length');
    }
    for (let i = 0; i < chunks.length; i++) {
      this.chunks.push({ chunk: chunks[i], embedding: embeddings[i] });
    }
  }

  async search(queryEmbedding: Embedding, opts: RetrievalOptions = {}): Promise<SearchResult[]> {
    const { limit = 5, minScore = 0 } = opts;

    const scored = this.chunks
      .map((sc) => ({
        chunk: sc.chunk,
        score: cosineSimilarity(queryEmbedding, sc.embedding),
      }))
      .filter((s) => s.score >= minScore)
      .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit);
  }

  async keywordSearch(query: string, opts: RetrievalOptions = {}): Promise<SearchResult[]> {
    const { limit = 5 } = opts;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

    const scored = this.chunks
      .map((sc) => {
        const text = sc.chunk.content.toLowerCase();
        const matches = terms.filter((t) => text.includes(t)).length;
        return { chunk: sc.chunk, score: matches / terms.length };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit);
  }

  async hybridSearch(
    queryEmbedding: Embedding,
    queryText: string,
    opts: RetrievalOptions = {}
  ): Promise<SearchResult[]> {
    const { limit = 5, hybridWeight = 0.5 } = opts;

    const vectorResults = await this.search(queryEmbedding, { limit: limit * 2 });
    const keywordResults = await this.keywordSearch(queryText, { limit: limit * 2 });

    // Merge and score
    const merged = new Map<string, SearchResult>();

    for (const r of vectorResults) {
      merged.set(r.chunk.id, { chunk: r.chunk, score: r.score * hybridWeight });
    }

    for (const r of keywordResults) {
      const existing = merged.get(r.chunk.id);
      if (existing) {
        existing.score += r.score * (1 - hybridWeight);
      } else {
        merged.set(r.chunk.id, { chunk: r.chunk, score: r.score * (1 - hybridWeight) });
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async listChunks(): Promise<Chunk[]> {
    return this.chunks.map((sc) => sc.chunk);
  }

  async deleteBySource(source: string): Promise<void> {
    this.chunks = this.chunks.filter((sc) => sc.chunk.source !== source);
  }

  async clear(): Promise<void> {
    this.chunks = [];
  }

  async close(): Promise<void> {
    this.clear();
  }
}

// ─── Cosine similarity ──────────────────────────────────────────────────────

export function cosineSimilarity(a: Embedding, b: Embedding): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}
