/**
 * Store factory — get a vector store by config.
 */

import type { VectorStore } from './base.js';
import type { VectorStoreConfig } from '../types.js';
import { MemoryVectorStore } from './memory.js';
import { SqliteVectorStore } from './sqlite.js';

export { type VectorStore } from './base.js';
export { MemoryVectorStore, cosineSimilarity } from './memory.js';
export { SqliteVectorStore, serializeEmbedding, deserializeEmbedding } from './sqlite.js';
export type { DocumentRecord, DocumentStats, SourceDocument } from './sqlite.js';

/**
 * Factory: create a vector store from config.
 */
export function getStore(config: VectorStoreConfig): VectorStore {
  switch (config.backend) {
    case 'memory':
      return new MemoryVectorStore();
    case 'sqlite': {
      if (!config.path) throw new Error('SQLite store requires a path');
      if (!config.dimensions) throw new Error('SQLite store requires dimensions');
      return new SqliteVectorStore(
        config.path,
        config.collection ?? 'default',
        config.dimensions
      );
    }
    default:
      throw new Error(`Unknown store backend: ${config.backend}`);
  }
}
