# Migration Guide

Moving from app-specific LLM code to `@song-swarm/llm-core`.

## Table of Contents

- [From GenSwarm's LLMClient](#from-genswarms-llmclient)
- [From SONG's sqliteVectorStore](#from-songs-sqlitevectorstore)
- [From SONG's documentProcessor](#from-songs-documentprocessor)
- [Type Consolidation](#type-consolidation)
- [Common Patterns](#common-patterns)

---

## From GenSwarm's LLMClient

### Before (GenSwarm)

```typescript
// Old: GenSwarm had its own LLMClient, OpenAIClient, AnthropicClient, etc.
import { LLMClient } from './LLMClient';
import { OpenAIClient } from './OpenAIClient';

const client = new OpenAIClient({ apiKey: '...' });
const response = await client.chat('Hello!');
```

### After (llm-core)

```typescript
// New: Use llm-core providers
import { getProvider, streamTokens } from '@song-swarm/llm-core/providers';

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

### Streaming Migration

```typescript
// Before
const stream = client.stream('Hello!');
for await (const chunk of stream) {
  console.log(chunk);
}

// After
const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'Hello!' }],
  stream: true,
});

for await (const event of streamTokens(response)) {
  if (event.type === 'token') {
    process.stdout.write(event.token);
  }
}
```

### Tool Calling Migration

```typescript
// Before
const result = await client.callTool('get_weather', { city: 'Paris' });

// After
const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
  tools: [
    {
      name: 'get_weather',
      description: 'Get weather for a city',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string' },
        },
        required: ['city'],
      },
    },
  ],
});
```

---

## From SONG's sqliteVectorStore

### Before (SONG)

```javascript
// Old: SONG had its own 800-line sqliteVectorStore.js
const VectorStore = require('./sqliteVectorStore');
const store = new VectorStore('./vectors.db');

// Document-level API
await store.addDocument({
  id: 'doc-1',
  content: 'Full text...',
  source: 'file.pdf',
  metadata: { author: 'Alice' },
});

const docs = await store.getDocuments();
await store.setDocumentEnabled('doc-1', false);
```

### After (llm-core + Adapter)

```javascript
// New: Use llm-core's SqliteVectorStore via adapter
const { SqliteVectorStoreAdapter } = require('./sqliteVectorStoreAdapter');
const store = new SqliteVectorStoreAdapter('./vectors.db');

// Same document-level API
await store.addDocument({
  id: 'doc-1',
  content: 'Full text...',
  source: 'file.pdf',
  metadata: { author: 'Alice' },
});

const docs = await store.getDocuments();
await store.setDocumentEnabled('doc-1', false);
```

The adapter internally uses llm-core's `SqliteVectorStore` but preserves SONG's document-centric API.

### Direct llm-core Usage (Chunk-First)

If you want to use llm-core directly without the adapter:

```javascript
const { SqliteVectorStore } = require('@song-swarm/llm-core/store');
const { chunkText } = require('@song-swarm/llm-core/documents');
const { getEmbedder } = require('@song-swarm/llm-core/embedders');

const store = new SqliteVectorStore('./vectors.db', 'documents', 768);
const embedder = getEmbedder({ provider: 'ollama', model: 'nomic-embed-text', baseUrl: '...' });

// Chunk-first API
const text = 'Full document text...';
const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });
const embeddings = await embedder.embedBatch(chunks.map(c => c.text));
await store.addChunks(chunks, embeddings);
```

---

## From SONG's documentProcessor

### Before (SONG)

```javascript
// Old: SONG had its own documentProcessor.js
const { processDocument } = require('./documentProcessor');
const result = await processDocument('./file.pdf');
```

### After (llm-core)

```javascript
// New: Use llm-core's documents module
const { processDocument, chunkText } = require('@song-swarm/llm-core/documents');

const { text, type, source } = await processDocument('./file.pdf');
const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });
```

---

## Type Consolidation

### Before (GenSwarm)

```typescript
// Old: GenSwarm defined its own types
interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: any;
}
```

### After (llm-core)

```typescript
// New: Import from llm-core
import type { ChatMessage, ToolDefinition } from '@song-swarm/llm-core';

// Or from specific modules
import type { ChatMessage } from '@song-swarm/llm-core/chat';
import type { ToolDefinition } from '@song-swarm/llm-core/providers';
```

GenSwarm's `packages/genswarm/src/shared/types/llm.ts` now re-exports from llm-core:

```typescript
export { ChatRole, ToolDefinition, ToolParameterSchema, ToolParameterProperty } from '@song-swarm/llm-core';
```

---

## Common Patterns

### Pattern: Provider + Streaming

```typescript
import { getProvider } from '@song-swarm/llm-core/providers';
import { streamTokens } from '@song-swarm/llm-core/streaming';

const provider = getProvider(config);
const response = await provider.chat({ model, messages, stream: true });

for await (const event of streamTokens(response)) {
  if (event.type === 'token') process.stdout.write(event.token);
}
```

### Pattern: Embed + Store + Retrieve

```typescript
import { getEmbedder } from '@song-swarm/llm-core/embedders';
import { SqliteVectorStore } from '@song-swarm/llm-core/store';
import { retrieve } from '@song-swarm/llm-core/rag';

const embedder = getEmbedder(config);
const store = new SqliteVectorStore('./vectors.db', 'docs', embedder.dimensions);

const embedding = await embedder.embed(query);
const chunks = await retrieve(embedding, store, { limit: 5 });
```

### Pattern: Document → Chunks → Embeddings → Store

```typescript
import { processDocument, chunkText } from '@song-swarm/llm-core/documents';
import { getEmbedder } from '@song-swarm/llm-core/embedders';
import { SqliteVectorStore } from '@song-swarm/llm-core/store';

async function indexDocument(filePath: string) {
  const { text } = await processDocument(filePath);
  const chunks = chunkText(text, { chunkSize: 500, overlap: 50 });
  const embeddings = await embedder.embedBatch(chunks.map(c => c.text));
  await store.addChunks(chunks, embeddings);
}
```

### Pattern: RAG Pipeline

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

---

## Troubleshooting

### "Cannot find module '@song-swarm/llm-core'"

Make sure you've built llm-core:

```bash
cd packages/llm-core
pnpm build
```

### "Must use import to load ES Module"

SONG uses CJS. Make sure you're using the CJS build:

```javascript
// Correct for SONG
const { getProvider } = require('@song-swarm/llm-core');

// Wrong for SONG
import { getProvider } from '@song-swarm/llm-core'; // ESM only
```

### Optional dependencies not found

Heavy parsers (pdf-parse, mammoth, etc.) are optional. Install them if needed:

```bash
pnpm add pdf-parse mammoth csv-parser epub
```

Or mark them as external in your bundler config (GenSwarm's vite.config.ts already does this).

### Type errors after migration

Make sure GenSwarm's `tsconfig.json` includes llm-core in its module resolution:

```json
{
  "compilerOptions": {
    "paths": {
      "@song-swarm/llm-core": ["../llm-core/src/index.ts"],
      "@song-swarm/llm-core/*": ["../llm-core/src/*/index.ts"]
    }
  }
}
```
