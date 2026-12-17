/**
 * RAG module — retrieve + inject, nothing more.
 *
 * retrieve() does not know what the prompt looks like.
 * inject() does not know where the chunks came from.
 * The pipeline composes them.
 */

import type { Chunk, Embedding, RetrievalOptions, SearchResult } from '../types.js';
import type { VectorStore } from '../store/base.js';

/**
 * Retrieve relevant chunks from a store.
 *
 * The embedder is passed in — this module doesn't know how embeddings work.
 */
export async function retrieve(
  queryEmbedding: Embedding,
  store: VectorStore,
  opts: RetrievalOptions = {}
): Promise<Chunk[]> {
  const results = await store.search(queryEmbedding, opts);
  return results.map((r) => r.chunk);
}

/**
 * Retrieve using hybrid search (vector + keyword).
 */
export async function retrieveHybrid(
  queryEmbedding: Embedding,
  queryText: string,
  store: VectorStore,
  opts: RetrievalOptions = {}
): Promise<Chunk[]> {
  const results = await store.hybridSearch(queryEmbedding, queryText, opts);
  return results.map((r) => r.chunk);
}

/**
 * Inject chunks into a prompt template.
 *
 * Returns an enriched prompt string.
 */
export function inject(chunks: Chunk[], prompt: string): string {
  if (chunks.length === 0) return prompt;

  const context = chunks
    .map((c, i) => `[${i + 1}] ${c.content}${c.source ? ` (source: ${c.source})` : ''}`)
    .join('\n\n');

  return `Use the following context to answer the question.\n\n${context}\n\n---\n\n${prompt}`;
}

/**
 * Composed RAG pipeline: retrieve then inject.
 */
export async function ragPipeline(
  queryEmbedding: Embedding,
  queryText: string,
  prompt: string,
  store: VectorStore,
  opts: RetrievalOptions = {}
): Promise<string> {
  const chunks = await retrieveHybrid(queryEmbedding, queryText, store, opts);
  return inject(chunks, prompt);
}
