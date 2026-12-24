/**
 * @file Codex adapter — local @openai/codex-sdk wrapper.
 * @description Embeds the local Codex SDK/CLI agent. Does not call the
 * OpenAI REST API directly. Authentication, model defaults, session storage,
 * sandboxing, and tool execution are handled by Codex itself.
 */

// ============================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { logger } = require('./logger');
const { codes, wrap } = require('./errorCodes');
const { ensureCodexRuntime, CODEX_RUNTIME_VERSION } = require('./codexRuntime');

const SANDBOX_MODES = {
  read_only: 'read-only',
  'read-only': 'read-only',
  workspace_write: 'workspace-write',
  'workspace-write': 'workspace-write',
  full_access: 'danger-full-access',
  danger_full_access: 'danger-full-access',
  'danger-full-access': 'danger-full-access'
};

// workspaceId -> { threadId, threadHandle, signature, createdAt/resumedAt }
const threadMap = new Map();

let CodexClass = null;

async function loadSdk() {
  if (CodexClass) return CodexClass;

  try {
    const sdk = await import('@openai/codex-sdk');
    if (!sdk.Codex) {
      throw new Error('@openai/codex-sdk did not export Codex');
    }
    CodexClass = sdk.Codex;
    logger.info('[CodexAdapter] @openai/codex-sdk loaded');
    return CodexClass;
  } catch (err) {
    logger.error({ err: err.message }, '[CodexAdapter] Failed to load @openai/codex-sdk');
    throw wrap(err, codes.MODULE_NOT_FOUND, 'Codex SDK not installed. Run: npm install @openai/codex-sdk');
  }
}

function normalizeSandboxMode(value) {
  return SANDBOX_MODES[value] || 'workspace-write';
}

function isPackagedAsarPath(value) {
  return typeof value === 'string' && value.includes('.asar');
}

function resolveExistingDirectory(candidate) {
  if (!candidate || !String(candidate).trim()) return null;
  const resolved = path.resolve(String(candidate).trim());

  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch (_) {
    return null;
  }

  return null;
}

function defaultCodexWorkingDirectory() {
  const cwd = process.cwd && process.cwd();
  const home = os.homedir();
  const candidates = [
    process.env.Cohira_CODEX_WORKDIR,
    cwd && cwd !== '/' && !isPackagedAsarPath(cwd) ? cwd : null,
    home,
    home ? path.join(home, 'Documents') : null
  ];

  for (const candidate of candidates) {
    const resolved = resolveExistingDirectory(candidate);
    if (resolved && !isPackagedAsarPath(resolved)) {
      return resolved;
    }
  }

  return resolveExistingDirectory(home) || resolveExistingDirectory(__dirname) || '/';
}

function resolveWorkingDirectory(workspace = {}) {
  const configured = workspace.workingDir || workspace.path || workspace.rootPath;
  const candidate = configured && String(configured).trim()
    ? String(configured).trim()
    : defaultCodexWorkingDirectory();

  const resolved = path.resolve(candidate);
  if (isPackagedAsarPath(resolved)) {
    throw wrap(
      new Error(`Codex working directory cannot be inside the packaged app archive: ${resolved}`),
      codes.INVALID_ARGUMENT
    );
  }
  if (!fs.existsSync(resolved)) {
    throw wrap(
      new Error(`Codex working directory does not exist: ${resolved}`),
      codes.INVALID_ARGUMENT
    );
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw wrap(
      new Error(`Codex working directory is not a directory: ${resolved}`),
      codes.INVALID_ARGUMENT
    );
  }
  return resolved;
}

function getSelectedModel(workspace = {}) {
  const model = workspace.model && String(workspace.model).trim();
  return model || undefined;
}

function buildThreadOptions(workspace = {}) {
  const options = {
    workingDirectory: resolveWorkingDirectory(workspace),
    sandboxMode: normalizeSandboxMode(workspace.codexSandbox || 'workspace_write'),
    skipGitRepoCheck: true,
    approvalPolicy: workspace.codexApprovalPolicy || 'never'
  };

  const model = getSelectedModel(workspace);
  if (model) {
    options.model = model;
  }

  if (workspace.codexReasoningEffort) {
    options.modelReasoningEffort = workspace.codexReasoningEffort;
  }

  if (typeof workspace.codexNetworkAccess === 'boolean') {
    options.networkAccessEnabled = workspace.codexNetworkAccess;
  }

  return options;
}

function getThreadSignature(options) {
  return JSON.stringify({
    model: options.model || '',
    sandboxMode: options.sandboxMode,
    workingDirectory: options.workingDirectory,
    skipGitRepoCheck: options.skipGitRepoCheck,
    approvalPolicy: options.approvalPolicy,
    modelReasoningEffort: options.modelReasoningEffort || '',
    networkAccessEnabled: options.networkAccessEnabled
  });
}

function getCodexNativePackageName() {
  const { platform, arch } = process;
  if (platform === 'darwin') return arch === 'arm64' ? '@openai/codex-darwin-arm64' : '@openai/codex-darwin-x64';
  if (platform === 'linux') return arch === 'arm64' ? '@openai/codex-linux-arm64' : '@openai/codex-linux-x64';
  if (platform === 'win32') return arch === 'arm64' ? '@openai/codex-win32-arm64' : '@openai/codex-win32-x64';
  return null;
}

function getCodexTargetTriple() {
  const { platform, arch } = process;
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl';
  if (platform === 'win32') return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  return null;
}

function getPackagedCodexPathOverride() {
  if (!process.resourcesPath) return null;

  const nativePackage = getCodexNativePackageName();
  const targetTriple = getCodexTargetTriple();
  if (!nativePackage || !targetTriple) return null;

  const binaryName = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const candidates = [
    path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      nativePackage,
      'vendor',
      targetTriple,
      'bin',
      binaryName
    ),
    path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      nativePackage,
      'vendor',
      targetTriple,
      'codex',
      binaryName
    )
  ];

  return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
}

async function buildCodexOptions(provider = {}) {
  const codexOptions = {};
  const packagedCodexPath = getPackagedCodexPathOverride();

  if (provider.codexPathOverride) {
    codexOptions.codexPathOverride = provider.codexPathOverride;
  } else if (packagedCodexPath) {
    codexOptions.codexPathOverride = packagedCodexPath;
  } else {
    const executable = await ensureCodexRuntime(provider);
    if (executable) {
      codexOptions.codexPathOverride = executable;
      const helperDir = path.resolve(path.dirname(executable), '..', 'codex-path');
      const pathKey = process.platform === 'win32'
        ? Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'Path'
        : 'PATH';
      codexOptions.env = {
        ...process.env,
        [pathKey]: [helperDir, process.env[pathKey]].filter(Boolean).join(path.delimiter)
      };
    }
  }

  if (codexOptions.codexPathOverride) {
    logger.info({ codexPathOverride: codexOptions.codexPathOverride }, '[CodexAdapter] Using Codex executable override');
  }

  return codexOptions;
}

async function listAvailableModels(provider = {}) {
  const options = await buildCodexOptions(provider);
  let executable = options.codexPathOverride;
  if (!executable) {
    // Development uses the same native npm package resolved by the SDK.
    const { createRequire } = require('node:module');
    const fromCodex = createRequire(require.resolve('@openai/codex/package.json'));
    const nativeRoot = path.dirname(fromCodex.resolve(`${getCodexNativePackageName()}/package.json`));
    const binary = process.platform === 'win32' ? 'codex.exe' : 'codex';
    executable = ['bin', 'codex'].map(dir => path.join(nativeRoot, 'vendor', getCodexTargetTriple(), dir, binary))
      .find(candidate => fs.existsSync(candidate));
    if (!executable) throw new Error('Codex runtime is unavailable. Check the Codex provider configuration.');
  }
  const discoveryEnv = { ...(options.env || process.env) };
  // Match the SDK's execution identity as well as its runtime and login.
  discoveryEnv.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ||= 'codex_sdk_ts';
  const models = await require('./codexModels').listCodexModels({
    executable, env: discoveryEnv, cwd: defaultCodexWorkingDirectory()
  });
  logger.info({ modelCount: models.length, models, executable, bundledRuntimeVersion: CODEX_RUNTIME_VERSION }, '[CodexAdapter] Refreshed Codex model catalog');
  return models;
}

async function createThread(workspaceId, workspace = {}, provider = {}) {
  const Codex = await loadSdk();
  const threadOptions = buildThreadOptions(workspace);
  const signature = getThreadSignature(threadOptions);
  const codexOptions = await buildCodexOptions(provider);

  const codex = new Codex(codexOptions);
  const thread = codex.startThread(threadOptions);

  threadMap.set(workspaceId, {
    threadId: thread.id || null,
    threadHandle: thread,
    signature,
    createdAt: Date.now()
  });

  logger.info({
    workspaceId,
    model: threadOptions.model || '(codex default)',
    sandboxMode: threadOptions.sandboxMode,
    workingDirectory: threadOptions.workingDirectory
  }, '[CodexAdapter] Thread created');

  return thread;
}

async function resumeThread(workspaceId, threadId, workspace = {}, provider = {}) {
  const Codex = await loadSdk();
  const threadOptions = buildThreadOptions(workspace);
  const signature = getThreadSignature(threadOptions);
  const codexOptions = await buildCodexOptions(provider);

  const codex = new Codex(codexOptions);
  const thread = codex.resumeThread(threadId, threadOptions);

  threadMap.set(workspaceId, {
    threadId,
    threadHandle: thread,
    signature,
    resumedAt: Date.now()
  });

  logger.info({ workspaceId, threadId }, '[CodexAdapter] Thread resumed');
  return thread;
}

async function getOrCreateThread(workspaceId, workspace = {}, provider = {}) {
  const threadOptions = buildThreadOptions(workspace);
  const signature = getThreadSignature(threadOptions);
  const cached = threadMap.get(workspaceId);

  if (cached && cached.threadHandle && cached.signature === signature) {
    logger.debug({ workspaceId, threadId: cached.threadId }, '[CodexAdapter] Using cached thread');
    return cached.threadHandle;
  }

  if (workspace.codexThreadId) {
    try {
      return await resumeThread(workspaceId, workspace.codexThreadId, workspace, provider);
    } catch (err) {
      logger.warn({
        workspaceId,
        threadId: workspace.codexThreadId,
        err: err.message
      }, '[CodexAdapter] Failed to resume thread, creating new');
    }
  }

  return createThread(workspaceId, workspace, provider);
}

function getThreadId(workspaceId) {
  const cached = threadMap.get(workspaceId);
  return cached ? cached.threadId : null;
}

function clearThread(workspaceId) {
  threadMap.delete(workspaceId);
  logger.info({ workspaceId }, '[CodexAdapter] Thread cache cleared');
}

function extractReasoning(items = []) {
  return items
    .filter(item => item && item.type === 'reasoning' && item.text)
    .map(item => item.text)
    .join('\n\n');
}

function extractToolCalls(items = []) {
  return items
    .filter(item => isToolItem(item))
    .map(item => codexToolPayload(item));
}

function truncateForUi(value, maxLength = 12000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n\n[truncated ${text.length - maxLength} chars]`;
}

function appendDiff(previous, next) {
  if (!next || next === previous) return '';
  if (!previous) return next;
  return next.startsWith(previous) ? next.slice(previous.length) : '';
}

function rebuildOrderedText(order, values, separator = '') {
  return order
    .map(id => values.get(id))
    .filter(Boolean)
    .join(separator);
}

function isToolItem(item) {
  return item && (
    item.type === 'command_execution' ||
    item.type === 'mcp_tool_call' ||
    item.type === 'web_search' ||
    item.type === 'file_change'
  );
}

function codexToolName(item) {
  if (!item) return 'codex.unknown';
  if (item.type === 'command_execution') return 'codex.command';
  if (item.type === 'mcp_tool_call') return `codex.mcp.${item.server || 'server'}.${item.tool || 'tool'}`;
  if (item.type === 'web_search') return 'codex.web_search';
  if (item.type === 'file_change') return 'codex.file_change';
  return `codex.${item.type || 'unknown'}`;
}

function codexToolArgs(item) {
  if (!item) return {};
  if (item.type === 'command_execution') return { command: item.command || '' };
  if (item.type === 'mcp_tool_call') {
    return {
      server: item.server,
      tool: item.tool,
      arguments: item.arguments
    };
  }
  if (item.type === 'web_search') return { query: item.query || '' };
  if (item.type === 'file_change') return { changes: item.changes || [] };
  return item;
}

function codexToolResult(item) {
  if (!item) return '';

  if (item.type === 'command_execution') {
    const output = item.aggregated_output || '';
    const exitLine = typeof item.exit_code === 'number' ? `\n\n[exit code ${item.exit_code}]` : '';
    const fallback = item.status === 'in_progress'
      ? ''
      : (item.status === 'failed' ? 'Command failed.' : 'Command completed.');
    return truncateForUi(`${output || fallback}${exitLine}`);
  }

  if (item.type === 'mcp_tool_call') {
    if (item.error?.message) return truncateForUi(item.error.message);
    if (item.result !== undefined) return truncateForUi(item.result);
    return '';
  }

  if (item.type === 'web_search') {
    return truncateForUi(`Web search: ${item.query || ''}`);
  }

  if (item.type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const lines = changes.map(change => `${change.kind || 'update'} ${change.path || ''}`.trim());
    return truncateForUi(lines.join('\n') || `File change ${item.status || 'completed'}`);
  }

  return truncateForUi(item);
}

function codexToolStatus(item) {
  if (!item) return 'completed';
  if (item.status === 'failed') return 'failed';
  if (item.status === 'in_progress') return 'in-progress';
  return 'completed';
}

function codexToolPayload(item) {
  return {
    id: item.id || `codex-${Date.now()}`,
    name: codexToolName(item),
    args: codexToolArgs(item),
    status: codexToolStatus(item),
    result: codexToolResult(item),
    error: item.error?.message || (item.type === 'error' ? item.message : null),
    timestamp: Date.now()
  };
}

function todoStatusText(item) {
  const items = Array.isArray(item?.items) ? item.items : [];
  if (!items.length) return '';
  const completed = items.filter(todo => todo.completed).length;
  return `Codex plan: ${completed}/${items.length} complete`;
}

function emitCodexEvent(options, event, state) {
  if (typeof options.onCodexEvent === 'function') {
    options.onCodexEvent(event, state);
  }
}

async function runPromptBuffered(workspaceId, thread, prompt, options = {}) {
  const sinceMs = Date.now();
  const turn = await thread.run(prompt, { signal: options.signal });
  const cached = threadMap.get(workspaceId);
  if (cached) {
    cached.threadId = thread.id || cached.threadId || null;
  }

  const content = turn.finalResponse || '';
  const reasoning = extractReasoning(turn.items);
  const toolCalls = extractToolCalls(turn.items);

  logger.info({
    workspaceId,
    threadId: thread.id,
    contentLength: content.length,
    itemCount: Array.isArray(turn.items) ? turn.items.length : 0,
    toolCallCount: toolCalls.length,
    streaming: false
  }, '[CodexAdapter] Prompt complete');

  return {
    content,
    reasoning,
    toolCalls,
    citations: [],
    usage: turn.usage || null,
    responseTelemetry: await readResponseTelemetry(thread.id, sinceMs),
    done: true
  };
}

async function runPromptStreamed(workspaceId, thread, prompt, options = {}) {
  const sinceMs = Date.now();
  const streamed = await thread.runStreamed(prompt, { signal: options.signal });
  const state = {
    content: '',
    reasoning: '',
    usage: null,
    items: [],
    agentMessageOrder: [],
    reasoningOrder: [],
    agentMessages: new Map(),
    reasoningMessages: new Map(),
    itemsById: new Map(),
    itemOrder: [],
    startedToolIds: new Set(),
    completedToolIds: new Set()
  };

  const upsertItem = (item) => {
    if (!item || !item.id) return;
    if (!state.itemsById.has(item.id)) state.itemOrder.push(item.id);
    state.itemsById.set(item.id, item);
    state.items = state.itemOrder.map(id => state.itemsById.get(id)).filter(Boolean);
  };

  const processTextItem = (item, completedItem) => {
    if (!item || !item.id) return;

    if (item.type === 'agent_message') {
      if (!state.agentMessages.has(item.id)) state.agentMessageOrder.push(item.id);
      const previous = state.agentMessages.get(item.id) || '';
      const next = item.text || '';
      const delta = appendDiff(previous, next);
      state.agentMessages.set(item.id, next);
      state.content = rebuildOrderedText(state.agentMessageOrder, state.agentMessages);
      if (delta) emitCodexEvent(options, { type: 'text.delta', delta, content: state.content, item, completedItem }, state);
      return;
    }

    if (item.type === 'reasoning') {
      if (!state.reasoningMessages.has(item.id)) state.reasoningOrder.push(item.id);
      const previous = state.reasoningMessages.get(item.id) || '';
      const next = item.text || '';
      const delta = appendDiff(previous, next);
      state.reasoningMessages.set(item.id, next);
      state.reasoning = rebuildOrderedText(state.reasoningOrder, state.reasoningMessages, '\n\n');
      if (delta) emitCodexEvent(options, { type: 'reasoning.delta', delta, reasoning: state.reasoning, item, completedItem }, state);
    }
  };

  const processToolItem = (item, phase) => {
    if (!isToolItem(item)) return;

    const payload = codexToolPayload(item);
    if (!state.startedToolIds.has(payload.id)) {
      state.startedToolIds.add(payload.id);
      emitCodexEvent(options, { type: 'tool.started', tool: payload, item }, state);
    }

    if (phase === 'completed' || item.status === 'completed' || item.status === 'failed') {
      if (state.completedToolIds.has(payload.id)) return;
      state.completedToolIds.add(payload.id);
      emitCodexEvent(options, { type: 'tool.completed', tool: payload, item }, state);
    } else if (phase === 'updated') {
      emitCodexEvent(options, { type: 'tool.updated', tool: payload, item }, state);
    }
  };

  for await (const event of streamed.events) {
    if (!event || !event.type) continue;

    if (event.type === 'thread.started') {
      const cached = threadMap.get(workspaceId);
      if (cached) cached.threadId = event.thread_id || cached.threadId || null;
      emitCodexEvent(options, { type: 'thread.started', threadId: event.thread_id }, state);
      continue;
    }

    if (event.type === 'turn.started') {
      emitCodexEvent(options, { type: 'turn.started' }, state);
      continue;
    }

    if (event.type === 'turn.completed') {
      state.usage = event.usage || null;
      emitCodexEvent(options, { type: 'turn.completed', usage: state.usage }, state);
      continue;
    }

    if (event.type === 'turn.failed') {
      const message = event.error?.message || 'Codex turn failed';
      emitCodexEvent(options, { type: 'error', message }, state);
      throw new Error(message);
    }

    if (event.type === 'error') {
      const message = event.message || 'Codex stream failed';
      emitCodexEvent(options, { type: 'error', message }, state);
      throw new Error(message);
    }

    if (event.item) {
      upsertItem(event.item);
      processTextItem(event.item, event.type === 'item.completed');

      if (event.item.type === 'todo_list') {
        const message = todoStatusText(event.item);
        if (message) emitCodexEvent(options, { type: 'status', message, item: event.item }, state);
      } else if (event.item.type === 'error') {
        emitCodexEvent(options, { type: 'error', message: event.item.message || 'Codex item error', item: event.item }, state);
      } else if (isToolItem(event.item)) {
        const phase = event.type === 'item.completed'
          ? 'completed'
          : (event.type === 'item.updated' ? 'updated' : 'started');
        processToolItem(event.item, phase);
      }
    }
  }

  const cached = threadMap.get(workspaceId);
  if (cached) {
    cached.threadId = thread.id || cached.threadId || null;
  }

  const toolCalls = extractToolCalls(state.items);

  logger.info({
    workspaceId,
    threadId: thread.id || cached?.threadId || null,
    contentLength: state.content.length,
    itemCount: state.items.length,
    toolCallCount: toolCalls.length,
    streaming: true
  }, '[CodexAdapter] Prompt complete');

  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls,
    citations: [],
    usage: state.usage,
    responseTelemetry: await readResponseTelemetry(thread.id, sinceMs),
    done: true
  };
}

async function readResponseTelemetry(threadId, sinceMs) {
  try { return await require('./codexResponseTelemetry').readResponseTelemetry(threadId, { sinceMs }); }
  catch (error) {
    logger.warn({ err: error.message }, '[CodexAdapter] Response timing unavailable; preserving reported token count');
    return null;
  }
}

async function runPrompt(workspaceId, thread, prompt, options = {}) {
  if (!thread || typeof thread.run !== 'function') {
    throw wrap(new Error('Invalid Codex thread handle'), codes.INVALID_ARGUMENT);
  }

  logger.info({ workspaceId, promptLength: prompt.length }, '[CodexAdapter] Running prompt');

  try {
    if (typeof thread.runStreamed === 'function') {
      return await runPromptStreamed(workspaceId, thread, prompt, options);
    }
    return await runPromptBuffered(workspaceId, thread, prompt, options);
  } catch (err) {
    logger.error({ workspaceId, err: err.message }, '[CodexAdapter] Prompt execution failed');
    throw wrap(err, codes.PROVIDER_ERROR, 'Codex SDK execution failed');
  }
}

async function callCodexProvider(prompt, context, workspace, provider, options = {}) {
  const workspaceId = workspace.id;

  logger.info({
    workspaceId,
    hasThreadId: !!workspace.codexThreadId,
    model: getSelectedModel(workspace) || '(codex default)',
    sandboxMode: normalizeSandboxMode(workspace.codexSandbox || 'workspace_write'),
    workingDirectory: workspace.workingDir || '(fallback)'
  }, '[CodexAdapter] callCodexProvider START');

  const thread = await getOrCreateThread(workspaceId, workspace, provider);
  options.signal?.throwIfAborted();
  const response = await runPrompt(workspaceId, thread, prompt, options);

  const newThreadId = getThreadId(workspaceId);
  if (newThreadId && newThreadId !== workspace.codexThreadId) {
    response._codexThreadId = newThreadId;
  }

  return response;
}

module.exports = {
  listAvailableModels,
  callCodexProvider,
  createThread,
  resumeThread,
  getOrCreateThread,
  getThreadId,
  clearThread,
  runPrompt,
  normalizeSandboxMode,
  buildThreadOptions,
  defaultCodexWorkingDirectory
};
