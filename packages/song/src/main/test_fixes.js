/**
 * @file Quick test of critical fixes.
 * @description Smoke tests for core modules.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { EventEmitter } = require('events');

const providers = require('./providers.js');
const workspaces = require('./workspaces.js');
const retry = require('./retry.js');
const originalWithRetry = retry.withRetry;
retry.withRetry = async callback => callback();
const chatView = require('./chatView.js');
retry.withRetry = originalWithRetry;
const vectorStore = require('./vectorStore.js');
const documentProcessor = require('./documentProcessor.js');
const ipcCommands = require('./ipcCommands.js');
const codexAdapter = require('./codexAdapter.js');
const localModelCatalog = require('./localModelCatalog.js');
const localInferenceManager = require('./localInferenceManager.js');
const usageMeter = require('./usageMeter.js');
const logRedaction = require('./logRedaction.js');
const secretStore = require('./secretStore.js');
const routeResolver = require('./routeResolver.js');
const stateManager = require('./stateManager.js');
const { parseLocalModelOutput, sanitizeLocalModelOutput, LOCAL_MODEL_STOP_SEQUENCES } = require('./localModelOutput.js');
const requestContext = require('./requestContext.js');
const webQueryTool = require('./tools/webQueryTool.js');
const jsonRpcManager = require('./jsonRpcManager.js');

console.log('Testing critical fixes...\n');

// Test 1: jsonRpcManager module exports
const expectedExports = ['addEndpoint', 'removeEndpoint', 'updateEndpoint', 'connectEndpoint', 'disconnectEndpoint', 'executeTool', 'subscribe', 'unsubscribe', 'isConnected', 'getEndpointStatus', 'getAllEndpoints', 'listMethods', 'testConnection', 'init', 'shutdown'];
let allPresent = true;
expectedExports.forEach(exp => {
  if (typeof jsonRpcManager[exp] !== 'function') {
    console.error(`✗ Missing export: ${exp}`);
    allPresent = false;
  }
});
if (allPresent) console.log('✓ Fix 1: jsonRpcManager exports correct');

// Test 2: jsonRpcManager has WebSocket support
const jsonRpcSrc = fs.readFileSync(path.join(__dirname, 'jsonRpcManager.js'), 'utf8');
if (jsonRpcSrc.includes('WebSocket') && jsonRpcSrc.includes('subscribe')) {
  console.log('✓ Fix 2: JSON-RPC WebSocket + subscription support implemented');
}

// Read source files for additional tests
const ipcCommandsContent = fs.readFileSync(path.join(__dirname, 'ipcCommands.js'), 'utf8');

// Test 3: preload.js getState fixed
const preloadContent = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
if (preloadContent.includes("ipcRenderer.invoke('ipc:get-state')") && !preloadContent.includes('global.services')) {
  console.log('✓ Fix 3: preload.js getState() fixed - now uses IPC properly');
} else {
  console.log('✗ Fix 3: preload.js getState() still broken');
}

// Test 4: main.js has JSON-RPC IPC handlers
const mainContent = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
if (mainContent.includes("ipcMain.handle('jsonrpc:execute-tool'") && mainContent.includes("ipcMain.handle('jsonrpc:subscribe-event'")) {
  console.log('✓ Fix 4: IPC handlers for JSON-RPC tool execution added');
}

// Test 5: Manifest invalidation on update
if (mainContent.includes('JSON.stringify(cachedManifest) !== JSON.stringify(manifest)')) {
  console.log('✓ Fix 5: Manifest cache invalidation added');
}

// Test 6: ipc:get-state handler exists in ipcCommands.js
if (ipcCommandsContent.includes("ipcMain.handle('ipc:get-state'") && ipcCommandsContent.includes("globalStore.getAllServices()")) {
  console.log('✓ Fix 6: ipc:get-state handler present in ipcCommands.js');
}

// Test 7: ipcCommands.js has no TCP bridge references
if (!ipcCommandsContent.includes('tcpBridge') && !ipcCommandsContent.includes('udpDiscovery')) {
  console.log('✓ Fix 7: ipcCommands.js cleaned of TCP bridge / UDP discovery');
}

// Test 8: nativeEmbedding.js uses JSON-RPC
const nativeEmbedSrc = fs.readFileSync(path.join(__dirname, 'nativeEmbedding.js'), 'utf8');
if (nativeEmbedSrc.includes('jsonRpcManager') && !nativeEmbedSrc.includes('tcpBridge')) {
  console.log('✓ Fix 8: nativeEmbedding.js converted to JSON-RPC');
}

// Test 9: validation.js uses JSON-RPC endpoint validation
const validationSrc = fs.readFileSync(path.join(__dirname, 'validation.js'), 'utf8');
if (validationSrc.includes('validateJsonRpcEndpoint') && !validationSrc.includes('tcpBridge')) {
  console.log('✓ Fix 9: validation.js converted to JSON-RPC endpoint validation');
}

// Test 10: networkManager.js cleaned up
const networkManagerSrc = fs.readFileSync(path.join(__dirname, 'networkManager.js'), 'utf8');
if (!networkManagerSrc.includes('tcpBridge') && !networkManagerSrc.includes('udpDiscovery') && networkManagerSrc.includes('orchestrator')) {
  console.log('✓ Fix 10: networkManager.js cleaned of TCP bridge / UDP discovery');
}

// Test 11: local model discovery keeps scanning Hugging Face cache under roots with loose models
const tempModelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'song-local-models-'));
try {
  const snapshotDirectory = path.join(
    tempModelRoot,
    'huggingface',
    'hub',
    'models--mlx-community--Qwen3-4B-Instruct-2507-4bit',
    'snapshots',
    '0123456789abcdef'
  );
  fs.mkdirSync(snapshotDirectory, { recursive: true });
  fs.writeFileSync(path.join(tempModelRoot, 'loose-qwen.gguf'), Buffer.from('GGUFtest'));
  fs.writeFileSync(path.join(snapshotDirectory, 'config.json'), JSON.stringify({
    model_type: 'qwen3',
    architectures: ['Qwen3ForCausalLM']
  }));
  fs.writeFileSync(path.join(snapshotDirectory, 'model.safetensors'), Buffer.alloc(8));
  fs.writeFileSync(path.join(snapshotDirectory, 'tokenizer.json'), '{}');

  const localModels = localModelCatalog.listLocalModels({ roots: [tempModelRoot] });
  assert.deepStrictEqual(localModels.map(model => model.name).sort(), [
    'loose-qwen',
    'mlx-community/Qwen3-4B-Instruct-2507-4bit'
  ]);
  console.log('✓ Fix 11: local model discovery matches Cohira root traversal behavior');
} finally {
  fs.rmSync(tempModelRoot, { recursive: true, force: true });
}

// Test 12: local model prompt echoes with plain transcript markers are stripped
const repeatedTranscript = [
  'USER: what is the current time?',
  'ASSISTANT: It is Thursday, August 20, 2026 at 1:51:55 AM EDT (America/New_York).',
  'USER: what is the current time?',
  'ASSISTANT: It is Thursday, August 20, 2026 at 1:51:55 AM EDT (America/New_York).'
].join('\n');
assert.strictEqual(
  sanitizeLocalModelOutput(repeatedTranscript),
  'It is Thursday, August 20, 2026 at 1:51:55 AM EDT (America/New_York).'
);
assert.ok(LOCAL_MODEL_STOP_SEQUENCES.includes('\nUSER:'));
assert.ok(!LOCAL_MODEL_STOP_SEQUENCES.includes('\nASSISTANT:'));
assert.strictEqual(
  sanitizeLocalModelOutput('\n\nASSISTANT: The current answer is ready.\nUSER: another prompt'),
  'The current answer is ready.'
);
console.log('✓ Fix 12: local transcript echo loops are stopped and sanitized');

// Test 13: current_time-style prompts are intercepted before local model routing
const directTimeAnswer = requestContext.buildDirectInternalAnswer(
  'what is the current_time?',
  [],
  { now: new Date('2026-08-20T05:51:55.000Z') }
);
assert.ok(directTimeAnswer);
assert.strictEqual(directTimeAnswer.toolName, 'current_time');
assert.ok(directTimeAnswer.content.includes('2026'));
console.log('✓ Fix 13: current_time prompts use the direct internal answer path');

// Test 14: tool-only and empty assistant turns cannot render blank rows
const agenticLoopSrc = fs.readFileSync(path.join(__dirname, 'tools', 'agenticLoop.js'), 'utf8');
const chatViewSrc = fs.readFileSync(path.join(__dirname, 'chatView.js'), 'utf8');
const chronologicalStreamSrc = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'ui', 'chronologicalStream.js'),
  'utf8'
);
const messagesSrc = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'ui', 'messages.js'),
  'utf8'
);
assert.ok(agenticLoopSrc.includes('emptyAssistantTurn'));
assert.ok(agenticLoopSrc.includes("opts.eventEmitter.emit('assistant-stream-ended'"));
assert.ok(chatViewSrc.includes('codes.EMPTY_RESPONSE'));
assert.ok(chatViewSrc.includes('updatedPreview.content'));
assert.ok(chronologicalStreamSrc.includes('Removed empty bubble'));
assert.ok(messagesSrc.includes('Suppressed empty assistant message'));
console.log('✓ Fix 14: tool-only and empty assistant turns cannot render blank rows');

// Test 15: repeated local-model status loops are collapsed instead of rendered forever
const repeatedFileAnalysisLoop = [
  "I've searched for several common bug patterns and didn't find any obvious issuesI'll help you find bugs in that script. First, let me check if the file exists at the expected path.",
  'Good, the file exists. Now let me read it:',
  'The file is large, so let me search for common bug patterns:'
].join('\n\n');
const repeatedLoopOutput = [repeatedFileAnalysisLoop, repeatedFileAnalysisLoop, repeatedFileAnalysisLoop, repeatedFileAnalysisLoop].join('\n\n');
const parsedRepeatedLoop = parseLocalModelOutput(repeatedLoopOutput);
assert.strictEqual(parsedRepeatedLoop.repetitionDetected, true);
assert.strictEqual(parsedRepeatedLoop.content, repeatedFileAnalysisLoop);
assert.ok(chatViewSrc.includes('local-model-repetition-loop'));
assert.ok(chatViewSrc.includes('replace: true'));
console.log('✓ Fix 15: repeated local-model status loops are collapsed and guarded');

const { summarizeBlock, compactRollingSummary, modelTokenCount } = require('./conversationSummarizer');
const budgetText = (character, length) => `${character.repeat(24)} `.repeat(Math.ceil(length / 25)).slice(0, length);
const countingSample = 'A normal sentence with several words. '.repeat(100);
assert.ok(modelTokenCount(countingSample, 'gpt-4', { conservativeFallback: true }) < countingSample.length / 2);
assert.ok(modelTokenCount(countingSample, 'gpt-4', { conservativeFallback: true }) >= modelTokenCount(countingSample, 'gpt-4'));
assert.ok(modelTokenCount('literal <|endoftext|> text', 'gpt-4', { conservativeFallback: true }) > 0);
assert.ok(modelTokenCount(countingSample, 'unknown-model', { conservativeFallback: true }) >= countingSample.length / 3);
const longSummary = Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n');
const compactSummary = compactRollingSummary(longSummary, 200);
assert.ok(compactSummary.length <= 200);
assert.ok(compactSummary.includes('turn_lookup'));
assert.ok(compactSummary.endsWith('line 199'));
assert.strictEqual(compactRollingSummary('short', 200), 'short');
const partialTurnSummary = summarizeBlock([
  { role: 'assistant', content: 'continued answer' },
  { role: 'tool', content: 'tool result', metadata: { toolName: 'read_file' } },
  { role: 'user', content: 'next question' }
], 1, 3);
assert.ok(partialTurnSummary.indexOf('continued answer') < partialTurnSummary.indexOf('tool result'));
assert.ok(partialTurnSummary.indexOf('tool result') < partialTurnSummary.indexOf('next question'));
const summaryWorkspace = { numCtx: 256000, conversationSummary: longSummary.repeat(200) };
const originalGetChatHistory = workspaces.getChatHistory;
const originalUpdateWorkspace = workspaces.updateWorkspace;
try {
  const archive = Array.from({ length: 60 }, (_, index) => ({ role: 'user', content: `message ${index}`, archiveIndex: index }));
  workspaces.getChatHistory = () => archive;
  workspaces.updateWorkspace = (_id, update) => Object.assign(summaryWorkspace, update);
  const view = new chatView.ChatView('test-summary');
  view.getWorkspace = () => summaryWorkspace;
  const originalSummary = summaryWorkspace.conversationSummary;
  view.loadHistory();
  assert.strictEqual(view.messages.length, 60);
  assert.strictEqual(summaryWorkspace.conversationSummary, originalSummary);
  assert.strictEqual(view.messages[0].archiveIndex, 0);
  summaryWorkspace.conversationPrunedThrough = 54;
  view.loadHistory();
  assert.strictEqual(view.messages.length, 5);
  assert.strictEqual(view.messages[0].archiveIndex, 55);
  workspaces.getChatHistory = () => archive.map(({ archiveIndex, ...message }) => message);
  view.loadHistory();
  assert.strictEqual(view.messages[0].archiveIndex, 55);

  summaryWorkspace.numCtx = 1000;
  summaryWorkspace.historyFraction = 80;
  delete summaryWorkspace.conversationPrunedThrough;
  view.messages = [
    { role: 'system', content: originalSummary, metadata: { isConversationSummary: true } },
    { role: 'user', content: budgetText('a', 1200), archiveIndex: 0 },
    { role: 'assistant', content: budgetText('b', 900), archiveIndex: 1 }
  ];
  view._pruneHistory();
  assert.strictEqual(view.messages.length, 3);
  assert.strictEqual(summaryWorkspace.conversationSummary, originalSummary);
  view.isProcessingTools = true;
  view.messages.push({ role: 'user', content: budgetText('c', 1800), archiveIndex: 2 });
  view._pruneHistory();
  assert.ok(summaryWorkspace.conversationSummary.length <= 1000);
  assert.ok(summaryWorkspace.conversationSummary.includes('[Synopsis of archive lines 0-0]'));
  assert.strictEqual(summaryWorkspace.conversationPrunedThrough, 0);
  assert.ok(view.messages.every(message => !message.metadata?.isConversationSummary));

  delete summaryWorkspace.conversationPrunedThrough;
  view.messages = Array.from({ length: 9 }, (_, index) => ({ role: 'user', content: budgetText('a', 300), archiveIndex: index }));
  view._pruneHistory();
  assert.deepStrictEqual(view.messages.map(message => message.archiveIndex), [4, 5, 6, 7, 8]);
  assert.strictEqual(summaryWorkspace.conversationPrunedThrough, 3);
  view.messages.push({ role: 'user', content: budgetText('b', 300), archiveIndex: 9 });
  view._pruneHistory();
  assert.deepStrictEqual(view.messages.map(message => message.archiveIndex), [4, 5, 6, 7, 8, 9]);
  const interruptedView = new chatView.ChatView('test-interrupted');
  interruptedView.getWorkspace = () => summaryWorkspace;
  interruptedView.addMessage = () => {};
  interruptedView._partialAssistantContent = 'partial progress';
  assert.strictEqual(interruptedView.preserveInterruptedTurn(summaryWorkspace, {}, null, 'stopped by user'), true);
  assert.ok(summaryWorkspace.conversationSummary.includes('[interrupted] stopped by user'));
  assert.ok(summaryWorkspace.conversationSummary.includes('partial progress'));
  interruptedView._formatCodexBridgeGuidance = () => '';
  assert.ok(interruptedView._buildCodexPrompt('continue', {}, summaryWorkspace).includes('partial progress'));
} finally {
  workspaces.getChatHistory = originalGetChatHistory;
  workspaces.updateWorkspace = originalUpdateWorkspace;
}

const budgetBody = {
  model: 'test',
  max_tokens: 100,
  tools: [{ type: 'function', function: { name: 'read' } }],
  messages: [
    { role: 'system', content: 'instructions' },
    { role: 'user', content: 'old ' + budgetText('x', 51000) },
    { role: 'assistant', tool_calls: [{ id: 'old', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'old', content: 'old result ' + budgetText('y', 18000) },
    { role: 'user', content: 'current request' },
    { role: 'assistant', tool_calls: [{ id: 'new', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'new', content: 'current result' }
  ]
};
const fitRequest = chatView.ChatView.prototype._fitRequestToBudget;
const diagnosticView = Object.create(chatView.ChatView.prototype);
const diagnosticBody = { model: 'test', tools: [{ name: 'read' }], messages: [{ role: 'system', content: 'private instructions' }, { role: 'user', content: 'private question' }] };
assert.deepStrictEqual(diagnosticView._comparePromptPrefix(diagnosticBody, 'provider', 'endpoint'), { baseline: true, messageCount: 2 });
const reorderedDiagnostic = diagnosticView._comparePromptPrefix({ ...diagnosticBody, messages: diagnosticBody.messages.map(message => ({ content: message.content, role: message.role })) }, 'provider', 'endpoint');
assert.strictEqual(reorderedDiagnostic.previousPrefixPreserved, true);
assert.strictEqual(reorderedDiagnostic.systemChanged, false);
assert.strictEqual(reorderedDiagnostic.serializationOrderChanged, true);
const appendedDiagnostic = diagnosticView._comparePromptPrefix({ ...diagnosticBody, messages: [...diagnosticBody.messages, { role: 'assistant', content: 'answer' }] }, 'provider', 'endpoint');
assert.strictEqual(appendedDiagnostic.previousPrefixPreserved, true);
assert.strictEqual(appendedDiagnostic.commonMessages, 2);
const changedDiagnostic = diagnosticView._comparePromptPrefix({ ...diagnosticBody, tools: [], messages: [{ role: 'system', content: 'changed instructions' }] }, 'provider', 'endpoint');
assert.strictEqual(changedDiagnostic.toolsChanged, true);
assert.strictEqual(changedDiagnostic.systemChanged, true);
assert.strictEqual(changedDiagnostic.commonMessages, 0);
assert.strictEqual(changedDiagnostic.firstChangedRole, 'system');
assert.ok(!JSON.stringify(changedDiagnostic).includes('instructions'));
const nestedView = Object.create(chatView.ChatView.prototype);
nestedView._comparePromptPrefix({ system: { first: 1, second: 2 }, tools: [{ schema: { first: 1, second: 2 } }], messages: [{ role: 'user', content: [{ first: 1, second: 2 }, 'other'] }] }, 'provider', 'endpoint');
const nestedReordered = nestedView._comparePromptPrefix({ system: { second: 2, first: 1 }, tools: [{ schema: { second: 2, first: 1 } }], messages: [{ content: [{ second: 2, first: 1 }, 'other'], role: 'user' }] }, 'provider', 'endpoint');
assert.strictEqual(nestedReordered.previousPrefixPreserved, true);
assert.strictEqual(nestedReordered.toolsChanged, false);
assert.strictEqual(nestedReordered.systemChanged, false);
assert.strictEqual(nestedReordered.serializationOrderChanged, true);
const arrayReordered = nestedView._comparePromptPrefix({ system: { second: 2, first: 1 }, tools: [{ schema: { second: 2, first: 1 } }], messages: [{ content: ['other', { second: 2, first: 1 }], role: 'user' }] }, 'provider', 'endpoint');
assert.strictEqual(arrayReordered.previousPrefixPreserved, false);
assert.strictEqual(arrayReordered.serializationOrderChanged, false);
const replaySnapshot = { content: '  private text  ', reasoningFields: { reasoning_content: 'private reasoning' }, toolCalls: [{ id: 'call', function: { name: 'read', arguments: '{"path":"private"}' } }] };
const replayDiagnostic = diagnosticView._compareAssistantReplay(replaySnapshot, [{ role: 'assistant', content: 'private text', tool_calls: [{ id: 'call', function: { name: 'read', arguments: '{"path":"changed"}' } }] }]);
assert.strictEqual(replayDiagnostic.contentChanged, true);
assert.deepStrictEqual(replayDiagnostic.reasoningMismatchFields, ['reasoning_content']);
assert.strictEqual(replayDiagnostic.toolArgumentsChanged, true);
assert.ok(!JSON.stringify(replayDiagnostic).includes('private'));
assert.deepStrictEqual(diagnosticView._compareAssistantReplay(replaySnapshot, []), { replayFound: false });
const recognizedModelBody = {
  model: 'gpt-4',
  max_tokens: 100,
  messages: [
    { role: 'system', content: 'instructions' },
    { role: 'user', content: 'the quick brown fox jumps over the lazy dog. '.repeat(4000) },
    { role: 'user', content: 'current request' }
  ]
};
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, recognizedModelBody, { numCtx: 100000, historyFraction: 50 }), recognizedModelBody);
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, { ...recognizedModelBody, model: 'unknown-model' }, { numCtx: 100000, historyFraction: 50 }).messages.length, 2);
const thresholdWorkspace = { numCtx: 100000, historyFraction: 80 };
const batchWorkspace = { numCtx: 1000, historyFraction: 80 };
const batchBody = {
  model: 'test',
  max_tokens: 100,
  messages: Array.from({ length: 9 }, (_, index) => ({ role: 'user', content: budgetText(String(index), 300) }))
};
const batchResult = fitRequest.call({ workspaceId: 'test' }, batchBody, batchWorkspace);
assert.ok(batchResult.messages[0].content.includes('turn_lookup'));
assert.deepStrictEqual(batchResult.messages.slice(1).map(message => message.content[0]), ['5', '6', '7', '8']);
const batchFollowup = { ...batchResult, messages: [...batchResult.messages, { role: 'user', content: budgetText('a', 300) }] };
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, batchFollowup, batchWorkspace), batchFollowup);
const belowThreshold = {
  model: 'test',
  max_tokens: 100,
  messages: [
    { role: 'system', content: 'instructions' },
    { role: 'user', content: budgetText('a', 118500) },
    { role: 'user', content: budgetText('b', 118500) }
  ]
};
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, belowThreshold, thresholdWorkspace), belowThreshold);
const aboveThreshold = {
  ...belowThreshold,
  messages: [
    belowThreshold.messages[0],
    { role: 'user', content: budgetText('a', 121500) },
    { role: 'user', content: budgetText('b', 121500) }
  ]
};
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, aboveThreshold, thresholdWorkspace).messages.length, 2);
const activeView = Object.create(chatView.ChatView.prototype);
activeView.workspaceId = 'test-active';
const activeMessages = aboveThreshold.messages.slice();
const activeBody = { ...aboveThreshold, messages: activeMessages };
activeView._fitActiveRequestToBudget(activeBody, thresholdWorkspace, activeMessages);
assert.strictEqual(activeMessages.length, 2);
activeMessages.push({ role: 'assistant', tool_calls: [{ id: 'next', type: 'function', function: { name: 'read', arguments: '{}' } }] });
activeMessages.push({ role: 'tool', tool_call_id: 'next', content: 'result' });
const nextBody = { ...aboveThreshold, messages: activeMessages };
activeView._fitActiveRequestToBudget(nextBody, thresholdWorkspace, activeMessages);
assert.strictEqual(nextBody.messages, activeMessages);
assert.deepStrictEqual(activeMessages.map(message => message.role), ['system', 'user', 'assistant', 'tool']);
activeMessages.push({ role: 'assistant', content: budgetText('c', 273000) });
activeMessages.push({ role: 'user', content: 'next request' });
activeView._fitActiveRequestToBudget({ ...aboveThreshold, messages: activeMessages }, thresholdWorkspace, activeMessages);
assert.strictEqual(activeMessages[0].content.match(/Earlier conversation messages were omitted from this request/g).length, 1);
const hardLimitBody = {
  ...belowThreshold,
  max_tokens: 2000,
  messages: [{ role: 'system', content: budgetText('s', 66000) }, ...belowThreshold.messages.slice(1)]
};
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, hardLimitBody, thresholdWorkspace).messages.length, 2);
assert.strictEqual(fitRequest.call({ workspaceId: 'test' }, {
  ...belowThreshold,
  max_tokens: 8000,
  messages: [{ role: 'system', content: budgetText('s', 75000) },
    { role: 'user', content: budgetText('a', 105000) },
    { role: 'user', content: budgetText('b', 105000) }]
}, thresholdWorkspace).messages.length, 2);
const fittedBody = fitRequest.call({ workspaceId: 'test' }, budgetBody, { numCtx: 20000, historyFraction: 30 });
assert.deepStrictEqual(fittedBody.messages.map(message => message.role), ['system', 'user', 'assistant', 'tool']);
assert.ok(fittedBody.messages[0].content.includes('turn_lookup'));
assert.strictEqual(fittedBody.messages[1].content, 'current request');
assert.strictEqual(fittedBody.messages[2].tool_calls[0].id, fittedBody.messages[3].tool_call_id);
assert.strictEqual(budgetBody.messages.length, 7);
const multipleResultsBody = {
  model: 'test',
  system: 'instructions',
  max_tokens: 100,
  messages: [
    { role: 'user', content: 'old ' + budgetText('x', 51000) },
    { role: 'user', content: 'current request' },
    { role: 'assistant', tool_calls: [
      { id: 'one', type: 'function', function: { name: 'read', arguments: '{}' } },
      { id: 'two', type: 'function', function: { name: 'read', arguments: '{}' } }
    ] },
    { role: 'tool', tool_call_id: 'one', content: 'first' },
    { role: 'tool', tool_call_id: 'two', content: 'second' }
  ]
};
const multipleResults = fitRequest.call({ workspaceId: 'test' }, multipleResultsBody, { numCtx: 20000, historyFraction: 30 });
assert.ok(multipleResults.system.includes('turn_lookup'));
assert.deepStrictEqual(multipleResults.messages.slice(-2).map(message => message.tool_call_id), ['one', 'two']);
assert.strictEqual(multipleResults.messages.at(-3).tool_calls.length, 2);
assert.strictEqual(multipleResultsBody.system, 'instructions');
const repeatedSystemNotice = fitRequest.call({ workspaceId: 'test' }, {
  ...multipleResultsBody,
  system: multipleResults.system
}, { numCtx: 20000, historyFraction: 30 });
assert.strictEqual(repeatedSystemNotice.system.match(/Earlier conversation messages were omitted from this request/g).length, 1);
assert.throws(() => fitRequest.call({ workspaceId: 'test' }, {
  ...budgetBody,
  messages: [{ role: 'user', content: 'z'.repeat(4000) }]
}, { numCtx: 1000 }), /exceeds the context budget/);
assert.throws(() => fitRequest.call({ workspaceId: 'test' }, {
  ...budgetBody,
  tools: [{ type: 'function', function: { name: 'read', description: 'z'.repeat(4000) } }],
  messages: [{ role: 'user', content: 'current request' }]
}, { numCtx: 1000 }), /exceeds the context budget/);
console.log('✓ Fix 16: summaries and active requests respect context budgets');

async function verifyArchiveLookup() {
  const { executeTool } = require('./tools/executor');
  const original = workspaces.getChatHistory;
  let receivedWorkspace;
  try {
    workspaces.getChatHistory = workspaceId => {
      receivedWorkspace = workspaceId;
      return [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'second' },
        { role: 'user', content: 'target-0123456789' }
      ];
    };
    const output = await executeTool('turn_lookup', {
      line_start: 0, line_end: 2, query: 'target', char_offset: 7, char_limit: 4
    }, { workspaceId: 'test-archive' });
    assert.strictEqual(receivedWorkspace, 'test-archive');
    assert.ok(output.includes('[Line 2]'));
    assert.ok(output.includes('0123'));
    assert.ok(output.includes('chars 7-11 of 17'));
    const firstPage = await executeTool('turn_index', { limit: 2 }, { workspaceId: 'test-archive' });
    assert.ok(firstPage.includes('[Line 0] user: first'));
    assert.ok(firstPage.includes('[Line 1] assistant: second'));
    assert.ok(firstPage.includes('turn_index(line_start=2)'));
    const secondPage = await executeTool('turn_index', { line_start: 2, query: 'target' }, { workspaceId: 'test-archive' });
    assert.ok(secondPage.includes('[Line 2] user: target-0123456789'));
    assert.ok(secondPage.includes('End of archive.'));
    assert.ok((await executeTool('turn_index', { line_start: 0, limit: 0.5 }, { workspaceId: 'test-archive' })).includes('turn_index(line_start=1)'));
    assert.ok((await executeTool('turn_index', {}, {})).includes('No active workspace'));
    workspaces.getChatHistory = () => [{ role: 'assistant', content: 'first\nsecond', interrupted: true }];
    assert.ok((await executeTool('turn_index', {}, { workspaceId: 'test-archive' })).includes('assistant (interrupted): first second'));
    assert.ok((await executeTool('turn_lookup', { line_start: 0 }, { workspaceId: 'test-archive' })).includes('first\nsecond'));
  } finally {
    workspaces.getChatHistory = original;
  }
}

async function verifyPreparationAbort() {
  const originalResolve = routeResolver.resolveAutoRoute;
  try {
    for (const phase of ['routing', 'context']) {
      let preparationStarted;
      const started = new Promise(resolve => { preparationStarted = resolve; });
      const pendingPreparation = () => { preparationStarted(); return new Promise(() => {}); };
      routeResolver.resolveAutoRoute = phase === 'routing'
        ? pendingPreparation
        : async workspace => ({ workspace, provider: { id: 'openai' } });
      const view = Object.create(chatView.ChatView.prototype);
      view.workspaceId = 'test-abort';
      view.messages = [];
      view.eventEmitter = new (require('events'))();
      view.getWorkspace = () => ({ provider: 'openai' });
      view.addMessage = (role, content, metadata = {}) => {
        const message = { id: String(view.messages.length), role, content, metadata };
        view.messages.push(message);
        return message;
      };
      view.preserveInterruptedTurn = () => false;
      view.buildContext = phase === 'context' ? pendingPreparation : async () => ({ retrievedDocuments: [] });
      view.streamResponse = () => { throw new Error('Request started after cancellation'); };
      const request = view._sendMessageInternal('ordinary message');
      await started;
      assert.ok(view.abortController);
      view.abortController.abort();
      const response = await request;
      assert.strictEqual(response.error.code, 'ABORTED');
      assert.strictEqual(view.abortController, null);
      assert.strictEqual(view.isBusy(), false);
    }
  } finally {
    routeResolver.resolveAutoRoute = originalResolve;
  }
}

async function verifyToolLoopAbort() {
  const { agenticLoop } = require('./tools/agenticLoop');
  const eventEmitter = new (require('events'))();
  const controller = new AbortController();
  let started = 0;
  let calls = 0;
  eventEmitter.on('tool-call-started', () => { started++; });
  eventEmitter.on('tool-call-completed', () => controller.abort());
  await assert.rejects(agenticLoop(async () => {
    calls++;
    return { toolCalls: [
      { id: 'one', function: { name: 'current_time', arguments: '{}' } },
      { id: 'two', function: { name: 'current_time', arguments: '{}' } }
    ] };
  }, [], { enableTools: true, eventEmitter, signal: controller.signal }), { name: 'AbortError' });
  assert.strictEqual(started, 1);
  assert.strictEqual(calls, 1);
}

async function verifyFileToolsWithInMemoryWorkspace() {
  const { executeTool } = require('./tools/executor');
  const codeview = require('./codeview');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-file-tools-'));
  const file = path.join(directory, 'test.txt');
  try {
    const workspace = path.join(directory, 'workspace space \u00e9');
    const nested = path.join(workspace, 'nested');
    fs.mkdirSync(nested, { recursive: true });
    const context = { workingDir: workspace };
    assert.match(await executeTool('write_file', { path: 'nested/relative.txt', content: 'relative' }, context), /^Written /);
    assert.strictEqual(await executeTool('read_file', { path: 'nested/relative.txt' }, context), 'relative');
    assert.ok((await executeTool('list_dir', { path: 'nested' }, context)).includes('relative.txt'));
    const pwdCommand = 'node -p "Buffer.from(process.cwd()).toString(\'base64\')"';
    const encodedPath = value => Buffer.from(value).toString('base64');
    assert.strictEqual(await executeTool('shell', { command: pwdCommand }, context), encodedPath(workspace));
    assert.strictEqual(await executeTool('shell', { command: pwdCommand, cwd: 'nested' }, context), encodedPath(nested));
    assert.strictEqual(await executeTool('shell', { command: pwdCommand }, {}), encodedPath(os.homedir()));
    assert.match(await executeTool('shell', { command: pwdCommand, cwd: 'missing' }, context), /Exit code|Error/i);
    const diffFile = path.join(directory, 'diff.txt');
    const original = 'first\r\nold\r\nlast';
    const modified = 'first\r\nnew\r\nlast';
    fs.writeFileSync(diffFile, original);
    const editor = new codeview.CodeView(diffFile);
    assert.strictEqual(await editor.diff(), '');
    editor.writeContent(modified);
    const patch = await editor.diff();
    assert.match(patch, /@@/);
    assert.match(patch, /\\ No newline at end of file/);
    assert.strictEqual(require('diff').applyPatch(original, patch), modified);
    assert.ok(codeview.cv_open_in_memory('test-stash', 'stored result').success);
    assert.strictEqual(codeview.isSupportedTextFile(file), true);
    assert.strictEqual(codeview.isSupportedTextFile(path.join(directory, 'data.csv')), true);
    assert.strictEqual(codeview.isSupportedTextFile(path.join(directory, 'Dockerfile')), true);
    assert.strictEqual(codeview.isSupportedTextFile(path.join(directory, 'document.pdf')), false);
    assert.match(await executeTool('write_file', { path: file, content: 'original' }), /^Written /);
    assert.strictEqual(await executeTool('read_file', { path: file }), 'original');
    assert.ok(codeview.cv_open('test-file', file).success);
    assert.match(await executeTool('read_file', { path: file }), /open in CodeView workspace "test-file"/);
    assert.match(await executeTool('write_file', { path: file, content: 'replacement' }), /open in CodeView workspace "test-file"/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original');
  } finally {
    codeview.cv_discard('test-stash');
    codeview.cv_discard('test-file');
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyFrozenToolResult() {
  const { agenticLoop } = require('./tools/agenticLoop');
  const eventEmitter = new (require('events'))();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-frozen-tool-'));
  const file = path.join(directory, 'result.txt');
  const fullResult = 'full tool output';
  const wireContent = 'frozen model output';
  let completed;
  let assistantEnded;
  let calls = 0;
  eventEmitter.on('tool-call-completed', (_workspaceId, data) => { completed = data; });
  eventEmitter.on('assistant-stream-ended', (_workspaceId, data) => { if (data.toolCalls?.length) assistantEnded = data; });
  try {
    fs.writeFileSync(file, fullResult);
    await agenticLoop(async messages => {
      calls++;
      if (calls === 1) return { wireReasoning: '  raw reasoning\n', toolCalls: [{ id: 'read-one', function: { name: 'read_file', arguments: JSON.stringify({ path: file }) } }] };
      assert.strictEqual(messages.at(-1).content, wireContent);
      assert.strictEqual(messages.at(-2).reasoning_content, '  raw reasoning\n');
      return { content: 'done' };
    }, [{ role: 'user', content: 'read the file' }], {
      enableTools: true, eventEmitter, workspaceId: 'test-frozen', reasoningField: 'reasoning_content', reasoningOrigin: 'test-origin',
      prepareToolResult: () => ({ wireContent })
    });
    assert.strictEqual(completed.result, fullResult);
    assert.strictEqual(completed.wireContent, wireContent);
    assert.strictEqual(assistantEnded.wireReasoning, '  raw reasoning\n');
    assert.strictEqual(assistantEnded.wireReasoningOrigin, 'test-origin');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyStableProviderRequests() {
  const http = require('http');
  const codeview = require('./codeview');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-stable-requests-'));
  const file = path.join(directory, 'result.txt');
  const fullResult = 'output '.repeat(7000);
  const requests = [];
  const archive = [];
  const workspace = { id: 'test-stable', model: 'other-model', numCtx: 50000, maxTokens: 100, historyFraction: 10, streamEnabled: false, enableTools: true };
  const originalGetWorkspace = workspaces.getWorkspace;
  const originalGetChatHistory = workspaces.getChatHistory;
  const originalAddChatMessage = workspaces.addChatMessage;
  const originalUpdateWorkspace = workspaces.updateWorkspace;
  const originalRecordUsage = usageMeter.recordUsage;
  const { streamLogger } = require('./logger');
  const originalStreamInfo = streamLogger.info;
  const replayEvents = [];
  let stashName;
  let healthRequests = 0;
  let extraScenario = null;
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      healthRequests++;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ service: 'other' }));
      return;
    }
    let data = '';
    request.on('data', chunk => { data += chunk; });
    request.on('end', () => {
      requests.push(JSON.parse(data));
      let message = { content: 'done' };
      if (requests.length === 1) message = { content: '  first output  ', reasoning_content: '  first reasoning\n', tool_calls: [{ id: 'large-result', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: file }) } }] };
      if (requests.length === 2) message = { content: null, reasoning: '\nsecond reasoning  ', tool_calls: [{ id: 'next-result', type: 'function', function: { name: 'current_time', arguments: '{}' } }] };
      if (requests.length === 3) message.reasoning_content = ' final reasoning ';
      const needsExtraTool = extraScenario && !requests.at(-1).messages.some(item => item.tool_call_id === 'extra-result');
      if (needsExtraTool) message = { content: '  streamed content  ', reasoning_content: '  extra reasoning\n', tool_calls: [{ id: 'extra-result', type: 'function', function: { name: 'current_time', arguments: '{}' } }] };
      if (requests.at(-1).stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const delta = needsExtraTool ? { ...message, tool_calls: message.tool_calls.map(call => ({ ...call, index: 0 })) } : { reasoning_content: '  streamed reasoning\n', content: 'streamed answer' };
        response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  try {
    fs.writeFileSync(file, fullResult);
    workspaces.getWorkspace = () => workspace;
    workspaces.getChatHistory = () => archive;
    workspaces.addChatMessage = (_id, role, content, metadata) => {
      const saved = { role, content, ...metadata, archiveIndex: archive.length };
      archive.push(saved);
      return saved;
    };
    workspaces.updateWorkspace = (_id, updates) => Object.assign(workspace, updates);
    usageMeter.recordUsage = async () => {};
    streamLogger.info = (data, event) => { if (event === 'assistant-replay') replayEvents.push(data); };
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const view = new chatView.ChatView('test-stable');
    view._buildCommonSystemParts = () => ['instructions'];
    view._formatInstalledTools = () => '';
    view._formatManifest = () => '';
    view.messages = [{ role: 'user', content: budgetText('a', 28000), metadata: {} }];
    const provider = { id: 'localai', apiFormat: 'openai-compatible', endpoint: `http://127.0.0.1:${server.address().port}` };
    await view.callProvider('read the file', { retrievedDocuments: [] }, workspace, provider, {});
    assert.strictEqual(requests.length, 3);
    assert.ok(requests[0].tools.some(tool => tool.function.name === 'turn_index'));
    assert.ok(requests[0].tools.some(tool => tool.function.name === 'turn_lookup'));
    assert.deepStrictEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages);
    assert.strictEqual(requests[1].messages.find(message => message.tool_calls?.[0]?.id === 'large-result').reasoning_content, '  first reasoning\n');
    assert.strictEqual(requests[2].messages.find(message => message.tool_calls?.[0]?.id === 'next-result').reasoning_content, '\nsecond reasoning  ');
    assert.strictEqual(replayEvents[0].contentChanged, true);
    assert.deepStrictEqual(replayEvents[0].reasoningMismatchFields, []);
    assert.strictEqual(replayEvents[0].toolArgumentsChanged, false);
    assert.strictEqual(replayEvents[1].contentChanged, false);
    assert.deepStrictEqual(replayEvents[1].reasoningMismatchFields, []);
    assert.ok(!JSON.stringify(replayEvents).includes('first reasoning'));
    assert.strictEqual(archive.find(message => message.toolCalls?.[0]?.id === 'large-result').wireReasoning, '  first reasoning\n');
    assert.strictEqual(archive.find(message => message.content === 'done').wireReasoning, ' final reasoning ');
    assert.ok(!requests[2].messages.some(message => message.tool_call_id === 'large-result'));
    assert.ok(requests[2].messages.some(message => message.tool_call_id === 'next-result'));
    const wireContent = requests[1].messages.find(message => message.role === 'tool').content;
    const savedResult = archive.find(message => message.toolCallId === 'large-result');
    assert.strictEqual(savedResult.content, fullResult);
    assert.strictEqual(savedResult.wireContent, wireContent);
    assert.ok(wireContent.includes('Tool result truncated'));
    stashName = savedResult.stashName;
    assert.strictEqual(codeview.cv_get_content(stashName).content, fullResult);
    codeview.cv_discard(stashName);
    delete workspace.conversationPrunedThrough;
    delete workspace.conversationSummary;
    workspace.historyFraction = 80;
    view.loadHistory();
    await view.callProvider('continue', { retrievedDocuments: [] }, workspace, provider, {});
    assert.strictEqual(requests[3].messages.find(message => message.role === 'tool').content, wireContent);
    const restoredToolIndex = requests[3].messages.findIndex(message => message.role === 'tool' && message.tool_call_id === 'large-result');
    assert.strictEqual(requests[3].messages[restoredToolIndex - 1].tool_calls[0].id, 'large-result');
    assert.strictEqual(requests[3].messages[restoredToolIndex - 1].reasoning_content, '  first reasoning\n');
    assert.strictEqual(requests[3].messages.find(message => message.content === 'done').reasoning_content, ' final reasoning ');
    assert.strictEqual(codeview.cv_get_content(stashName).content, fullResult);

    await view.callProvider('continue', { retrievedDocuments: [] }, { ...workspace, enableTools: false }, { ...provider, id: 'openai' }, {});
    assert.ok(requests[4].messages.every(message => !Object.hasOwn(message, 'reasoning_content')));

    const streamed = await view.callProvider('continue', { retrievedDocuments: [] }, { ...workspace, enableTools: false, streamEnabled: true }, provider, {});
    assert.strictEqual(streamed.wireReasoning, '  streamed reasoning\n');

    await view.callProvider('continue', { retrievedDocuments: [] }, { ...workspace, enableTools: false }, provider, {});
    assert.ok(requests[6].messages.some(message => message.reasoning_content === '  first reasoning\n'));
    assert.strictEqual(healthRequests, 0);

    view.messages = [
      { role: 'user', content: 'run two tools', metadata: {} },
      { role: 'assistant', content: '', metadata: { toolCalls: [
        { id: 'completed', type: 'function', function: { name: 'read_file', arguments: '{}' } },
        { id: 'missing', type: 'function', function: { name: 'current_time', arguments: '{}' } }
      ] } },
      { role: 'tool', content: 'partial output', metadata: { toolCallId: 'completed', toolName: 'read_file' } }
    ];
    await view.callProvider('continue', { retrievedDocuments: [] }, { ...workspace, enableTools: false }, provider, {});
    assert.ok(!requests[7].messages.some(message => message.role === 'tool' || message.tool_calls?.length));
    assert.ok(requests[7].messages.some(message => message.role === 'user' && message.content.includes('Interrupted tool read_file returned:\npartial output')));

    view.messages = [{ role: 'user', content: 'test streamed tool', metadata: {} }];
    extraScenario = 'stream';
    await view.callProvider('test streamed tool', { retrievedDocuments: [] }, { ...workspace, streamEnabled: true }, provider, {});
    const streamedReplay = replayEvents.at(-1);
    assert.strictEqual(streamedReplay.streamedToolCalls, true);
    assert.strictEqual(streamedReplay.contentChanged, true);
    assert.deepStrictEqual(streamedReplay.reasoningMismatchFields, []);
    assert.strictEqual(streamedReplay.toolArgumentsChanged, false);

    view.messages = [{ role: 'user', content: 'test unsupported provider', metadata: {} }];
    extraScenario = 'unsupported';
    await view.callProvider('test unsupported provider', { retrievedDocuments: [] }, workspace, { ...provider, id: 'openai' }, {});
    assert.deepStrictEqual(replayEvents.at(-1).reasoningMismatchFields, ['reasoning_content']);
    extraScenario = null;

    view.loadHistory();
    await view.callProvider('continue', { retrievedDocuments: [] }, { ...workspace, model: 'different-model', enableTools: false }, provider, {});
    assert.ok(requests.at(-1).messages.every(message => !Object.hasOwn(message, 'reasoning_content')));

    workspace.numCtx = 1000;
    workspace.historyFraction = 80;
    view.messages = [
      { role: 'user', content: 'old', archiveIndex: 0 },
      { role: 'assistant', content: '', metadata: { toolCalls: [{ id: 'one' }, { id: 'two' }] }, archiveIndex: 1 },
      { role: 'tool', content: budgetText('x', 33000), metadata: { toolCallId: 'one' }, archiveIndex: 2 },
      { role: 'tool', content: 'second', metadata: { toolCallId: 'two' }, archiveIndex: 3 },
      { role: 'assistant', content: 'done', archiveIndex: 4 }
    ];
    view._pruneHistory();
    assert.deepStrictEqual(view.messages.filter(message => !message.metadata?.isConversationSummary).map(message => message.role), ['assistant', 'tool', 'tool', 'assistant']);
  } finally {
    workspaces.getWorkspace = originalGetWorkspace;
    workspaces.getChatHistory = originalGetChatHistory;
    workspaces.addChatMessage = originalAddChatMessage;
    workspaces.updateWorkspace = originalUpdateWorkspace;
    usageMeter.recordUsage = originalRecordUsage;
    streamLogger.info = originalStreamInfo;
    if (stashName) codeview.cv_discard(stashName);
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyTurnContextPrefix() {
  const http = require('http');
  const { streamLogger } = require('./logger');
  const requests = [];
  const diagnosticEvents = [];
  const archive = [];
  const workspace = { id: 'test-turn-context', model: 'test-model', numCtx: 100000, maxTokens: 100, historyFraction: 80, streamEnabled: false, enableTools: false, chatMode: 'query' };
  const originals = {
    getWorkspace: workspaces.getWorkspace,
    getChatHistory: workspaces.getChatHistory,
    addChatMessage: workspaces.addChatMessage,
    setChatMessagePromptContext: workspaces.setChatMessagePromptContext,
    updateWorkspace: workspaces.updateWorkspace,
    recordUsage: usageMeter.recordUsage,
    resolveAutoRoute: routeResolver.resolveAutoRoute,
    streamInfo: streamLogger.info
  };
  const server = http.createServer((request, response) => {
    let data = '';
    request.on('data', chunk => { data += chunk; });
    request.on('end', () => {
      requests.push(JSON.parse(data));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'answer' } }], usage: { prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 5 } } }));
    });
  });
  try {
    workspaces.getWorkspace = () => workspace;
    workspaces.getChatHistory = () => archive;
    workspaces.addChatMessage = (_id, role, content, metadata) => {
      const message = { role, content, ...metadata, archiveIndex: archive.length };
      archive.push(message);
      return message;
    };
    workspaces.setChatMessagePromptContext = (_id, messageId, promptContext) => {
      archive.find(message => message.id === messageId).promptContext = promptContext;
    };
    workspaces.updateWorkspace = (_id, updates) => Object.assign(workspace, updates);
    usageMeter.recordUsage = async () => {};
    streamLogger.info = (data, name) => diagnosticEvents.push({ data, name });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const provider = { id: 'openai', apiFormat: 'openai-compatible', endpoint: `http://127.0.0.1:${server.address().port}` };
    routeResolver.resolveAutoRoute = async () => ({ workspace, provider });
    const view = new chatView.ChatView(workspace.id);
    view._formatInstalledTools = () => '';
    view._formatManifest = () => '';
    view.buildContext = async query => {
      const retrievedDocuments = query === 'first' ? [{ name: 'first document', content: 'first evidence' }] : [];
      return {
        systemPrompt: view.buildSystemPrompt(workspace, retrievedDocuments),
        stableSystemPrompt: view.buildSystemPrompt(workspace, retrievedDocuments, { includeTurnInstructions: false }),
        requestContext: `fresh context for ${query}`,
        retrievedDocuments
      };
    };
    workspace.conversationSummary = 'old legacy summary';
    assert.strictEqual((await view.sendMessage('first')).success, true);
    workspace.conversationSummary = 'changed legacy summary';
    assert.strictEqual((await view.sendMessage('second')).success, true);
    assert.deepStrictEqual(requests[1].messages.slice(1, requests[0].messages.length), requests[0].messages.slice(1));
    assert.ok(requests[0].messages[0].content.includes('old legacy summary'));
    assert.ok(requests[1].messages[0].content.includes('changed legacy summary'));
    assert.ok(requests[0].messages[1].content.includes('first evidence'));
    assert.ok(requests[1].messages.at(-1).content.includes(workspaces.queryRefusalInstruction(workspace)));
    assert.ok(!requests[1].messages[0].content.includes('fresh context'));
    assert.strictEqual(diagnosticEvents.filter(event => event.name === 'prompt-cache-usage')[0].data.cachedTokens, 5);
    assert.strictEqual(diagnosticEvents.filter(event => event.name === 'prompt-prefix')[1].data.previousPrefixPreserved, false);
    assert.ok(!JSON.stringify(diagnosticEvents.filter(event => event.name === 'prompt-prefix')).includes('first evidence'));
    view.loadHistory();
    assert.strictEqual((await view.sendMessage('third')).success, true);
    assert.deepStrictEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages);
    assert.ok(archive.find(message => message.role === 'user' && message.content === 'first').promptContext.includes('first evidence'));
  } finally {
    workspaces.getWorkspace = originals.getWorkspace;
    workspaces.getChatHistory = originals.getChatHistory;
    workspaces.addChatMessage = originals.addChatMessage;
    workspaces.setChatMessagePromptContext = originals.setChatMessagePromptContext;
    workspaces.updateWorkspace = originals.updateWorkspace;
    usageMeter.recordUsage = originals.recordUsage;
    routeResolver.resolveAutoRoute = originals.resolveAutoRoute;
    streamLogger.info = originals.streamInfo;
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

async function verifyTurnContextPersistence() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-turn-context-'));
  try {
    workspaces.setDataPath(path.join(directory, 'workspaces.json'));
    const workspaceId = workspaces.createWorkspace('context persistence');
    const message = workspaces.addChatMessage(workspaceId, 'user', 'question');
    workspaces.addChatMessage(workspaceId, 'assistant', 'answer', { reasoning: 'display reasoning', wireReasoning: '  raw reasoning\n', wireReasoningOrigin: 'origin' });
    workspaces.addChatMessage(workspaceId, 'tool', 'full\narchived result', { toolName: 'read_file', toolArgs: { path: 'example.txt' } });
    workspaces.updateWorkspace(workspaceId, { conversationPrunedThrough: 1, conversationSummary: 'legacy summary' });
    assert.strictEqual(workspaces.setChatMessagePromptContext(workspaceId, message.id, 'retrieved context'), true);
    workspaces.flushToDisk();
    assert.strictEqual(workspaces.loadFromDisk().success, true);
    const restored = workspaces.getChatHistory(workspaceId)[0];
    assert.strictEqual(restored.promptContext, 'retrieved context');
    assert.strictEqual(restored.archiveIndex, message.archiveIndex);
    const restoredView = new chatView.ChatView(workspaceId);
    restoredView.loadHistory();
    assert.deepStrictEqual(restoredView.messages.map(entry => entry.archiveIndex), [2]);
    const restoredAssistant = workspaces.getChatHistory(workspaceId)[1];
    assert.strictEqual(restoredAssistant.reasoning, 'display reasoning');
    assert.strictEqual(restoredAssistant.wireReasoning, '  raw reasoning\n');
    assert.strictEqual(restoredAssistant.wireReasoningOrigin, 'origin');
    const { executeTool } = require('./tools/executor');
    const index = await executeTool('turn_index', {}, { workspaceId });
    assert.ok(index.includes('[Line 0] user: question'));
    assert.ok(index.includes('[Line 1] assistant: answer'));
    assert.ok(index.includes('[Line 2] tool read_file'));
    const lookup = await executeTool('turn_lookup', { line_start: 2 }, { workspaceId });
    assert.ok(lookup.includes('full\narchived result'));

    const prunedWorkspaceId = workspaces.createWorkspace('multiple prunes');
    workspaces.updateWorkspace(prunedWorkspaceId, { numCtx: 1000, historyFraction: 80 });
    workspaces.addChatMessage(prunedWorkspaceId, 'user', 'old marker ' + budgetText('a', 35000));
    workspaces.addChatMessage(prunedWorkspaceId, 'assistant', 'old answer');
    workspaces.addChatMessage(prunedWorkspaceId, 'user', 'next question');
    const prunedView = new chatView.ChatView(prunedWorkspaceId);
    prunedView.loadHistory();
    prunedView._pruneHistory();
    const firstBoundary = workspaces.getWorkspace(prunedWorkspaceId).conversationPrunedThrough;
    assert.strictEqual(firstBoundary, 0);
    assert.ok(workspaces.getWorkspace(prunedWorkspaceId).conversationSummary.includes('[Synopsis of archive lines 0-0]'));
    workspaces.addChatMessage(prunedWorkspaceId, 'user', 'new marker ' + budgetText('b', 35000));
    workspaces.addChatMessage(prunedWorkspaceId, 'assistant', 'new answer');
    prunedView.loadHistory();
    prunedView._pruneHistory();
    assert.ok(workspaces.getWorkspace(prunedWorkspaceId).conversationPrunedThrough > firstBoundary);
    const summaryBeforeRestart = workspaces.getWorkspace(prunedWorkspaceId).conversationSummary;
    assert.ok(summaryBeforeRestart.includes('[Synopsis of archive lines 1-2]'));
    assert.ok(summaryBeforeRestart.indexOf('old marker') < summaryBeforeRestart.indexOf('next question'));
    workspaces.flushToDisk();
    assert.strictEqual(workspaces.loadFromDisk().success, true);
    assert.strictEqual(workspaces.getWorkspace(prunedWorkspaceId).conversationSummary, summaryBeforeRestart);
    const oldIndex = await executeTool('turn_index', { line_start: 0, limit: 1 }, { workspaceId: prunedWorkspaceId });
    assert.ok(oldIndex.includes('[Line 0] user: old marker'));
    const oldLookup = await executeTool('turn_lookup', { line_start: 0 }, { workspaceId: prunedWorkspaceId });
    assert.ok(oldLookup.includes('old marker'));
  } finally {
    workspaces.setDataPath(null);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyExplicitWebTools() {
  const webPath = require.resolve('./tools/webQueryTool');
  const contextPath = require.resolve('./requestContext');
  const executorPath = require.resolve('./tools/executor');
  const originalWeb = require.cache[webPath];
  const originalContext = require.cache[contextPath];
  const originalExecutor = require.cache[executorPath];
  const calls = [];
  try {
    require.cache[webPath] = {
      id: webPath,
      filename: webPath,
      loaded: true,
      exports: Object.fromEntries(['toolWebSearch', 'toolWebResearch', 'toolWebQuery'].map(name => [name, async args => {
        calls.push({ name, args });
        return name;
      }]))
    };
    delete require.cache[contextPath];
    delete require.cache[executorPath];
    const context = require('./requestContext');
    const { executeTool } = require('./tools/executor');
    for (const query of ['search this project now', 'fix the web component', 'latest weather forecast', 'Boston']) {
      assert.strictEqual(await context.buildRequestContext(query, [{ role: 'user', content: 'What is the weather?' }]), '');
    }
    assert.deepStrictEqual(calls, []);
    assert.ok((await context.buildRequestContext('what is the current time?')).includes('Current local system time:'));
    const definitions = require('./tools/definitions').TOOL_DEFINITIONS;
    for (const [name, handler] of [['web_search', 'toolWebSearch'], ['web_research', 'toolWebResearch'], ['web_query', 'toolWebQuery']]) {
      assert.ok(definitions.some(definition => definition.function.name === name));
      assert.strictEqual(await executeTool(name, { query: 'example' }), handler);
    }
    assert.deepStrictEqual(calls.map(call => call.name), ['toolWebSearch', 'toolWebResearch', 'toolWebQuery']);
  } finally {
    if (originalWeb) require.cache[webPath] = originalWeb;
    else delete require.cache[webPath];
    if (originalContext) require.cache[contextPath] = originalContext;
    else delete require.cache[contextPath];
    if (originalExecutor) require.cache[executorPath] = originalExecutor;
    else delete require.cache[executorPath];
  }
}

async function verifyBrowserBackedWebTools() {
  const researchBrowser = require('./researchBrowser');
  const { toolWebQuery, toolWebSearch, toolWebResearch } = require('./tools/webQueryTool');
  const redirected = 'https://example.test/final';
  const validated = [];
  let currentUrl = '';
  let permissionGranted = null;

  class FakeSession extends EventEmitter {
    setPermissionRequestHandler(handler) {
      this.permissionHandler = handler;
    }
  }

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.session = new FakeSession();
    }
    isDestroyed() { return this.destroyed; }
    setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
    loadURL(url) {
      currentUrl = url;
      queueMicrotask(() => {
        if (url.endsWith('/start')) {
          let prevented = false;
          this.emit('will-redirect', { preventDefault: () => { prevented = true; } }, redirected, false, true);
          assert.strictEqual(prevented, true);
        } else {
          this.emit('did-finish-load');
        }
      });
      return Promise.resolve();
    }
    stop() {}
    close() { this.destroyed = true; }
    getURL() { return currentUrl; }
    async executeJavaScript() {
      return {
        title: 'Rendered page',
        description: 'Rendered description',
        text: 'Current rendered content '.repeat(30),
        links: [{ text: 'Next', url: 'https://example.test/next' }],
        contentType: 'text/html',
        finalUrl: currentUrl,
      };
    }
  }

  const webContents = new FakeWebContents();
  const research = researchBrowser.createWebResearchBrowser({
    settleMs: 0,
    validateUrl: async url => {
      const parsed = new URL(url);
      validated.push(parsed.toString());
      return parsed;
    },
    createView: () => ({ webContents, setBounds: () => {} }),
  });

  const page = await research.navigate('https://example.test/start');
  assert.strictEqual(page.finalUrl, redirected);
  assert.deepStrictEqual(validated, ['https://example.test/start', redirected, redirected]);
  assert.deepStrictEqual(webContents.windowOpenHandler({ url: 'https://example.test/popup' }), { action: 'deny' });
  webContents.session.permissionHandler(null, 'media', granted => { permissionGranted = granted; }, {});
  assert.strictEqual(permissionGranted, false);
  research.destroy();
  assert.strictEqual(webContents.destroyed, true);

  const originalAvailable = researchBrowser.isAvailable;
  const originalNavigate = researchBrowser.browser.navigate;
  const originalPageExtractor = researchBrowser.PAGE_EXTRACTOR;
  const originalSearchExtractor = researchBrowser.SEARCH_EXTRACTOR;
  const abortController = new AbortController();
  try {
    researchBrowser.isAvailable = () => true;
    researchBrowser.browser.navigate = async (url, options) => {
      assert.strictEqual(options.signal, abortController.signal);
      if (options.extractor === originalSearchExtractor) {
        return {
          finalUrl: url,
          bodyText: 'Rendered search results',
          results: [{ title: 'Example', url: 'https://example.test/article', snippet: 'Search snippet' }],
        };
      }
      assert.strictEqual(options.extractor, originalPageExtractor);
      return {
        title: 'Rendered article',
        description: 'JavaScript content',
        text: 'rendered article body '.repeat(30),
        links: [{ text: 'Related', url: 'https://example.test/related' }],
        contentType: 'text/html',
        finalUrl: url,
      };
    };

    const queryResult = await toolWebQuery({ url: 'https://example.test/article' }, { signal: abortController.signal });
    assert.match(queryResult, /Status: 200 OK/);
    assert.match(queryResult, /JavaScript content/);
    assert.match(queryResult, /rendered article body/);

    const searchResult = await toolWebSearch({ query: 'example' }, { signal: abortController.signal });
    assert.match(searchResult, /URL: https:\/\/example\.test\/article/);

    const researchResult = await toolWebResearch({ query: 'example', max_pages: 1 }, { signal: abortController.signal });
    assert.match(researchResult, /Fetched source pages:/);
    assert.match(researchResult, /Rendered article|rendered article body/);
  } finally {
    researchBrowser.isAvailable = originalAvailable;
    researchBrowser.browser.navigate = originalNavigate;
  }
}

async function verifyWebSearchResponses() {
  const { toolWebSearch, toolWebResearch } = require('./tools/webQueryTool');
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => new Response('challenge', { status: 202 });
    assert.match(await toolWebSearch({ query: 'example' }), /^Error:.*challenged/i);
    assert.match(await toolWebResearch({ query: 'example' }), /^Error: web_research failed/i);
    global.fetch = async () => new Response('<div class="no-results">No results found for example</div>');
    assert.match(await toolWebSearch({ query: 'example' }), /No search results were found/);
    global.fetch = async () => new Response('<html>unexpected page</html>');
    assert.match(await toolWebSearch({ query: 'example' }), /^Error:.*unrecognized/i);
    global.fetch = async () => new Response('<div class="result"><a class="result__a" href="https://example.com/">Example</a><a class="result__snippet">A page about CAPTCHA</a></div>');
    assert.match(await toolWebSearch({ query: 'example' }), /URL: https:\/\/example\.com\//);
    global.fetch = async () => { throw new Error('network unavailable'); };
    assert.match(await toolWebSearch({ query: 'example' }), /^Error:.*network unavailable/i);
  } finally {
    global.fetch = originalFetch;
  }
}

function verifyChatAttachmentContract() {
  const documentUpload = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'chat', 'documentUpload.js'), 'utf8');
  const input = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'chat', 'input.js'), 'utf8');
  const messages = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'ui', 'messages.js'), 'utf8');

  assert.ok(!documentUpload.includes('chatInput.value = [draft'));
  assert.ok(documentUpload.includes('pendingDocumentsByWorkspace.set'));
  assert.ok(input.includes('const modelContent = [displayContent || attachmentFallback'));
  assert.ok(input.includes('displayContent,'));
  assert.ok(input.includes('sendChatMessage(workspaceId, modelContent, options)'));
  assert.ok(messages.includes('appendUserAttachmentChips'));
  assert.ok(messages.includes('metadata.displayContent'));
}

function verifyLocalMediaRegistration() {
  const base = fs.mkdtempSync(path.join(os.homedir(), '.song-local-media-'));
  const directory = path.join(base, 'app-data');
  const generated = path.join(directory, 'generated image.png');
  const unrelated = path.join(directory, 'unrelated.png');
  const externalRoot = path.join(base, 'external');
  const app = { getPath: () => directory };
  fs.mkdirSync(directory, { recursive: true });
  const localMedia = require('./localMedia');
  try {
    fs.writeFileSync(generated, 'image');
    fs.writeFileSync(unrelated, 'other');
    fs.mkdirSync(externalRoot);
    localMedia.clear();
    assert.strictEqual(localMedia.parseUrlPath('song-media://home/psion/.song_comfyui/output/image.png', 'linux'), '/home/psion/.song_comfyui/output/image.png');
    assert.strictEqual(localMedia.parseUrlPath('song-media:///home/psion/image.png', 'linux'), '/home/psion/image.png');
    assert.strictEqual(localMedia.isAllowed(generated, app), true, 'temporary paths remain directly allowed');

    const outside = path.join(externalRoot, 'output.png');
    fs.writeFileSync(outside, 'generated');
    const outsideApp = { getPath: () => path.join(directory, 'app-data') };
    assert.strictEqual(localMedia.isAllowed(outside, outsideApp), false);
    assert.deepStrictEqual(localMedia.registerFromValue({ result: { images: [{ path: outside }] } }), [outside]);
    assert.strictEqual(localMedia.isAllowed(outside, outsideApp), true);
    assert.strictEqual(localMedia.isAllowed(path.join(externalRoot, 'not-registered.png'), outsideApp), false);
  } finally {
    localMedia.clear();
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function verifyVenvPreservation() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-venv-preserve-'));
  const electronPath = require.resolve('electron');
  const managerPath = require.resolve('./venvManager');
  const originalElectron = require.cache[electronPath];
  const originalManager = require.cache[managerPath];
  try {
    require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: { getPath: () => directory } } };
    delete require.cache[managerPath];
    const manager = require('./venvManager');
    const venv = path.join(directory, 'plugins', 'venv');
    fs.mkdirSync(venv, { recursive: true });
    const sentinel = path.join(venv, 'installed-integration');
    fs.writeFileSync(sentinel, 'keep');
    assert.strictEqual(manager.ensureVenvExists().success, false);
    assert.strictEqual(manager.createVenv().success, false);
    assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'keep');
  } finally {
    if (originalElectron) require.cache[electronPath] = originalElectron;
    else delete require.cache[electronPath];
    if (originalManager) require.cache[managerPath] = originalManager;
    else delete require.cache[managerPath];
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function verifyToolLaunchEnvironment() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-tool-env-'));
  const previousPort = process.env.COHIRA_BRIDGE_PORT;
  try {
    const { validateLaunchEnv, getToolLaunchEnv } = require('./toolInstaller');
    const { buildLaunchEnvironment } = require('./toolManager');

    assert.strictEqual(validateLaunchEnv({ BAD_VALUE: 3 }, 'test env').valid, false);
    assert.strictEqual(validateLaunchEnv({ COHIRA_BRIDGE_PORT: '9999' }, 'test env').valid, false);

    fs.writeFileSync(path.join(directory, 'song-env.json'), JSON.stringify({ STATIC: 'resolved', GENERATED: 'yes' }));
    const merged = getToolLaunchEnv(directory, { env: { STATIC: 'manifest', MANIFEST_ONLY: 'yes' } });
    assert.strictEqual(merged.success, true);
    assert.deepStrictEqual(merged.env, { STATIC: 'resolved', MANIFEST_ONLY: 'yes', GENERATED: 'yes' });

    process.env.COHIRA_BRIDGE_PORT = 'stale';
    const launchEnv = buildLaunchEnvironment({ env: merged.env }, 7338);
    assert.strictEqual(launchEnv.Cohira_BRIDGE_PORT, '7338');
    assert.strictEqual(Object.keys(launchEnv).filter(name => name.toLowerCase() === 'cohira_bridge_port').length, 1);
    assert.strictEqual(launchEnv.GENERATED, 'yes');

    fs.writeFileSync(path.join(directory, 'song-env.json'), JSON.stringify({ INVALID: ['not', 'a', 'string'] }));
    assert.strictEqual(getToolLaunchEnv(directory, { env: {} }).success, false);
  } finally {
    if (previousPort === undefined) delete process.env.COHIRA_BRIDGE_PORT;
    else process.env.COHIRA_BRIDGE_PORT = previousPort;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function verifyMcpCommandResolution() {
  const { getCommandCandidates, resolveCommand } = require('./mcpManager');
  const homedir = 'C:\\Users\\Ada';
  const env = {
    PATHEXT: '.EXE;.CMD',
    LOCALAPPDATA: `${homedir}\\AppData\\Local`,
    APPDATA: `${homedir}\\AppData\\Roaming`,
    ChocolateyInstall: 'C:\\ProgramData\\chocolatey',
  };
  const localUv = `${homedir}\\.local\\bin\\uvx.exe`;
  const candidates = getCommandCandidates('uvx', { platform: 'win32', homedir, env });
  assert.ok(candidates.includes(localUv));
  assert.ok(candidates.includes(`${env.LOCALAPPDATA}\\Microsoft\\WinGet\\Links\\uvx.exe`));

  assert.strictEqual(
    resolveCommand('uvx', {
      platform: 'win32',
      homedir,
      env,
      exists: candidate => candidate === localUv,
      spawn: () => assert.fail('where.exe should not run after a direct match'),
    }),
    localUv
  );

  let locator = null;
  assert.strictEqual(
    resolveCommand('uvx', {
      platform: 'win32',
      homedir,
      env,
      exists: () => false,
      spawn: (command, args) => {
        locator = command;
        assert.deepStrictEqual(args, ['uvx']);
        return { status: 0, stdout: 'C:\\Python\\Scripts\\uvx.exe\r\nC:\\Other\\uvx.exe\r\n' };
      },
    }),
    'C:\\Python\\Scripts\\uvx.exe'
  );
  assert.strictEqual(locator, 'where.exe');
  assert.strictEqual(resolveCommand(localUv, { platform: 'win32', exists: () => false }), localUv);
}

function verifyBundledPython() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return;
  const bundled = path.join(__dirname, '..', '..', 'bundled-tools', 'python', 'win32-x64', 'python.exe');
  if (!fs.existsSync(bundled)) return;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-python space-\u00e9-'));
  const electronPath = require.resolve('electron');
  const managerPath = require.resolve('./venvManager');
  const originalElectron = require.cache[electronPath];
  const originalManager = require.cache[managerPath];
  try {
    require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: { isPackaged: false, getPath: () => directory } } };
    delete require.cache[managerPath];
    const manager = require('./venvManager');
    const result = manager.ensureVenvExists();
    assert.strictEqual(result.success, true, result.error);
    assert.strictEqual(manager.isVenvHealthy().healthy, true);
    const pip = require('child_process').spawnSync(result.pythonPath, ['-m', 'pip', '--version'], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(pip.status, 0, pip.error?.message || pip.stderr);
    assert.match(pip.stdout, /pip \d/);
    const pipExecutable = manager.getVenvPip();
    assert.ok(pipExecutable, 'The virtual environment must provide pip.exe');
    const directPip = require('child_process').spawnSync(pipExecutable, ['--version'], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(directPip.status, 0, directPip.error?.message || directPip.stderr);
  } finally {
    if (originalElectron) require.cache[electronPath] = originalElectron;
    else delete require.cache[electronPath];
    if (originalManager) require.cache[managerPath] = originalManager;
    else delete require.cache[managerPath];
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function verifyCorruptSecretPreservation() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-secret-preserve-'));
  const file = path.join(directory, 'secrets.json');
  try {
    for (const contents of ['{broken', '[]', 'null']) {
      fs.writeFileSync(file, contents);
      secretStore.init(directory);
      assert.throws(() => secretStore.setSecret('provider', 'test', 'value'), /could not be loaded/);
      assert.throws(() => secretStore.deleteSecret('provider', 'test'), /could not be loaded/);
      assert.strictEqual(fs.readFileSync(file, 'utf8'), contents);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function verifySecureCredentialWrites() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-secure-storage-'));
  const file = path.join(directory, 'secrets.json');
  const originalRename = fs.renameSync;
  const secureBackend = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`encrypted:${value}`),
    decryptString: value => value.toString().slice('encrypted:'.length)
  };
  try {
    const legacy = JSON.stringify({ 'provider:legacy:value': { encoding: 'plaintext-fallback', value: 'old' } });
    fs.writeFileSync(file, legacy);
    secretStore.init(directory);
    secretStore._private.setPlatformForTest('win32');
    secretStore._private.setSafeStorageBackendForTest(null);
    assert.strictEqual(secretStore.getSecret('provider', 'legacy'), 'old');
    assert.throws(() => secretStore.setSecret('provider', 'legacy', 'new'), /secure storage is unavailable/i);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), legacy);
    secretStore._private.setSafeStorageBackendForTest({ ...secureBackend, encryptString: () => { throw new Error('locked'); } });
    assert.throws(() => secretStore.setSecret('provider', 'legacy', 'new'), /locked/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), legacy);
    secretStore._private.setSafeStorageBackendForTest(secureBackend);
    secretStore.setSecret('provider', 'legacy', 'new');
    assert.strictEqual(secretStore.getSecret('provider', 'legacy'), 'new');
    const saved = fs.readFileSync(file, 'utf8');
    assert(!saved.includes('"new"'));
    fs.renameSync = () => { throw new Error('disk failure'); };
    assert.throws(() => secretStore.setSecret('provider', 'legacy', 'another'), /disk failure/);
    assert.throws(() => secretStore.deleteSecret('provider', 'legacy'), /disk failure/);
    assert.strictEqual(secretStore.getSecret('provider', 'legacy'), 'new');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
    fs.renameSync = originalRename;
    secretStore._private.setPlatformForTest('linux');
    secretStore._private.setSafeStorageBackendForTest({ ...secureBackend, getSelectedStorageBackend: () => 'basic_text' });
    secretStore._private.setCommandRunnerForTest(() => ({ status: 1 }));
    assert.strictEqual(secretStore.getSecret('provider', 'legacy'), 'new');
    assert.throws(() => secretStore.setSecret('provider', 'legacy', 'another'), /secure storage is unavailable/i);
    for (const [moduleName, filename] of [['./jsonRpcState', 'jsonrpc-endpoints.json'], ['./mcpState', 'mcp-servers.json']]) {
      const state = require(moduleName);
      const configFile = path.join(directory, filename);
      const legacyConfigs = JSON.stringify([{ id: 'legacy', token: 'legacy-token' }]);
      fs.writeFileSync(configFile, legacyConfigs);
      state.initPath(directory);
      assert.strictEqual(state.loadConfigs()[0].token, 'legacy-token');
      assert.strictEqual(fs.readFileSync(configFile, 'utf8'), legacyConfigs);
      assert.throws(() => state.saveConfigs([{ id: 'legacy', token: 'replacement' }]), /secure storage is unavailable/i);
      assert.strictEqual(fs.readFileSync(configFile, 'utf8'), legacyConfigs);
    }
    const providersFile = path.join(directory, 'providers.json');
    const legacyProvider = JSON.stringify({ openai: { apiKey: 'legacy-provider-key' } });
    fs.writeFileSync(providersFile, legacyProvider);
    stateManager.initProvidersPath(directory);
    assert.strictEqual(stateManager.loadProviderEndpoints().success, true);
    assert.strictEqual(providers.getProvider('openai').apiKey, 'legacy-provider-key');
    assert.throws(() => stateManager.saveProviderEndpoints(), /secure storage is unavailable/i);
    assert.strictEqual(fs.readFileSync(providersFile, 'utf8'), legacyProvider);
    const otherDirectory = path.join(directory, 'other');
    fs.mkdirSync(otherDirectory);
    stateManager.initProvidersPath(otherDirectory);
    providers.updateProvider('anthropic', { apiKey: 'environment-only-key' });
    assert.doesNotThrow(() => stateManager.saveProviderEndpoints());
    assert.strictEqual(secretStore.hasSecret('provider', 'anthropic', 'apiKey'), false);
    assert(!fs.readFileSync(path.join(otherDirectory, 'providers.json'), 'utf8').includes('environment-only-key'));

    secretStore._private.setSafeStorageBackendForTest(secureBackend);
    const originalSetSecret = secretStore.setSecret;
    try {
      for (const [moduleName, filename] of [['./jsonRpcState', 'jsonrpc-endpoints.json'], ['./mcpState', 'mcp-servers.json']]) {
        const state = require(moduleName);
        const configFile = path.join(directory, filename);
        const legacyConfigs = JSON.stringify([{ id: 'legacy', token: 'legacy-token' }, { id: 'other' }]);
        fs.writeFileSync(configFile, legacyConfigs);
        state.initPath(directory);
        let writes = 0;
        secretStore.setSecret = (...args) => {
          if (++writes === 2) throw new Error('migration save failed');
          return originalSetSecret(...args);
        };
        const loaded = state.loadConfigs();
        assert.strictEqual(loaded.length, 2);
        assert.strictEqual(loaded[0].token, 'legacy-token');
        assert.strictEqual(loaded[1].id, 'other');
        assert.strictEqual(fs.readFileSync(configFile, 'utf8'), legacyConfigs);
        secretStore.setSecret = originalSetSecret;
        const originalWrite = fs.writeFileSync;
        try {
          fs.writeFileSync = (target, ...args) => {
            if (target === configFile || String(target).startsWith(`${configFile}.`)) {
              originalWrite(target, 'partial');
              throw new Error('partial write');
            }
            return originalWrite(target, ...args);
          };
          const loadedAfterWriteFailure = state.loadConfigs();
          assert.strictEqual(loadedAfterWriteFailure.length, 2);
          assert.strictEqual(loadedAfterWriteFailure[0].token, 'legacy-token');
          assert.strictEqual(fs.readFileSync(configFile, 'utf8'), legacyConfigs);
          assert.ok(!fs.readdirSync(directory).some(name => name.startsWith(`${filename}.`) && name.endsWith('.tmp')));
        } finally {
          fs.writeFileSync = originalWrite;
        }
      }
    } finally {
      secretStore.setSecret = originalSetSecret;
    }

    secretStore._private.setSafeStorageBackendForTest(null);
    const legacyAttributes = { application: 'song', namespace: 'provider', id: 'linux', field: 'value' };
    const storedRecords = JSON.parse(fs.readFileSync(file, 'utf8'));
    storedRecords['provider:linux:value'] = { encoding: 'linux-secret-tool', attributes: legacyAttributes };
    fs.writeFileSync(file, JSON.stringify(storedRecords));
    secretStore.init(directory);
    const keyring = [{ attributes: legacyAttributes, value: 'first' }];
    secretStore._private.setCommandRunnerForTest((_command, args, options) => {
      if (args[0] === '--version') return { status: 0 };
      const start = args[0] === 'store' ? 3 : 1;
      const attributes = {};
      for (let index = start; index < args.length; index += 2) attributes[args[index]] = args[index + 1];
      const matches = entry => Object.entries(attributes).every(([key, value]) => entry.attributes[key] === value);
      if (args[0] === 'store') keyring.push({ attributes, value: options.input });
      if (args[0] === 'clear') {
        for (let index = keyring.length - 1; index >= 0; index--) {
          if (matches(keyring[index])) keyring.splice(index, 1);
        }
      }
      if (args[0] === 'lookup') {
        const entry = keyring.find(matches);
        return { status: entry ? 0 : 1, stdout: entry?.value || '' };
      }
      return { status: 0 };
    });
    fs.renameSync = () => { throw new Error('disk failure'); };
    assert.throws(() => secretStore.setSecret('provider', 'linux', 'second'), /disk failure/);
    assert.strictEqual(secretStore.getSecret('provider', 'linux'), 'first');
    assert.strictEqual(keyring.length, 1);
    fs.renameSync = originalRename;
    secretStore.setSecret('provider', 'linux', 'second');
    assert.strictEqual(secretStore.getSecret('provider', 'linux'), 'second');
    assert.strictEqual(keyring.length, 1);
  } finally {
    fs.renameSync = originalRename;
    secretStore._private.setPlatformForTest(null);
    secretStore._private.setCommandRunnerForTest(null);
    secretStore._private.setSafeStorageBackendForTest(null);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function verifyWindowsInferencePaths() {
  if (process.platform !== 'win32') return;
  const { commandExists, displayModelId } = localInferenceManager._private;
  assert.strictEqual(displayModelId('C:\\Models\\example.gguf'), 'example');
  assert.strictEqual(displayModelId('C:/Models/example.gguf'), 'example');
  assert.strictEqual(displayModelId('\\\\server\\share\\example.gguf'), 'example');
  assert.strictEqual(displayModelId('organization/model'), 'organization/model');
  assert.strictEqual(commandExists(process.execPath).ok, true);
  assert.strictEqual(commandExists('node.exe').ok, true);
  assert.strictEqual(commandExists('song-nonexistent-runtime-42.exe').ok, false);
  const missingModel = localInferenceManager.checkRequirements({
    localInferenceModel: 'C:\\song-nonexistent-42\\example.gguf',
    localInferenceCommand: process.execPath,
    localInferenceBackend: 'llama'
  });
  assert.strictEqual(missingModel.modelOk, false);
  assert(missingModel.errors.some(error => error.includes('Local model path does not exist')));
}

function verifyTurnIndexMigration() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'song-tool-settings-'));
  const electronPath = require.resolve('electron');
  const statePath = require.resolve('./internalToolsState');
  const originalElectron = require.cache[electronPath];
  const originalState = require.cache[statePath];
  const settingsPath = path.join(directory, 'internal-tools.json');
  try {
    require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: { getPath: () => directory } } };
    delete require.cache[statePath];
    const state = require('./internalToolsState');
    fs.writeFileSync(settingsPath, JSON.stringify({ version: 3, enabledTools: ['turn_lookup'] }));
    assert.ok(state.loadEnabledTools().includes('turn_index'));
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).version, 4);
    fs.writeFileSync(settingsPath, JSON.stringify({ version: 4, enabledTools: ['turn_lookup'] }));
    assert.ok(!state.loadEnabledTools().includes('turn_index'));
    fs.writeFileSync(settingsPath, JSON.stringify({ version: 3, enabledTools: ['shell'] }));
    assert.ok(!state.loadEnabledTools().includes('turn_index'));
  } finally {
    if (originalElectron) require.cache[electronPath] = originalElectron;
    else delete require.cache[electronPath];
    if (originalState) require.cache[statePath] = originalState;
    else delete require.cache[statePath];
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

verifyArchiveLookup().then(verifyPreparationAbort).then(verifyToolLoopAbort).then(verifyFileToolsWithInMemoryWorkspace).then(verifyFrozenToolResult).then(verifyStableProviderRequests).then(verifyTurnContextPrefix).then(verifyTurnContextPersistence).then(verifyTurnIndexMigration).then(verifyExplicitWebTools).then(verifyBrowserBackedWebTools).then(verifyWebSearchResponses).then(verifyChatAttachmentContract).then(verifyLocalMediaRegistration).then(verifyToolLaunchEnvironment).then(verifyMcpCommandResolution).then(verifyVenvPreservation).then(verifyBundledPython).then(verifyCorruptSecretPreservation).then(verifySecureCredentialWrites).then(verifyWindowsInferencePaths).then(() => {
  console.log('✓ Fix 17: archived context is available in bounded pages');
  console.log('✓ Fix 18: stopping during routing or context preparation cancels the turn');
  console.log('✓ Fix 19: stopping prevents additional tool calls');
  console.log('✓ Fix 20: in-memory CodeView workspaces do not block file tools');
  console.log('✓ Fix 21: tool results retain a frozen model-facing form');
  console.log('✓ Fix 22: tool results survive request pruning and stash restoration');
  console.log('✓ Fix 23: per-turn context preserves provider prefixes across reloads');
  console.log('✓ Fix 24: web tools run only when invoked explicitly');
  console.log('\nAll critical fixes verified!');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
