const readline = require('node:readline');
const { spawnManagedProcess, stopManagedProcess } = require('./processLifecycle');

// Discovery only: never start a thread, submit a prompt, or execute tools.
// A new app-server session lets Codex apply its own account/provider catalog
// policy on every refresh. No Song model cache or hard-coded fallback.
function listCodexModels({ executable, env, cwd, timeoutMs = 20000, argsPrefix = [] }) {
  return new Promise((resolve, reject) => {
    const proc = spawnManagedProcess(executable, [...argsPrefix, 'app-server'], {
      env: env || process.env, cwd, stdio: 'pipe', windowsHide: true
    });
    const lines = readline.createInterface({ input: proc.stdout });
    let settled = false; let requestId = 0; let bytes = 0;
    const models = new Set(); const cursors = new Set();
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); lines.close(); proc.stdin.end();
      const done = stopError => error || stopError ? reject(error || stopError) : resolve([...models]);
      if (!proc.pid || proc.exitCode !== null || proc.signalCode != null) { done(); return; }
      // EOF normally shuts down the discovery session cleanly. Allow that
      // before escalating to process-tree termination for a stuck runtime.
      const shutdownTimer = setTimeout(() => {
        proc.removeListener('exit', exited);
        stopManagedProcess(proc, { graceMs: 500, forceMs: 1500 }).then(() => done(), done);
      }, 500);
      const exited = () => { clearTimeout(shutdownTimer); done(); };
      proc.once('exit', exited);
    };
    const send = message => {
      if (!settled) proc.stdin.write(JSON.stringify(message) + '\n');
    };
    const timer = setTimeout(() => finish(new Error('Codex model discovery timed out. Check the Codex login and network connection.')), timeoutMs);
    proc.stdin.on('error', error => finish(error));
    proc.on('error', error => finish(new Error(`Could not start Codex model discovery: ${error.message}`)));
    proc.on('exit', code => finish(new Error(`Codex exited before returning its model list (exit ${code ?? proc.signalCode}).`)));
    // Drain diagnostics without exposing credentials or unrelated config text.
    proc.stderr.on('data', () => {});
    proc.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) finish(new Error('Codex model discovery exceeded the response size limit.'));
    });
    lines.on('line', line => {
      if (settled || !line.trim()) return;
      let message;
      try { message = JSON.parse(line); }
      catch (_) { finish(new Error('Codex model discovery returned invalid JSON.')); return; }
      if (message.method) {
        if (message.id != null) send({ id: message.id, error: { code: -32601, message: 'Only model discovery is supported by this client.' } });
        return;
      }
      if (message.id !== requestId) return;
      if (message.error) { finish(new Error(`Codex model discovery failed: ${message.error.message || 'Unknown provider error'}`)); return; }
      if (requestId === 0) {
        send({ method: 'initialized', params: {} });
        send({ id: ++requestId, method: 'model/list', params: { limit: 100, includeHidden: false } });
        return;
      }
      const result = message.result;
      if (!Array.isArray(result?.data)) { finish(new Error('Codex returned an invalid model catalog.')); return; }
      for (const model of result.data) {
        const id = model.model || model.id;
        if (typeof id === 'string' && id.trim() && !model.hidden) models.add(id);
      }
      if (result.nextCursor) {
        if (cursors.has(result.nextCursor) || cursors.size >= 100) { finish(new Error('Codex returned an invalid model-list pagination cursor.')); return; }
        cursors.add(result.nextCursor);
        send({ id: ++requestId, method: 'model/list', params: { cursor: result.nextCursor, limit: 100, includeHidden: false } });
      } else finish();
    });
    send({ id: 0, method: 'initialize', params: {
      clientInfo: { name: 'cohira_song', title: 'Cohira Song', version: '0.2.0' }
    } });
  });
}

module.exports = { listCodexModels };
