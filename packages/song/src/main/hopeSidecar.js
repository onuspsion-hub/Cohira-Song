/**
 * @file HOPE Sidecar — shadow-mode hook.
 * @description Fires HOPE's silent "shadow" response in parallel with the
 * expert model on every completed turn, then logs the correction delta to the
 * hope-replay plugin's replay buffer.
 *
 * This is Piece 3 of the HOPE-in-SONG plan (see Promise/todo.md). The plugin
 * already exposes a `shadow` action (hope_replay.execute action="shadow") that:
 *   1. generates HOPE's answer to the user prompt (silent),
 *   2. computes the semantic correction_delta vs the expert's answer,
 *   3. logs the turn to the replay buffer.
 *
 * This module is the *wiring*: it calls that action fire-and-forget after the
 * expert response is finalized, so the learning loop closes without ever
 * blocking or disrupting the main chat flow.
 *
 * Design constraints:
 *   - Fire-and-forget: never awaited, never throws into the chat path.
 *   - Graceful degradation: if the plugin is not running, we log once and
 *     stay quiet (no per-turn error spam).
 *   - Opt-out via env: HOPE_SIDECAR_DISABLED=1 turns it off entirely.
 */

const http = require('http');
const { logger } = require('./logger');

const SIDECAR_HOST = '127.0.0.1';
const SIDECAR_PORT = parseInt(process.env.HOPE_SIDECAR_PORT || '7337', 10);
const SIDECAR_ENABLED = process.env.HOPE_SIDECAR_DISABLED !== '1';
const SIDECAR_TIMEOUT_MS = 30000;

// Reachability cache: null = unknown, true = reachable, false = unreachable.
// We only log the transition to avoid spamming the log on every turn.
let _reachable = null;

function isEnabled() {
  return SIDECAR_ENABLED;
}

/**
 * Fire HOPE's shadow response for a completed turn.
 *
 * @param {string} message - The user prompt (what HOPE should answer).
 * @param {string} expertResponse - The expert model's final answer.
 * @param {string} [workspaceId] - Optional workspace/session id for the log.
 */
function fireShadow(message, expertResponse, workspaceId) {
  if (!SIDECAR_ENABLED) return;
  if (!message || typeof message !== 'string') return;
  if (!expertResponse || typeof expertResponse !== 'string') return;
  if (!expertResponse.trim()) return;

  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: `shadow-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    method: 'hope_replay.execute',
    params: {
      action: 'shadow',
      params: {
        message,
        expert_response: expertResponse,
        max_new_tokens: 2048,
        ...(workspaceId ? { session_id: workspaceId } : {}),
      },
    },
  });

  const req = http.request(
    {
      hostname: SIDECAR_HOST,
      port: SIDECAR_PORT,
      path: '/',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: SIDECAR_TIMEOUT_MS,
    },
    (res) => {
      // Drain the response body so the socket is released.
      res.resume();
      if (_reachable !== true) {
        _reachable = true;
        logger.info('[HopeSidecar] hope-replay plugin reachable; shadow mode active');
      }
    }
  );

  req.on('error', (err) => {
    if (_reachable !== false) {
      _reachable = false;
      logger.debug(
        { err: err.message, port: SIDECAR_PORT },
        '[HopeSidecar] hope-replay plugin unreachable; shadow mode idle'
      );
    }
  });

  req.on('timeout', () => {
    req.destroy();
  });

  req.write(payload);
  req.end();
}

module.exports = {
  fireShadow,
  isEnabled,
};
