/**
 * BaseProvider — the contract every provider adapter must implement.
 *
 * Consumers never know which provider they're talking to.
 * They call these methods and get back standard types.
 */

import type {
  ChatMessage,
  ProviderConfig,
  ModelInfo,
  ToolDefinition,
  StreamEvent,
} from '../types.js';

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string[];
  tools?: ToolDefinition[];
  /** Provider-specific OpenAI-compatible request body fields. */
  extraBody?: Record<string, unknown>;
  /** Whether to stream the response */
  stream?: boolean;
  /** Abort signal for cancellation */
  signal?: AbortSignal;
}

export interface CompletionOptions {
  model: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  signal?: AbortSignal;
}

/**
 * Abstract base class for all LLM provider adapters.
 *
 * Implementations must be stateless with respect to conversation history.
 * All history is passed in via `messages` on each call.
 */
export abstract class BaseProvider {
  /** Provider configuration (baseUrl, apiKey, etc.) */
  protected config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  /**
   * Send a chat completion request.
   *
   * When `opts.stream` is true, returns a Response with a readable stream body.
   * The caller passes this to `streamTokens()` in the streaming module.
   *
   * When `opts.stream` is false, returns a Response with the full JSON body.
   */
  abstract chat(opts: ChatOptions): Promise<Response>;

  /**
   * Send a single-turn completion request (no chat history).
   *
   * Returns a Response with the full JSON body.
   */
  abstract complete(opts: CompletionOptions): Promise<Response>;

  /**
   * List available models from this provider.
   */
  abstract models(): Promise<ModelInfo[]>;

  /**
   * Test connectivity to the provider.
   */
  abstract ping(): Promise<boolean>;

  /**
   * Provider-specific request headers.
   */
  protected getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.apiKey) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }
    if (this.config.headers) {
      Object.assign(headers, this.config.headers);
    }
    return headers;
  }

  /**
   * Build the full URL for a provider endpoint.
   */
  protected url(path: string): string {
    let base = this.config.baseUrl.replace(/\/+$/, '');
    if (path.startsWith('/v1/') && /\/v1$/i.test(base)) {
      base = base.replace(/\/v1$/i, '');
    }
    return `${base}${path}`;
  }
}
