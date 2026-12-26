/**
 * @file localModelCatalog.js
 * @description Discovers local model directories from common desktop model stores.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_ROOTS = process.platform === 'win32'
  ? [path.join(os.homedir(), '.lmstudio', 'models')]
  : [path.join(os.homedir(), '.cache')];

/**
 * Expand the user-facing `~` shorthand before discovery or direct-path lookup.
 *
 * Both Song and Cohira let users paste model paths from shell examples. Keep
 * this helper near the model catalog so all local-model entry points treat
 * `~/...` consistently and do not pass raw tildes to fs APIs.
 */
function expandHome(value) {
  if (!value || typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function pathExists(filePath) {
  try {
    fs.accessSync(filePath);
    return true;
  } catch (_) {
    return false;
  }
}

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
}

function readJsonFileSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * Check binary magic without trusting file names.
 *
 * Hugging Face cache trees frequently contain symlinks, pointer files, blobs,
 * and projector GGUFs in directories that otherwise look like model snapshots.
 * Verifying the GGUF magic avoids advertising files llama.cpp cannot load.
 */
function hasFileMagic(filePath, magic) {
  let descriptor;
  try {
    descriptor = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(magic.length);
    return fs.readSync(descriptor, buffer, 0, buffer.length, 0) === buffer.length &&
      buffer.toString('ascii') === magic;
  } catch (_) {
    return false;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function isFileEntry(directory, entry) {
  if (entry.isFile()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(directory, entry.name)).isFile();
  } catch (_) {
    return false;
  }
}

function fileSizeSafe(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (_) {
    return 0;
  }
}

function isAppleSilicon() {
  return process.platform === 'darwin' && process.arch === 'arm64';
}

function directFiles(dir) {
  return readDirSafe(dir)
    .filter(entry => isFileEntry(dir, entry))
    .map(entry => entry.name);
}

function isProjectorGguf(name) {
  const lower = name.toLowerCase();
  return lower.startsWith('mmproj') || lower.includes('-mmproj') || lower.includes('mmproj-');
}

const GENERATIVE_MODEL_TYPES = new Set([
  'baichuan',
  'bloom',
  'chatglm',
  'command-r',
  'deepseek',
  'deepseek_v2',
  'falcon',
  'gemma',
  'gemma2',
  'gemma3',
  'gpt2',
  'gpt_bigcode',
  'gpt_neox',
  'gptj',
  'granite',
  'internlm',
  'llama',
  'mistral',
  'mixtral',
  'mpt',
  'olmo',
  'phi',
  'phi3',
  'qwen',
  'qwen2',
  'qwen2_moe',
  'qwen3',
  'qwen3_5',
  'qwen3_moe',
  'rwkv',
  'stablelm',
  'starcoder2',
  'yi'
]);

function supportedBackendsFor(format, preferredBackend) {
  if (format === 'gguf') {
    return isAppleSilicon() ? ['llama', 'vllm'] : ['vllm', 'llama'];
  }

  if (preferredBackend === 'mlx') {
    return ['mlx', 'vllm'];
  }

  return ['vllm'];
}

function tokenizerPathFor(dir, files) {
  if (files.includes('tokenizer.json')) return dir;
  return '';
}

function looksLikeGenerativeLanguageModel(directory, files) {
  if (!files.includes('config.json')) return false;
  const config = readJsonFileSafe(path.join(directory, 'config.json'));
  if (!config) return false;

  const modelType = typeof config.model_type === 'string'
    ? config.model_type.toLowerCase()
    : '';
  if (modelType && GENERATIVE_MODEL_TYPES.has(modelType)) return true;

  const architectures = Array.isArray(config.architectures)
    ? config.architectures.filter(item => typeof item === 'string')
    : [];
  return architectures.some(architecture =>
    /(ForCausalLM|LMHeadModel|ForConditionalGeneration)$/i.test(architecture) &&
    !/(Clip|CLIP|Vision|Whisper|Speech|Audio|Image|Segmentation|Classification)/.test(architecture)
  );
}

/**
 * Classify every runnable model represented by a directory.
 *
 * A single folder can contain multiple GGUF variants, so this returns an array
 * instead of the older one-model-per-directory shape. For transformer/MLX
 * snapshots, the directory itself is the model path. For GGUF, each verified
 * `.gguf` file becomes its own selectable model and projector files are skipped.
 */
function classificationWithBackends(classification) {
  if (!classification) return null;
  return {
    ...classification,
    supportedBackends: supportedBackendsFor(classification.format, classification.backend)
  };
}

function classifyModels(dir, files, preferredFile = '') {
  const lowerPath = dir.toLowerCase();
  const ggufs = preferredFile && /\.gguf$/i.test(preferredFile)
    ? preferredFile
    : files.filter(name => /\.gguf$/i.test(name));
  const validGgufs = (Array.isArray(ggufs) ? ggufs : [ggufs])
    .filter(Boolean)
    .filter(name => !isProjectorGguf(name))
    .filter(name => hasFileMagic(path.join(dir, name), 'GGUF'));
  const safetensors = files.filter(name => /\.safetensors$/i.test(name));
  const transformerWeights = files.filter(name => /\.(bin|pt|pth)$/i.test(name));
  const weights = safetensors.length ? safetensors : transformerWeights;
  const hasTokenizer = files.some(name =>
    name === 'tokenizer.json' ||
    name === 'tokenizer.model' ||
    name === 'tokenizer_config.json' ||
    name === 'sentencepiece.bpe.model'
  );

  if (validGgufs.length > 0) {
    return validGgufs.map(gguf => classificationWithBackends({
      backend: isAppleSilicon() ? 'llama' : 'vllm',
      format: 'gguf',
      modelPath: path.join(dir, gguf),
      sizeBytes: fileSizeSafe(path.join(dir, gguf)),
      tokenizer: tokenizerPathFor(dir, files)
    }));
  }

  if (
    weights.length > 0 &&
    files.includes('config.json') &&
    hasTokenizer &&
    looksLikeGenerativeLanguageModel(dir, files)
  ) {
    const prefersMlx = isAppleSilicon();
    const backend = lowerPath.includes('mlx') || prefersMlx ? 'mlx' : 'vllm';
    return [classificationWithBackends({
      backend,
      format: safetensors.length > 0 ? 'safetensors' : 'transformers',
      modelPath: dir,
      sizeBytes: weights.reduce((total, name) => total + fileSizeSafe(path.join(dir, name)), 0),
      tokenizer: tokenizerPathFor(dir, files)
    })];
  }

  return [];
}

/**
 * Backward-compatible single-classification adapter.
 *
 * Some callers still validate a direct path and expect one model entry. New
 * discovery code should use `classifyModels()` so multiple GGUFs are visible.
 */
function classifyModel(dir, files, preferredFile = '') {
  return classifyModels(dir, files, preferredFile)[0] || null;
}

function recommendedTemplateArgs(modelName) {
  if (/qwen3/i.test(modelName)) {
    return '{"enable_thinking":false}';
  }
  return '';
}

/**
 * Build the human-facing model label.
 *
 * The UI should show `owner/repo` for Hugging Face caches, not the physical
 * `models--owner--repo/snapshots/<hash>` path. Loose GGUF files keep the file
 * basename so users can distinguish quantizations that live in one folder.
 */
function labelFor(root, dir, modelPath) {
  const rel = path.relative(root, dir);
  const repositoryDirectory = rel
    .split(path.sep)
    .find(segment => segment.startsWith('models--'));
  if (repositoryDirectory) {
    return repositoryDirectory.slice('models--'.length).replaceAll('--', '/');
  }
  if (modelPath !== dir && /\.gguf$/i.test(modelPath)) {
    return path.basename(modelPath).replace(/\.gguf$/i, '');
  }
  const relativeParts = rel.split(path.sep);
  const hubIndex = relativeParts.findIndex((segment, index) =>
    segment === 'hub' && relativeParts[index - 1] === 'huggingface'
  );
  if (hubIndex >= 0 && relativeParts[hubIndex + 1]) {
    return relativeParts.slice(hubIndex + 1).join(path.sep);
  }
  if (rel && rel !== '.') return rel;
  return path.basename(modelPath || dir);
}

/**
 * Convert a classifier result into the catalog shape consumed by model pickers.
 *
 * `supportedBackends` is intentionally broader than `backend`: the preferred
 * backend is what Song auto-selects, while supported backends let Cohira/Song
 * offer llama.cpp, vLLM, or MLX alternatives without rescanning the filesystem.
 */
function entryForClassification(root, dir, classification) {
  const name = labelFor(root, dir, classification.modelPath);
  return {
    id: classification.modelPath,
    name,
    path: classification.modelPath,
    directory: dir,
    backend: classification.backend,
    supportedBackends: classification.supportedBackends || [classification.backend],
    format: classification.format,
    tokenizer: classification.tokenizer || '',
    source: root.includes('.lmstudio')
      ? 'lmstudio'
      : root.includes(path.join('.cache', 'huggingface', 'hub'))
        ? 'huggingface'
        : path.basename(root) || 'local',
    sizeBytes: classification.sizeBytes,
    templateArgs: recommendedTemplateArgs(name)
  };
}

/**
 * Decide whether discovery should keep walking after a model-like directory.
 *
 * Most model directories are terminal, but Hugging Face cache roots and
 * high-level `.cache` directories can contain many repositories below the first
 * match. Returning true here is what keeps Song's local model list in parity
 * with Cohira instead of stopping after the first discovered snapshot.
 */
function shouldDescendAfterModel(root, directory, entries) {
  if (directory === root) return true;
  if (directory.includes(path.join('.cache', 'huggingface', 'hub'))) return true;
  if (entries.some(entry => entry.isDirectory() && entry.name === 'huggingface')) return true;
  return entries.some(entry => entry.isDirectory() && entry.name.startsWith('models--'));
}

function isHuggingFaceRepositoryDirectory(directory) {
  return path.basename(directory).startsWith('models--');
}

/**
 * Return the snapshot directories that represent the active Hugging Face repo.
 *
 * Hugging Face stores downloaded model revisions under `snapshots/` and points
 * branch names in `refs/` at the preferred revision. Use refs first so the
 * picker tracks what HF considers current; fall back to the newest snapshot
 * when refs are missing or malformed.
 */
function preferredSnapshotDirectories(repositoryDirectory) {
  const snapshotsDirectory = path.join(repositoryDirectory, 'snapshots');
  const snapshotEntries = readDirSafe(snapshotsDirectory)
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(snapshotsDirectory, entry.name));
  if (!snapshotEntries.length) return [];

  const refsDirectory = path.join(repositoryDirectory, 'refs');
  const refs = readDirSafe(refsDirectory)
    .filter(entry => isFileEntry(refsDirectory, entry))
    .map(entry => path.join(refsDirectory, entry.name));
  for (const refPath of refs) {
    try {
      const hash = fs.readFileSync(refPath, 'utf8').trim();
      const snapshot = path.join(snapshotsDirectory, hash);
      if (snapshotEntries.includes(snapshot)) return [snapshot];
    } catch (_) {
      // Ignore malformed refs and fall back to the newest snapshot below.
    }
  }

  return snapshotEntries
    .map(snapshot => {
      try {
        return { snapshot, mtimeMs: fs.statSync(snapshot).mtimeMs };
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, 1)
    .map(entry => entry.snapshot);
}

/**
 * Discover local models below one configured root.
 *
 * The traversal is intentionally bounded and skips cache implementation
 * folders (`blobs`, raw `snapshots`, dot directories) to avoid false positives
 * and runaway scans. Hugging Face repository directories are handled specially
 * so only preferred snapshots are inspected.
 */
function scanRoot(root, options = {}) {
  root = expandHome(root);
  if (!pathExists(root)) return [];

  const maxDepth = Number(options.maxDepth || 7);
  const found = [];
  const seen = new Set();

  function walk(dir, depth) {
    if (depth > maxDepth || seen.has(dir)) return;
    seen.add(dir);

    const entries = readDirSafe(dir);
    const files = entries.filter(entry => isFileEntry(dir, entry)).map(entry => entry.name);
    const classifications = classifyModels(dir, files);

    if (classifications.length) {
      found.push(...classifications.map(classification => entryForClassification(root, dir, classification)));
      if (!shouldDescendAfterModel(root, dir, entries)) return;
    }

    if (isHuggingFaceRepositoryDirectory(dir)) {
      for (const snapshotDirectory of preferredSnapshotDirectories(dir)) {
        walk(snapshotDirectory, depth + 2);
      }
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (
        entry.name === 'blobs' ||
        entry.name === 'snapshots' ||
        entry.name.startsWith('.')
      ) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  }

  walk(root, 0);
  return found;
}

/**
 * Validate a manually-entered model path.
 *
 * Direct paths bypass root scanning, so this reuses the same classifier and
 * magic checks used by discovery. This keeps pasted GGUF/MLX paths from showing
 * as valid unless the runtime can plausibly load them.
 */
function classifyLocalModelPath(modelPath) {
  const expanded = expandHome(modelPath);
  if (!expanded || !pathExists(expanded)) return null;

  const stat = fs.statSync(expanded);
  if (stat.isFile()) {
    const dir = path.dirname(expanded);
    const files = directFiles(dir);
    const classification = classifyModel(dir, files, path.basename(expanded));
    return classification ? entryForClassification(dir, dir, classification) : null;
  }

  if (stat.isDirectory()) {
    const files = directFiles(expanded);
    const classification = classifyModel(expanded, files);
    return classification ? entryForClassification(expanded, expanded, classification) : null;
  }

  return null;
}

/**
 * Return the merged local-model catalog for every configured discovery root.
 */
function listLocalModels(options = {}) {
  const roots = Array.isArray(options.roots) && options.roots.length > 0
    ? options.roots.filter(Boolean).map(expandHome)
    : DEFAULT_ROOTS;
  const models = roots.flatMap(root => scanRoot(root, options));
  models.sort((a, b) => a.name.localeCompare(b.name));
  return models;
}

/**
 * Locate a model by exact path/id, then fall back to direct-path validation.
 *
 * This supports chat/profile selections that were saved before the current
 * discovery root was configured, or models typed directly by an advanced user.
 */
function findLocalModelByPath(modelPath, options = {}) {
  const expanded = expandHome(modelPath);
  if (!expanded) return null;

  const models = listLocalModels(options);
  const found = models.find(model =>
    expandHome(model.path) === expanded ||
    expandHome(model.id) === expanded
  );
  return found || classifyLocalModelPath(expanded);
}

function contextLengthFromConfig(config) {
  if (!config || typeof config !== 'object') return null;
  const candidates = [
    config.max_position_embeddings,
    config.n_positions,
    config.context_length,
    config.max_sequence_length,
    config.seq_length
  ];
  for (const value of candidates) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }
  const textConfig = config.text_config && typeof config.text_config === 'object' ? config.text_config : null;
  return textConfig ? contextLengthFromConfig(textConfig) : null;
}

function configHasVision(config) {
  if (!config || typeof config !== 'object') return null;
  const architectures = Array.isArray(config.architectures) ? config.architectures.join(' ') : '';
  if (/vision|vl\b|multimodal|clip/i.test(architectures) || config.vision_config || config.mm_vision_tower) return true;
  if (config.text_config && typeof config.text_config === 'object') return configHasVision(config.text_config);
  return null;
}

// ------------------------------------------------------------
// Minimal GGUF metadata reader
// ------------------------------------------------------------
// Reads only the header and metadata key/value pairs (no tensor data) so we
// can report context length and architecture without loading the weights.
const GGUF_MAGIC = 'GGUF';
const GGUF_READ_LIMIT = 16 * 1024 * 1024; // metadata header ceiling

function readGgufMetadata(filePath) {
  let descriptor;
  try {
    descriptor = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(descriptor);
    const size = Math.min(stat.size, GGUF_READ_LIMIT);
    if (size < 24) return null;
    const buffer = Buffer.alloc(size);
    fs.readSync(descriptor, buffer, 0, size, 0);
    if (buffer.toString('ascii', 0, 4) !== GGUF_MAGIC) return null;
    let offset = 4;
    const version = buffer.readUInt32LE(offset); offset += 4;
    if (version < 1 || version > 4) return null;
    const tensorCount = version >= 2 ? Number(buffer.readBigUInt64LE(offset)) : buffer.readUInt32LE(offset);
    offset += version >= 2 ? 8 : 4;
    const kvCount = version >= 2 ? Number(buffer.readBigUInt64LE(offset)) : buffer.readUInt32LE(offset);
    offset += version >= 2 ? 8 : 4;
    if (!Number.isFinite(kvCount) || kvCount < 0 || kvCount > 100000) return null;

    const readString = () => {
      if (offset + 8 > buffer.length) throw new Error('truncated');
      const length = Number(buffer.readBigUInt64LE(offset)); offset += 8;
      if (length < 0 || offset + length > buffer.length) throw new Error('truncated');
      const value = buffer.toString('utf8', offset, offset + length);
      offset += length;
      return value;
    };
    const skipValue = (type) => {
      switch (type) {
        case 0: offset += 1; break;                 // UINT8
        case 1: offset += 1; break;                 // INT8
        case 2: offset += 2; break;                 // UINT16
        case 3: offset += 2; break;                 // INT16
        case 4: offset += 4; break;                 // UINT32
        case 5: offset += 4; break;                 // INT32
        case 6: offset += 4; break;                 // FLOAT32
        case 7: offset += 1; break;                 // BOOL
        case 8: readString(); break;                // STRING
        case 9: {                                   // ARRAY
          const itemType = buffer.readUInt32LE(offset); offset += 4;
          const count = Number(buffer.readBigUInt64LE(offset)); offset += 8;
          for (let i = 0; i < count; i++) skipValue(itemType);
          break;
        }
        case 10: offset += 8; break;                // UINT64
        case 11: offset += 8; break;                // INT64
        case 12: offset += 8; break;                // FLOAT64
        default: throw new Error('unknown type');
      }
      if (offset > buffer.length) throw new Error('truncated');
    };
    const readValue = (type) => {
      switch (type) {
        case 4: { const v = buffer.readUInt32LE(offset); offset += 4; return v; }
        case 5: { const v = buffer.readInt32LE(offset); offset += 4; return v; }
        case 6: { const v = buffer.readFloatLE(offset); offset += 4; return v; }
        case 0: { const v = buffer.readUInt8(offset); offset += 1; return v; }
        case 10: { const v = Number(buffer.readBigUInt64LE(offset)); offset += 8; return v; }
        case 8: return readString();
        case 9: {
          const itemType = buffer.readUInt32LE(offset); offset += 4;
          const count = Number(buffer.readBigUInt64LE(offset)); offset += 8;
          for (let i = 0; i < count; i++) skipValue(itemType);
          return undefined;
        }
        default:
          skipValue(type);
          return undefined;
      }
    };

    const metadata = {};
    for (let i = 0; i < kvCount; i++) {
      if (offset + 8 > buffer.length) break;
      const key = readString();
      if (offset + 4 > buffer.length) break;
      const type = buffer.readUInt32LE(offset); offset += 4;
      const value = readValue(type);
      if (value !== undefined) metadata[key] = value;
    }
    return metadata;
  } catch (_) {
    return null;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch (_) {}
    }
  }
}

function infoFromGgufMetadata(metadata) {
  if (!metadata) return {};
  const architecture = typeof metadata['general.architecture'] === 'string'
    ? metadata['general.architecture']
    : '';
  let contextLength = architecture ? Number(metadata[`${architecture}.context_length`]) : NaN;
  if (!Number.isFinite(contextLength) || contextLength <= 0) {
    const key = Object.keys(metadata).find(name => /\.context_length$/.test(name));
    contextLength = key ? Number(metadata[key]) : NaN;
  }
  const name = typeof metadata['general.name'] === 'string' ? metadata['general.name'] : null;
  return {
    contextLength: Number.isFinite(contextLength) && contextLength > 0 ? contextLength : null,
    family: architecture || null,
    name
  };
}

/**
 * Read static metadata (context length, vision hint, family) for a local model
 * path without starting the runtime. Returns null when nothing can be read.
 */
function readLocalModelInfo(modelPath, options = {}) {
  const entry = findLocalModelByPath(modelPath, options) || {};
  const expanded = expandHome(modelPath);
  if (!expanded) return null;
  const resolvedPath = entry.path && pathExists(entry.path) ? entry.path : expanded;
  if (!pathExists(resolvedPath)) return null;

  let stat;
  try { stat = fs.statSync(resolvedPath); } catch (_) { return null; }
  if (stat.isFile()) {
    if (/\.gguf$/i.test(resolvedPath)) {
      const info = infoFromGgufMetadata(readGgufMetadata(resolvedPath));
      return {
        contextLength: info.contextLength ?? null,
        vision: null,
        family: info.family ?? null
      };
    }
    return null;
  }
  if (!stat.isDirectory()) return null;

  const config = readJsonFileSafe(path.join(resolvedPath, 'config.json'));
  if (!config) {
    const ggufs = directFiles(resolvedPath).filter(name => /\.gguf$/i.test(name) && !isProjectorGguf(name));
    const first = ggufs.map(name => readGgufMetadata(path.join(resolvedPath, name))).find(Boolean);
    const info = infoFromGgufMetadata(first);
    return info.contextLength != null ? { contextLength: info.contextLength, vision: null, family: info.family ?? null } : null;
  }
  return {
    contextLength: contextLengthFromConfig(config),
    vision: configHasVision(config),
    family: typeof config.model_type === 'string' ? config.model_type : null
  };
}

module.exports = {
  listLocalModels,
  findLocalModelByPath,
  readLocalModelInfo,
  _private: {
    scanRoot,
    classifyModels,
    classifyModel,
    classifyLocalModelPath,
    recommendedTemplateArgs,
    directFiles,
    readGgufMetadata,
    contextLengthFromConfig
  }
};
