# RAG (Retrieval-Augmented Generation)

Retrieve relevant chunks from a vector store and inject them into prompts.

## Philosophy

The RAG module is intentionally minimal:

- `retrieve()` does not know what the prompt looks like.
- `inject()` does not know where the chunks came from.
- The pipeline composes them.

This separation makes each function independently testable and reusable.

## retrieve

Search a vector store for chunks relevant to a query embedding:

```typescript
import { retrieve } from '@song-swarm/llm-core/rag';

const chunks = await retrieve(queryEmbedding, vectorStore, { limit: 5 });
// chunks: Chunk[] — each with { content, source, metadata }
```

## retrieveHybrid

Combine vector similarity with FTS5 keyword search:

```typescript
import { retrieveHybrid } from '@song-swarm/llm-core/rag';

const chunks = await retrieveHybrid(
  queryEmbedding,
  queryText,
  vectorStore,
  { limit: 5 }
);
```

Hybrid search is especially effective when the query contains specific keywords or names that vector search might miss.

## inject

Inject retrieved chunks into a prompt template:

```typescript
import { inject } from '@song-swarm/llm-core/rag';

const enrichedPrompt = inject(chunks, 'What is the capital of France?');
```

Produces:

```
Use the following context to answer the question.

[1] Paris is the capital of France. (source: geography.txt)

[2] France is a country in Western Europe. (source: europe.txt)

---

What is the capital of France?
```

## ragPipeline

Compose retrieve + inject in one call:

```typescript
import { ragPipeline } from '@song-swarm/llm-core/rag';

const enrichedPrompt = await ragPipeline(
  queryEmbedding,
  queryText,
  originalPrompt,
  vectorStore,
  { limit: 5 }
);

const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: enrichedPrompt }],
});
```

## RetrievalOptions

```typescript
interface RetrievalOptions {
  /** Maximum number of chunks to return (default: 5) */
  limit?: number;
  /** Minimum similarity score threshold */
  threshold?: number;
  /** Filter by source */
  source?: string;
}
```

## Full RAG Example

```typescript
import { getProvider } from '@song-swarm/llm-core/providers';
import { getEmbedder } from '@song-swarm/llm-core/embedders';
import { SqliteVectorStore } from '@song-swarm/llm-core/store';
import { chunkText, processDocument } from '@song-swarm/llm-core/documents';
import { ragPipeline } from '@song-swarm/llm-core/rag';

// 1. Set up components
const provider = getProvider({ id: 'openai', apiKey: '...', baseUrl: '...' });
const embedder = getEmbedder({ provider: 'openai', model: 'text-embedding-3-small', apiKey: '...' });
const store = new SqliteVectorStore('./rag.db', 'docs', 1536);

// 2. Index a document
const { text } = await processDocument('./manual.pdf');
const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });
const embeddings = await embedder.embedBatch(chunks.map(c => c.text));
await store.addChunks(chunks, embeddings);

// 3. Query with RAG
const query = 'How do I reset the device?';
const queryEmbedding = await embedder.embed(query);
const prompt = await ragPipeline(queryEmbedding, query, query, store, { limit: 3 });

// 4. Generate answer
const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: prompt }],
});
```
