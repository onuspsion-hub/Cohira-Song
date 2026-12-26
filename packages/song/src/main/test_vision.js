const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');
const vm = require('vm');
const images = require('./imageAttachments');
const retry = require('./retry');
retry.withRetry = async callback => callback();
const { ChatView } = require('./chatView');
const usageMeter = require('./usageMeter');
const workspaces = require('./workspaces');
const providers = require('./providers');
usageMeter.recordUsage = async () => {};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-vision-'));
const originalLoad = Module._load;
Module._load = function(request, ...args) {
  if (request === 'electron') return { app: { getPath: () => root } };
  return originalLoad.call(this, request, ...args);
};

async function testThinkingSelector() {
  const group = { hidden: true };
  const select = {
    options: [],
    dataset: {},
    set innerHTML(value) { this.options = []; },
    appendChild(option) { this.options.push(option); },
    setAttribute(name, value) { this[name] = value; }
  };
  let workspace = {
    id: 'selector', provider: 'ollama', model: 'model-a', temperature: 0.4,
    modelGenSettings: { 'ollama::model-a': { visionEnabled: true, ollamaThink: 'high' } }
  };
  let metadata = { success: true, thinking: { values: ['low', 'high'], default: 'low' } };
  const context = vm.createContext({
    console,
    document: {
      getElementById: id => id === 'shell-thinking-group' ? group : select,
      createElement: () => ({})
    },
    currentWorkspaceId: 'selector',
    shellCurrentWorkspace: workspace,
    shellProviderSelectorEl: { value: 'ollama' },
    shellModelSelectorEl: { value: 'model-a' },
    window: { songApi: {
      getOllamaThinking: async () => metadata,
      getWorkspace: async () => workspace,
      updateWorkspace: async (_id, updates) => {
        workspace = { ...workspace, ...updates };
        return { success: true, workspace };
      }
    } },
    appendSystemMessage: message => { throw new Error(message); },
    formatUserError: error => error.message
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/workspace/modelSelector.js'), 'utf8'), context);
  await context.refreshShellThinking(workspace, 'ollama', 'model-a');
  assert.strictEqual(group.hidden, false);
  assert.strictEqual(select.value, '"high"');
  assert.deepStrictEqual(select.options.map(option => option.value), ['', 'false', 'true', '"low"', '"high"']);
  await context.handleShellThinkingChange({ target: { value: 'false' } });
  assert.strictEqual(workspace.modelGenSettings['ollama::model-a'].ollamaThink, false);
  assert.strictEqual(workspace.modelGenSettings['ollama::model-a'].visionEnabled, true);
  assert.strictEqual(workspace.modelGenSettings['ollama::model-a'].temperature, 0.4);
  await context.handleShellThinkingChange({ target: { value: '' } });
  assert.strictEqual(workspace.modelGenSettings['ollama::model-a'].ollamaThink, null);
  metadata = { success: true, thinking: { values: [false], default: false } };
  await context.refreshShellThinking(workspace, 'ollama', 'model-a');
  assert.strictEqual(select.disabled, true);
  metadata = { success: false };
  await context.refreshShellThinking(workspace, 'ollama', 'model-a');
  assert.deepStrictEqual(select.options.map(option => option.value), ['', 'false', 'true']);
  let finishOldRequest;
  context.window.songApi.getOllamaThinking = model => model === 'model-a'
    ? new Promise(resolve => { finishOldRequest = resolve; })
    : Promise.resolve({ success: true, thinking: { values: ['new-level'] } });
  const oldRefresh = context.refreshShellThinking(workspace, 'ollama', 'model-a');
  await context.refreshShellThinking(workspace, 'ollama', 'model-b');
  finishOldRequest({ success: true, thinking: { values: ['old-level'] } });
  await oldRefresh;
  assert.ok(select.options.some(option => option.value === '"new-level"'));
  assert.ok(!select.options.some(option => option.value === '"old-level"'));
  await context.refreshShellThinking(workspace, 'openai', 'model-a');
  assert.strictEqual(group.hidden, true);

  workspace = { ...workspace, provider: 'localai', modelGenSettings: {
    ...workspace.modelGenSettings, 'localai::model-a': { visionEnabled: true, openaiApiThinking: 'effort_high' }
  } };
  context.shellProviderSelectorEl.value = 'localai';
  await context.refreshShellThinking(workspace, 'localai', 'model-a');
  assert.strictEqual(group.hidden, false);
  assert.strictEqual(select.value, '"effort_high"');
  assert.ok(select.options.some(option => option.value === '"template_off"'));
  assert.ok(select.options.some(option => option.value === '"effort_none"'));
  await context.handleShellThinkingChange({ target: { value: '"template_on"' } });
  assert.strictEqual(workspace.modelGenSettings['localai::model-a'].openaiApiThinking, 'template_on');
  assert.strictEqual(workspace.modelGenSettings['localai::model-a'].visionEnabled, true);
  assert.strictEqual(workspace.modelGenSettings['ollama::model-a'].ollamaThink, null);
  await context.handleShellThinkingChange({ target: { value: '' } });
  assert.strictEqual(workspace.modelGenSettings['localai::model-a'].openaiApiThinking, null);

  const configContext = vm.createContext({ window: { songApi: { getWorkspace: async () => ({
    modelGenSettings: { 'ollama::model-a': { ollamaThink: false }, 'ollama::model-b': { ollamaThink: 'high' }, 'localai::model-a': { openaiApiThinking: 'template_off' } }
  }) } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/config/modelsTab.js'), 'utf8'), configContext);
  const staleWorkspace = { id: 'selector', modelGenSettings: { 'ollama::model-a': { ollamaThink: true, temperature: 0.6 }, 'localai::model-a': { openaiApiThinking: 'effort_high', temperature: 0.3 } } };
  await configContext.preserveLatestThinkingSettings(staleWorkspace);
  assert.strictEqual(staleWorkspace.modelGenSettings['ollama::model-a'].ollamaThink, false);
  assert.strictEqual(staleWorkspace.modelGenSettings['ollama::model-a'].temperature, 0.6);
  assert.strictEqual(staleWorkspace.modelGenSettings['ollama::model-b'].ollamaThink, 'high');
  assert.strictEqual(staleWorkspace.modelGenSettings['localai::model-a'].openaiApiThinking, 'template_off');
  assert.strictEqual(staleWorkspace.modelGenSettings['localai::model-a'].temperature, 0.3);

  const configGroup = { style: {} };
  const configSelect = { value: '', disabled: false };
  let configWorkspace = { id: 'config', provider: 'localai', model: 'model-a', modelGenSettings: { 'localai::model-a': { openaiApiThinking: 'template_off', visionEnabled: true } } };
  const liveContext = vm.createContext({
    document: { getElementById: id => id === 'openai-api-thinking-group' ? configGroup : configSelect },
    currentWorkspaceId: 'config', currentProvider: 'localai', workspaces: [configWorkspace],
    window: { songApi: {
      getWorkspace: async () => configWorkspace,
      updateWorkspace: async (_id, updates) => {
        configWorkspace = { ...configWorkspace, ...updates };
        return { success: true, workspace: configWorkspace };
      }
    } },
    showStatus: message => { throw new Error(message); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/config/modelsTab.js'), 'utf8'), liveContext);
  liveContext.updateOpenaiApiThinkingControl('localai', 'model-a', configWorkspace);
  assert.strictEqual(configGroup.style.display, '');
  assert.strictEqual(configSelect.value, 'template_off');
  configSelect.value = 'effort_high';
  await liveContext.saveOpenaiApiThinking({ target: configSelect });
  assert.strictEqual(configWorkspace.modelGenSettings['localai::model-a'].openaiApiThinking, 'effort_high');
  assert.strictEqual(configWorkspace.modelGenSettings['localai::model-a'].visionEnabled, true);
  assert.strictEqual(configSelect.value, 'effort_high');
  configWorkspace.modelGenSettings['localai::model-a'].openaiApiThinking = 'effort_low';
  await liveContext.refreshOpenaiApiThinkingControl();
  assert.strictEqual(configSelect.value, 'effort_low');
  configWorkspace.model = 'model-b';
  liveContext.workspaces[0].model = 'model-b';
  configWorkspace.temperature = 0.4;
  liveContext.updateOpenaiApiThinkingControl('localai', 'model-b', liveContext.workspaces[0]);
  assert.strictEqual(configSelect.value, '');
  configSelect.value = 'effort_none';
  await liveContext.saveOpenaiApiThinking({ target: configSelect });
  assert.strictEqual(configWorkspace.modelGenSettings['localai::model-b'].openaiApiThinking, 'effort_none');
  assert.strictEqual(configWorkspace.modelGenSettings['localai::model-b'].temperature, 0.4);
  assert.strictEqual(configWorkspace.modelGenSettings['localai::model-a'].openaiApiThinking, 'effort_low');
  liveContext.updateOpenaiApiThinkingControl('ollama', 'model-a', configWorkspace);
  assert.strictEqual(configGroup.style.display, 'none');
  liveContext.updateOpenaiApiThinkingControl('localai', '', configWorkspace);
  assert.strictEqual(configSelect.disabled, true);
}

async function main() {
  await testThinkingSelector();
  const file = path.join(root, 'test.png');
  fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64'));
  const attachment = images.storeImage(file, { root, workspaceId: 'vision', workingDir: root, restrictToWorkingDir: true });
  assert.strictEqual(attachment.mimeType, 'image/png');
  assert.ok(attachment.url.startsWith('song-media:///'));
  assert.throws(() => images.readStoredImage(attachment, root, 'other'));
  const workspaceRoot = path.join(root, 'workspace');
  fs.mkdirSync(workspaceRoot);
  assert.throws(() => images.readImage(file, { workingDir: workspaceRoot, restrictToWorkingDir: true }), /inside/);
  fs.symlinkSync(file, path.join(workspaceRoot, 'outside.png'));
  assert.throws(() => images.readImage('outside.png', { workingDir: workspaceRoot, restrictToWorkingDir: true }), /inside/);
  const invalidFile = path.join(root, 'invalid.png');
  fs.writeFileSync(invalidFile, 'not an image');
  assert.throws(() => images.readImage(invalidFile), /Unsupported/);
  const oversized = path.join(root, 'oversized.png');
  fs.writeFileSync(oversized, Buffer.alloc(images.MAX_IMAGE_BYTES + 1));
  assert.throws(() => images.readImage(oversized), /10 MB/);

  // Per-model vision limits and request-time image selection.
  const imgA = { name: 'a.png', mimeType: 'image/png', size: 100, path: 'p' };
  const imgB = { name: 'b.png', mimeType: 'image/png', size: 200, path: 'p' };
  const imgC = { name: 'c.png', mimeType: 'image/png', size: 300, path: 'p' };
  const many = 20 * 1024 * 1024;
  const imageTurnMsgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'first', _songImages: [imgA] },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'second', _songImages: [imgB] },
    { role: 'assistant', content: 'ok2' },
    { role: 'user', content: 'third', _songImages: [imgC] }
  ];
  const keptAll = images.retainImages(imageTurnMsgs, { maxImages: 8, maxImageBytes: many });
  assert.strictEqual(keptAll[1]._songImages[0], imgA);
  assert.strictEqual(keptAll[3]._songImages[0], imgB);
  assert.strictEqual(keptAll[5]._songImages[0], imgC);
  assert.ok(imageTurnMsgs[1]._songImages && 'input array is not mutated');
  const limited = images.retainImages(imageTurnMsgs, { maxImages: 2, maxImageBytes: many });
  assert.ok(!limited[1]._songImages);
  assert.ok(limited[1].content.includes('first'));
  assert.ok(limited[1].content.includes('"a.png"') && limited[1].content.includes('not re-sent'));
  assert.strictEqual(limited[3]._songImages[0], imgB);
  assert.strictEqual(limited[5]._songImages[0], imgC);
  const byteLimited = images.retainImages(imageTurnMsgs, { maxImages: 8, maxImageBytes: 500 });
  assert.ok(!byteLimited[1]._songImages, 'older image dropped when byte limit would be exceeded');
  assert.strictEqual(byteLimited[3]._songImages[0], imgB);
  assert.strictEqual(byteLimited[5]._songImages[0], imgC);
  const syntheticMsgs = [
    { role: 'user', content: 'earlier', _songImages: [imgA] },
    { role: 'assistant', content: 'x' },
    { role: 'user', content: 'look' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'image_open', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'opened' },
    { role: 'user', content: 'Images opened by the image_open tool:', _songImages: [imgB], _songSyntheticImage: true }
  ];
  const syntheticKept = images.retainImages(syntheticMsgs, { maxImages: 1, maxImageBytes: many });
  assert.ok(!syntheticKept[0]._songImages, 'old turn image dropped');
  assert.strictEqual(syntheticKept[5]._songImages[0], imgB, 'tool-loop image protected');
  assert.ok(syntheticKept[5]._songSyntheticImage, 'synthetic marker preserved for loop detection');
  assert.deepStrictEqual(
    images.visionLimits({ modelGenSettings: { 'ollama::m': { visionMaxImages: 3, visionMaxImageMegabytes: 5 } } }, 'ollama', 'm'),
    { maxImages: 3, maxImageBytes: 5 * 1024 * 1024 }
  );
  assert.deepStrictEqual(images.visionLimits({}, 'ollama', 'm'), { maxImages: 8, maxImageBytes: many });
  assert.deepStrictEqual(
    images.visionLimits({ modelGenSettings: { 'ollama::m': { visionMaxImages: 0, visionMaxImageMegabytes: -1 } } }, 'ollama', 'm'),
    { maxImages: 8, maxImageBytes: many }
  );

  const requests = [];
  let toolRequest = false;
  let modelListAvailable = true;
  let providerError = null;
  const server = http.createServer((request, response) => {
    if (request.url === '/api/tags') {
      if (!modelListAvailable) {
        response.writeHead(503);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: [
        { name: 'test-vision:latest' },
        { name: 'remote-alias:latest', remote_host: 'https://ollama.com', remote_model: 'vision-model' }
      ] }));
      return;
    }
    let data = '';
    request.on('data', chunk => { data += chunk; });
    request.on('end', () => {
      const body = JSON.parse(data);
      if (request.url === '/api/show') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body.model === 'no-metadata' ? {} : { thinking: { values: [false, 'low', 'high'], default: 'low' } }));
        return;
      }
      requests.push(body);
      if (providerError) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: providerError }));
        return;
      }
      let message = toolRequest && requests.length === 1
        ? { content: null, tool_calls: [{ id: 'image-call', type: 'function', function: { name: 'image_open', arguments: JSON.stringify({ path: file }) } }] }
        : { content: 'I can see the image.' };
      if (request.url === '/api/chat' && message.tool_calls) {
        message = { content: '', tool_calls: [{ function: { name: 'image_open', arguments: { path: file }, index: 0 } }] };
      }
      if (request.url === '/api/chat' && body.stream) {
        response.writeHead(200, { 'content-type': 'application/x-ndjson' });
        response.write(JSON.stringify({ model: body.model, message: { role: 'assistant', ...message }, done: false }) + '\n');
        response.end(JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }) + '\n');
        return;
      }
      if (request.url !== '/api/chat' && body.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const delta = message.tool_calls
          ? { tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) }
          : { content: message.content };
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })}\n\n`);
        response.end('data: [DONE]\n\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(request.url === '/api/chat'
        ? { model: body.model, message: { role: 'assistant', ...message }, done: true }
        : { choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 5 } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    assert.deepStrictEqual(await providers.getOllamaThinking('test-vision', { endpoint }), { values: [false, 'low', 'high'], default: 'low' });
    assert.strictEqual(await providers.getOllamaThinking('no-metadata', { endpoint }), null);
    const view = new ChatView('vision');
    view._buildCommonSystemParts = () => ['instructions'];
    view._formatInstalledTools = () => '';
    view._formatManifest = () => '';
    const workspace = {
      id: 'vision', model: 'test-vision', numCtx: 65536, maxTokens: 100,
      historyFraction: 80, streamEnabled: false, enableTools: false, workingDir: root,
      modelGenSettings: { 'openai::test-vision': { visionEnabled: true }, 'ollama::test-vision': { visionEnabled: true } }
    };
    view.messages = [{ role: 'user', content: 'What is this?', metadata: { imageAttachments: [attachment] } }];
    const provider = { id: 'openai', apiFormat: 'openai-compatible', endpoint };
    await view.callProvider('What is this?', { retrievedDocuments: [] }, workspace, provider, { metadata: { imageAttachments: [attachment] } });
    const openaiUser = requests[0].messages.find(message => message.role === 'user');
    assert.ok(openaiUser.content[1].image_url.url.startsWith('data:image/png;base64,'));
    assert.ok(!JSON.stringify(images.redactedMessages(requests[0].messages)).includes('base64,'));

    const openaiApi = { id: 'localai', apiFormat: 'openai-compatible', endpoint };
    for (const [thinking, expectedTemplate, expectedEffort] of [
      [null, undefined, undefined],
      ['template_on', true, undefined],
      ['template_off', false, undefined],
      ['effort_none', undefined, 'none'],
      ['effort_high', undefined, 'high'],
      ['invalid', undefined, undefined]
    ]) {
      requests.length = 0;
      const settings = { ...workspace.modelGenSettings, 'localai::test-vision': { openaiApiThinking: thinking } };
      await view.callProvider('Hello', { retrievedDocuments: [] }, { ...workspace, showReasoning: true, modelGenSettings: settings }, openaiApi, {});
      assert.strictEqual(requests[0].chat_template_kwargs?.enable_thinking, expectedTemplate);
      assert.strictEqual(requests[0].reasoning_effort, expectedEffort);
    }
    requests.length = 0;
    await view.callProvider('Hello', { retrievedDocuments: [] }, { ...workspace, modelGenSettings: { ...workspace.modelGenSettings, 'localai::test-vision': { openaiApiThinking: 'template_on' } } }, provider, {});
    assert.ok(!Object.hasOwn(requests[0], 'chat_template_kwargs'));
    assert.ok(!Object.hasOwn(requests[0], 'reasoning_effort'));

    requests.length = 0;
    toolRequest = true;
    view.messages = [{ role: 'user', content: 'Inspect the image.', metadata: {} }];
    const openaiApiWorkspace = { ...workspace, enableTools: true, streamEnabled: true, modelGenSettings: { ...workspace.modelGenSettings, 'localai::test-vision': { visionEnabled: true, openaiApiThinking: 'template_off' } } };
    await view.callProvider('Inspect the image.', { retrievedDocuments: [] }, openaiApiWorkspace, openaiApi, {});
    assert.strictEqual(requests.length, 2);
    assert.ok(requests.every(request => request.chat_template_kwargs?.enable_thinking === false));
    toolRequest = false;
    view.messages = [{ role: 'user', content: 'What is this?', metadata: { imageAttachments: [attachment] } }];

    requests.length = 0;
    const ollama = { id: 'ollama', apiFormat: 'ollama', endpoint };
    const ollamaResult = await view.callProvider('What is this?', { retrievedDocuments: [] }, workspace, ollama, { metadata: { imageAttachments: [attachment] } });
    const ollamaUser = requests[0].messages.find(message => message.role === 'user');
    assert.strictEqual(ollamaResult.content, 'I can see the image.');
    assert.strictEqual(ollamaUser.content, 'What is this?');
    assert.strictEqual(ollamaUser.images[0], fs.readFileSync(file).toString('base64'));
    assert.ok(!JSON.stringify(images.redactedMessages(requests[0].messages)).includes(ollamaUser.images[0]));
    assert.ok(!Object.hasOwn(requests[0], 'think'));
    for (const thinking of [true, false, 'low']) {
      requests.length = 0;
      const settings = { ...workspace.modelGenSettings, 'ollama::test-vision': { visionEnabled: true, ollamaThink: thinking } };
      await view.callProvider('What is this?', { retrievedDocuments: [] }, { ...workspace, showReasoning: false, modelGenSettings: settings }, ollama, { metadata: { imageAttachments: [attachment] } });
      assert.strictEqual(requests[0].think, thinking);
    }
    requests.length = 0;
    await view.callProvider('What is this?', { retrievedDocuments: [] }, { ...workspace, showReasoning: true }, ollama, { metadata: { imageAttachments: [attachment] } });
    assert.ok(!Object.hasOwn(requests[0], 'think'));
    providerError = 'This model does not support images';
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, workspace, ollama, { metadata: { imageAttachments: [attachment] } }), /Provider returned 400:.*This model does not support images/);
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, { ...workspace, streamEnabled: true }, ollama, { metadata: { imageAttachments: [attachment] } }), /Provider returned 400:.*This model does not support images/);
    providerError = null;
    requests.length = 0;
    const streamed = await view.callProvider('What is this?', { retrievedDocuments: [] }, { ...workspace, streamEnabled: true }, ollama, { metadata: { imageAttachments: [attachment] } });
    assert.strictEqual(streamed.content, 'I can see the image.');
    assert.strictEqual(requests[0].messages.find(message => message.role === 'user').images[0], fs.readFileSync(file).toString('base64'));

    requests.length = 0;
    const remoteWorkspace = { ...workspace, model: 'remote-alias', modelGenSettings: { 'ollama::remote-alias': { visionEnabled: true } } };
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, remoteWorkspace, ollama, { metadata: { imageAttachments: [attachment] } }), /remote providers/);
    assert.strictEqual(requests.length, 0);
    await view.callProvider('What is this?', { retrievedDocuments: [] }, { ...remoteWorkspace, allowRemoteImages: true }, ollama, { metadata: { imageAttachments: [attachment] } });
    assert.strictEqual(requests[0].messages.find(message => message.role === 'user').images[0], fs.readFileSync(file).toString('base64'));
    assert.strictEqual(await images.isLocalOllamaModel(endpoint, 'missing-model'), false);
    assert.strictEqual(await images.isLocalOllamaModel(endpoint, 'test:cloud'), false);
    assert.strictEqual(await images.isLocalOllamaModel(endpoint, 'test-vision'), true);
    modelListAvailable = false;
    requests.length = 0;
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, workspace, ollama, { metadata: { imageAttachments: [attachment] } }), /verify that the Ollama model is local/);
    assert.strictEqual(requests.length, 0);
    modelListAvailable = true;
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, remoteWorkspace, { ...ollama, apiFormat: 'openai-compatible' }, { metadata: { imageAttachments: [attachment] } }), /remote providers/);

    requests.length = 0;
    toolRequest = true;
    view.messages = [{ role: 'user', content: 'Inspect the image.', metadata: {} }];
    await view.callProvider('Inspect the image.', { retrievedDocuments: [] }, { ...remoteWorkspace, enableTools: true }, ollama, {});
    assert.strictEqual(requests.length, 2);
    assert.ok(!requests.some(request => request.messages.some(message => message.images?.length)));
    assert.ok(requests[1].messages.some(message => message.role === 'tool' && message.content.includes('Sending images to this remote provider is disabled')));

    requests.length = 0;
    toolRequest = true;
    view.messages = [{ role: 'user', content: 'Inspect the image.', metadata: {} }];
    const thinkingWorkspace = { ...workspace, enableTools: true, streamEnabled: true, modelGenSettings: { ...workspace.modelGenSettings, 'ollama::test-vision': { visionEnabled: true, ollamaThink: 'high' } } };
    await view.callProvider('Inspect the image.', { retrievedDocuments: [] }, thinkingWorkspace, ollama, {});
    assert.strictEqual(requests.length, 2);
    assert.ok(requests.every(request => request.think === 'high'));
    const ollamaToolIndex = requests[1].messages.findIndex(message => message.role === 'tool');
    assert.ok(ollamaToolIndex >= 0);
    assert.strictEqual(requests[1].messages[ollamaToolIndex].tool_name, 'image_open');
    assert.strictEqual(requests[1].messages[ollamaToolIndex + 1].role, 'user');
    assert.strictEqual(requests[1].messages[ollamaToolIndex + 1].images[0], fs.readFileSync(file).toString('base64'));
    requests.length = 0;
    toolRequest = false;
    await view.callProvider('Continue.', { retrievedDocuments: [] }, workspace, ollama, {});
    const restoredOllamaToolIndex = requests[0].messages.findIndex(message => message.role === 'tool' && message.tool_name === 'image_open');
    assert.ok(restoredOllamaToolIndex > 0);
    const restoredOllamaCall = requests[0].messages[restoredOllamaToolIndex - 1].tool_calls[0];
    assert.strictEqual(restoredOllamaCall.function.name, 'image_open');
    assert.deepStrictEqual(restoredOllamaCall.function.arguments, { path: file });
    assert.strictEqual(restoredOllamaCall.id, undefined);

    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, { ...workspace, modelGenSettings: {} }, provider, { metadata: { imageAttachments: [attachment] } }), /Enable image support/);
    await assert.rejects(view.callProvider('What is this?', { retrievedDocuments: [] }, workspace, { ...provider, endpoint: 'https://example.com' }, { metadata: { imageAttachments: [attachment] } }), /remote providers/);

    requests.length = 0;
    toolRequest = true;
    view.messages = [{ role: 'user', content: 'Inspect the image.', metadata: {} }];
    await view.callProvider('Inspect the image.', { retrievedDocuments: [] }, { ...workspace, enableTools: true }, provider, {});
    assert.strictEqual(requests.length, 2);
    const secondMessages = requests[1].messages;
    const toolIndex = secondMessages.findIndex(message => message.role === 'tool');
    assert.ok(toolIndex >= 0);
    assert.strictEqual(secondMessages[toolIndex + 1].role, 'user');
    assert.ok(secondMessages[toolIndex + 1].content[1].image_url.url.startsWith('data:image/png;base64,'));
    requests.length = 0;
    toolRequest = false;
    await view.callProvider('Continue.', { retrievedDocuments: [] }, workspace, provider, {});
    const restoredToolIndex = requests[0].messages.findIndex(message => message.role === 'tool' && message.tool_call_id === 'image-call');
    assert.ok(restoredToolIndex > 0);
    assert.ok(requests[0].messages[restoredToolIndex - 1].tool_calls.some(call => call.id === 'image-call'));
    assert.ok(requests[0].messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')));
    const originalGetChatHistory = workspaces.getChatHistory;
    const restoredView = new ChatView('vision');
    restoredView.getWorkspace = () => workspace;
    workspaces.getChatHistory = () => [{ role: 'tool', content: 'Opened an image.', toolName: 'image_open', toolCallId: 'old', toolStatus: 'completed', imageAttachments: [attachment] }];
    try {
      restoredView.loadHistory();
      assert.deepStrictEqual(restoredView.messages[0].metadata.imageAttachments, [attachment]);
      assert.strictEqual(restoredView.messages[0].metadata.toolName, 'image_open');
    } finally {
      workspaces.getChatHistory = originalGetChatHistory;
    }
    assert.throws(() => images.providerMessages([{ role: 'user', content: '', _songImages: Array(9).fill(attachment) }], { root, workspaceId: 'vision' }), /eight images/);
    console.log('Vision storage, permissions, OpenAI/Ollama requests, and tool loop passed.');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});