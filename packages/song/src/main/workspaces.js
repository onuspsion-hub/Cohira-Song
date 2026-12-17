/**
 * @file Workspace management.
 * @description Isolated workspace containers for organizing
 * conversations, documents, and settings.
 */

// ============================================

const fs   = require('fs');
const path = require('path');
const { logger } = require('./logger');
const { codes, result, wrap, isErrorResult } = require('./errorCodes');
const systemPrompt = require('./systemPrompt');

// UUID generation (built-in fallback if uuid not available)
let uuid;
try {
  uuid = require('uuid');
} catch (e) {
  // Simple UUID v4 alternative
  uuid = { v4: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  }) };
}

const providers = require('./providers');

// ============================================
// WORKSPACE STATE
// ============================================

const workspaces = new Map();
const CURRENT_WORKSPACE_SCHEMA_VERSION = 2;

// Default workspace configuration
const DEFAULT_WORKSPACE_CONFIG = {
  provider: 'ollama',
  model: '',
  modelSlots: [],
  activeModelSlotId: null,
  chatMode: 'chat',
  temperature: 0.5,
  maxTokens: 4096,
  numCtx: 65536,
  historyFraction: 50,  // % of numCtx kept as the working conversation window (1-100)
  topK: 40,
  topP: 0.9,
  frequencyPenalty: 0,
  presencePenalty: 0,
  tools: [],
  embeddings: 'local',
  vectorDb: 'lancedb',
  similarityThreshold: 0.25,
  topN: 4,
  historyLimit: 20,
  workingDir: null,
  systemPrompt: '',
  systemPromptOverride: false,
  queryRefusalResponse: 'I cannot find relevant information in the documents to answer this question.',
  showReasoning: false,
  streamEnabled: true,
  allowRemoteImages: false,
  reasoningDisplayMode: 'expanded',
  contextDisplay: false,
  conversationSummary: null,  // Rolling summary of pruned history (survives restart)
  activeToolId: null,  // External tool bound to this workspace (per-tab tool)
  modelGenSettings: null,  // { [providerId]: { [model]: { temperature, maxTokens, numCtx, topP, topK, frequencyPenalty, presencePenalty } } }
  ragMode: 'rag',  // 'off' | 'full' | 'rag' | 'summary'
  codexThreadId: null,
  codexSandbox: 'workspace_write',
  localInferenceBackend: process.platform === 'darwin' && process.arch === 'arm64' ? 'mlx' : 'vllm',
  localModelDiscoveryRoot: null,
  localInferenceModel: '',
  localInferenceTokenizer: '',
  localInferenceCommand: '',
  localInferencePort: process.platform === 'darwin' && process.arch === 'arm64' ? 8080 : 8000,
  localInferenceGpuMemoryUtilization: '',
  localInferenceDtype: '',
  localInferenceTensorParallelSize: '',
  localInferenceChatTemplateArgs: '',
  localInferenceGpuLayers: '',
  localInferenceThreads: '',
  createdAt: null,
  updatedAt: null
};

// ============================================
// DISK PERSISTENCE
// ============================================

let dataFilePath = null;
let saveTimeout = null;
let protectExistingFile = false;

function setDataPath(filePath) {
  dataFilePath = filePath;
  protectExistingFile = false;
}

function saveToDisk() {
  if (!dataFilePath) return result(codes.STORAGE_ERROR, 'No data file path configured');
  if (protectExistingFile) {
    return result(codes.STORAGE_ERROR, 'Workspace file is protected after a failed load; refusing to overwrite it');
  }
  
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }
  
  saveTimeout = setTimeout(async () => {
    try {
      const data = Array.from(workspaces.values());
      await fs.promises.writeFile(dataFilePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      logger.error({ err }, '[Workspaces] Failed to save to disk');
    }
  }, 100); // Debounce for 100ms
  
  return { success: true };
}

/**
 * Flush pending saves immediately. Call on app quit.
 */
function flushToDisk() {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
  if (!dataFilePath) return;
  if (protectExistingFile) {
    logger.warn({ path: dataFilePath }, '[Workspaces] Refusing to flush over protected workspace file');
    return;
  }
  try {
    const data = Array.from(workspaces.values());
    fs.writeFileSync(dataFilePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    logger.error({ err }, '[Workspaces] Failed to flush to disk');
  }
}

function timestampForFilename() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function backupDataFile(reason) {
  if (!dataFilePath || !fs.existsSync(dataFilePath)) {
    return { success: false, reason: 'missing-source' };
  }

  const backupPath = `${dataFilePath}.backup-${timestampForFilename()}-${reason}`;
  try {
    fs.copyFileSync(dataFilePath, backupPath, fs.constants.COPYFILE_EXCL);
    logger.info({ backupPath, reason }, '[Workspaces] Backed up workspace file');
    return { success: true, backupPath };
  } catch (err) {
    logger.error({ err: err.message, backupPath, reason }, '[Workspaces] Failed to back up workspace file');
    return { success: false, error: err };
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstArray(...values) {
  return values.find(Array.isArray) || [];
}

function normalizeTimestamp(value, fallback) {
  if (Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function stringifyContent(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';

  if (Array.isArray(value)) {
    return value.map(item => {
      if (typeof item === 'string') return item;
      if (isPlainObject(item)) {
        if (typeof item.text === 'string') return item.text;
        if (typeof item.content === 'string') return item.content;
      }
      return stringifyContent(item);
    }).join('');
  }

  if (isPlainObject(value)) {
    for (const key of ['content', 'text', 'message', 'body', 'output', 'result', 'value']) {
      if (typeof value[key] === 'string') return value[key];
    }
    try {
      return JSON.stringify(value);
    } catch (_err) {
      return String(value);
    }
  }

  return String(value);
}

function firstContentValue(message) {
  for (const key of ['content', 'text', 'message', 'body', 'output', 'result', 'value']) {
    if (message[key] !== undefined && message[key] !== null) {
      return message[key];
    }
  }
  return '';
}

function normalizeRole(value) {
  const role = String(value || '').trim().toLowerCase();
  if (['user', 'human', 'me', 'you', 'sender'].includes(role)) return 'user';
  if (['assistant', 'bot', 'ai', 'model', 'song'].includes(role)) return 'assistant';
  if (['tool', 'tool_call', 'function', 'function_call'].includes(role)) return 'tool';
  if (['system', 'error', 'notice'].includes(role)) return 'system';
  return 'system';
}

function normalizeChatMessage(rawMessage, index = 0) {
  const now = Date.now();
  const source = isPlainObject(rawMessage)
    ? rawMessage
    : { role: 'system', content: rawMessage };

  const role = normalizeRole(source.role || source.sender || source.from || source.speaker || source.author || source.type);
  const metadata = isPlainObject(source.metadata) ? { ...source.metadata } : {};

  if (source.toolName !== undefined) metadata.toolName = source.toolName;
  if (source.name !== undefined && role === 'tool' && metadata.toolName === undefined) metadata.toolName = source.name;
  if (source.toolArgs !== undefined) metadata.toolArgs = source.toolArgs;
  if (source.args !== undefined && role === 'tool' && metadata.toolArgs === undefined) metadata.toolArgs = source.args;
  if (source.toolStatus !== undefined) metadata.toolStatus = source.toolStatus;
  if (source.status !== undefined && role === 'tool' && metadata.toolStatus === undefined) metadata.toolStatus = source.status;
  if (source.toolCallId !== undefined) metadata.toolCallId = source.toolCallId;
  if (source.tool_call_id !== undefined && metadata.toolCallId === undefined) metadata.toolCallId = source.tool_call_id;
  if (source.callId !== undefined && role === 'tool' && metadata.toolCallId === undefined) metadata.toolCallId = source.callId;

  const id = String(source.id || source.messageId || source.uuid || uuid.v4());
  const timestamp = normalizeTimestamp(source.timestamp || source.createdAt || source.time || source.date, now + index);
  const content = stringifyContent(firstContentValue(source));
  const reasoning = source.reasoning || metadata.reasoning || null;

  if (
    role === 'tool' &&
    !content.trim() &&
    !metadata.toolName &&
    !metadata.toolCallId
  ) {
    metadata.hiddenPlaceholder = true;
    metadata.migratedMalformedTool = true;
  }

  const normalized = {
    ...source,
    id,
    role,
    timestamp,
    metadata,
    content
  };

  if (reasoning) normalized.reasoning = stringifyContent(reasoning);

  return normalized;
}

function normalizeDocuments(documents, now) {
  if (!Array.isArray(documents)) return [];
  return documents.map(doc => {
    if (isPlainObject(doc)) {
      return {
        ...doc,
        id: doc.id || uuid.v4(),
        name: doc.name || 'Untitled',
        type: doc.type || 'text',
        content: doc.content || '',
        metadata: isPlainObject(doc.metadata) ? doc.metadata : {},
        addedAt: normalizeTimestamp(doc.addedAt || doc.createdAt, now)
      };
    }
    return {
      id: uuid.v4(),
      name: String(doc || 'Untitled'),
      type: 'text',
      content: '',
      metadata: {},
      addedAt: now
    };
  });
}

function extractWorkspaceRecords(data) {
  if (Array.isArray(data)) {
    return { records: data, migrated: false };
  }

  if (!isPlainObject(data)) {
    throw new Error('Invalid workspace data format');
  }

  if (Array.isArray(data.workspaces)) {
    return { records: data.workspaces, migrated: true };
  }
  if (Array.isArray(data.sessions)) {
    return { records: data.sessions, migrated: true };
  }
  if (isPlainObject(data.workspace)) {
    return { records: [data.workspace], migrated: true };
  }

  const values = Object.values(data).filter(value => {
    if (!isPlainObject(value)) return false;
    return Boolean(
      value.id ||
      value.name ||
      value.chatHistory ||
      value.history ||
      value.messages ||
      value.chat ||
      value.transcript ||
      value.workspace ||
      value.config
    );
  });

  if (values.length > 0) {
    return { records: values, migrated: true };
  }

  throw new Error('Invalid workspace data format');
}

function normalizeWorkspaceRecord(record, index = 0) {
  const now = Date.now();
  const wrapper = isPlainObject(record) && isPlainObject(record.workspace) && !record.id
    ? record.workspace
    : record;
  const raw = isPlainObject(wrapper) ? wrapper : {};
  const config = isPlainObject(raw.config) ? raw.config : {};
  const {
    config: _config,
    chatHistory,
    history,
    messages,
    chat,
    transcript,
    conversation,
    conversations,
    documents,
    workspace: _workspace,
    ...rest
  } = raw;

  const id = String(raw.id || raw.workspaceId || uuid.v4());
  const name = stringifyContent(raw.name || raw.title || raw.label || `Recovered Workspace ${index + 1}`).trim() || `Recovered Workspace ${index + 1}`;
  const historySource = firstArray(chatHistory, history, messages, chat, transcript, conversation, conversations);
  const normalizedHistory = historySource.map((message, messageIndex) => normalizeChatMessage(message, messageIndex));
  const createdAt = normalizeTimestamp(raw.createdAt || raw.created || raw.dateCreated, now);
  const updatedAt = normalizeTimestamp(raw.updatedAt || raw.updated || raw.modifiedAt, createdAt);

  return {
    ...DEFAULT_WORKSPACE_CONFIG,
    ...config,
    ...rest,
    id,
    name,
    documents: normalizeDocuments(documents, now),
    chatHistory: normalizedHistory,
    createdAt,
    updatedAt,
    schemaVersion: CURRENT_WORKSPACE_SCHEMA_VERSION
  };
}

function loadFromDisk() {
  if (!dataFilePath) {
    logger.error('[Workspaces] No data file path configured');
    return result(codes.STORAGE_ERROR, 'No data file path configured');
  }
  protectExistingFile = false;
  try {
    if (!fs.existsSync(dataFilePath)) {
      logger.info('[Workspaces] No workspace file found, starting fresh');
      return { success: true };
    }
    const raw  = fs.readFileSync(dataFilePath, 'utf8');
    const data = JSON.parse(raw);
    const extracted = extractWorkspaceRecords(data);
    const nextWorkspaces = new Map();
    let migrated = extracted.migrated;

    extracted.records.forEach((ws, index) => {
      if (!ws) return;
      const normalized = normalizeWorkspaceRecord(ws, index);
      if (normalized.schemaVersion !== ws.schemaVersion) migrated = true;
      if (!Array.isArray(ws.chatHistory) || ws.chatHistory.length !== normalized.chatHistory.length) migrated = true;
      nextWorkspaces.set(normalized.id, normalized);
    });

    workspaces.clear();
    nextWorkspaces.forEach((workspace, id) => workspaces.set(id, workspace));

    if (migrated) {
      const backup = backupDataFile('pre-migration');
      if (backup.success) {
        fs.writeFileSync(dataFilePath, JSON.stringify(Array.from(workspaces.values()), null, 2), 'utf8');
        logger.info({ count: workspaces.size, backupPath: backup.backupPath }, '[Workspaces] Migrated workspace file');
      } else {
        logger.warn('[Workspaces] Loaded migrated workspaces in memory but skipped migration write because backup failed');
      }
    }

    logger.info({ count: workspaces.size, migrated }, '[Workspaces] Loaded workspaces from disk');
    return { success: true, count: workspaces.size, migrated };
  } catch (err) {
    const backup = backupDataFile('unreadable');
    if (!backup.success) {
      protectExistingFile = true;
    }
    logger.error({ err: err.message }, '[Workspaces] Failed to load from disk');
    return result(codes.STORAGE_ERROR, 'Failed to load workspaces: ' + err.message, {
      backupPath: backup.backupPath || null,
      protected: protectExistingFile
    });
  }
}

// ============================================
// WORKSPACE CRUD
// ============================================

function createWorkspace(name, config = {}) {
  const id = uuid.v4();
  const now = Date.now();
  
  const workspace = {
    id,
    name,
    ...DEFAULT_WORKSPACE_CONFIG,
    ...config,
    documents: [],
    chatHistory: [],
    schemaVersion: CURRENT_WORKSPACE_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now
  };
  
  workspaces.set(id, workspace);
  saveToDisk();
  return id;
}

function getWorkspace(id) {
  return workspaces.get(id) || null;
}

function getAllWorkspaces() {
  const all = Array.from(workspaces.values());
  // Safe sort - handle missing updatedAt
  return all.sort((a, b) => {
    const aTime = a?.updatedAt || 0;
    const bTime = b?.updatedAt || 0;
    return bTime - aTime;
  });
}

function updateWorkspace(id, updates) {
  const workspace = workspaces.get(id);
  if (!workspace) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId: id });
  }

  if (updates.provider && !providers.getProvider(updates.provider)) {
    return result(codes.INVALID_PROVIDER, 'Invalid provider: ' + updates.provider, { providerId: updates.provider });
  }

  if (updates.chatMode && !['chat', 'query', 'agent'].includes(updates.chatMode)) {
    return result(codes.INVALID_CHAT_MODE, 'Invalid chat mode: ' + updates.chatMode, { chatMode: updates.chatMode });
  }

  Object.assign(workspace, updates, { updatedAt: Date.now() });
  workspaces.set(id, workspace);
  saveToDisk();
  return { success: true, workspace };
}

function deleteWorkspace(id) {
  if (!workspaces.has(id)) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId: id });
  }
  workspaces.delete(id);
  saveToDisk();
  return { success: true };
}

function hasWorkspace(id) {
  return workspaces.has(id);
}

// ============================================
// SESSION EXPORT / IMPORT
// ============================================

/**
 * Export a workspace to a portable JSON object.
 * Includes config, chat history, and document metadata.
 * Embeddings are NOT included (they stay in the local SQLite DB).
 */
function exportWorkspace(id) {
  const workspace = workspaces.get(id);
  if (!workspace) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId: id });
  }

  const session = {
    version: 1,
    exportedAt: Date.now(),
    workspace: {
      name: workspace.name,
      config: {
        provider: workspace.provider,
        model: workspace.model,
        modelSlots: workspace.modelSlots,
        activeModelSlotId: workspace.activeModelSlotId,
        chatMode: workspace.chatMode,
        temperature: workspace.temperature,
        maxTokens: workspace.maxTokens,
        numCtx: workspace.numCtx,
        topK: workspace.topK,
        topP: workspace.topP,
        frequencyPenalty: workspace.frequencyPenalty,
        presencePenalty: workspace.presencePenalty,
        similarityThreshold: workspace.similarityThreshold,
        topN: workspace.topN,
        historyLimit: workspace.historyLimit,
        workingDir: workspace.workingDir,
        systemPrompt: workspace.systemPrompt,
        systemPromptOverride: workspace.systemPromptOverride,
        queryRefusalResponse: workspace.queryRefusalResponse,
        showReasoning: workspace.showReasoning,
        streamEnabled: workspace.streamEnabled,
        allowRemoteImages: workspace.allowRemoteImages,
        activeToolId: workspace.activeToolId,
        modelGenSettings: workspace.modelGenSettings,
        ragMode: workspace.ragMode,
        localInferenceBackend: workspace.localInferenceBackend,
        localModelDiscoveryRoot: workspace.localModelDiscoveryRoot,
        localInferenceModel: workspace.localInferenceModel,
        localInferenceTokenizer: workspace.localInferenceTokenizer,
        localInferenceCommand: workspace.localInferenceCommand,
        localInferencePort: workspace.localInferencePort,
        localInferenceGpuMemoryUtilization: workspace.localInferenceGpuMemoryUtilization,
        localInferenceDtype: workspace.localInferenceDtype,
        localInferenceTensorParallelSize: workspace.localInferenceTensorParallelSize,
        localInferenceChatTemplateArgs: workspace.localInferenceChatTemplateArgs,
        localInferenceGpuLayers: workspace.localInferenceGpuLayers,
        localInferenceThreads: workspace.localInferenceThreads
      },
      chatHistory: workspace.chatHistory || [],
      documents: (workspace.documents || []).map(d => ({
        name: d.name,
        type: d.type,
        metadata: d.metadata,
        addedAt: d.addedAt
      })),
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt
    }
  };

  return { success: true, session };
}

/**
 * Import a workspace from a session JSON object.
 * Creates a new workspace with a unique ID to avoid conflicts.
 */
function importWorkspace(sessionData) {
  if (!sessionData || !sessionData.workspace) {
    return result(codes.INVALID_INPUT, 'Invalid session file: missing workspace data');
  }

  const ws = sessionData.workspace;
  const id = uuid.v4();
  const now = Date.now();

  const workspace = {
    id,
    name: ws.name || 'Imported Session',
    ...DEFAULT_WORKSPACE_CONFIG,
    ...(ws.config || {}),
    documents: (ws.documents || []).map(d => ({
      id: uuid.v4(),
      name: d.name || 'Untitled',
      type: d.type || 'text',
      content: '',
      embedding: null,
      metadata: d.metadata || {},
      addedAt: d.addedAt || now
    })),
    chatHistory: firstArray(ws.chatHistory, ws.history, ws.messages, ws.chat, ws.transcript).map((message, index) => normalizeChatMessage(message, index)),
    schemaVersion: CURRENT_WORKSPACE_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now
  };

  workspaces.set(id, workspace);
  saveToDisk();
  return { success: true, workspaceId: id, name: workspace.name };
}

// ============================================
// WORKSPACE DOCUMENT MANAGEMENT
// ============================================

function addDocument(workspaceId, doc) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId });
  }

  const document = {
    id: uuid.v4(),
    name: doc.name || 'Untitled',
    type: doc.type || 'text',
    content: doc.content || '',
    embedding: doc.embedding || null,
    metadata: doc.metadata || {},
    addedAt: Date.now()
  };

  workspace.documents.push(document);
  workspace.updatedAt = Date.now();

  workspaces.set(workspaceId, workspace);
  saveToDisk();
  return { success: true, document };
}

function getDocuments(workspaceId) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId });
  }
  return { success: true, documents: workspace.documents };
}

function removeDocument(workspaceId, docId) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return result(codes.WORKSPACE_NOT_FOUND, 'Workspace not found', { workspaceId });
  }

  const idx = workspace.documents.findIndex(d => d.id === docId);
  if (idx === -1) {
    return result(codes.STORAGE_ERROR, 'Document not found', { workspaceId, docId });
  }

  workspace.documents.splice(idx, 1);
  workspace.updatedAt = Date.now();
  saveToDisk();
  return { success: true };
}

// ============================================
// WORKSPACE CHAT HISTORY
// ============================================

function addChatMessage(workspaceId, role, content, metadata = {}) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return null;
  }
  
  // Use the provided id if available (so in-memory and archive IDs match)
  // IMPORTANT: content must come AFTER ...metadata spread to prevent metadata.content from overwriting it
  const message = {
    id: metadata.id || uuid.v4(),
    role,
    timestamp: Date.now(),
    ...metadata,
    content  // This MUST come last to ensure the actual content is preserved
  };
  // Don't persist the id twice in metadata
  if (message.metadata) {
    delete message.metadata.id;
  }

  // ── Stable archive coordinate ─────────────────────────────────────────────
  // Each persisted message gets a monotonically increasing archiveIndex equal
  // to its position in the append-only archive. Summary line numbers reference
  // THIS index, so it must never shift or be derived from filtered lengths.
  // (See docs/conversation-context-fixes.md Phase 1A.)
  message.archiveIndex = workspace.chatHistory.length;
  
  workspace.chatHistory.push(message);
  
  workspace.updatedAt = Date.now();
  workspaces.set(workspaceId, workspace);
  saveToDisk();
  return message;
}

function setChatMessagePromptContext(workspaceId, messageId, promptContext) {
  const workspace = workspaces.get(workspaceId);
  const message = workspace?.chatHistory.find(entry => entry.id === messageId && entry.role === 'user');
  if (!message) return false;
  message.promptContext = promptContext;
  workspace.updatedAt = Date.now();
  saveToDisk();
  return true;
}

function hasObjectKeys(value) {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

function hasRenderableToolMessage(message) {
  if (!message || message.role !== 'tool') return true;
  const metadata = isPlainObject(message.metadata) ? message.metadata : {};
  if (metadata.hiddenPlaceholder || metadata.migratedMalformedTool) return false;
  if (typeof message.content === 'string' && message.content.trim()) return true;
  if (message.toolName || metadata.toolName) return true;
  if (hasObjectKeys(message.toolArgs) || hasObjectKeys(metadata.toolArgs)) return true;
  return false;
}

function getChatHistory(workspaceId, limit = null, offset = 0, options = {}) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return [];
  }

  const includeHidden = options.includeHidden === true;
  const includeToolMessages = options.includeToolMessages !== false;
  let history = [...workspace.chatHistory];
  if (!includeHidden) {
    history = history.filter(hasRenderableToolMessage);
  }
  if (!includeToolMessages) {
    history = history.filter(msg => msg.role !== 'tool');
  }
  if (limit !== null) {
    const start = Math.max(0, history.length - offset - limit);
    const end = history.length - offset;
    history = history.slice(start, end);
  }
  return history;
}

function clearChatHistory(workspaceId) {
  const workspace = workspaces.get(workspaceId);
  if (!workspace) {
    return null;
  }
  
  workspace.chatHistory = [];
  workspace.conversationSummary = null;
  workspace.conversationPrunedThrough = null;
  workspace.updatedAt = Date.now();
  workspaces.set(workspaceId, workspace);
  saveToDisk();
  return workspace;
}

// ============================================
// CONTEXT ASSEMBLY
// ============================================

function queryRefusalInstruction(workspace) {
  return 'IMPORTANT: Only use information from the provided documents. ' +
    'If no relevant information is found, respond with: "' +
    (workspace.queryRefusalResponse || DEFAULT_WORKSPACE_CONFIG.queryRefusalResponse) + '"';
}

function buildSystemPrompt(workspace, retrievedDocs, { includeTurnInstructions = true } = {}) {
  let prompt;

  // Use custom prompt only if user explicitly set one; otherwise use Kairo's default
  const hasCustom = workspace.systemPromptOverride ||
                    (workspace.systemPrompt && workspace.systemPrompt.trim().length > 0);

  if (hasCustom) {
    prompt = workspace.systemPrompt || DEFAULT_WORKSPACE_CONFIG.systemPrompt;
  } else {
    prompt = systemPrompt.getDefaultSystemPrompt();
  }

  if (includeTurnInstructions && workspace.chatMode === 'query' && retrievedDocs.length === 0) {
    prompt += '\n\n' + queryRefusalInstruction(workspace);
  }

  // NOTE: Retrieved documents are NOT injected here. The `[Document N]` blocks
  // are rendered in a single place — chatView.callProvider() / _buildCodexPrompt() —
  // so document content never appears in the system message twice.
  
  // Add note about error recovery context preservation
  prompt += '\n\n[SYSTEM NOTE: If the previous assistant response was interrupted by an error, ' +
            'the partial response and any completed tool calls are preserved in the conversation history. ' +
            'Continue naturally from where the previous response left off.]';

  return prompt;
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  setDataPath,
  loadFromDisk,
  flushToDisk,
  createWorkspace,
  getWorkspace,
  getAllWorkspaces,
  updateWorkspace,
  deleteWorkspace,
  hasWorkspace,
  exportWorkspace,
  importWorkspace,
  addDocument,
  getDocuments,
  removeDocument,
  addChatMessage,
  setChatMessagePromptContext,
  getChatHistory,
  clearChatHistory,
  queryRefusalInstruction,
  buildSystemPrompt,
  _private: {
    normalizeChatMessage,
    normalizeWorkspaceRecord,
    extractWorkspaceRecords
  }
};
