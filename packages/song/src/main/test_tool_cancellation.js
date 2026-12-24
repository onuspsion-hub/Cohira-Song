const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const Module = require('node:module');
const vm = require('node:vm');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-stop-tests-'));
process.env.LOG_DIR = path.join(root, 'logs');
const originalLoad = Module._load;
const notifications = [];
Module._load = function(name, ...args) {
  if (name === 'electron') return { app: { getPath: () => root }, ipcMain: { handle() {} },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: (...data) => notifications.push(data) } }] } };
  return originalLoad.call(this, name, ...args);
};
const { executeTool } = require('./tools/executor');
const { agenticLoop } = require('./tools/agenticLoop');
const mcpManager = require('./mcpManager');
const jsonRpcManager = require('./jsonRpcManager');
const globalStore = require('./globalStore');
const toolManager = require('./toolManager');
const orchestrator = require('./orchestrator');
const { spawnManagedProcess, stopManagedProcess } = require('./processLifecycle');
require('./stateManager').saveServices = () => {};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, milliseconds = 2000) {
  const start = Date.now();
  while (!check()) { assert.ok(Date.now() - start < milliseconds, 'Timed out waiting for fixture'); await delay(20); }
}
function response() {
  return { writeHead(code) { this.code = code; }, end(body) { this.body = JSON.parse(body); } };
}

async function run() {
  // Exercise the real MCP SDK: cancellation must reach the server handler.
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
  const { CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'stop-fixture', version: '1' }, { capabilities: { tools: {} } });
  let remoteStarted = false; let remoteStopped = false;
  server.setRequestHandler(CallToolRequestSchema, async (_request, extra) => {
    remoteStarted = true;
    await new Promise(resolve => extra.signal.addEventListener('abort', resolve, { once: true }));
    remoteStopped = true;
    return { content: [{ type: 'text', text: 'late result' }] };
  });
  const client = new Client({ name: 'song-stop-fixture', version: '1' });
  await server.connect(serverTransport); await client.connect(clientTransport);
  mcpManager._connections.set('fixture', { client });
  const mcpAbort = new AbortController();
  const mcpRequest = executeTool('mcp_fixture_wait', {}, { signal: mcpAbort.signal });
  const mcpRejection = assert.rejects(mcpRequest, { name: 'AbortError' });
  await until(() => remoteStarted); mcpAbort.abort(); await mcpRejection;
  await until(() => remoteStopped); await client.close(); await server.close();
  mcpManager._connections.delete('fixture');

  // A hanging HTTP tool must close its request, not wait for the 30s timeout.
  let httpStarted = false; let httpClosed = false;
  const httpServer = http.createServer((req, res) => {
    req.resume(); httpStarted = true; res.on('close', () => { httpClosed = true; });
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  jsonRpcManager._configs.set('fixture', { id: 'fixture', url: `http://127.0.0.1:${port}` });
  try {
    const controller = new AbortController();
    const request = executeTool('jsonrpc_fixture__wait', {}, { signal: controller.signal });
    const rejected = assert.rejects(request, { name: 'AbortError' });
    await until(() => httpStarted); controller.abort(); await rejected; await until(() => httpClosed);

    // An unowned listener must remain untouched and must not report "stopped".
    globalStore.setService('external-fixture', { port, status: 'running' });
    const external = await toolManager.handleStop('external-fixture');
    assert.equal(external.success, false); assert.match(external.error.message, /does not own/);
    assert.equal(globalStore.getService('external-fixture').status, 'running');
    assert.equal(httpServer.listening, true);
  } finally {
    jsonRpcManager._configs.delete('fixture'); globalStore.removeService('external-fixture');
    httpServer.closeAllConnections(); await new Promise(resolve => httpServer.close(resolve));
  }

  // Plugins can ignore cancellation. Stop must still release the chat and
  // ignore a late result; no next tool or next model round may start.
  const originalExecute = mcpManager.executeTool;
  let finishLate; let receivedSignal; let modelCalls = 0;
  mcpManager.executeTool = async (_id, _name, _args, options) => {
    receivedSignal = options.signal; return new Promise(resolve => { finishLate = resolve; });
  };
  try {
    const controller = new AbortController(); const events = new EventEmitter(); const statuses = [];
    events.on('tool-call-completed', (_id, data) => statuses.push(data.status));
    const request = agenticLoop(async () => {
      modelCalls++;
      return { toolCalls: ['first', 'second'].map(id => ({ id, function: { name: 'mcp_fixture_wait', arguments: '{}' } })) };
    }, [], { enableTools: true, signal: controller.signal, eventEmitter: events });
    const rejected = assert.rejects(request, { name: 'AbortError' });
    await until(() => !!finishLate); controller.abort(); await rejected;
    assert.equal(receivedSignal, controller.signal); assert.equal(modelCalls, 1);
    assert.deepEqual(statuses, ['cancelled']);
    finishLate({ success: true, result: 'late result' }); await delay(25);
    assert.deepEqual(statuses, ['cancelled']);
  } finally { mcpManager.executeTool = originalExecute; }

  // Real shell cancellation, not just an AbortSignal assertion.
  const marker = path.join(root, 'shell.pid');
  const script = path.join(root, 'shell.js');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const shellAbort = new AbortController();
  const shell = executeTool('shell', { command: `"${process.execPath}" "${script}"` }, { signal: shellAbort.signal });
  const shellRejected = assert.rejects(shell, { name: 'AbortError' });
  await until(() => fs.existsSync(marker)); const shellPid = Number(fs.readFileSync(marker));
  shellAbort.abort(); await shellRejected;
  await until(() => { try { process.kill(shellPid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } });

  if (process.platform !== 'win32') {
    const worker = path.join(root, 'worker.js');
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);`);
    const parent = spawnManagedProcess(process.execPath, [worker], { stdio: 'pipe' });
    try {
      await once(parent.stdout, 'data');
      await stopManagedProcess(parent, { graceMs: 100, forceMs: 2000 });
      assert.throws(() => process.kill(parent.pid, 0), { code: 'ESRCH' });
    } finally { try { process.kill(-parent.pid, 'SIGKILL'); } catch (_) {} }

    // The launcher may exit on TERM while its worker ignores it. Keep
    // tracking the owned group and force-stop that worker as well.
    const launcher = path.join(root, 'launcher.js');
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000);`);
    fs.writeFileSync(launcher, `require('child_process').spawn(process.execPath, [${JSON.stringify(worker)}], { stdio: 'inherit' });`);
    const tree = spawnManagedProcess(process.execPath, [launcher], { stdio: 'pipe' });
    try {
      const [data] = await once(tree.stdout, 'data'); const workerPid = Number(String(data).trim());
      assert.ok(workerPid > 0);
      await stopManagedProcess(tree, { graceMs: 100, forceMs: 2000 });
      await until(() => { try { process.kill(workerPid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } });
    } finally { try { process.kill(-tree.pid, 'SIGKILL'); } catch (_) {} }
  }

  // REST and the UI must share exactly the same process. Web tools used to
  // have no exit handler, so they retained stale process/button state.
  const child = path.join(root, 'service.js');
  fs.writeFileSync(child, 'setInterval(() => {}, 1000);');
  globalStore.setService('service-fixture', {
    launchCommand: `"${process.execPath}" "${child}"`, workingDir: root,
    type: 'webview', uiUrl: 'http://127.0.0.1:1', status: 'stopped'
  });
  try {
    const launched = response(); await orchestrator.handleStartTool('service-fixture', launched);
    assert.equal(launched.body.success, true);
    const proc = globalStore.getProcess('service-fixture'); assert.ok(proc?.pid);
    assert.equal(orchestrator.getProcessRegistry()[0].pid, proc.pid);
    const stopping = toolManager.handleStop('service-fixture');
    assert.equal(globalStore.getService('service-fixture').status, 'stopping');
    const anotherStop = toolManager.handleStop('service-fixture');
    assert.equal((await stopping).success, true); assert.equal((await anotherStop).success, true);
    assert.equal(globalStore.getProcess('service-fixture'), null);
    assert.equal(globalStore.getService('service-fixture').status, 'stopped');
    await delay(600); assert.equal(globalStore.getService('service-fixture').status, 'stopped');
    assert.ok(notifications.some(([event]) => event === 'tool:stopped'));
    const stopped = response(); await orchestrator.handleStopTool('service-fixture', stopped);
    assert.equal(stopped.body.success, true);
  } finally {
    const proc = globalStore.getProcess('service-fixture'); if (proc) await stopManagedProcess(proc);
    globalStore.removeProcess('service-fixture'); globalStore.removeService('service-fixture');
  }
  const missing = await toolManager.handleStop('not-a-tool'); assert.equal(missing.success, false);
  const statuses = [];
  const ui = vm.createContext({ window: { songApi: { stopTool: async () => ({ success: false, error: { message: 'Stop was refused' } }) } },
    showStatus: (...args) => statuses.push(args) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/config/toolsTab.js'), 'utf8'), ui);
  await ui.stopTool('fixture');
  assert.deepEqual(statuses, [['Failed to stop tool: Stop was refused', 'error']]);
  const button = { style: {}, dataset: {}, classList: { toggle() {} } };
  ui.startStopBtn = button;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/tool/toolSelector.js'), 'utf8'), ui);
  const selected = { launchCommand: 'fixture', status: 'running' };
  ui.updateStartStopButtons(selected, 'stopping');
  assert.equal(button.textContent, 'Stopping…'); assert.equal(button.disabled, true);
  ui.updateStartStopButtons(selected, 'stopped');
  assert.equal(button.textContent, '▶ Start'); assert.equal(button.disabled, false);
  console.log('Tool cancellation passed: real MCP cancellation, HTTP abort, late-result suppression, shell termination, force kill, shared UI/REST lifecycle, web-tool state and failure feedback.');
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});
