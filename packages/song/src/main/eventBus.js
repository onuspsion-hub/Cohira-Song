/**
 * @file Event Bus.
 * @description Central event dispatcher for push events from external sources
 * (JSON-RPC WebSocket subscriptions, MCP notifications, bridge tools).
 * Decoupled singleton — any source can push, any consumer can listen.
 */

const { EventEmitter } = require('events');
const { logger } = require('./logger');

// ============================================================================
// EVENT BUS
// ============================================================================

class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }

  /**
   * Push an event from an external source into the bus.
   * Consumers (agenticLoop, chatView, IPC forwarder) listen for 'push-event'.
   *
   * @param {string} source - 'jsonrpc', 'mcp', 'bridge'
   * @param {Object} event
   * @param {string} event.endpointId - Source endpoint/server ID
   * @param {string} event.method - Event method name (e.g., 'mtc.sectorUpdate')
   * @param {*} event.params - Event payload
   */
  pushEvent(source, event) {
    const normalized = {
      source,
      endpointId: event.endpointId || event.serverId || 'unknown',
      method: event.method || 'unknown',
      params: event.params || event.data || {},
      timestamp: Date.now()
    };

    logger.debug({ source, method: normalized.method }, '[EventBus] Push event received');
    this.emit('push-event', normalized);
  }
}

// Singleton instance
const eventBus = new EventBus();

module.exports = eventBus;
