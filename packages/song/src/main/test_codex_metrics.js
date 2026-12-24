const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { parseTelemetry, readResponseTelemetry } = require('./codexResponseTelemetry');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-codex-metrics-'));
const base = 1798085734000;
const threadId = '01a2a642-efc3-7320-ab9d-ebf7edda5b9f';
const events = [];
function event(at, payload) { events.push(JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload })); }
function item(type, start, end, turnId = 'current') {
  event(end, { type: 'item_completed', turn_id: turnId, item: { type, phase: type === 'AgentMessage' ? 'final_answer' : undefined }, started_at_ms: start, completed_at_ms: end });
}
async function run() {
  event(base + 10, { type: 'task_complete', turn_id: 'old' });
  event(base + 100, { type: 'token_count', info: { last_token_usage: { output_tokens: 102 } } });
  item('Extension', base + 200, base + 60000); // Tool time must be excluded.
  item('UserMessage', base + 60000, base + 60001);
  item('Reasoning', base + 70000, base + 75000);
  item('AgentMessage', base + 74000, base + 80000); // Union = 10s, not 11s.
  event(base + 80001, { type: 'token_count', info: { last_token_usage: { input_tokens: 28840, output_tokens: 510 } } });
  event(base + 80010, { type: 'task_complete', turn_id: 'current', last_agent_message: 'DO NOT LEAK CONTENT' });
  const text = events.join('\n') + '\n';
  const metrics = parseTelemetry(text, base);
  assert.equal(metrics.usage.output_tokens, 510);
  assert.equal(metrics.generationDuration, 10000);
  assert.equal(metrics.scope, 'final-model-response');
  assert.ok(!JSON.stringify(metrics).includes('DO NOT LEAK'));
  assert.equal(parseTelemetry(text, base + 90000), null);
  assert.equal(parseTelemetry('not JSON', base), null);
  const directory = path.join(root, 'sessions/2026/12/24');fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `rollout-test-${threadId}.jsonl`), 'x'.repeat(2 * 1024 * 1024) + '\n' + text);
  assert.deepEqual(await readResponseTelemetry(threadId, { sinceMs: base, codexHome: root }), metrics);
  assert.equal(await readResponseTelemetry('../escape', { sinceMs: base, codexHome: root }), null);

  // The real composer completion path used to discard all response metadata.
  const rendered = []; const errors = [];
  const metadata = { generatedTokens: 510, tps: 51, generationDuration: 10000, tokenUsageEstimated: false };
  const ui = vm.createContext({ console, setTimeout, currentWorkspaceId: 'one', workspaceReadyId: 'one', workspaceRenderGeneration: 1,
    workspaceToolContexts: new Map(), activeToolId: null, currentSystemPrompt: '', _webviewCurrentUrl: null,
    chatInput: { value: '', style: {}, focus() {} }, messagesContainer: { querySelectorAll: () => [] },
    document: { getElementById: () => null },
    appendMessage: (...args) => rendered.push(args), appendSystemMessage: error => errors.push(error), formatUserError: error => error.message,
    resetChronologicalBubbleFlag() {}, clearChronologicalBubbleFlag() {}, wasChronologicalBubbleCreated: () => false,
    window: { songApi: { sendChatMessage: async () => ({ message: { id: 'answer', content: 'Answer', timestamp: base, metadata } }) } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/chat/input.js'), 'utf8'), ui);
  ui.setProcessing = () => {};ui.syncProcessingState = async () => {};
  await ui.sendCommand('Test');
  assert.deepEqual(errors, []);
  assert.equal(rendered.at(-1)[0], 'assistant');
  assert.equal(rendered.at(-1)[5].generatedTokens, 510);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ui/messages.js'), 'utf8'), ui);
  assert.equal(ui.formatTpsLabel(rendered.at(-1)[5]), '510 tokens · 51.0 tok/s');
  console.log('Codex completed-item timing, per-response usage, bounded private telemetry and composer-to-footer metadata passed.');
}
run().catch(error => { console.error(error);process.exitCode=1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
