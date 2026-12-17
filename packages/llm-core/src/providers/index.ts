/**
 * Provider factory — the single entry point for getting a provider instance.
 *
 * Usage:
 *   import { getProvider } from '@song-swarm/llm-core/providers'
 *   const provider = getProvider({ id: 'openai', baseUrl: '...', apiKey: '...' })
 *   const response = await provider.chat({ model: 'gpt-4o', messages: [...] })
 */

import { BaseProvider, type ChatOptions, type CompletionOptions } from './base.js';
import { OpenAIProvider } from './openai.js';
import { AnthropicProvider } from './anthropic.js';
import { OllamaProvider } from './ollama.js';
import { OpenRouterProvider } from './openrouter.js';
import { LMStudioProvider } from './lmstudio.js';
import { VLLMProvider } from './vllm.js';
import type { ProviderConfig, ModelInfo } from '../types.js';
import {
  getProviderDefinition,
  listProviderDefinitions,
  listProviderIds,
  type ProviderId,
} from './definitions.js';

export { BaseProvider, type ChatOptions, type CompletionOptions };
export { OpenAIProvider, AnthropicProvider, OllamaProvider };
export { OpenRouterProvider, LMStudioProvider, VLLMProvider };
export {
  PROVIDER_DEFINITIONS,
  PROVIDER_ID_VALUES,
  getProviderDefinition,
  listProviderDefinitions,
  listProviderIds,
  type ProviderId,
} from './definitions.js';

const registry: Record<string, new (config: ProviderConfig) => BaseProvider> = {
  openai: OpenAIProvider,
  anthropic: AnthropicProvider,
  ollama: OllamaProvider,
  openrouter: OpenRouterProvider,
  lmstudio: LMStudioProvider,
  vllm: VLLMProvider,
};

/**
 * Get a provider instance by config.
 */
export function getProvider(config: ProviderConfig): BaseProvider {
  const ProviderClass = registry[config.id];
  if (!ProviderClass) {
    const definition = getProviderDefinition(config.id);
    if (definition?.apiFormat === 'openai-compatible') {
      return new OpenAIProvider(config);
    }
    if (definition?.apiFormat === 'anthropic') {
      return new AnthropicProvider(config);
    }
    // Fallback only for explicitly custom OpenAI-compatible endpoints. Custom-format
    // providers need concrete adapters so we do not send invalid payloads silently.
    if (!definition && config.baseUrl) {
      return new OpenAIProvider(config);
    }
    if (definition?.id === 'custom' && config.baseUrl) {
      return new OpenAIProvider(config);
    }
    throw new Error(`Unknown provider: ${config.id}. Known: ${Object.keys(registry).join(', ')}`);
  }
  return new ProviderClass(config);
}

/**
 * Register a custom provider class at runtime.
 */
export function registerProvider(
  id: string,
  providerClass: new (config: ProviderConfig) => BaseProvider
): void {
  registry[id] = providerClass;
}

/**
 * List all registered provider IDs.
 */
export function listProviders(): string[] {
  return listProviderIds();
}

/**
 * List provider metadata for UI/config surfaces.
 */
export function listProviderMetadata() {
  return listProviderDefinitions();
}

/**
 * List provider IDs with concrete runtime classes.
 */
export function listRegisteredProviders(): string[] {
  return Object.keys(registry);
}

/**
 * Check if a provider ID is registered.
 */
export function hasProvider(id: string): boolean {
  return id in registry;
}
