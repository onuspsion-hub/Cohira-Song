# Architecture Overview

How llm-core is structured and why.

## Design Principles

1. **Provider Agnostic** — Your code never knows which LLM provider it's talking to.
2. **Composable** — Each module does one thing well. You compose them in your app.
3. **Dual Format** — Works in both ESM (GenSwarm) and CJS (SONG) environments.
4. **Zero Surprises** — All modules agree on the same core types.
5. **Lazy Dependencies** — Heavy parsers (PDF, DOCX) are optional and loaded dynamically.

## Module Dependency Graph

```
                    ┌─────────────┐
                    │    types    │
                    └──────┬──────┘
                           │
        ┌──────────────────┼──────────────────┐
        │                  │                  │
        ▼                  ▼                  ▼
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│   providers  │  │   streaming  │  │    store     │
│   (base.ts)  │  │  (index.ts)  │  │(memory.ts /  │
└──────────────┘  └──────────────┘  │ sqlite.ts)  │
        │                  │         └──────────────┘
        │                  │                  │
        ▼                  ▼                  ▼
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│   documents  │  │  embedders   │  │     rag      │
│(parsers.ts /  │  │  (index.ts)  │  │  (index.ts)  │
│ chunking.ts) │  └──────────────┘  └──────────────┘
└──────────────┘
        │
        ▼
┌──────────────┐
│     chat     │
│(history.ts /  │
│ prompt.ts)   │
└──────────────┘
```

All modules depend on `types.ts`. No module depends on another module except through the public API.

## Directory Structure

```
packages/llm-core/
├── src/
│   ├── index.ts           # Main re-exports
│   ├── types.ts           # Core shared types
│   ├── providers/
│   │   ├── index.ts       # Factory + registry
│   │   ├── base.ts        # BaseProvider abstract class
│   │   ├── openai.ts      # OpenAI adapter
│   │   ├── anthropic.ts   # Anthropic adapter
│   │   ├── ollama.ts      # Ollama adapter
│   │   ├── openrouter.ts  # OpenRouter adapter
│   │   ├── lmstudio.ts    # LMStudio adapter
│   │   └── vllm.ts        # VLLM adapter
│   ├── streaming/
│   │   └── index.ts       # streamTokens() SSE parser
│   ├── rag/
│   │   └── index.ts       # retrieve, inject, ragPipeline
│   ├── embedders/
│   │   └── index.ts       # getEmbedder() + backends
│   ├── store/
│   │   ├── index.ts       # getStore() factory
│   │   ├── base.ts        # VectorStore interface
│   │   ├── memory.ts      # In-memory store
│   │   └── sqlite.ts      # SQLite + FTS5 store
│   ├── documents/
│   │   ├── index.ts       # Re-exports
│   │   ├── parsers.ts     # PDF, DOCX, CSV, etc.
│   │   └── chunking.ts    # Text chunking strategies
│   └── chat/
│       ├── index.ts       # Re-exports
│       ├── history.ts     # History management
│       └── prompt.ts      # Prompt building + token estimation
├── dist/
│   ├── esm/               # ESM build output
│   ├── cjs/               # CJS build output
│   └── types/             # TypeScript declarations
├── docs/                  # Documentation
├── package.json
└── tsconfig.json
```

## Build System

### Dual CJS/ESM Output

llm-core builds both ESM and CJS for maximum compatibility:

```json
// package.json
{
  "main": "./dist/cjs/index.js",
  "module": "./dist/esm/index.js",
  "types": "./dist/types/index.d.ts",
  "exports": {
    ".": {
      "import": "./dist/esm/index.js",
      "require": "./dist/cjs/index.js"
    },
    "./providers": {
      "import": "./dist/esm/providers/index.js",
      "require": "./dist/cjs/providers/index.js"
    }
    // ... etc for each subpath
  }
}
```

The `build:cjs` script auto-generates `dist/cjs/package.json` with `"type": "commonjs"` to ensure Node treats `.js` files as CJS.

### Subpath Exports

Each module has its own subpath export:

```typescript
// ESM (GenSwarm)
import { getProvider } from '@song-swarm/llm-core/providers';

// CJS (SONG)
const { getProvider } = require('@song-swarm/llm-core/providers');
```

## Monorepo Integration

### GenSwarm (TypeScript / ESM)

```typescript
// GenSwarm imports llm-core as ESM
import { getProvider, streamTokens } from '@song-swarm/llm-core';
import type { ChatMessage } from '@song-swarm/llm-core';
```

GenSwarm's `vite.config.ts` marks heavy optional dependencies as external to avoid bundling them:

```typescript
// vite.config.ts
export default {
  build: {
    rollupOptions: {
      external: ['pdf-parse', 'mammoth', 'csv-parser', 'epub', '@vscode/sqlite3'],
    },
  },
};
```

### SONG (JavaScript / CJS)

```javascript
// SONG imports llm-core as CJS
const { getProvider } = require('@song-swarm/llm-core');
```

SONG uses an adapter pattern for document-level operations that don't map directly to llm-core's chunk-first API:

```javascript
// sqliteVectorStoreAdapter.js
const { SqliteVectorStore } = require('@song-swarm/llm-core/store');

class SqliteVectorStoreAdapter {
  constructor(dbPath) {
    this.store = new SqliteVectorStore(dbPath, 'documents', 768);
  }
  // Wraps chunk-first API with document-level methods
}
```

## Type Sharing

All modules use the same core types from `types.ts`:

```typescript
// types.ts
export interface ChatMessage {
  role: ChatRole;
  content: string;
  toolCalls?: ToolCall[];
  toolResult?: ToolResult;
}

export interface Chunk {
  content: string;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface Embedding extends Array<number> {}

export interface StreamEvent {
  type: 'token' | 'reasoning' | 'tool_call' | 'complete' | 'error';
  // ...
}
```

This ensures that a `Chunk` from the documents module is the same shape as a `Chunk` in the store module, which is the same shape as a `Chunk` in the RAG module.

## Extending llm-core

### Adding a New Provider

1. Create `src/providers/myprovider.ts`
2. Extend `BaseProvider`
3. Export from `src/providers/index.ts`
4. Add to the registry

### Adding a New Embedder

1. Create a class implementing the `Embedder` interface
2. Add a case to `getEmbedder()` in `src/embedders/index.ts`

### Adding a New Store Backend

1. Implement the `VectorStore` interface
2. Add a case to `getStore()` in `src/store/index.ts`

## Testing

Each module is independently testable:

```bash
# Test providers
pnpm test src/providers/

# Test store
pnpm test src/store/

# Test documents
pnpm test src/documents/
```

## Future Directions

- **Caching layer**: Add a `cache` module for response caching
- **Rate limiting**: Add a `limiter` module for provider rate limiting
- **Metrics**: Add a `metrics` module for tracking token usage and latency
- **More providers**: Gemini, Mistral, Cohere, etc.
- **More embedders**: SentenceTransformers, HuggingFace, etc.
- **More stores**: PostgreSQL with pgvector, Redis, etc.
