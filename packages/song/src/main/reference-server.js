/**
 * @file Reference JSON-RPC Server
 * @description A minimal JSON-RPC 2.0 server that can be embedded in any tool
 * to provide method discovery and execution. Drop this into your tool's codebase
 * and expose your functions via JSON-RPC.
 *
 * Usage:
 *   const server = require('./reference-server');
 *   server.registerMethod('echo', (params) => params.message);
 *   server.start(7333);
 */

const http = require('http');
const { logger } = require('./logger');

class JsonRpcServer {
  constructor() {
    this.methods = new Map();
    this.server = null;
  }

  /**
   * Register a JSON-RPC method.
   * @param {string} name - Method name
   * @param {Function} handler - (params) => result
   */
  registerMethod(name, handler) {
    this.methods.set(name, handler);
  }

  /**
   * Start the JSON-RPC server.
   * @param {number} port - Port to listen on
   */
  start(port = 7333) {
    this.server = http.createServer((req, res) => {
      // Enable CORS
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
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }

      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const request = JSON.parse(body);
          const { jsonrpc, method, params, id } = request;

          if (jsonrpc !== '2.0') {
            this._sendResponse(res, id, null, { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' });
            return;
          }

          // rpc.discover — built-in method listing
          if (method === 'rpc.discover') {
            const methodList = Array.from(this.methods.keys()).map(name => ({
              name,
              description: `Method: ${name}`,
              params: { type: 'object', properties: {}, required: [] }
            }));
            this._sendResponse(res, id, { methods: methodList, transport: ['http'] });
            return;
          }

          const handler = this.methods.get(method);
          if (!handler) {
            this._sendResponse(res, id, null, { code: -32601, message: `Method not found: ${method}` });
            return;
          }

          const result = handler(params || {});
          this._sendResponse(res, id, result);
        } catch (err) {
          this._sendResponse(res, null, null, { code: -32700, message: `Parse error: ${err.message}` });
        }
      });
    });

    this.server.listen(port, '127.0.0.1', () => {
      logger.info({ port }, '[JsonRpcServer] Listening');
    });
  }

  _sendResponse(res, id, result, error = null) {
    const response = { jsonrpc: '2.0', id };
    if (error) {
      response.error = error;
    } else {
      response.result = result;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  }

  stop() {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}

module.exports = { JsonRpcServer };
