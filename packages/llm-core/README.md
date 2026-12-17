# @song-swarm/llm-core

Core LLM primitives for all Song Swarm projects.

A reusable, provider-agnostic toolkit for building LLM-powered applications. It abstracts away provider-specific APIs, streaming protocols, document parsing, embeddings, vector storage, and RAG pipelines behind a single, consistent interface.

## Quick Start

```bash
# In a workspace package
pnpm add @song-swarm/llm-core
```

```typescript
import { getProvider, streamTokens } from '@song-swarm/llm-core';

const provider = getProvider({
  id: 'openai',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com',
  apiKey: process.env.OPENAI_API_KEY,
});

const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'Hello!' }],
});

const data = await response.json();
console.log(data.choices[0].message.content);
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Your Application                       │
│  (GenSwarm, SONG, or future projects)                         │
└─────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│   Providers  │    │   Streaming  │    │    Store     │
│  (OpenAI,    │    │  (SSE parser │    │ (Memory /   │
│   Anthropic, │    │   → events)  │    │  SQLite)     │
│   Ollama...) │    └──────────────┘    └──────────────┘
└──────────────┘
        │
        ▼
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│  Documents   │    │  Embedders   │    │     RAG      │
│ (parse/chunk│    │ (Ollama,    │    │ (retrieve +  │
│   /extract)  │    │  OpenAI...)  │    │   inject)    │
└──────────────┘    └──────────────┘    └──────────────┘
```

## Subpath Exports

Import only what you need:

| Module | Import Path | Purpose |
|--------|-------------|---------|
| **Providers** | `@song-swarm/llm-core/providers` | LLM provider adapters |
| **Streaming** | `@song-swarm/llm-core/streaming` | SSE stream parsing |
| **RAG** | `@song-swarm/llm-core/rag` | Retrieval + injection |
| **Embedders** | `@song-swarm/llm-core/embedders` | Text embedding backends |
| **Store** | `@song-swarm/llm-core/store` | Vector storage backends |
| **Documents** | `@song-swarm/llm-core/documents` | Document parsing & chunking |
| **Chat** | `@song-swarm/llm-core/chat` | Prompt building & history |
| **Types** | `@song-swarm/llm-core` (root) | Shared type definitions |

## Modules

### [Providers](./docs/providers.md)

Unified interface for OpenAI, Anthropic, Ollama, OpenRouter, LMStudio, and VLLM.

```typescript
import { getProvider, BaseProvider } from '@song-swarm/llm-core/providers';
```

### [Streaming](./docs/streaming.md)

Parse any provider's SSE stream into typed events:

```typescript
import { streamTokens } from '@song-swarm/llm-core/streaming';

for await (const event of streamTokens(response)) {
  if (event.type === 'token') process.stdout.write(event.token);
}
```

### [RAG](./docs/rag.md)

Retrieve relevant chunks and inject them into prompts:

```typescript
import { ragPipeline } from '@song-swarm/llm-core/rag';

const enrichedPrompt = await ragPipeline(
  queryEmbedding, queryText, prompt, vectorStore, { limit: 5 }
);
```

### [Embedders](./docs/embedders.md)

Pluggable embedding backends:

```typescript
import { getEmbedder } from '@song-swarm/llm-core/embedders';

const embedder = getEmbedder({ provider: 'ollama', model: 'nomic-embed-text', baseUrl: '...' });
const embedding = await embedder.embed('Hello world');
```

### [Store](./docs/store.md)

Vector storage with hybrid search (vector + FTS5 keyword):

```typescript
import { SqliteVectorStore } from '@song-swarm/llm-core/store';

const store = new SqliteVectorStore('./vectors.db', 'documents', 768);
await store.addChunks(chunks, embeddings);
const results = await store.hybridSearch(queryEmbedding, queryText, { limit: 5 });
```

### [Documents](./docs/documents.md)

Parse PDF, DOCX, CSV, HTML, EPUB, Markdown, and plain text:

```typescript
import { processDocument, chunkText } from '@song-swarm/llm-core/documents';

const { text, type } = await processDocument('./paper.pdf');
const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });
```

### [Chat](./docs/chat.md)

Prompt building, history trimming, and token estimation:

```typescript
import { buildPrompt, estimateTokens, fitToBudget } from '@song-swarm/llm-core/chat';
```

## Core Types

All modules agree on these types (see [`src/types.ts`](./src/types.ts)):

- `ChatMessage` — Unified message format (role, content, toolCalls, toolResult)
- `ToolDefinition` / `ToolCall` / `ToolResult` — Tool calling contracts
- `Chunk` / `Embedding` / `SearchResult` — RAG primitives
- `StreamEvent` — Tagged union of all stream event types
- `ProviderConfig` / `ModelInfo` — Provider metadata

## Dual CJS/ESM Output

llm-core builds both ESM and CJS for maximum compatibility:

```json
{
  "main": "./dist/cjs/index.js",
  "module": "./dist/esm/index.js",
  "types": "./dist/types/index.d.ts"
}
```

Subpath exports are also dual-format:

```json
{
  "exports": {
    "./providers": {
      "import": "./dist/esm/providers/index.js",
      "require": "./dist/cjs/providers/index.js"
    }
  }
}
```

## Building

```bash
cd packages/llm-core
pnpm build    # ESM + CJS + types
pnpm test     # vitest
pnpm lint     # tsc --noEmit
```

## Migration Guide

See [`docs/migration-guide.md`](./docs/migration-guide.md) for migrating from app-specific LLM code to llm-core.

## License

MIT
