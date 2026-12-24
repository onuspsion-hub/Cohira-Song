const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-metric-persistence-'));

class Element {
  constructor(fragment = false) { this.children = []; this.dataset = {}; this.style = {}; this.className = ''; this.fragment = fragment; this.textContent = ''; }
  set innerHTML(value) { this.children = []; this.html = value; }
  get innerHTML() { return this.html || ''; }
  appendChild(child) {
    if (child.fragment) { for (const entry of [...child.children]) this.appendChild(entry); return child; }
    this.children.push(child);child.parentNode = this;return child;
  }
  insertBefore(child, before) {
    if (child.fragment) { for (const entry of [...child.children]) this.insertBefore(entry, before);return; }
    const index = this.children.indexOf(before);this.children.splice(index < 0 ? this.children.length : index, 0, child);child.parentNode = this;
  }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.className.split(' ').includes(selector.slice(1)) ? [child] : []), ...child.querySelectorAll(selector)
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

async function run() {
  const dataFile = path.join(root, 'workspaces.json');
  const readFile = path.join(root, 'restored.json');
  const modulePath = path.join(__dirname, 'workspaces.js');
  const environment = { ...process.env, LOG_DIR: path.join(root, 'logs') };
  const fixtures = [
    { generatedTokens: 510, tokenUsageEstimated: false, generationDuration: 10073, tps: 50.63039809391442, throughputSource: 'codex-output-item-timing', generatedTokenScope: 'final-model-response' },
    { generatedTokens: 2500, tokenUsageEstimated: true, generationDuration: 40000, tps: 62.5 },
    { metadata: { generatedTokens: 17, tokenUsageEstimated: false, generationDuration: 2000, tps: 8.5 } },
    {}
  ];
  // Save in one process and reload in a different one, matching an app restart.
  execFileSync(process.execPath, ['-e', `
    const ws=require(${JSON.stringify(modulePath)});
    ws.setDataPath(${JSON.stringify(dataFile)});
    const id=ws.createWorkspace('Persistence test');
    ws.addChatMessage(id,'user','Test');
    for(const [i,metrics] of ${JSON.stringify(fixtures)}.entries()) ws.addChatMessage(id,'assistant','Answer '+i,metrics);
    ws.flushToDisk();
  `], { env: environment });
  execFileSync(process.execPath, ['-e', `
    const fs=require('fs'),assert=require('assert'),ws=require(${JSON.stringify(modulePath)});
    ws.setDataPath(${JSON.stringify(dataFile)});assert(ws.loadFromDisk().success);
    const original=ws.getAllWorkspaces()[0];
    const exported=ws.exportWorkspace(original.id);assert(exported.success);
    const imported=ws.importWorkspace(exported.session);assert(imported.success);
    fs.writeFileSync(${JSON.stringify(readFile)},JSON.stringify({id:original.id,history:ws.getChatHistory(original.id),importedHistory:ws.getChatHistory(imported.workspaceId)}));
    ws.flushToDisk();
  `], { env: environment });
  const restored = JSON.parse(fs.readFileSync(readFile, 'utf8'));
  assert.deepEqual(restored.history.map(message => [message.generatedTokens, message.tps, message.metadata]),
    restored.importedHistory.map(message => [message.generatedTokens, message.tps, message.metadata]));
  assert.equal(restored.history[1].tps, fixtures[0].tps);
  assert.equal(restored.history[2].tokenUsageEstimated, true);
  const container = new Element();
  const ui = vm.createContext({ console, currentWorkspaceId: restored.id, messagesContainer: container, messageHistory: [],
    setTimeout: callback => callback(), requestAnimationFrame: callback => callback(), scrollToBottom() {}, removeTypingIndicator() {},
    buildAssistantBubbleHtml: text => text, renderMessageContent: text => text,
    document: { createElement: () => new Element(), createDocumentFragment: () => new Element(true), getElementById: () => null },
    window: { songApi: { getChatHistory: async () => restored.history } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ui/messages.js'), 'utf8'), ui);
  const expected = [' · 510 tokens · 50.6 tok/s', ' · 2500 tokens · 62.5 tok/s (est)', ' · 17 tokens · 8.5 tok/s'];
  await ui.loadWorkspaceHistory(restored.id);
  assert.deepEqual(container.querySelectorAll('.msg-tps').map(element => element.textContent), expected);
  // Switching back to the workspace reloads it, without duplicates or changes.
  await ui.loadWorkspaceHistory(restored.id);
  assert.deepEqual(container.querySelectorAll('.msg-tps').map(element => element.textContent), expected);
  // Older paged messages go through the same restored-message renderer.
  const paged = ui.createMessageElement('assistant', 'Older answer', null, 1000, fixtures[0]);
  assert.equal(paged.querySelector('.msg-tps').textContent, expected[0]);
  container.children = [];
  ui.appendMessage('assistant', 'Live answer', null, false, 1000, fixtures[0]);
  assert.equal(container.querySelector('.msg-tps').textContent, expected[0]);
  const time = container.querySelector('.msg-time');ui.appendResponseMetrics(time, fixtures[0]);
  assert.equal(time.querySelectorAll('.msg-tps').length, 1);
  console.log('Response counts, throughput and estimate flags survived cold-process reload, session export/import, history rendering and workspace reload.');
}
run().catch(error => { console.error(error);process.exitCode=1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
