const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const vm = require('node:vm');
const Module = require('node:module');
const { GenerationClock, generatedCount } = require('./responseMetrics');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-generated-tokens-'));
process.env.LOG_DIR = path.join(root, 'logs');
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'electron') return { app: { getPath: () => root } };
  return originalLoad.call(this, name, ...args);
};
require('./retry').withRetry = async fn => fn();
const workspaces = require('./workspaces');
const usageMeter = require('./usageMeter');
const codex = require('./codexAdapter');
let codexFixture = null;
codex.callCodexProvider = async (_prompt, _ctx, _w, _p, options) => {
  options.onCodexEvent({ type: 'text.delta', delta: 'A', content: 'A' });
  if (codexFixture) return { content: 'A', toolCalls: [], ...codexFixture };
  await new Promise(resolve => setTimeout(resolve, 25));
  options.onCodexEvent({ type: 'text.delta', delta: 'B', content: 'AB' });
  return { content: 'AB', usage: { input_tokens: 10, output_tokens: 17 }, toolCalls: [] };
};
const { ChatView } = require('./chatView');
usageMeter.recordUsage = async () => {};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  const usages = [
    [{ completion_tokens: 2500, prompt_tokens: 99999 }, 2500],
    [{ output_tokens: 2500, cache_read_input_tokens: 99999 }, 2500],
    [{ eval_count: 2500, prompt_eval_count: 99999 }, 2500],
    [{ last_token_usage: { output_tokens: 2500 } }, 2500],
    [{ usageMetadata: { candidatesTokenCount: 2400, thoughtsTokenCount: 100, promptTokenCount: 99999 } }, 2500],
    [{ usage: { tokens: { output_tokens: 2500, input_tokens: 99999 } } }, 2500],
    [{ 'amazon-bedrock-invocationMetrics': { outputTokenCount: 2500, inputTokenCount: 99999 } }, 2500],
    [{ x_groq: { usage: { completion_tokens: 2500 } } }, 2500],
    [{ outputTokens: 2500, inputTokens: 99999 }, 2500],
    [{ prompt_tokens: 99999 }, null], [{ completion_tokens: 0 }, 0], [{ completion_tokens: -1 }, null]
  ];
  for (const [usage, expected] of usages) {
    assert.equal(generatedCount(usage), expected);
    if (expected > 0) assert.equal(usageMeter.normalizeUsage(usage)?.outputTokens, expected);
  }
  let at = 0; const clock = new GenerationClock(() => at);
  at = 39000; clock.output(); at = 44000; clock.output();
  const exact = clock.metrics({ completion_tokens: 2500, prompt_tokens: 20000 }, 'text');
  assert.equal(exact.tps, 500); assert.equal(exact.tokenUsageEstimated, false);
  clock.pause(); at += 60000; clock.output(); at += 5000; clock.output();
  assert.equal(clock.metrics({ output_tokens: 2500 }).generationDuration, 10000);
  assert.equal(clock.metrics(null, 'a'.repeat(10000)).generatedTokens, 2500);
  assert.equal(clock.metrics(null, 'a'.repeat(10000)).tokenUsageEstimated, true);
  assert.equal(clock.metrics({ eval_count: 2500 }, '', '', { eval_duration: 5000000000 }).tps, 500);
  assert.equal(new GenerationClock().metrics({ completion_tokens: 2500 }).tps, null);

  const spans = []; const timeElement = { appendChild: span => spans.push(span) };
  const ui = vm.createContext({ console, messageHistory: [], scrollToBottom() {}, document: { createElement: () => ({}) } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ui/messages.js'), 'utf8'), ui);
  assert.equal(ui.formatTpsLabel(exact), '2500 tokens · 500.0 tok/s');
  assert.equal(ui.formatTpsLabel({ ...exact, tokenUsageEstimated: true }), '2500 tokens · 500.0 tok/s (est)');
  assert.equal(ui.formatTpsLabel({}), '');
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ui/chronologicalStream.js'), 'utf8'), ui);
  ui.timeElement = timeElement;ui.metrics = exact;
  vm.runInContext(`_streamingBubbles.set('one', { content: 'AB', reasoning: '', row: { querySelector: () => timeElement, classList: { remove() {} } }, bubble: { querySelector: () => null, classList: { remove() {} } } }); finalizeStreamingAssistantBubble('one', 'AB', '', metrics);`, ui);
  assert.equal(spans[0].textContent, ' · 2500 tokens · 500.0 tok/s');
  assert.equal(ui.messageHistory[0].metadata.generatedTokens, 2500);

  const registry = require('@song-swarm/llm-core/providers').listProviderDefinitions();
  const providerIds = registry.map(p => p.id).filter(id => !['codex', 'cohira-auto'].includes(id));
  let current; const requests = []; const archive = [];
  workspaces.addChatMessage = (_id, role, content, metadata) => { const saved = { role, content, ...metadata, archiveIndex: archive.length }; archive.push(saved); return saved; };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', d => body += d);
    req.on('end', async () => {
      const request = JSON.parse(body);requests.push(request);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = data => res.write('data: ' + JSON.stringify(data) + '\n\n');
      await delay(80); // Server prefill/loading delay must not inflate generation time.
      if (current === 'anthropic') {
        assert.equal(request.stream_options, undefined);
        send({ type: 'message_start', message: { usage: { input_tokens: 9000, output_tokens: 1 } } });
        send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        send({ type: 'content_block_delta', index: 0, delta: { text: 'A' } });
        await delay(30);send({ type: 'content_block_delta', index: 0, delta: { text: 'B' } });
        send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 17 } });
        send({ type: 'message_stop' });
      } else if (current === 'ollama') {
        assert.equal(request.stream_options, undefined);
        send({ message: { content: 'A' }, done: false });await delay(30);
        send({ message: { content: 'B' }, done: false });
        send({ message: { content: '' }, done: true, eval_count: 17, prompt_eval_count: 9000, eval_duration: 1000000000 });
      } else {
        assert.equal(request.stream_options.include_usage, true);
        send({ choices: [{ delta: { content: 'A' } }] });await delay(30);
        send({ choices: [{ delta: { content: 'B' }, finish_reason: 'stop' }] });
        if (current !== 'custom') send({ choices: [], usage: { prompt_tokens: 9000, completion_tokens: 17, total_tokens: 9017 } });
        res.write('data: [DONE]\n\n');
      }
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    require('./localInferenceManager').ensureRunning = async () => ({ endpoint, model: 'test-model', backend: 'fixture' });
    for (const id of providerIds) {
      current = id;
      const workspace = { id: 'metrics-test', provider: id, model: 'test-model', streamEnabled: true, enableTools: false, chatMode: 'query', maxTokens: 128, numCtx: 32768 };
      workspaces.getWorkspace = () => workspace;workspaces.getChatHistory = () => [];
      const view = new ChatView(workspace.id);view._formatInstalledTools = () => '';view._formatManifest = () => '';
      const provider = { id, apiFormat: id === 'ollama' ? 'ollama' : id === 'anthropic' ? 'anthropic' : 'openai-compatible', endpoint, chatCompletionsEndpoint: '/v1/chat/completions' };
      const answer = await view.streamResponse('hello', { systemPrompt: 'Test', retrievedDocuments: [] }, workspace, provider, {});
      assert.equal(answer.content, 'AB', id);
      assert.equal(answer.responseMetrics.generatedTokens, id === 'custom' ? 1 : 17, id);
      assert.equal(answer.responseMetrics.tokenUsageEstimated, id === 'custom', id);
      assert.ok(answer.responseMetrics.generationDuration >= 20 && answer.responseMetrics.generationDuration < 75 || id === 'ollama', id);
      if (id === 'ollama') assert.equal(answer.responseMetrics.tps, 17);
    }
    current = 'openai';
    const workspace = { id: 'chronological-metrics', provider: current, model: 'test-model', streamEnabled: true, enableTools: true, chatMode: 'chat', maxTokens: 128, numCtx: 32768 };
    workspaces.getWorkspace = () => workspace;workspaces.getChatHistory = () => archive;
    const view = new ChatView(workspace.id);view._formatInstalledTools = () => '';view._formatManifest = () => '';
    await view.streamResponse('hello', { systemPrompt: 'Test', retrievedDocuments: [] }, workspace, { id: current, apiFormat: 'openai-compatible', endpoint }, {});
    assert.equal(archive.at(-1).generatedTokens, 17);assert.equal(archive.at(-1).tokenUsageEstimated, false);
    assert.ok(archive.at(-1).tps > 0);view.loadHistory();assert.equal(view.messages.at(-1).metadata.generatedTokens, 17);
    const codexAnswer = await view.streamResponse('hello', { systemPrompt: 'Test' }, { ...workspace, provider: 'codex' }, { id: 'codex' }, {});
    assert.equal(codexAnswer.responseMetrics.generatedTokens, 17);assert.equal(codexAnswer.responseMetrics.tokenUsageEstimated, false);
    let recordedUsage;
    usageMeter.recordUsage = async usage => { recordedUsage = usage; };
    codexFixture = { usage: { input_tokens: 74205, output_tokens: 727 }, responseTelemetry: {
      usage: { output_tokens: 510 }, generationDuration: 10000, source: 'codex-output-item-timing', scope: 'final-model-response'
    } };
    const completedOnly = await view.streamResponse('hello', { systemPrompt: 'Test' }, { ...workspace, provider: 'codex' }, { id: 'codex' }, {});
    assert.equal(completedOnly.responseMetrics.generatedTokens, 510);assert.equal(completedOnly.responseMetrics.tps, 51);
    assert.equal(completedOnly.responseMetrics.tokenUsageEstimated, false);
    assert.equal(recordedUsage.outputTokens, 727);assert.equal(recordedUsage.inputTokens, 74205);assert.equal(recordedUsage.estimated, false);
    codexFixture = { usage: null };
    const noUsage = await view.streamResponse('hello', { systemPrompt: 'Test' }, { ...workspace, provider: 'codex' }, { id: 'codex' }, {});
    assert.equal(noUsage.responseMetrics.generatedTokens, 1);assert.equal(noUsage.responseMetrics.tokenUsageEstimated, true);
    assert.equal(noUsage.responseMetrics.tps, null); // Never substitute request time.
    const codexWorkspace = { ...workspace, provider: 'codex' };
    workspaces.getWorkspace = () => codexWorkspace;
    const completionView = new ChatView(workspace.id);
    const previous = { id: 'previous-response', role: 'assistant', content: 'Previous answer', metadata: { isChronological: true, streaming: false } };
    completionView.messages = [previous];
    completionView.buildContext = async () => ({ retrievedDocuments: [] });
    completionView.streamResponse = async () => completedOnly;
    const completedTurn = await completionView._sendMessageInternal('New test request');
    assert.equal(completedTurn.success, true);
    assert.notEqual(completedTurn.message.id, previous.id);
    assert.equal(previous.content, 'Previous answer');
    assert.equal(completedTurn.message.metadata.generatedTokens, 510);
  } finally { await new Promise(resolve => server.close(resolve)); }
  if (process.env.SONG_USAGE_LIVE_ENDPOINT && process.env.SONG_USAGE_LIVE_MODEL) {
    const endpoint = process.env.SONG_USAGE_LIVE_ENDPOINT;assert.equal(new URL(endpoint).hostname, '127.0.0.1');
    require('./localInferenceManager').ensureRunning = async () => ({ endpoint, model: process.env.SONG_USAGE_LIVE_MODEL, backend: 'mlx' });
    const workspace = { id: 'isolated-usage-probe', model: process.env.SONG_USAGE_LIVE_MODEL, provider: 'cohira-local', streamEnabled: true, enableTools: false, chatMode: 'query', maxTokens: 64, numCtx: 32768 };
    workspaces.getWorkspace = () => workspace;workspaces.getChatHistory = () => [];
    const view = new ChatView(workspace.id);view._formatInstalledTools = () => '';view._formatManifest = () => '';
    const result = await view.streamResponse('Explain CPU caches briefly.', { systemPrompt: 'Answer without tools.' }, workspace, { id: 'cohira-local', apiFormat: 'openai-compatible', endpoint }, {});
    assert.equal(result.responseMetrics.tokenUsageEstimated, false);assert.ok(result.responseMetrics.generatedTokens > 0);assert.ok(result.responseMetrics.tps > 0);
    console.log('Live MLX application-path metrics:', JSON.stringify(result.responseMetrics));
  }
  console.log(`Generated-token extraction, generation-only timing, footer formatting and ${providerIds.length} provider request paths passed.`);
}
run().catch(error => { console.error(error);process.exitCode = 1; }).finally(() => { Module._load = originalLoad;fs.rmSync(root, { recursive: true, force: true }); });
