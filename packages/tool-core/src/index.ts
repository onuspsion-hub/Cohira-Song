import { createHash } from 'node:crypto';

export interface JsonRpcSchema {
  type: 'object';
  properties: Record<string, {
    type?: string;
    description?: string;
    enum?: unknown[];
    [key: string]: unknown;
  }>;
  required?: string[];
}

export interface JsonRpcMethod {
  name: string;
  description: string;
  schema: JsonRpcSchema;
}

export interface JsonRpcEndpointConfig {
  id: string;
  name: string;
  url: string;
  token?: string;
  headers?: Record<string, string>;
  methods?: JsonRpcMethod[];
  enabled?: boolean;
  autoConnect?: boolean;
  allowInsecureHttp?: boolean;
}

export interface JsonRpcCallOptions {
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface JsonRpcCallResult {
  success: boolean;
  result?: unknown;
  error?: string;
}

export interface JsonRpcDiscoveryResult extends JsonRpcCallResult {
  methods?: JsonRpcMethod[];
  source?: 'rpc.discover' | 'configured';
}

const BLOCKED_HEADERS = new Set([
  'authorization',
  'connection',
  'content-length',
  'cookie',
  'host',
  'proxy-authorization',
  'transfer-encoding',
]);

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`JSON-RPC response exceeds ${maxBytes} bytes`);
  }

  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(`JSON-RPC response exceeds ${maxBytes} bytes`);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function truncateErrorBody(value: string, maxLength = 500): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength)}...`;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized === '::1'
    || normalized === '0:0:0:0:0:0:0:1'
    || normalized.startsWith('127.');
}

export function validateJsonRpcEndpoint(config: JsonRpcEndpointConfig): JsonRpcEndpointConfig {
  const id = config.id?.trim();
  const name = config.name?.trim();
  if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    throw new Error('Endpoint ID must use 1-64 letters, numbers, underscores, or hyphens');
  }
  if (!name || name.length > 120) {
    throw new Error('Endpoint name must use 1-120 characters');
  }

  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw new Error('Endpoint URL is invalid');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('JSON-RPC endpoints must use HTTP or HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('Credentials must not be embedded in the endpoint URL');
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname) && !config.allowInsecureHttp) {
    throw new Error('Remote JSON-RPC endpoints must use HTTPS');
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(config.headers || {})) {
    const normalizedKey = key.toLowerCase();
    const credentialLikeHeader = /(^|[-_])(api[-_]?key|auth|credential|secret|token)([-_]|$)/i.test(key);
    if (BLOCKED_HEADERS.has(normalizedKey) || credentialLikeHeader) {
      throw new Error(`Header '${key}' is not allowed`);
    }
    if (typeof value !== 'string' || /[\r\n]/.test(value)) {
      throw new Error(`Header '${key}' must be a single-line string`);
    }
    headers[key] = value;
  }

  return {
    ...config,
    id,
    name,
    url: url.toString(),
    headers,
    enabled: config.enabled !== false,
    autoConnect: config.autoConnect !== false,
    methods: normalizeMethods(config.methods || []),
  };
}

export async function callJsonRpc(
  config: JsonRpcEndpointConfig,
  method: string,
  params: Record<string, unknown> = {},
  options: JsonRpcCallOptions = {},
): Promise<JsonRpcCallResult> {
  const endpoint = validateJsonRpcEndpoint(config);
  if (!method || typeof method !== 'string') {
    return { success: false, error: 'JSON-RPC method is required' };
  }

  const fetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const timeoutMs = Math.min(Math.max(options.timeoutMs || 30_000, 250), 120_000);
  const maxResponseBytes = Math.min(Math.max(options.maxResponseBytes || 2_000_000, 1024), 10_000_000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...endpoint.headers,
    };
    if (endpoint.token) {
      headers.Authorization = `Bearer ${endpoint.token}`;
    }

    const response = await fetchFn(endpoint.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id }),
      signal: controller.signal,
    });
    const text = await readBoundedBody(response, maxResponseBytes);
    if (!response.ok) {
      const detail = truncateErrorBody(text || response.statusText);
      return { success: false, error: `HTTP ${response.status}: ${detail}` };
    }

    let data: { result?: unknown; error?: { code?: number; message?: string } };
    try {
      data = JSON.parse(text);
    } catch {
      return { success: false, error: 'JSON-RPC endpoint returned invalid JSON' };
    }
    if (data.error) {
      return {
        success: false,
        error: `JSON-RPC error ${data.error.code ?? 'unknown'}: ${data.error.message || 'Unknown error'}`,
      };
    }
    return { success: true, result: data.result };
  } catch (error) {
    const message = (error as Error).name === 'AbortError'
      ? `JSON-RPC request timed out after ${timeoutMs}ms`
      : (error as Error).message;
    return { success: false, error: message };
  } finally {
    clearTimeout(timeout);
  }
}

export async function discoverJsonRpcMethods(
  config: JsonRpcEndpointConfig,
  options: JsonRpcCallOptions = {},
): Promise<JsonRpcDiscoveryResult> {
  const endpoint = validateJsonRpcEndpoint(config);
  const discovery = await callJsonRpc(endpoint, 'rpc.discover', {}, options);
  const discovered = discovery.success
    ? normalizeMethods((discovery.result as { methods?: unknown[] } | undefined)?.methods || [])
    : [];

  if (discovered.length > 0) {
    return { success: true, methods: discovered, source: 'rpc.discover' };
  }
  if ((endpoint.methods || []).length > 0) {
    return { success: true, methods: endpoint.methods, source: 'configured' };
  }
  return {
    success: false,
    error: discovery.error || 'Endpoint did not advertise any JSON-RPC methods',
  };
}

export function normalizeMethods(methods: unknown[]): JsonRpcMethod[] {
  return methods.slice(0, 256).flatMap((raw): JsonRpcMethod[] => {
    if (typeof raw === 'string' && raw.trim()) {
      const name = raw.trim().slice(0, 128);
      return [{
        name,
        description: name,
        schema: { type: 'object', properties: {}, required: [] },
      }];
    }
    if (!raw || typeof raw !== 'object') return [];
    const value = raw as Record<string, unknown>;
    if (typeof value.name !== 'string' || !value.name.trim()) return [];
    const schema = (value.params || value.schema) as Partial<JsonRpcSchema> | undefined;
    const name = value.name.trim().slice(0, 128);
    const properties = schema?.properties && typeof schema.properties === 'object'
      ? Object.fromEntries(Object.entries(schema.properties).slice(0, 100))
      : {};
    return [{
      name,
      description: typeof value.description === 'string'
        ? value.description.slice(0, 500)
        : name,
      schema: {
        type: 'object',
        properties,
        required: Array.isArray(schema?.required)
          ? schema.required
            .filter((item): item is string => typeof item === 'string' && item in properties)
            .slice(0, 100)
          : [],
      },
    }];
  });
}

export function createJsonRpcToolName(endpointId: string, methodName: string): string {
  const safe = (value: string, max: number) => value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, max);
  const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 8);
  return `jsonrpc_${safe(endpointId, 14)}_${hash(endpointId)}__${safe(methodName, 18)}_${hash(methodName)}`;
}
