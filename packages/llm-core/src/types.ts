/**
 * Core types shared across llm-core modules.
 * These are the contracts that providers, streaming, RAG, and chat all agree on.
 */

// ─── Messages ───────────────────────────────────────────────────────────────

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** Optional name for multi-user or named-agent scenarios */
  name?: string;
  /** Tool calls made by the assistant */
  toolCalls?: ToolCall[];
  /** Result of a tool call, attached to a tool message */
  toolResult?: ToolResult;
  /** Provider-specific metadata (usage, model, etc.) */
  metadata?: Record<string, unknown>;
}

// ─── Tools ──────────────────────────────────────────────────────────────────

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
}

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

export interface ToolParameterProperty {
  type: string;
  description?: string;
  enum?: string[];
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string; // JSON string
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
}

// ─── Provider Configuration ─────────────────────────────────────────────────

export type ProviderKind = 'cloud' | 'local' | 'router' | 'custom';

export type ProviderApiFormat =
  | 'openai-compatible'
  | 'ollama'
  | 'anthropic'
  | 'managed-local'
  | 'codex-sdk'
  | 'router'
  | 'custom';

export interface ProviderDefinition {
  id: string;
  label: string;
  description: string;
  kind: ProviderKind;
  apiFormat: ProviderApiFormat;
  requiresApiKey: boolean;
  defaultBaseUrl?: string;
  modelsEndpoint?: string;
  chatCompletionsEndpoint?: string;
  supportsStreaming?: boolean;
  supportsToolCalls?: boolean;
  managedLocalInference?: boolean;
  localBackends?: string[];
  defaultLocalBackend?: string;
  defaultModels?: string[];
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  /** Default model for this provider */
  defaultModel?: string;
  /** Provider-specific headers */
  headers?: Record<string, string>;
  /** Request timeout in milliseconds */
  timeout?: number;
  /** Whether to verify SSL certificates */
  verifySsl?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  supportsStreaming?: boolean;
  supportsToolCalls?: boolean;
  supportsVision?: boolean;
}

// ─── Streaming ────────────────────────────────────────────────────────────────

export type StreamEvent =
  | { type: 'token'; token: string }
  | { type: 'reasoning'; content: string }
  | { type: 'tool_call'; toolCall: ToolCall }
  | { type: 'tool_result'; toolResult: ToolResult }
  | { type: 'usage'; promptTokens: number; completionTokens: number; totalTokens: number }
  | { type: 'error'; error: Error }
  | { type: 'complete'; content: string };

// ─── RAG ──────────────────────────────────────────────────────────────────────

export interface Chunk {
  id: string;
  content: string;
  source?: string;
  metadata?: Record<string, unknown>;
  /** Vector similarity score (0–1) */
  score?: number;
}

export interface RetrievalOptions {
  /** Max chunks to retrieve */
  limit?: number;
  /** Minimum similarity threshold for vector search */
  minScore?: number;
  /** Filter by metadata key-value pairs */
  filters?: Record<string, unknown>;
  /** Hybrid search weight: 0 = pure keyword, 1 = pure vector, 0.5 = balanced */
  hybridWeight?: number;
}

// ─── Embeddings ───────────────────────────────────────────────────────────────

export type Embedding = number[];

export interface EmbedderConfig {
  provider: 'ollama' | 'openai' | 'lmstudio' | 'custom';
  baseUrl: string;
  apiKey?: string;
  model: string;
  dimensions?: number;
}

// ─── Vector Store ─────────────────────────────────────────────────────────────

export interface VectorStoreConfig {
  backend: 'sqlite' | 'memory' | 'json';
  /** Path to SQLite DB or JSON directory */
  path?: string;
  /** Collection/table name */
  collection?: string;
  /** Embedding dimensions (required for some backends) */
  dimensions?: number;
}

export interface SearchResult {
  chunk: Chunk;
  score: number;
}

// ─── Documents ──────────────────────────────────────────────────────────────────

export type DocumentType = 'txt' | 'md' | 'html' | 'pdf' | 'docx' | 'csv' | 'epub';

export interface ParsedDocument {
  text: string;
  type: DocumentType;
  metadata: {
    title?: string;
    author?: string;
    language?: string;
    wordCount?: number;
    pageCount?: number;
    source: string;
  };
}

export interface ChunkingOptions {
  chunkSize?: number;
  overlap?: number;
  /** 'word' | 'char' | 'token' — default 'word' */
  strategy?: 'word' | 'char' | 'token';
  /** Preserve sentence boundaries when possible */
  respectBoundaries?: boolean;
}

// ─── Chat / Prompt ────────────────────────────────────────────────────────────

export interface HistoryOptions {
  /** Max messages to keep */
  maxMessages?: number;
  /** Max tokens for history (approximate) */
  maxTokens?: number;
  /** Summarize older messages when budget exceeded */
  summarize?: boolean;
}

export interface PromptConfig {
  system?: string;
  messages: ChatMessage[];
  /** Additional context to inject (e.g., RAG chunks) */
  context?: string;
  /** Tools available to the model */
  tools?: ToolDefinition[];
  /** Model parameters */
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /** Whether to enable streaming */
  stream?: boolean;
}
