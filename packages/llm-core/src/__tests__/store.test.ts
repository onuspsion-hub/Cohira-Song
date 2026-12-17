import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryVectorStore, cosineSimilarity } from '../store/memory.js';
import type { Chunk, Embedding } from '../types.js';

describe('MemoryVectorStore', () => {
  let store: MemoryVectorStore;

  beforeEach(() => {
    store = new MemoryVectorStore();
  });

  it('stores and retrieves chunks', async () => {
    const chunks: Chunk[] = [
      { id: '1', content: 'hello world', source: 'test' },
      { id: '2', content: 'goodbye world', source: 'test' },
    ];
    const embeddings: Embedding[] = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ];

    await store.addChunks(chunks, embeddings);
    const results = await store.search([1, 0, 0, 0], { limit: 2 });
    expect(results).toHaveLength(2);
    expect(results[0].chunk.id).toBe('1');
    expect(results[0].score).toBeCloseTo(1, 5);
  });

  it('performs keyword search', async () => {
    const chunks: Chunk[] = [
      { id: '1', content: 'the quick brown fox', source: 'test' },
      { id: '2', content: 'lazy dogs sleeping', source: 'test' },
    ];
    const embeddings: Embedding[] = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ];

    await store.addChunks(chunks, embeddings);
    const results = await store.keywordSearch('fox', { limit: 2 });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].chunk.content).toContain('fox');
  });

  it('performs hybrid search', async () => {
    const chunks: Chunk[] = [
      { id: '1', content: 'machine learning is great', source: 'test' },
      { id: '2', content: 'deep learning advances', source: 'test' },
      { id: '3', content: 'cooking recipes', source: 'test' },
    ];
    const embeddings: Embedding[] = [
      [1, 0, 0, 0],
      [0.9, 0.1, 0, 0],
      [0, 0, 1, 0],
    ];

    await store.addChunks(chunks, embeddings);
    const results = await store.hybridSearch([1, 0, 0, 0], 'learning', { limit: 2, hybridWeight: 0.5 });
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it('deletes by source', async () => {
    const chunks: Chunk[] = [
      { id: '1', content: 'hello', source: 'a' },
      { id: '2', content: 'world', source: 'b' },
    ];
    const embeddings: Embedding[] = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ];

    await store.addChunks(chunks, embeddings);
    await store.deleteBySource('a');
    const remaining = await store.listChunks();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('2');
  });
});

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBe(1);
  });

  it('returns 0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBe(0);
  });

  it('throws on dimension mismatch', () => {
    expect(() => cosineSimilarity([1, 0], [1, 0, 0])).toThrow('dimension mismatch');
  });
});
