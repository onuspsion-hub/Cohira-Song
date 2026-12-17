/**
 * Ollama provider adapter.
 *
 * Ollama exposes an OpenAI-compatible API under /v1. Keep this provider on the
 * standard chat, completion, model-list, and tool-call shape so remote Ollama
 * hosts work the same way as vLLM, LM Studio, and other compatible servers.
 */

import { OpenAIProvider } from './openai.js';

export class OllamaProvider extends OpenAIProvider {}
