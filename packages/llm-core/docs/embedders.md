# Embedders

Pluggable text embedding backends.

## Supported Backends

| Provider | ID | Default Dimensions | Notes |
|----------|-----|-------------------|-------|
| Ollama | `ollama` | 4096 | Local embedding models |
| OpenAI | `openai` | 1536 | text-embedding-3-small |
| LMStudio | `lmstudio` | 4096 | Local OpenAI-compatible |
| Custom | `custom` | configurable | Any HTTP endpoint |

## Getting an Embedder

```typescript
import { getEmbedder } from '@song-swarm/llm-core/embedders';

const embedder = getEmbedder({
  provider: 'ollama',
  model: 'nomic-embed-text',
  baseUrl: 'http://localhost:11434',
});
```

## Embedding Text

```typescript
const embedding = await embedder.embed('Hello world');
// number[] — length matches embedder.dimensions
```

## Batch Embedding

```typescript
const texts = ['Hello', 'World', 'Foo', 'Bar'];
const embeddings = await embedder.embedBatch(texts);
// number[][] — one embedding per input text
```

## Embedder Interface

```typescript
interface Embedder {
  embed(text: string): Promise<Embedding>;
  embedBatch(texts: string[]): Promise<Embedding[]>;
  dimensions: number;
}
```

## Configuration

```typescript
interface EmbedderConfig {
  provider: 'ollama' | 'openai' | 'lmstudio' | 'custom';
  model: string;
  baseUrl?: string;
  apiKey?: string;
  dimensions?: number; // Override default dimensions
}
```

## OpenAI Example

```typescript
const embedder = getEmbedder({
  provider: 'openai',
  model: 'text-embedding-3-small',
  apiKey: process.env.OPENAI_API_KEY,
});

const embedding = await embedder.embed('The quick brown fox');
console.log(embedding.length); // 1536
```

## Ollama Example

```typescript
const embedder = getEmbedder({
  provider: 'ollama',
  model: 'nomic-embed-text',
  baseUrl: 'http://localhost:11434',
});

const embedding = await embedder.embed('Local embeddings are free');
console.log(embedding.length); // 4096
```

## Custom HTTP Endpoint

```typescript
const embedder = getEmbedder({
  provider: 'custom',
  model: 'my-model',
  baseUrl: 'https://my-embeddings-api.com',
  apiKey: 'my-api-key',
  dimensions: 768,
});
```

The custom embedder sends a POST request to `${baseUrl}/embeddings` with:
```json
{ "model": "my-model", "input": "text to embed" }
```

## Dimension Mismatch Handling

When using `SqliteVectorStore`, the store's dimension is fixed at creation time. If you try to add embeddings with a different dimension, you'll get an error. Always ensure your embedder's `dimensions` matches your store's dimensions:

```typescript
const embedder = getEmbedder({ provider: 'openai', model: 'text-embedding-3-small' });
const store = new SqliteVectorStore('./vectors.db', 'docs', embedder.dimensions);
```
