import { describe, it, expect, beforeEach } from 'vitest';
import { inject, retrieve, retrieveHybrid, ragPipeline } from '../rag/index.js';
import { MemoryVectorStore } from '../store/memory.js';
import type { Chunk, Embedding } from '../types.js';

describe('RAG', () => {
  let store: MemoryVectorStore;

  beforeEach(async () => {
    store = new MemoryVectorStore();
    await store.clear();
    const chunks: Chunk[] = [
      { id: '1', content: 'The capital of France is Paris.', source: 'geo.txt' },
      { id: '2', content: 'The Eiffel Tower is in Paris.', source: 'geo.txt' },
      { id: '3', content: 'Berlin is the capital of Germany.', source: 'geo.txt' },
    ];
    const embeddings: Embedding[] = [
      [1, 0, 0, 0],
      [0.9, 0.1, 0, 0],
      [0, 1, 0, 0],
    ];
    await store.addChunks(chunks, embeddings);
  });

  it('retrieves relevant chunks', async () => {
    const results = await retrieve([1, 0, 0, 0], store, { limit: 2 });
    expect(results.length).toBeLessThanOrEqual(2);
    expect(results[0].content).toContain('Paris');
  });

  it('injects chunks into a prompt', () => {
    const chunks: Chunk[] = [
      { id: '1', content: 'Fact A', source: 'src' },
      { id: '2', content: 'Fact B' },
    ];
    const result = inject(chunks, 'What is the answer?');
    expect(result).toContain('Fact A');
    expect(result).toContain('Fact B');
    expect(result).toContain('What is the answer?');
  });

  it('returns prompt unchanged when no chunks', () => {
    const result = inject([], 'What is the answer?');
    expect(result).toBe('What is the answer?');
  });

  it('runs the full RAG pipeline', async () => {
    const result = await ragPipeline([1, 0, 0, 0], 'Paris', 'What do you know?', store, { limit: 2 });
    expect(result).toContain('Paris');
    expect(result).toContain('What do you know?');
  });
});
