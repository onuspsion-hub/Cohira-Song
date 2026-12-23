import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEmbedder } from '../embedders/index.js';
import {
  getProvider,
  getProviderDefinition,
  listProviders,
} from '../providers/index.js';
import { OllamaProvider } from '../providers/ollama.js';
import { OpenRouterProvider } from '../providers/openrouter.js';
import { VLLMProvider } from '../providers/vllm.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OpenAI-compatible embedders', () => {
  it('uses the OpenAI-compatible Ollama embeddings endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ embedding: [0.1, 0.2, 0.3] }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const embedder = getEmbedder({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'nomic-embed-text',
    });

    await expect(embedder.embed('hello')).resolves.toEqual([0.1, 0.2, 0.3]);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:11434/v1/embeddings',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          model: 'nomic-embed-text',
          input: 'hello',
          encoding_format: 'float',
        }),
      }),
    );
  });
});

describe('OpenAI-compatible providers', () => {
  it('exposes Cohira canonical provider IDs for shared UI configuration', () => {
    const providerIds = listProviders();

    expect(providerIds).toContain('cohira-local');
    expect(providerIds).toContain('cohira-auto');
    expect(providerIds).toContain('lmstudio');
    expect(providerIds).toContain('localai');
    expect(providerIds).not.toContain('song-local');
    expect(providerIds).not.toContain('song-auto');
    expect(providerIds).not.toContain('lm-studio');
    expect(providerIds).not.toContain('local-ai');
    expect(getProviderDefinition('cohira-local')?.label).toBe('Cohira Local');
    // Ollama stays on its native /api/chat format: that endpoint is the only
    // one that honours num_ctx / num_predict (via `options`), and chatView.js
    // keys its native-API branch off this exact value.
    expect(getProviderDefinition('ollama')?.apiFormat).toBe('ollama');
  });

  it('does not fall back to OpenAI payloads for custom-format providers without adapters', () => {
    expect(() => getProvider({
      id: 'google',
      name: 'Google AI',
      baseUrl: 'https://generativelanguage.googleapis.com',
    })).toThrow(/Unknown provider: google/);
  });

  it('does not duplicate /v1 when a remote vLLM base URL already includes it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ id: 'served-model' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const provider = new VLLMProvider({
      id: 'vllm',
      name: 'Remote vLLM',
      baseUrl: 'http://192.168.1.44:8000/v1',
    });

    await expect(provider.models()).resolves.toEqual([{
      id: 'served-model',
      name: 'served-model',
      provider: 'vllm',
      supportsStreaming: true,
      supportsToolCalls: true,
    }]);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://192.168.1.44:8000/v1/models',
      expect.any(Object),
    );
  });

  it.each([
    'https://openrouter.ai',
    'https://openrouter.ai/api',
    'https://openrouter.ai/api/v1',
  ])('normalizes OpenRouter model URLs from %s', async (baseUrl) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ id: 'openai/gpt-4o', name: 'GPT-4o', context_length: 128000 }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const provider = new OpenRouterProvider({
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl,
      apiKey: 'sk-or-test',
    });

    await expect(provider.models()).resolves.toEqual([{
      id: 'openai/gpt-4o',
      name: 'GPT-4o',
      provider: 'openrouter',
      contextWindow: 128000,
      supportsStreaming: true,
      supportsToolCalls: true,
    }]);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-or-test',
          'HTTP-Referer': 'https://cohira.ai',
          'X-Title': 'Cohira Enterprise',
        }),
      }),
    );
  });

  it('normalizes OpenRouter chat completion URLs', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      choices: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const provider = new OpenRouterProvider({
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai',
      apiKey: 'sk-or-test',
    });

    await provider.chat({
      model: 'openai/gpt-4o',
      messages: [],
      stream: false,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/chat/completions',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('uses the OpenAI-compatible Ollama model-list endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ id: 'llama3.2:latest' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const provider = new OllamaProvider({
      id: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434',
    });

    await expect(provider.models()).resolves.toEqual([{
      id: 'llama3.2:latest',
      name: 'llama3.2:latest',
      provider: 'ollama',
      supportsStreaming: true,
      supportsToolCalls: true,
    }]);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:11434/v1/models',
      expect.any(Object),
    );
  });

  it('uses the OpenAI-compatible Ollama chat completion endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      choices: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const provider = new OllamaProvider({
      id: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434/v1',
    });

    await provider.chat({
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:11434/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        body: expect.any(String),
      }),
    );
  });
});
