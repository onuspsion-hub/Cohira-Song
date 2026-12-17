import { describe, expect, it, vi } from 'vitest';
import {
  callJsonRpc,
  createJsonRpcToolName,
  discoverJsonRpcMethods,
  validateJsonRpcEndpoint,
} from './index.js';

const endpoint = {
  id: 'local',
  name: 'Local RPC',
  url: 'http://127.0.0.1:7623',
};

describe('JSON-RPC transport', () => {
  it('requires HTTPS for non-loopback endpoints', () => {
    expect(() => validateJsonRpcEndpoint({
      ...endpoint,
      url: 'http://rpc.example.com',
    })).toThrow('must use HTTPS');
  });

  it('blocks URL credentials and transport headers', () => {
    expect(() => validateJsonRpcEndpoint({
      ...endpoint,
      url: 'https://user:secret@rpc.example.com',
    })).toThrow('must not be embedded');
    expect(() => validateJsonRpcEndpoint({
      ...endpoint,
      headers: { Host: 'other.example.com' },
    })).toThrow('not allowed');
    expect(() => validateJsonRpcEndpoint({
      ...endpoint,
      headers: { 'X-API-Key': 'plaintext-secret' },
    })).toThrow('not allowed');
  });

  it('calls JSON-RPC with a bounded, structured request', async () => {
    const fetchFn = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.method).toBe('mtc.getContext');
      expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: true } }));
    });

    const result = await callJsonRpc(endpoint, 'mtc.getContext', {}, { fetchFn });
    expect(result).toEqual({ success: true, result: { ok: true } });
  });

  it('rejects oversized responses while reading the stream', async () => {
    const fetchFn = vi.fn(async () => new Response('x'.repeat(2048)));
    const result = await callJsonRpc(endpoint, 'large', {}, {
      fetchFn,
      maxResponseBytes: 1024,
    });
    expect(result).toEqual({
      success: false,
      error: 'JSON-RPC response exceeds 1024 bytes',
    });
  });

  it('discovers endpoint methods and normalizes schemas', async () => {
    const fetchFn = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          methods: [{
            name: 'mtc.getContext',
            description: 'Get context',
            params: {
              type: 'object',
              properties: { detail: { type: 'string' } },
              required: ['detail'],
            },
          }],
        },
      }));
    });

    const result = await discoverJsonRpcMethods(endpoint, { fetchFn });
    expect(result.success).toBe(true);
    expect(result.methods?.[0]).toMatchObject({
      name: 'mtc.getContext',
      schema: { required: ['detail'] },
    });
  });

  it('generates stable, collision-resistant LLM tool names', () => {
    const dotted = createJsonRpcToolName('MTC Proxy', 'mtc.getContext');
    expect(dotted).toMatch(/^jsonrpc_[a-zA-Z0-9_-]+__[a-zA-Z0-9_-]+$/);
    expect(dotted.length).toBeLessThanOrEqual(64);
    expect(dotted).toBe(createJsonRpcToolName('MTC Proxy', 'mtc.getContext'));
    expect(dotted).not.toBe(createJsonRpcToolName('MTC-Proxy', 'mtc.getContext'));
  });
});
