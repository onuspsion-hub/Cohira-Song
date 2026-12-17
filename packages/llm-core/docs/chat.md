# Chat

Prompt building, history management, and token estimation.

## Prompt Building

### buildPrompt

Build a structured prompt with system message, context, and user input:

```typescript
import { buildPrompt } from '@song-swarm/llm-core/chat';

const prompt = buildPrompt({
  system: 'You are a helpful coding assistant.',
  context: 'The user is working on a React project.',
  user: 'How do I use useEffect?',
});

// Returns a formatted string with clear sections
```

### buildSimplePrompt

Quick one-liner for simple prompts:

```typescript
import { buildSimplePrompt } from '@song-swarm/llm-core/chat';

const prompt = buildSimplePrompt('Explain quantum computing');
```

## History Management

### appendMessage

Add a message to a conversation history:

```typescript
import { appendMessage } from '@song-swarm/llm-core/chat';

const history = [];
appendMessage(history, 'user', 'Hello!');
appendMessage(history, 'assistant', 'Hi there!');
// history: [{ role: 'user', content: 'Hello!' }, { role: 'assistant', content: 'Hi there!' }]
```

### trimHistory

Trim conversation history to fit within a token budget:

```typescript
import { trimHistory } from '@song-swarm/llm-core/chat';

const trimmed = trimHistory(history, {
  maxTokens: 4000,
  preserveSystem: true, // Keep system messages
});
```

### formatHistory

Format history as a string for non-chat APIs:

```typescript
import { formatHistory } from '@song-swarm/llm-core/chat';

const text = formatHistory(history);
// "User: Hello!\nAssistant: Hi there!\nUser: ..."
```

### groupIntoTurns

Group messages into user/assistant turns:

```typescript
import { groupIntoTurns } from '@song-swarm/llm-core/chat';

const turns = groupIntoTurns(history);
// [{ user: 'Hello!', assistant: 'Hi there!' }, ...]
```

## Token Estimation

### estimateTokens

Estimate token count using a simple heuristic (4 chars ≈ 1 token):

```typescript
import { estimateTokens } from '@song-swarm/llm-core/chat';

const count = estimateTokens('The quick brown fox jumps over the lazy dog');
console.log(count); // ~11 tokens
```

### fitToBudget

Trim text to fit within a token budget:

```typescript
import { fitToBudget } from '@song-swarm/llm-core/chat';

const trimmed = fitToBudget(longText, 1000);
// Returns text truncated to approximately 1000 tokens
```

## Tool Formatting

### formatToolsAsText

Format tool definitions as text for models that don't support native tool calling:

```typescript
import { formatToolsAsText } from '@song-swarm/llm-core/chat';

const toolText = formatToolsAsText([
  {
    name: 'get_weather',
    description: 'Get weather for a city',
    parameters: { /* ... */ },
  },
]);

// Returns a formatted string describing available tools
```

## Full Example

```typescript
import { buildPrompt, appendMessage, trimHistory, estimateTokens } from '@song-swarm/llm-core/chat';
import { getProvider } from '@song-swarm/llm-core/providers';

const provider = getProvider({ id: 'openai', apiKey: '...', baseUrl: '...' });
let history = [];

// Start conversation
appendMessage(history, 'system', 'You are a helpful assistant.');
appendMessage(history, 'user', 'What is TypeScript?');

// Trim if needed
history = trimHistory(history, { maxTokens: 4000 });

// Send to provider
const response = await provider.chat({
  model: 'gpt-4o',
  messages: history,
});

const data = await response.json();
const reply = data.choices[0].message.content;

// Add response to history
appendMessage(history, 'assistant', reply);

console.log(`Conversation tokens: ${estimateTokens(JSON.stringify(history))}`);
```
