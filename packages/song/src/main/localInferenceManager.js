/**
 * @file localInferenceManager.js
 * @description Starts and monitors Cohira-managed local inference runtimes.
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { logger } = require('./logger');
const localModelCatalog = require('./localModelCatalog');

const DEFAULT_PORTS = {
  mlx: 8080,
  vllm: 8000,
  llama: 8091
};

const PLATFORM_KEY = `${process.platform}-${process.arch}`;

const runtimes = new Map();
let activeRuntimeKey = null;

function activeRuntime() {
  return activeRuntimeKey ? runtimes.get(activeRuntimeKey) || null : null;
}

function setActiveRuntime(key, state) {
  activeRuntimeKey = key;
  runtimes.set(key, state);
}

function normalizeBackend(value) {
  const backend = String(value || '').trim().toLowerCase();
  if (backend === 'mlx' || backend === 'vllm' || backend === 'llama') return backend;
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'mlx';
  return 'vllm';
}

function defaultCommandForBackend(backend) {
  if (backend === 'mlx') return 'mlx_lm.server';
  if (backend === 'vllm') return 'vllm';
  return 'llama-server';
}

function endpointFor(port) {
  return `http://127.0.0.1:${port}`;
}

function isLocalPath(value) {
  if (!value || typeof value !== 'string') return false;
  return value.startsWith('/') || value.startsWith('~') || value.startsWith('.') || path.win32.isAbsolute(value);
}

function expandHome(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))) return path.join(os.homedir(), value.slice(2));
  return value;
}

function appRootDir() {
  return path.resolve(__dirname, '..', '..');
}

function bundledToolsRoots() {
  return [
    process.env.Cohira_BUNDLED_TOOLS_DIR,
    process.resourcesPath ? path.join(process.resourcesPath, 'bundled-tools') : '',
    path.join(appRootDir(), 'bundled-tools')
  ].filter(Boolean);
}

function executableName(command) {
  const base = path.basename(command || '');
  return process.platform === 'win32' && !base.toLowerCase().endsWith('.exe')
    ? `${base}.exe`
    : base;
}

function executableFileExists(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function bundledToolCandidates(command, backend) {
  if (backend !== 'llama') return [];

  const name = executableName(command || defaultCommandForBackend(backend));
  return bundledToolsRoots().flatMap(root => [
    path.join(root, 'llama.cpp', PLATFORM_KEY, name),
    path.join(root, 'llama.cpp', PLATFORM_KEY, 'bin', name),
    path.join(root, 'llama', PLATFORM_KEY, name),
    path.join(root, 'llama', PLATFORM_KEY, 'bin', name),
    path.join(root, PLATFORM_KEY, name),
    path.join(root, name)
  ]);
}

function resolveBundledCommand(command, backend) {
  for (const candidate of bundledToolCandidates(command, backend)) {
    if (executableFileExists(candidate)) {
      return { ok: true, path: candidate, source: 'bundled' };
    }
  }
  return { ok: false, path: '', source: '' };
}

function configuredModel(workspace) {
  return workspace.localInferenceModel || workspace.model || '';
}

function activeModelSlot(workspace) {
  if (!workspace || !Array.isArray(workspace.modelSlots)) return null;
  return workspace.modelSlots.find(slot => slot && slot.id === workspace.activeModelSlotId)
    || workspace.modelSlots[0]
    || null;
}

function displayModelId(model) {
  if (!model) return '';
  if (!isLocalPath(model)) return model;
  const expanded = expandHome(model);
  return path.basename(expanded).replace(/\.(gguf|safetensors|bin)$/i, '') || expanded;
}

function requestModelId(config) {
  if (config.backend === 'llama') return displayModelId(config.model);
  return config.model;
}

function catalogEntryForModel(workspace, model) {
  if (!model || !isLocalPath(model)) return null;
  const roots = workspace?.localModelDiscoveryRoot ? [workspace.localModelDiscoveryRoot] : undefined;
  try {
    return localModelCatalog.findLocalModelByPath(model, { roots });
  } catch (err) {
    logger.warn({ err: err.message, model }, '[LocalInference] failed to resolve local model catalog entry');
    return null;
  }
}

function buildConfig(workspace, provider = {}) {
  const model = configuredModel(workspace);
  const slot = activeModelSlot(workspace);
  const catalogEntry = catalogEntryForModel(workspace, model);
  const slotBackend = slot?.provider === 'cohira-local' && slot.model === model
    ? slot.localInferenceBackend
    : '';
  const backend = normalizeBackend(
    slotBackend ||
    catalogEntry?.backend ||
    workspace.localInferenceBackend ||
    provider.localInferenceBackend
  );
  const port = Number(workspace.localInferencePort || provider.localInferencePort || DEFAULT_PORTS[backend]);
  const command = workspace.localInferenceCommand || provider.localInferenceCommand || defaultCommandForBackend(backend);
  const endpoint = endpointFor(port);

  const config = {
    backend,
    format: slot?.localInferenceFormat || catalogEntry?.format || '',
    supportedBackends: slot?.supportedBackends || catalogEntry?.supportedBackends || [],
    port,
    endpoint,
    command,
    model,
    modelId: displayModelId(model),
    requestModel: null,
    tokenizer: workspace.localInferenceTokenizer || slot?.localInferenceTokenizer || catalogEntry?.tokenizer || '',
    contextSize: Number(workspace.numCtx || workspace.localInferenceContextSize || 0),
    maxTokens: Number(workspace.maxTokens || 0),
    gpuMemoryUtilization: workspace.localInferenceGpuMemoryUtilization,
    dtype: workspace.localInferenceDtype,
    tensorParallelSize: workspace.localInferenceTensorParallelSize,
    chatTemplateArgs: workspace.localInferenceChatTemplateArgs,
    gpuLayers: workspace.localInferenceGpuLayers,
    threads: workspace.localInferenceThreads
  };
  config.requestModel = requestModelId(config);
  return config;
}

function validateConfig(config) {
  if (!config.model) {
    throw new Error('Cohira Local requires a model path or Hugging Face repo ID.');
  }

  if (isLocalPath(config.model)) {
    const expanded = expandHome(config.model);
    if (!fs.existsSync(expanded)) {
      throw new Error(`Local model path does not exist: ${expanded}`);
    }
  }

  if (config.backend === 'mlx' && !(process.platform === 'darwin' && process.arch === 'arm64')) {
    throw new Error('MLX backend requires macOS on Apple Silicon.');
  }

  if (config.format && Array.isArray(config.supportedBackends) && config.supportedBackends.length > 0 &&
      !config.supportedBackends.includes(config.backend)) {
    throw new Error(`Model format ${config.format} is not configured for the ${config.backend} backend. Supported backends: ${config.supportedBackends.join(', ')}.`);
  }

  if (config.chatTemplateArgs) {
    try {
      JSON.parse(config.chatTemplateArgs);
    } catch (err) {
      throw new Error(`Template Args must be valid JSON: ${err.message}`);
    }
  }
}

function runtimeSignature(config) {
  return JSON.stringify({
    backend: config.backend,
    command: config.command,
    format: config.format,
    model: config.model,
    tokenizer: config.tokenizer,
    port: config.port,
    contextSize: config.contextSize,
    gpuMemoryUtilization: config.gpuMemoryUtilization,
    dtype: config.dtype,
    tensorParallelSize: config.tensorParallelSize,
    chatTemplateArgs: config.chatTemplateArgs,
    gpuLayers: config.gpuLayers,
    threads: config.threads
  });
}

function buildArgs(config) {
  if (config.backend === 'mlx') {
    const args = ['--model', config.model, '--host', '127.0.0.1', '--port', String(config.port)];
    if (config.maxTokens > 0) args.push('--max-tokens', String(config.maxTokens));
    if (config.chatTemplateArgs) args.push('--chat-template-args', String(config.chatTemplateArgs));
    return args;
  }

  if (config.backend === 'vllm') {
    const args = ['serve', config.model, '--host', '127.0.0.1', '--port', String(config.port)];
    if (config.format === 'gguf') {
      args.push('--load-format', 'gguf');
      if (config.tokenizer) args.push('--tokenizer', config.tokenizer);
    }
    if (config.contextSize > 0) args.push('--max-model-len', String(config.contextSize));
    if (config.dtype) args.push('--dtype', String(config.dtype));
    if (config.gpuMemoryUtilization) args.push('--gpu-memory-utilization', String(config.gpuMemoryUtilization));
    if (config.tensorParallelSize) args.push('--tensor-parallel-size', String(config.tensorParallelSize));
    return args;
  }

  const args = ['-m', expandHome(config.model), '--host', '127.0.0.1', '--port', String(config.port)];
  if (config.contextSize > 0) args.push('-c', String(config.contextSize));
  if (config.gpuLayers !== undefined && config.gpuLayers !== '') args.push('--n-gpu-layers', String(config.gpuLayers));
  if (config.threads !== undefined && config.threads !== '') args.push('--threads', String(config.threads));
  return args;
}

function buildRuntimeEnv() {
  const commonPaths = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(os.homedir(), '.local/bin'),
    path.join(os.homedir(), 'Library/Python/3.11/bin'),
    path.join(os.homedir(), 'Library/Python/3.12/bin'),
    path.join(os.homedir(), 'Library/Python/3.13/bin')
  ];
  const existingPath = process.env.PATH || '';
  return {
    ...process.env,
    PATH: [...commonPaths, existingPath].filter(Boolean).join(path.delimiter)
  };
}

function commandExists(command, backend = '') {
  if (!command) return { ok: false, path: '', error: 'No command configured' };

  if (command.includes('/') || (process.platform === 'win32' && command.includes('\\')) || command.startsWith('.')) {
    const expanded = expandHome(command);
    try {
      fs.accessSync(expanded, fs.constants.X_OK);
      return { ok: true, path: expanded, source: 'configured' };
    } catch (err) {
      return { ok: false, path: expanded, source: 'configured', error: err.message };
    }
  }

  const bundled = resolveBundledCommand(command, backend);
  if (bundled.ok) return bundled;

  const result = process.platform === 'win32'
    ? spawnSync('where.exe', [command], { env: buildRuntimeEnv(), encoding: 'utf8', windowsHide: true })
    : spawnSync('/bin/sh', ['-lc', `command -v ${JSON.stringify(command)}`], {
    env: buildRuntimeEnv(),
    encoding: 'utf8'
  });
  const resolved = (result.stdout || '').trim().split('\n')[0] || '';
  return {
    ok: result.status === 0 && !!resolved,
    path: resolved,
    source: resolved ? 'path' : '',
    error: result.status === 0 ? '' : (result.error?.message || result.stderr || `${command} was not found on PATH`).trim()
  };
}

function installHint(backend) {
  if (backend === 'mlx') {
    return 'Install MLX LM with: python3 -m pip install -U mlx-lm';
  }
  if (backend === 'vllm') {
    return 'Install vLLM in your NVIDIA Python environment and set Runtime Command to its vllm executable.';
  }
  return 'Install llama.cpp with llama-server on PATH, for example: brew install llama.cpp, or bundle llama-server under bundled-tools/llama.cpp/darwin-arm64/.';
}

function checkRequirements(workspace, provider = {}) {
  const config = buildConfig(workspace, provider);
  const command = commandExists(config.command, config.backend);
  let platformOk = true;
  let platformMessage = '';

  if (config.backend === 'mlx' && !(process.platform === 'darwin' && process.arch === 'arm64')) {
    platformOk = false;
    platformMessage = 'MLX requires macOS on Apple Silicon.';
  }

  let modelOk = !!config.model;
  let modelMessage = modelOk ? '' : 'No model path or Hugging Face repo ID configured.';
  if (modelOk && isLocalPath(config.model)) {
    const expanded = expandHome(config.model);
    modelOk = fs.existsSync(expanded);
    modelMessage = modelOk ? '' : `Local model path does not exist: ${expanded}`;
  }

  let templateArgsOk = true;
  let templateArgsMessage = '';
  if (config.chatTemplateArgs) {
    try {
      JSON.parse(config.chatTemplateArgs);
    } catch (err) {
      templateArgsOk = false;
      templateArgsMessage = `Template Args must be valid JSON: ${err.message}`;
    }
  }

  return {
    ok: command.ok && platformOk && modelOk && templateArgsOk,
    backend: config.backend,
    format: config.format,
    supportedBackends: config.supportedBackends,
    command: config.command,
    commandPath: command.path,
    commandSource: command.source || '',
    commandOk: command.ok,
    model: config.model,
    tokenizer: config.tokenizer,
    modelOk,
    templateArgsOk,
    platformOk,
    endpoint: config.endpoint,
    installHint: installHint(config.backend),
    errors: [
      command.ok ? '' : `${config.command} is not available. ${installHint(config.backend)}`,
      platformMessage,
      modelMessage,
      templateArgsMessage
    ].filter(Boolean)
  };
}

function httpGetJson(url, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      timeout: timeoutMs
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function httpPostJson(url, body, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const bodyStr = JSON.stringify(body);
    const req = client.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 1000)}`));
          return;
        }
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
    req.end(bodyStr);
  });
}

async function isHealthy(endpoint) {
  try {
    await httpGetJson(new URL('/v1/models', endpoint).toString(), 1500);
    return true;
  } catch (_) {
    return false;
  }
}

async function waitForHealthy(endpoint, processRef, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (processRef && processRef._songStartError) {
      throw processRef._songStartError;
    }
    if (processRef && processRef.exitCode !== null) {
      throw new Error(`Local inference process exited with code ${processRef.exitCode}`);
    }
    if (await isHealthy(endpoint)) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for local inference server at ${endpoint}`);
}

async function ensureRunning(workspace, provider) {
  const config = buildConfig(workspace, provider);
  validateConfig(config);
  const requirements = checkRequirements(workspace, provider);
  if (!requirements.ok) {
    throw new Error(requirements.errors.join(' '));
  }

  const signature = runtimeSignature(config);
  const existingRuntime = runtimes.get(signature);
  if (existingRuntime && existingRuntime.proc && existingRuntime.proc.exitCode === null) {
    if (await isHealthy(existingRuntime.endpoint)) {
      activeRuntimeKey = signature;
      return { endpoint: existingRuntime.endpoint, model: existingRuntime.requestModel, backend: existingRuntime.backend };
    }
  }

  await stop();

  const args = buildArgs(config);
  const runtimeCommand = requirements.commandPath || config.command;
  logger.info({
    backend: config.backend,
    command: runtimeCommand,
    configuredCommand: config.command,
    commandSource: requirements.commandSource,
    args,
    endpoint: config.endpoint,
    model: config.model
  }, '[LocalInference] Starting managed runtime');

  const proc = spawn(runtimeCommand, args, {
    cwd: workspace.workingDir || os.homedir(),
    env: buildRuntimeEnv(),
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const state = {
    signature,
    proc,
    endpoint: config.endpoint,
    model: config.model,
    modelId: config.modelId,
    requestModel: config.requestModel,
    backend: config.backend,
    command: runtimeCommand,
    configuredCommand: config.command,
    commandSource: requirements.commandSource,
    args,
    startedAt: Date.now(),
    status: 'starting',
    lastError: null
  };
  setActiveRuntime(signature, state);

  proc.stdout.on('data', chunk => {
    logger.info({ backend: config.backend, output: chunk.toString().trim() }, '[LocalInference] stdout');
  });
  proc.stderr.on('data', chunk => {
    logger.warn({ backend: config.backend, output: chunk.toString().trim() }, '[LocalInference] stderr');
  });
  proc.on('exit', (code, signal) => {
    logger.warn({ backend: config.backend, code, signal }, '[LocalInference] process exited');
    const current = runtimes.get(signature);
    if (current && current.proc === proc) {
      current.status = 'stopped';
      current.exitCode = code;
      current.signal = signal;
    }
  });
  proc.on('error', (err) => {
    logger.error({ backend: config.backend, err: err.message }, '[LocalInference] failed to start');
    proc._songStartError = err;
    const current = runtimes.get(signature);
    if (current && current.proc === proc) {
      current.status = 'error';
      current.lastError = err.message;
    }
  });

  try {
    await waitForHealthy(config.endpoint, proc);
    state.status = 'running';
    return { endpoint: state.endpoint, model: state.requestModel, backend: state.backend };
  } catch (err) {
    state.status = 'error';
    state.lastError = err.message;
    await stop();
    throw err;
  }
}

async function stop() {
  const runtime = activeRuntime();
  if (!runtime || !runtime.proc) {
    activeRuntimeKey = null;
    return { success: true };
  }

  const proc = runtime.proc;
  if (proc.exitCode === null) {
    proc.kill('SIGTERM');
    await new Promise(resolve => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        if (proc.exitCode === null) proc.kill('SIGKILL');
        resolve();
      }, 5000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  runtimes.delete(activeRuntimeKey);
  activeRuntimeKey = null;
  return { success: true };
}

async function getStatus() {
  const runtime = activeRuntime();
  if (!runtime) return { status: 'stopped', healthy: false };
  const healthy = runtime.status === 'running' ? await isHealthy(runtime.endpoint) : false;
  return {
    status: runtime.status,
    healthy,
    backend: runtime.backend,
    endpoint: runtime.endpoint,
    model: runtime.model,
    requestModel: runtime.requestModel,
    command: runtime.command,
    configuredCommand: runtime.configuredCommand,
    commandSource: runtime.commandSource,
    args: runtime.args,
    startedAt: runtime.startedAt,
    exitCode: runtime.exitCode,
    signal: runtime.signal,
    lastError: runtime.lastError,
    runtimes: Array.from(runtimes.values()).map(item => ({
      status: item.status,
      backend: item.backend,
      endpoint: item.endpoint,
      model: item.model,
      requestModel: item.requestModel,
      command: item.command,
      configuredCommand: item.configuredCommand,
      commandSource: item.commandSource,
      startedAt: item.startedAt,
      exitCode: item.exitCode,
      signal: item.signal,
      lastError: item.lastError
    }))
  };
}

async function testRuntime(workspace, provider = {}) {
  const started = await ensureRunning(workspace, provider);
  const response = await httpPostJson(new URL('/v1/chat/completions', started.endpoint).toString(), {
    model: started.model,
    messages: [{ role: 'user', content: 'Reply with exactly: Cohira_LOCAL_TEST_OK' }],
    temperature: 0,
    max_tokens: 64,
    stream: false
  });
  const message = response.choices && response.choices[0] && response.choices[0].message
    ? response.choices[0].message
    : {};
  const content = message.content || '';
  return {
    success: true,
    endpoint: started.endpoint,
    backend: started.backend,
    model: started.model,
    content,
    reasoning: message.reasoning || '',
    finishReason: response.choices && response.choices[0] ? response.choices[0].finish_reason : '',
    usage: response.usage || null,
    rawOk: content.includes('Cohira_LOCAL_TEST_OK')
  };
}

process.once('exit', () => {
  for (const runtime of runtimes.values()) {
    if (runtime && runtime.proc && runtime.proc.exitCode === null) {
      runtime.proc.kill('SIGTERM');
    }
  }
});

module.exports = {
  ensureRunning,
  testRuntime,
  stop,
  getStatus,
  checkRequirements,
  buildConfig,
  defaultCommandForBackend,
  _private: {
    normalizeBackend,
    buildArgs,
    displayModelId,
    requestModelId,
    commandExists,
    bundledToolCandidates,
    resolveBundledCommand
  }
};
