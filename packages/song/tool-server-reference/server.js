/**
 * Reference JSON-RPC 2.0 Tool Server for Song
 *
 * This is a minimal, self-contained example of a JSON-RPC 2.0 server
 * that Song can connect to. It demonstrates:
 *
 * - HTTP endpoint for JSON-RPC request/response
 * - WebSocket endpoint for push events/subscriptions
 * - Bearer token authentication
 * - rpc.discover for method advertisement
 * - window.* methods for native embedding
 * - execute_code as an optional capability
 *
 * Usage:
 *   node server.js --port 9001 --token my-secret-token
 */

const http = require('http');
const { WebSocketServer } = require('ws');
const url = require('url');

// ── Configuration ─────────────────────────────────────────
const PORT = parseInt(process.argv.find(a => a.startsWith('--port'))?.split('=')[1] || process.env.TOOL_PORT || '9001', 10);
const TOKEN = (process.argv.find(a => a.startsWith('--token'))?.split('=')[1] || process.env.TOOL_TOKEN || '');

// ── Method Registry ─────────────────────────────────────
const methods = {
  // Core
  'rpc.discover': handleDiscover,

  // Optional: code execution capability
  'execute_code': handleExecuteCode,

  // Window control (for native embedding)
  'window.set_position': handleSetPosition,
  'window.set_decorations': handleSetDecorations,
  'window.set_always_on_top': handleSetAlwaysOnTop,
  'window.embed': handleEmbed,
  'window.release': handleRelease,

  // Example tool methods
  'ping': handlePing,
  'echo': handleEcho,
  'get_status': handleGetStatus,

  // Event subscription
  'events.subscribe': handleSubscribe,
  'events.unsubscribe': handleUnsubscribe,
};

// ── State ─────────────────────────────────────────────────
const subscriptions = new Map(); // ws => Set<String>
let eventInterval = null;

// ── HTTP JSON-RPC Handler ─────────────────────────────────
const server = http.createServer((req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Only POST allowed' }, id: null }));
    return;
  }

  // Bearer token auth
  const authHeader = req.headers['authorization'] || '';
  if (TOKEN && !authHeader.startsWith('Bearer ')) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Missing Authorization header' }, id: null }));
    return;
  }
  if (TOKEN && authHeader.slice(7) !== TOKEN) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid token' }, id: null }));
    return;
  }

  let body = '';
  req.on('data', chunk => body += chunk);
  req.on('end', () => {
    let request;
    try {
      request = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
      return;
    }

    const { jsonrpc, method, params, id } = request;
    if (jsonrpc !== '2.0') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid JSON-RPC version' }, id }));
      return;
    }

    const handler = methods[method];
    if (!handler) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32601, message: `Method not found: ${method}` }, id }));
      return;
    }

    try {
      const result = handler(params || {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', result, id }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: err.message }, id }));
    }
  });
});

// ── WebSocket Server ──────────────────────────────────────
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  // Optional: check Bearer token from query param or header
  const parsed = url.parse(req.url, true);
  const queryToken = parsed.query?.token || '';
  const headerToken = (req.headers['authorization'] || '').slice(7);
  if (TOKEN && queryToken !== TOKEN && headerToken !== TOKEN) {
    ws.close(1008, 'Invalid token');
    return;
  }

  console.log('[WS] Client connected');
  subscriptions.set(ws, new Set());

  ws.on('close', () => {
    subscriptions.delete(ws);
    console.log('[WS] Client disconnected');
  });

  ws.on('message', (data) => {
    // WebSocket can also receive JSON-RPC requests (optional)
    try {
      const msg = JSON.parse(data);
      if (msg.method && methods[msg.method]) {
        const result = methods[msg.method](msg.params || {});
        if (msg.id) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', result, id: msg.id }));
        }
      }
    } catch (err) {
      console.error('[WS] Message error:', err.message);
    }
  });
});

// ── Method Implementations ────────────────────────────────

function handleDiscover() {
  return {
    jsonrpc: '2.0',
    methods: Object.keys(methods).map(name => ({
      name,
      description: getMethodDescription(name),
      schema: getMethodSchema(name)
    }))
  };
}

function handleExecuteCode({ code, timeout = 30000 }) {
  // SECURITY: This is a reference implementation.
  // In production, sandbox this (vm2, isolated-vm, or separate process).
  console.log('[Execute] Code length:', code?.length || 0);
  try {
    // eslint-disable-next-line no-eval
    const result = eval(code);
    return { stdout: String(result), stderr: '', exitCode: 0 };
  } catch (err) {
    return { stdout: '', stderr: err.message, exitCode: 1 };
  }
}

function handleSetPosition({ x, y, width, height }) {
  console.log('[Window] set_position', { x, y, width, height });
  return { success: true, positioned: true };
}

function handleSetDecorations({ hidden }) {
  console.log('[Window] set_decorations', { hidden });
  return { success: true };
}

function handleSetAlwaysOnTop({ enabled }) {
  console.log('[Window] set_always_on_top', { enabled });
  return { success: true };
}

function handleEmbed({ x, y, width, height, frameless, alwaysOnTop }) {
  console.log('[Window] embed', { x, y, width, height, frameless, alwaysOnTop });
  return { success: true, positioned: true };
}

function handleRelease() {
  console.log('[Window] release');
  return { success: true };
}

function handlePing() {
  return { pong: true, timestamp: Date.now() };
}

function handleEcho({ message }) {
  return { echo: message };
}

function handleGetStatus() {
  return {
    status: 'healthy',
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    subscriptions: Array.from(subscriptions.values()).reduce((sum, s) => sum + s.size, 0)
  };
}

function handleSubscribe({ events }) {
  const eventList = Array.isArray(events) ? events : [events];
  for (const ws of wss.clients) {
    const subs = subscriptions.get(ws);
    if (subs) {
      eventList.forEach(e => subs.add(e));
    }
  }
  return { subscribed: eventList };
}

function handleUnsubscribe({ events }) {
  const eventList = Array.isArray(events) ? events : [events];
  for (const ws of wss.clients) {
    const subs = subscriptions.get(ws);
    if (subs) {
      eventList.forEach(e => subs.delete(e));
    }
  }
  return { unsubscribed: eventList };
}

// ── Helpers ─────────────────────────────────────────────

function getMethodDescription(name) {
  const descriptions = {
    'rpc.discover': 'Discover all available methods on this endpoint',
    'execute_code': 'Execute arbitrary code (optional capability)',
    'window.set_position': 'Set window position and size',
    'window.set_decorations': 'Show or hide window decorations',
    'window.set_always_on_top': 'Set or clear always-on-top flag',
    'window.embed': 'Embed window into Song panel',
    'window.release': 'Release window from Song panel',
    'ping': 'Health check',
    'echo': 'Echo back a message',
    'get_status': 'Get server status and metrics',
    'events.subscribe': 'Subscribe to push events',
    'events.unsubscribe': 'Unsubscribe from push events',
  };
  return descriptions[name] || name;
}

function getMethodSchema(name) {
  const schemas = {
    'execute_code': {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Code to execute' },
        timeout: { type: 'number', description: 'Timeout in ms' }
      },
      required: ['code']
    },
    'window.set_position': {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' }
      },
      required: ['x', 'y', 'width', 'height']
    },
    'window.embed': {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        frameless: { type: 'boolean' },
        alwaysOnTop: { type: 'boolean' }
      },
      required: ['x', 'y', 'width', 'height']
    },
    'events.subscribe': {
      type: 'object',
      properties: {
        events: { type: 'array', items: { type: 'string' } }
      },
      required: ['events']
    },
    'echo': {
      type: 'object',
      properties: {
        message: { type: 'string' }
      },
      required: ['message']
    }
  };
  return schemas[name] || { type: 'object', properties: {}, required: [] };
}

// ── Push Event Simulation ─────────────────────────────────
function startEventSimulation() {
  if (eventInterval) clearInterval(eventInterval);
  eventInterval = setInterval(() => {
    const payload = {
      jsonrpc: '2.0',
      method: 'status.update',
      params: { timestamp: Date.now(), cpu: Math.random() * 100 }
    };
    for (const [ws, subs] of subscriptions) {
      if (subs.has('status.update') && ws.readyState === 1) {
        ws.send(JSON.stringify(payload));
      }
    }
  }, 5000);
}

// ── Start ─────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`[Server] JSON-RPC 2.0 tool server running on http://localhost:${PORT}`);
  console.log(`[Server] WebSocket endpoint: ws://localhost:${PORT}/ws`);
  if (TOKEN) console.log(`[Server] Bearer token required`);
  else console.log(`[Server] No authentication configured`);
  startEventSimulation();
});

module.exports = { server, wss };
