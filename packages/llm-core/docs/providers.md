# Providers

Unified LLM provider adapters. One interface, many backends.

## Supported Providers

| Provider | ID | Notes |
|----------|-----|-------|
| OpenAI | `openai` | GPT-4, GPT-3.5, etc. |
| Anthropic | `anthropic` | Claude models |
| Ollama | `ollama` | Local models via Ollama |
| OpenRouter | `openrouter` | Aggregator for many models |
| LMStudio | `lmstudio` | Local OpenAI-compatible server |
| VLLM | `vllm` | OpenAI-compatible inference server |

## Getting a Provider

```typescript
import { getProvider } from '@song-swarm/llm-core/providers';

const provider = getProvider({
  id: 'openai',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com',
  apiKey: process.env.OPENAI_API_KEY,
});
```

## Chat Completion

```typescript
const response = await provider.chat({
  model: 'gpt-4o',
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Hello!' },
  ],
  temperature: 0.7,
  maxTokens: 1000,
  stream: true, // Set to false for non-streaming
});
```

When `stream: true`, pass the response to `streamTokens()` from the streaming module.

When `stream: false`, parse the JSON body directly:

```typescript
const data = await response.json();
console.log(data.choices[0].message.content);
```

## Tool Calling

```typescript
const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
  tools: [
    {
      name: 'get_weather',
      description: 'Get current weather for a city',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'City name' },
        },
        required: ['city'],
      },
    },
  ],
});
```

## Listing Models

```typescript
const models = await provider.models();
// [{ id: 'gpt-4o', name: 'GPT-4o', contextLength: 128000 }, ...]
```

## Health Check

```typescript
const ok = await provider.ping();
```

## Custom Providers

Register a custom provider at runtime:

```typescript
import { registerProvider, BaseProvider } from '@song-swarm/llm-core/providers';

class MyProvider extends BaseProvider {
  async chat(opts) { /* ... */ }
  async complete(opts) { /* ... */ }
  async models() { /* ... */ }
  async ping() { return true; }
}

registerProvider('myprovider', MyProvider);
```

## BaseProvider Interface

```typescript
abstract class BaseProvider {
  abstract chat(opts: ChatOptions): Promise<Response>;
  abstract complete(opts: CompletionOptions): Promise<Response>;
  abstract models(): Promise<ModelInfo[]>;
  abstract ping(): Promise<boolean>;
}
```

## ChatOptions

```typescript
interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  tools?: ToolDefinition[];
  stream?: boolean;
  signal?: AbortSignal;
}
```

## CompletionOptions

```typescript
interface CompletionOptions {
  model: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  signal?: AbortSignal;
}
```
