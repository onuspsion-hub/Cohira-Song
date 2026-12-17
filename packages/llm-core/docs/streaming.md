# Streaming

Parse any provider's SSE stream into typed events.

## Basic Usage

```typescript
import { streamTokens } from '@song-swarm/llm-core/streaming';

const response = await provider.chat({
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'Tell me a story' }],
  stream: true,
});

for await (const event of streamTokens(response)) {
  switch (event.type) {
    case 'token':
      process.stdout.write(event.token);
      break;
    case 'tool_call':
      console.log('Tool call:', event.toolCall);
      break;
    case 'complete':
      console.log('\nDone!');
      break;
    case 'error':
      console.error('Stream error:', event.error);
      break;
  }
}
```

## StreamEvent Types

| Type | Description | Fields |
|------|-------------|--------|
| `token` | A text token from the model | `token: string` |
| `reasoning` | A reasoning token (e.g., Claude thinking) | `token: string` |
| `tool_call` | A complete tool call | `toolCall: ToolCall` |
| `complete` | Stream finished | `content: string` |
| `error` | An error occurred | `error: Error` |

## Collecting a Full Response

```typescript
import { streamTokens } from '@song-swarm/llm-core/streaming';

async function collectStream(response: Response): Promise<string> {
  let text = '';
  for await (const event of streamTokens(response)) {
    if (event.type === 'token') text += event.token;
    if (event.type === 'error') throw event.error;
  }
  return text;
}
```

## Tool Call Streaming

Tool calls are accumulated across multiple stream chunks and yielded as a single `tool_call` event when complete:

```typescript
for await (const event of streamTokens(response)) {
  if (event.type === 'tool_call') {
    const { id, name, arguments: args } = event.toolCall;
    // Execute the tool...
  }
}
```

## Supported Providers

The streaming parser automatically handles SSE formats from:
- OpenAI
- Anthropic
- Ollama
- OpenRouter
- LMStudio
- VLLM

## Error Handling

Stream errors are yielded as `error` events rather than thrown, so your loop can handle them gracefully:

```typescript
for await (const event of streamTokens(response)) {
  if (event.type === 'error') {
    console.error('Stream failed:', event.error.message);
    break;
  }
}
```
