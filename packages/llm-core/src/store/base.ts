/**
 * Base vector store interface.
 *
 * All store backends implement this contract.
 * Consumers don't know which backend is in use.
 */

import type { Chunk, Embedding, SearchResult, RetrievalOptions } from '../types.js';

export interface VectorStore {
  /** Add a document (chunked and embedded externally) */
  addChunks(chunks: Chunk[], embeddings: Embedding[]): Promise<void>;

  /** Search for relevant chunks */
  search(queryEmbedding: Embedding, opts?: RetrievalOptions): Promise<SearchResult[]>;

  /** Keyword search (FTS or fallback) */
  keywordSearch(query: string, opts?: RetrievalOptions): Promise<SearchResult[]>;

  /** Hybrid search: combine vector + keyword */
  hybridSearch(
    queryEmbedding: Embedding,
    queryText: string,
    opts?: RetrievalOptions
  ): Promise<SearchResult[]>;

  /** List all stored chunks */
  listChunks(): Promise<Chunk[]>;

  /** Delete chunks by source */
  deleteBySource(source: string): Promise<void>;

  /** Clear all chunks */
  clear(): Promise<void>;

  /** Close the store (release resources) */
  close(): Promise<void>;
}
