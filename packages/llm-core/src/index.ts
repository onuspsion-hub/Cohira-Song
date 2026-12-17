/**
 * llm-core — Core LLM primitives for all Song Swarm projects.
 *
 * Re-exports everything from submodules for convenience.
 * Also available via subpath imports:
 *   import { getProvider } from '@song-swarm/llm-core/providers'
 *   import { streamTokens } from '@song-swarm/llm-core/streaming'
 *   import { retrieve, inject, ragPipeline } from '@song-swarm/llm-core/rag'
 *   import { getEmbedder } from '@song-swarm/llm-core/embedders'
 *   import { getStore } from '@song-swarm/llm-core/store'
 *   import { chunkText, processDocument } from '@song-swarm/llm-core/documents'
 *   import { buildPrompt, estimateTokens } from '@song-swarm/llm-core/chat'
 */

// Types
export * from './types.js';

// Providers
export {
  BaseProvider,
  getProvider,
  registerProvider,
  listProviders,
  listProviderMetadata,
  listRegisteredProviders,
  listProviderDefinitions,
  listProviderIds,
  getProviderDefinition,
  PROVIDER_DEFINITIONS,
  PROVIDER_ID_VALUES,
  hasProvider,
  OpenAIProvider,
  AnthropicProvider,
  OllamaProvider,
  OpenRouterProvider,
  LMStudioProvider,
  VLLMProvider,
  type ProviderId,
  type ChatOptions,
  type CompletionOptions,
} from './providers/index.js';

// Streaming
export { streamTokens, collectStream } from './streaming/index.js';

// RAG
export { retrieve, retrieveHybrid, inject, ragPipeline } from './rag/index.js';

// Embedders
export { getEmbedder, HashEmbedder, type Embedder } from './embedders/index.js';

// Store
export { getStore, MemoryVectorStore, SqliteVectorStore, type VectorStore } from './store/index.js';

// Documents
export { chunkText, extractText, processDocument, detectType, getSupportedTypes } from './documents/index.js';

// Chat
export {
  appendMessage,
  trimHistory,
  formatHistory,
  groupIntoTurns,
  buildPrompt,
  buildSimplePrompt,
  formatToolsAsText,
  estimateTokens,
  fitToBudget,
} from './chat/index.js';
