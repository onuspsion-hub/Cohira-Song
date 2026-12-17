# Store

Vector storage backends with hybrid search (vector + FTS5 keyword).

## Backends

| Backend | Class | Persistence | Hybrid Search |
|---------|-------|-------------|---------------|
| Memory | `MemoryVectorStore` | In-memory only | No |
| SQLite | `SqliteVectorStore` | File-backed | Yes (FTS5) |

## MemoryVectorStore

Simple in-memory store for testing and small datasets:

```typescript
import { MemoryVectorStore } from '@song-swarm/llm-core/store';

const store = new MemoryVectorStore();
await store.addChunks(chunks, embeddings);

const results = await store.search(queryEmbedding, { limit: 5 });
// results: SearchResult[] — each with { chunk, score }
```

## SqliteVectorStore

Production-grade SQLite-backed store with FTS5 hybrid search:

```typescript
import { SqliteVectorStore } from '@song-swarm/llm-core/store';

const store = new SqliteVectorStore(
  './vectors.db',   // Database file path
  'documents',      // Collection/table name
  1536              // Embedding dimension
);

await store.addChunks(chunks, embeddings);

// Vector search
const vectorResults = await store.search(queryEmbedding, { limit: 5 });

// Keyword search (FTS5)
const keywordResults = await store.keywordSearch('machine learning', { limit: 5 });

// Hybrid search (combines both)
const hybridResults = await store.hybridSearch(queryEmbedding, 'machine learning', { limit: 5 });
```

## VectorStore Interface

```typescript
interface VectorStore {
  addChunks(chunks: Chunk[], embeddings: Embedding[]): Promise<void>;
  search(queryEmbedding: Embedding, opts?: RetrievalOptions): Promise<SearchResult[]>;
  keywordSearch(query: string, opts?: RetrievalOptions): Promise<SearchResult[]>;
  hybridSearch(queryEmbedding: Embedding, queryText: string, opts?: RetrievalOptions): Promise<SearchResult[]>;
  listChunks(): Promise<Chunk[]>;
  deleteBySource(source: string): Promise<void>;
  clear(): Promise<void>;
  close(): Promise<void>;
}
```

## Document-Level Operations (SQLite only)

`SqliteVectorStore` also supports document-level management:

```typescript
// Add a document with metadata
await store.addDocument({
  id: 'doc-1',
  content: 'Full document text...',
  source: 'manual.pdf',
  metadata: { author: 'Alice', year: 2024 },
  embedding: [0.1, 0.2, ...],
  dimension: 1536,
  enabled: true,
});

// Get document by ID
const doc = await store.getById('doc-1');

// List all documents
const docs = await store.listDocuments();

// Enable/disable a document (affects search results)
await store.setDocumentEnabled('doc-1', false);

// Delete a document
await store.deleteDocument('doc-1');

// Get statistics
const stats = await store.getDocumentStats();
// { totalDocuments, sources, dimensions, averageDimension, dbPath, collectionName }

// Settings key-value store
await store.setSetting('last_sync', Date.now().toString());
const lastSync = await store.getSetting('last_sync');
```

## Factory

```typescript
import { getStore } from '@song-swarm/llm-core/store';

const store = getStore({
  backend: 'sqlite',
  path: './vectors.db',
  collection: 'docs',
  dimensions: 1536,
});
```

## Serialization Helpers

```typescript
import { serializeEmbedding, deserializeEmbedding } from '@song-swarm/llm-core/store';

const buffer = serializeEmbedding([0.1, 0.2, 0.3]);
const embedding = deserializeEmbedding(buffer);
```

## SearchResult

```typescript
interface SearchResult {
  chunk: Chunk;
  score: number; // Cosine similarity (0-1, higher is better)
}
```

## RetrievalOptions

```typescript
interface RetrievalOptions {
  limit?: number;      // Max results (default: 5)
  threshold?: number;    // Minimum similarity score
  source?: string;       // Filter by source
}
```

## Cleanup

Always close the store when done to release resources:

```typescript
await store.close();
```
