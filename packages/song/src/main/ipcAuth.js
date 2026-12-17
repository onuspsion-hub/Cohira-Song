/**
 * @file ipcAuth.js
 * @description Sender-window checks for privileged IPC handlers.
 */

const path = require('path');

function senderRole(event) {
  try {
    const url = event?.sender?.getURL?.() || '';
    if (url.startsWith('file://')) {
      const pathname = new URL(url).pathname;
      const file = path.basename(decodeURIComponent(pathname));
      if (file === 'configuration.html') return 'configuration';
      if (file === 'index.html') return 'main';
    }
  } catch (_) {
    // Fall through to unknown.
  }
  return 'unknown';
}

function assertSenderRole(event, allowedRoles, action = 'IPC action') {
  const allowed = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  const role = senderRole(event);
  if (!allowed.includes(role)) {
    throw new Error(`${action} is not allowed from ${role} window`);
  }
}

module.exports = {
  assertSenderRole,
  senderRole
};
