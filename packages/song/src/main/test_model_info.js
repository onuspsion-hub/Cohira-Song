const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'song-model-info-'));
process.env.LOG_DIR = path.join(root, 'logs');

const providers = require('./providers');
const localModelCatalog = require('./localModelCatalog');

function writeGgufFixture(filePath, metadata) {
  // Minimal GGUF v3 header + KV metadata, enough for readGgufMetadata.
  const parts = [];
  const str = value => {
    const bytes = Buffer.from(String(value), 'utf8');
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(bytes.length));
    return Buffer.concat([len, bytes]);
  };
  const kv = (key, value) => {
    const keyBuf = str(key);
    let typeBuf;
    let valueBuf;
    if (typeof value === 'string') {
      typeBuf = Buffer.alloc(4); typeBuf.writeUInt32LE(8);
      valueBuf = str(value);
    } else {
      typeBuf = Buffer.alloc(4); typeBuf.writeUInt32LE(4);
      valueBuf = Buffer.alloc(4); valueBuf.writeUInt32LE(value);
    }
    return Buffer.concat([keyBuf, typeBuf, valueBuf]);
  };
  const header = Buffer.alloc(24);
  header.write('GGUF', 0, 'ascii');
  header.writeUInt32LE(3, 4);
  header.writeBigUInt64LE(0n, 8);              // tensor count
  header.writeBigUInt64LE(BigInt(metadata.length), 16); // kv count
  parts.push(header);
  metadata.forEach(([key, value]) => parts.push(kv(key, value)));
  fs.writeFileSync(filePath, Buffer.concat(parts));
}

function startServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      endpoint: `http://127.0.0.1:${server.address().port}`
    }));
  });
}

function configureProvider(id, endpoint) {
  providers.updateProvider(id, { endpoint });
}

async function run() {
  // ── Local model catalog: GGUF + transformers config.json ──────────────
  const ggufPath = path.join(root, 'qwen-test.gguf');
  writeGgufFixture(ggufPath, [
    ['general.architecture', 'qwen2'],
    ['qwen2.context_length', 32768],
    ['general.name', 'Test Qwen']
  ]);
  const ggufInfo = localModelCatalog.readLocalModelInfo(ggufPath);
  assert.equal(ggufInfo.contextLength, 32768);
  assert.equal(ggufInfo.family, 'qwen2');

  const modelDir = path.join(root, 'hf-model');
  fs.mkdirSync(modelDir);
  fs.writeFileSync(path.join(modelDir, 'config.json'), JSON.stringify({
    model_type: 'llama',
    max_position_embeddings: 8192,
    architectures: ['LlamaForCausalLM']
  }));
  const dirInfo = localModelCatalog.readLocalModelInfo(modelDir);
  assert.equal(dirInfo.contextLength, 8192);
  assert.equal(dirInfo.family, 'llama');

  const visionDir = path.join(root, 'vl-model');
  fs.mkdirSync(visionDir);
  fs.writeFileSync(path.join(visionDir, 'config.json'), JSON.stringify({
    model_type: 'llava',
    max_position_embeddings: 4096,
    vision_config: { hidden_size: 1024 }
  }));
  const visionInfo = localModelCatalog.readLocalModelInfo(visionDir);
  assert.equal(visionInfo.contextLength, 4096);
  assert.equal(visionInfo.vision, true);

  assert.equal(localModelCatalog.readLocalModelInfo(path.join(root, 'missing')), null);

  // ── Ollama /api/show → context, capabilities, details ────────────────
  const requests = { ollama: 0, lmstudio: 0, llamacpp: 0, vllm: 0, openrouter: 0 };
  const ollamaShow = {
    model_info: {
      'general.architecture': 'qwen2',
      'qwen2.context_length': 131072,
      'clip.vision.projection_dim': 1024
    },
    capabilities: ['completion', 'vision', 'tools', 'thinking'],
    details: { family: 'qwen2', parameter_size: '7.6B', quantization_level: 'Q4_K_M' },
    thinking: { values: [false, 'low', 'high'], default: 'low' }
  };
  const ollama = await startServer((req, res) => {
    requests.ollama++;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/api/show') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ollamaShow));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  configureProvider('ollama', ollama.endpoint);
  const ollamaInfo = await providers.getModelInfo('ollama', 'qwen-vision');
  assert.equal(ollamaInfo.contextLength, 131072);
  assert.equal(ollamaInfo.vision, true);
  assert.equal(ollamaInfo.tools, true);
  assert.equal(ollamaInfo.parameterSize, '7.6B');
  assert.equal(ollamaInfo.quantization, 'Q4_K_M');
  assert.equal(ollamaInfo.family, 'qwen2');
  assert.deepEqual(ollamaInfo.thinking, { values: [false, 'low', 'high'], default: 'low' });
  // Cached: second lookup must not hit the server.
  const ollamaBefore = requests.ollama;
  await providers.getModelInfo('ollama', 'qwen-vision');
  assert.equal(requests.ollama, ollamaBefore);

  // ── LM Studio /api/v0/models ─────────────────────────────────────────
  const lmstudio = await startServer((req, res) => {
    requests.lmstudio++;
    if (req.url === '/api/v0/models/lm-vlm') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'lm-vlm', type: 'vlm', max_context_length: 65536, loaded_context_length: 16384, arch: 'qwen2_vl' }));
      return;
    }
    if (req.url === '/api/v0/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fallback', type: 'llm', max_context_length: 32768 }] }));
      return;
    }
    res.writeHead(404); res.end();
  });
  configureProvider('lmstudio', lmstudio.endpoint);
  const lmInfo = await providers.getModelInfo('lmstudio', 'lm-vlm');
  assert.equal(lmInfo.contextLength, 65536);
  assert.equal(lmInfo.loadedContextLength, 16384);
  assert.equal(lmInfo.vision, true);
  assert.equal(lmInfo.family, 'qwen2_vl');
  const lmFallback = await providers.getModelInfo('lmstudio', 'fallback');
  assert.equal(lmFallback.contextLength, 32768);
  assert.equal(lmFallback.vision, false);

  // ── Llama.cpp /v1/models + /props ────────────────────────────────────
  const llamacpp = await startServer((req, res) => {
    requests.llamacpp++;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'qwen-test', meta: { n_ctx_train: 262144, architecture: 'qwen2' } }] }));
      return;
    }
    if (req.url === '/props') {
      res.end(JSON.stringify({ default_generation_settings: { n_ctx: 4096 } }));
      return;
    }
    res.end('{}');
  });
  configureProvider('llama_cpp', llamacpp.endpoint);
  const llamaInfo = await providers.getModelInfo('llama_cpp', 'qwen-test');
  assert.equal(llamaInfo.contextLength, 262144);
  assert.equal(llamaInfo.loadedContextLength, 4096);
  assert.equal(llamaInfo.family, 'qwen2');

  // ── vLLM /v1/models ──────────────────────────────────────────────────
  const vllm = await startServer((req, res) => {
    requests.vllm++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'vllm-model', max_model_len: 32768, max_tokens: 4096, tools: true, architecture: 'Qwen2ForCausalLM' }] }));
  });
  configureProvider('vllm', vllm.endpoint);
  const vllmInfo = await providers.getModelInfo('vllm', 'vllm-model');
  assert.equal(vllmInfo.contextLength, 32768);
  assert.equal(vllmInfo.maxOutputTokens, 4096);
  assert.equal(vllmInfo.tools, true);
  assert.equal(vllmInfo.vision, null);
  assert.equal(vllmInfo.family, 'Qwen2ForCausalLM');

  // ── OpenRouter /api/v1/models ────────────────────────────────────────
  const openrouter = await startServer((req, res) => {
    requests.openrouter++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [{
        id: 'vendor/model',
        context_length: 128000,
        architecture: { input_modalities: ['text', 'image'], modality: 'text+image->text' },
        supported_parameters: ['temperature', 'tools'],
        top_provider: { max_completion_tokens: 8192 }
      }]
    }));
  });
  configureProvider('openrouter', openrouter.endpoint);
  const orInfo = await providers.getModelInfo('openrouter', 'vendor/model');
  assert.equal(orInfo.contextLength, 128000);
  assert.equal(orInfo.maxOutputTokens, 8192);
  assert.equal(orInfo.vision, true);
  assert.equal(orInfo.tools, true);

  // ── Cohira Local reads local files (no server) ───────────────────────
  const cohiraInfo = await providers.getModelInfo('cohira-local', ggufPath, { roots: [root] });
  assert.equal(cohiraInfo.contextLength, 32768);
  assert.equal(cohiraInfo.family, 'qwen2');

  // ── Graceful failures ────────────────────────────────────────────────
  configureProvider('ollama', 'http://127.0.0.1:1');
  providers.clearModelInfoCache('ollama');
  const failed = await providers.getModelInfo('ollama', 'unreachable');
  assert.equal(failed.contextLength, null);
  assert.ok(failed.error, 'failure must be reported, not thrown');

  await new Promise(resolve => Promise.all([ollama, lmstudio, llamacpp, vllm, openrouter].map(instance =>
    new Promise(done => instance.server.close(done)))).then(resolve));
}

run()
  .then(() => console.log('Model metadata adapters, caching, local catalog, and failure handling passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
