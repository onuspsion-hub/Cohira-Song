// ============================================
// CHAT VIEW SYSTEM
// ============================================
//
// Manages chat views for workspaces
// Handles streaming, message state, and context
//

const EventEmitter = require('events');
const { GenerationClock } = require('./responseMetrics');
const crypto = require('crypto');
// UUID generation (built-in fallback if uuid not available)
let uuid;
try {
  uuid = require("uuid");
} catch (e) {
  // Simple UUID v4 alternative
  uuid = { v4: () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === "x" ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  }) }
};

const workspaces = require('./workspaces');
const providers = require('./providers');
const globalStore = require('./globalStore');
const windowManager = require('./windowManager');
const usageMeter = require('./usageMeter');
const routeResolver = require('./routeResolver');
const { codes, result, wrap, isErrorResult, isRetryable } = require('./errorCodes');
const { withRetry } = require('./retry');
const systemPrompt = require('./systemPrompt');
const hopeSidecar = require('./hopeSidecar');
const { buildDirectInternalAnswer, buildRequestContext } = require('./requestContext');
const {
  LOCAL_MODEL_STOP_SEQUENCES,
  parseLocalModelOutput,
  sanitizeLocalModelOutput,
  stripSpecialTokens
} = require('./localModelOutput');

// ============================================
// CHAT VIEW CLASS
// ============================================

const { logger, streamLogger } = require('./logger');
const { summarizeMessages, summarizeRequestBody, summarizeTools } = require('./logRedaction');
const { summarizeBlock, compactRollingSummary } = require('./conversationSummarizer');

// Fallback context-window size used when a workspace record lacks numCtx.
// The persisted workspace default (DEFAULT_WORKSPACE_CONFIG.numCtx) is 65536;
// this only guards malformed/legacy records, and must stay consistent across
// the places that budget against it, including pruning and request fitting.
const DEFAULT_NUM_CTX = 8192;

// Default fraction of numCtx retained as the working conversation window, used
// when a workspace record does not carry an explicit historyFraction. Stored as
// a percentage (1-100) on the workspace; the 0-1 equivalent is derived here.
const DEFAULT_HISTORY_FRACTION_PERCENT = 50;
const HISTORY_PRUNING_RETAIN_FRACTION = 0.7;

// Clamp a user-supplied history fraction percentage to the valid 1-100% range
// and collapse it to a 0-1 fraction. Malformed/missing values fall back to the
// default so a bad stored value can never zero out the working window (which
// would prune every turn) or exceed the context budget.
function clampHistoryFraction(percent) {
  const n = Number(percent);
  if (!Number.isFinite(n)) return DEFAULT_HISTORY_FRACTION_PERCENT / 100;
  return Math.min(100, Math.max(1, n)) / 100;
}

function summaryCharLimit(workspace) {
  return Math.min(16000, Math.max(1000, Math.floor((workspace.numCtx || DEFAULT_NUM_CTX) * 0.1)));
}

function estimateContextTokens(value, model) {
  const { modelTokenCount } = require('./conversationSummarizer');
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  let tokens = 0;
  try {
    tokens = modelTokenCount(serialized, model, { conservativeFallback: true });
  } catch (_) {
    tokens = Math.ceil(serialized.length / 3);
  }
  return tokens;
}

function waitForAbort(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); }
    );
  });
}


class ChatView {
  static _hasVisibleText(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  /** Truncate a value into a short JS-literal for tool-call summaries */
  static _shortVal(v) {
    if (typeof v === 'string') {
      return v.length > 80 ? `"${v.slice(0, 77)}…"` : JSON.stringify(v);
    }
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v);
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  constructor(workspaceId) {
    this.workspaceId = workspaceId;
    this.messages = [];
    this.isStreaming = false;
    this.currentStream = null;
    this.contextWindow = [];
    this.vectorResults = [];
    this.abortController = null;
    this.eventEmitter = new EventEmitter();
    this.eventEmitter.setMaxListeners(20);
    this._pendingToolStatuses = new Map();
    this.isProcessingTools = false; // Track when tools are actively executing
    this._isResponding = false;     // True while a sendMessage turn is in flight
    
    // Track partial state during streaming for error recovery
    this._partialAssistantContent = ''; // Accumulated assistant content during streaming
    this._partialReasoning = ''; // Accumulated reasoning during streaming
    this._executedToolCalls = []; // Tool calls executed during this turn
    this._currentTurnToolCalls = new Map(); // Map of toolCallId -> {name, args, status, result}

    // Reset partial state at the start of each new assistant turn
    this.eventEmitter.on('assistant-stream-started', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      this._partialAssistantContent = '';
      this._partialReasoning = '';
      this._executedToolCalls = [];
      this._currentTurnToolCalls.clear();
    });
    
    // Accumulate content during streaming
    this.eventEmitter.on('assistant-stream-chunk', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (data.content && typeof data.content === 'string') {
        this._partialAssistantContent = data.replace
          ? data.content
          : this._partialAssistantContent + data.content;
      }
      if (data.reasoning && typeof data.reasoning === 'string') {
        this._partialReasoning = data.replace
          ? data.reasoning
          : this._partialReasoning + data.reasoning;
      }
    });
    
    // Track tool calls as they start
    this.eventEmitter.on('tool-call-started', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (data.id) {
        this._currentTurnToolCalls.set(data.id, {
          id: data.id,
          name: data.name,
          args: data.args,
          status: 'in-progress',
          result: null,
          error: null
        });
      }
    });
    
    // Update tool calls when completed
    this.eventEmitter.on('tool-call-completed', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (data.id && this._currentTurnToolCalls.has(data.id)) {
        const tc = this._currentTurnToolCalls.get(data.id);
        tc.status = data.status;
        tc.result = data.result;
        tc.error = data.error;
        this._executedToolCalls.push({ ...tc });
      }
    });
    
    // Listen for tool call status updates emitted by agenticLoop
    this.eventEmitter.on('tool-call-status', (workspaceId, status) => {
      if (workspaceId !== this.workspaceId) return;
      if (!status || !status.id) return;

      logger.debug({
        toolCallId: status.id,
        toolName: status.name,
        status: status.status,
        resultLength: status.result?.length
      }, '[ChatView] Tool call status update');

      // Try to find an existing tool message matching this tool call id
      const msg = this.messages.find(m => m.role === 'tool' && m.metadata && m.metadata.toolCallId === status.id);
      if (msg) {
        msg.metadata = msg.metadata || {};
        // Update content if we have a result
        if (status.result !== undefined) {
          const resultStr = String(status.result);
          logger.debug({
            toolCallId: status.id,
            currentContentLength: msg.content?.length,
            newResultLength: resultStr.length,
            status: status.status
          }, '[ChatView] Updating tool message with result');
          if (msg.content !== resultStr) {
            msg.content = resultStr;
          }
        }
        msg.metadata.toolStatus = status.status;
        msg.timestamp = Date.now();
        this.eventEmitter.emit('message-updated', this.workspaceId, msg);
      } else if (status.status === 'in-progress') {
        // Don't create placeholder tool messages - wait for actual result
        // This prevents stale placeholder messages from being sent to Ollama
        logger.debug({
          toolCallId: status.id,
          toolName: status.name,
          message: 'Skipping inline tool message creation - will wait for actual result'
        }, '[ChatView] Not creating placeholder tool message');
      } else {
        // Store pending status to apply when the tool message is added later
        this._pendingToolStatuses.set(status.id, status);
      }
    });
    
    // Listen for tool processing events
    this.eventEmitter.on('tool-processing-started', (workspaceId) => {
      if (workspaceId !== this.workspaceId) return;
      this.isProcessingTools = true;
    });
    
    this.eventEmitter.on('tool-processing-completed', (workspaceId) => {
      if (workspaceId !== this.workspaceId) return;
      this.isProcessingTools = false;
    });
    
    // Initialize with workspace history BEFORE registering UI event listeners.
    // This prevents a race where streaming events fire between listener
    // registration and loadHistory(), which would duplicate messages.
    this.loadHistory();
    
    // NEW: Listen for chronological streaming events from agenticLoop
    // These events ensure UI shows messages in strict chronological order
    
    // When a new assistant response turn starts - create a new message bubble
    this.eventEmitter.on('assistant-stream-started', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (!data || !data.messageId) return;
      
      logger.debug({
        messageId: data.messageId,
        turnNumber: data.turnNumber
      }, '[ChatView] Assistant stream started');
      
      // Create a placeholder message that will be updated during streaming
      const message = {
        id: data.messageId,
        role: 'assistant',
        content: '',
        reasoning: null,
        timestamp: data.timestamp || Date.now(),
        metadata: {
          streaming: true,
          turnNumber: data.turnNumber,
          isChronological: true
        },
        citations: [],
        edited: false
      };
      
      this.messages.push(message);
      // Don't persist streaming placeholders
      this.eventEmitter.emit('message-added', this.workspaceId, message);
    });
    
    // When a tool call starts - create the tool bubble immediately
    this.eventEmitter.on('tool-call-started', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (!data || !data.id) return;
      
      logger.debug({
        toolCallId: data.id,
        toolName: data.name,
        turnNumber: data.turnNumber
      }, '[ChatView] Tool call started');
      
      // Create the tool message immediately so it appears in chronological order
      const message = {
        id: `tool-${data.id}`,
        role: 'tool',
        content: '', // Will be filled when completed
        timestamp: data.timestamp || Date.now(),
        metadata: {
          toolCallId: data.id,
          toolName: data.name,
          toolArgs: data.args,
          toolStatus: 'in-progress',
          turnNumber: data.turnNumber,
          isChronological: true
        },
        citations: [],
        edited: false
      };
      
      this.messages.push(message);
      // Don't persist in-progress tool calls
      this.eventEmitter.emit('message-added', this.workspaceId, message);
    });
    
    // When a tool call completes - update with the result
    this.eventEmitter.on('tool-call-completed', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (!data || !data.id) return;
      
      logger.debug({
        toolCallId: data.id,
        toolName: data.name,
        status: data.status,
        hasResult: !!data.result
      }, '[ChatView] Tool call completed');
      
      // Find the existing tool message
      const msg = this.messages.find(m => 
        m.role === 'tool' && m.metadata?.toolCallId === data.id
      );
      
      if (msg) {
        // Update with the actual result
        msg.content = data.result || data.error || '';
        msg.metadata.toolStatus = data.status;
        if (typeof data.wireContent === 'string' && data.wireContent !== msg.content) msg.metadata.wireContent = data.wireContent;
        if (data.stashName) msg.metadata.stashName = data.stashName;
        if (data.imageAttachments) msg.metadata.imageAttachments = data.imageAttachments;
        msg.timestamp = data.timestamp || Date.now();
        
        // Persist the completed tool call
        const saved = workspaces.addChatMessage(this.workspaceId, 'tool', msg.content, { ...msg.metadata, id: msg.id });
        if (saved && saved.archiveIndex != null) msg.archiveIndex = saved.archiveIndex;
        this.eventEmitter.emit('message-updated', this.workspaceId, msg);

        // Bound the working set: tool results accumulate fastest during an
        // agentic loop and, unlike user-turn boundaries, no addMessage() runs
        // here to trigger pruning. Prune now so history does not grow unbounded.
        this._pruneHistory();
      } else {
        // Tool message wasn't created earlier, create it now
        const message = {
          id: `tool-${data.id}`,
          role: 'tool',
          content: data.result || data.error || '',
          timestamp: data.timestamp || Date.now(),
          metadata: {
            toolCallId: data.id,
            toolName: data.name,
            toolArgs: data.args,
            toolStatus: data.status,
            wireContent: data.wireContent !== (data.result || data.error || '') ? data.wireContent : undefined,
            stashName: data.stashName,
            imageAttachments: data.imageAttachments,
            isChronological: true
          },
          citations: [],
          edited: false
        };
        
        this.messages.push(message);
        const saved = workspaces.addChatMessage(this.workspaceId, 'tool', message.content, { ...message.metadata, id: message.id });
        if (saved && saved.archiveIndex != null) message.archiveIndex = saved.archiveIndex;
        this.eventEmitter.emit('message-added', this.workspaceId, message);

        // Bound the working set (see note in the update branch above).
        this._pruneHistory();
      }
    });
    
    // When an assistant stream ends - finalize the message
    this.eventEmitter.on('assistant-stream-ended', (workspaceId, data) => {
      if (workspaceId !== this.workspaceId) return;
      if (!data || !data.messageId) return;
      const finalContent = typeof data.content === 'string' ? data.content : '';
      const finalReasoning = typeof data.reasoning === 'string' ? data.reasoning : '';
      
      logger.debug({
        messageId: data.messageId,
        contentLength: finalContent.length,
        turnNumber: data.turnNumber,
        emptyAssistantTurn: !!data.emptyAssistantTurn
      }, '[ChatView] Assistant stream ended');
      
      // Find the streaming message
      const msg = this.messages.find(m => m.id === data.messageId);
      if (msg) {
        const toolCalls = Array.isArray(data.toolCalls) && data.toolCalls.length ? data.toolCalls : null;
        if (!ChatView._hasVisibleText(finalContent) && !ChatView._hasVisibleText(finalReasoning) && !toolCalls) {
          this.messages = this.messages.filter(m => m.id !== data.messageId);
          return;
        }

        msg.content = finalContent;
        msg.reasoning = finalReasoning || null;
        msg.metadata.streaming = false;
        msg.metadata.turnNumber = data.turnNumber;
        Object.assign(msg.metadata, data.responseMetrics || {});
        if (toolCalls) msg.metadata.toolCalls = toolCalls;
        if (typeof data.wireReasoning === 'string' && data.wireReasoningOrigin) {
          msg.metadata.wireReasoning = data.wireReasoning;
          msg.metadata.wireReasoningOrigin = data.wireReasoningOrigin;
        }
        msg.timestamp = data.timestamp || Date.now();
        
        // Persist the final assistant message
        const saved = workspaces.addChatMessage(this.workspaceId, 'assistant', msg.content, {
          ...msg.metadata,
          id: msg.id,
          reasoning: msg.reasoning
        });
        if (saved && saved.archiveIndex != null) msg.archiveIndex = saved.archiveIndex;
        this.eventEmitter.emit('message-updated', this.workspaceId, msg);

        // Bound the working set at the end of every assistant turn; the
        // streaming finalize path bypasses addMessage(), the other prune trigger.
        this._pruneHistory();
      }
    });
    
    this.sendMessagePromise = Promise.resolve();
  }
  
  /**
   * Load chat history from workspace
   */
  loadHistory() {
    // Read the FULL archive coordinate space (includeHidden) so the in-memory
    // working set is a true tail of the archive. Line-numbered summaries and
    // turn_lookup both reference this unfiltered archive, so filtering here
    // would shift indices and break them. Display filtering happens in the UI.
    const workspace = this.getWorkspace();
    const prunedThrough = Number.isInteger(workspace?.conversationPrunedThrough)
      ? workspace.conversationPrunedThrough
      : -1;
    const history = workspaces.getChatHistory(this.workspaceId, null, 0, { includeHidden: true })
      .map((msg, index) => ({ ...msg, archiveIndex: msg.archiveIndex ?? index }))
      .filter(msg => msg.archiveIndex > prunedThrough);
    this.messages = history
      .map(msg => {
        // Sanitize corrupted content: old bug stored objects instead of strings.
        let safeContent = msg.content;
        if (typeof safeContent !== 'string') {
          if (safeContent && typeof safeContent === 'object' && typeof safeContent.content === 'string') {
            safeContent = safeContent.content;
          } else {
            safeContent = String(safeContent || '');
          }
        }
        return {
          id: msg.id,
          role: msg.role,
          content: safeContent,
          reasoning: msg.reasoning || null,
          timestamp: msg.timestamp,
          metadata: {
            ...Object.fromEntries(['generatedTokens', 'tokenUsageEstimated', 'generationDuration', 'throughputSource', 'generatedTokenScope', 'tps'].filter(k => msg[k] !== undefined).map(k => [k, msg[k]])),
            ...(msg.metadata || {}),
            ...(msg.imageAttachments ? { imageAttachments: msg.imageAttachments } : {}),
            ...(msg.toolName ? { toolName: msg.toolName, toolCallId: msg.toolCallId, toolStatus: msg.toolStatus } : {}),
            ...(typeof msg.wireContent === 'string' ? { wireContent: msg.wireContent } : {}),
            ...(typeof msg.wireReasoning === 'string' ? { wireReasoning: msg.wireReasoning, wireReasoningOrigin: msg.wireReasoningOrigin } : {}),
            ...(typeof msg.promptContext === 'string' ? { promptContext: msg.promptContext } : {}),
            ...(msg.stashName ? { stashName: msg.stashName } : {}),
            ...(Array.isArray(msg.toolCalls) ? { toolCalls: msg.toolCalls } : {})
          },
          citations: msg.citations || [],
          edited: msg.edited || false,
          // Preserve the stable archive coordinate (Phase 1A) so pruning can
          // reference exact archive lines without length arithmetic.
          archiveIndex: msg.archiveIndex
        };
      });

  }
  
  /**
   * Get workspace configuration
   */
  getWorkspace() {
    return workspaces.getWorkspace(this.workspaceId);
  }
  
   /**
    * Add a message to the chat
    * @param {string} role - 'user' | 'assistant' | 'system'
    * @param {string} content - Message content
    * @param {Object} metadata - Additional metadata
    * @returns {Object} Message object
    */
  addMessage(role, content, metadata = {}) {
    const message = {
      id: uuid.v4(),
      role,
      content,
      reasoning: metadata?.reasoning || null,
      timestamp: Date.now(),
      metadata,
      citations: [],
      edited: false
    };
    
    this.messages.push(message);
     
     // Persist to workspace, but never persist transient typing placeholders
     if (!metadata?.typing) {
       const saved = workspaces.addChatMessage(this.workspaceId, role, content, { ...metadata, id: message.id });
       // Mirror the stable archive coordinate back onto the in-memory message
       // so _pruneHistory can reference exact archive lines without arithmetic.
       if (saved && saved.archiveIndex != null) {
         message.archiveIndex = saved.archiveIndex;
       }
     }
     
     // Emit event
     this.eventEmitter.emit('message-added', this.workspaceId, message);

     // Prune old messages with structured summarization (skip for typing placeholders)
     if (!metadata?.typing && !metadata?.isConversationSummary) {
       this._pruneHistory();
     }
    
    return message;
  }

  preserveInterruptedTurn(workspace, options = {}, errResult, reasonLabel = 'interrupted') {
    const hasPartialContent = this._partialAssistantContent && this._partialAssistantContent.trim().length > 0;
    const hasPartialReasoning = this._partialReasoning && this._partialReasoning.trim().length > 0;
    const hasToolCalls = this._executedToolCalls.length > 0;
    const hasPendingToolCalls = this._currentTurnToolCalls.size > 0;

    if (!hasPartialContent && !hasPartialReasoning && !hasToolCalls && !hasPendingToolCalls) {
      return false;
    }

    const errorInfo = errResult?.error || {};
    const rawPartialContent = hasPartialContent ? String(this._partialAssistantContent) : '';
    const sanitizedPartialContent = rawPartialContent ? this._sanitizeModelOutput(rawPartialContent) : '';
    const omittedControlOutput = hasPartialContent && rawPartialContent.trim() && !sanitizedPartialContent.trim();
    const partialContent = sanitizedPartialContent || `(${reasonLabel})`;
    const partialReasoning = this._partialReasoning ? String(this._partialReasoning) : null;

    let contextNote = `\n\n[Note: This response was ${reasonLabel}.`;
    if (errorInfo.message) {
      contextNote += ` ${errorInfo.message}`;
    }
    if (hasToolCalls) {
      contextNote += ` ${this._executedToolCalls.length} tool call(s) completed before the interruption.`;
    }
    if (hasPendingToolCalls) {
      const pendingCount = Array.from(this._currentTurnToolCalls.values()).filter(tc => tc.status === 'in-progress').length;
      if (pendingCount > 0) {
        contextNote += ` ${pendingCount} tool call(s) were still in progress.`;
      }
    }
    if (omittedControlOutput) {
      contextNote += ' Local-model control-token output was omitted.';
    }
    contextNote += ']';

    this.addMessage('assistant', partialContent + contextNote, {
      citations: [],
      contextSize: 0,
      tokens: Math.floor(partialContent.length / 4),
      model: workspace?.model,
      provider: workspace?.provider,
      reasoning: partialReasoning,
      streamingCompleted: false,
      interrupted: true,
      errorContext: reasonLabel !== 'stopped by user',
      errorCode: errorInfo.code,
      ...options.metadata
    });

    for (const tc of this._executedToolCalls) {
      const toolResultStr = tc.result || tc.error || 'No result';
      this.addMessage('tool', String(toolResultStr), {
        toolStatus: tc.status || 'completed',
        toolName: tc.name,
        toolArgs: tc.args,
        toolCallId: tc.id || null,
        fromErrorRecovery: true
      });
    }

    for (const tc of this._currentTurnToolCalls.values()) {
      if (tc.status === 'in-progress') {
        this.addMessage('tool', `Tool execution interrupted: ${tc.name}(${JSON.stringify(tc.args)})`, {
          toolStatus: 'failed',
          toolName: tc.name,
          toolArgs: tc.args,
          toolCallId: tc.id || null,
          fromErrorRecovery: true,
          errorContext: 'Request ended before tool execution completed'
        });
      }
    }

    const partialSnippet = (partialContent || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    const currentWorkspace = this.getWorkspace() || workspace || {};
    const priorSummary = typeof currentWorkspace.conversationSummary === 'string' ? currentWorkspace.conversationSummary.trim() : '';
    const note = `[interrupted] ${reasonLabel}${errorInfo.message ? ' - ' + errorInfo.message : ''}. Partial answer: ${partialSnippet || '(none)'}`;
    workspaces.updateWorkspace(this.workspaceId, {
      conversationSummary: compactRollingSummary(priorSummary ? `${priorSummary}\n${note}` : note, summaryCharLimit(currentWorkspace))
    });

    logger.info({
      workspaceId: this.workspaceId,
      partialContentLength: partialContent.length,
      partialReasoningLength: partialReasoning?.length || 0,
      completedToolCalls: this._executedToolCalls.length,
      pendingToolCalls: this._currentTurnToolCalls.size,
      errorCode: errorInfo.code,
      reasonLabel
    }, '[ChatView] Preserved interrupted turn context');

    this._partialAssistantContent = '';
    this._partialReasoning = '';
    this._executedToolCalls = [];
    this._currentTurnToolCalls.clear();
    return true;
  }
  
  /**
   * Prune in-memory message history to stay within the model's context budget.
   *
  * Pruned messages remain in the archive for turn_index and turn_lookup.
   *
   */
  _pruneHistory() {
    const workspace = this.getWorkspace();
    if (!workspace) return;

    const maxCtx        = workspace.numCtx  || DEFAULT_NUM_CTX;
    // Keep only a fraction of numCtx as the working window. This fires "in time"
    // (well before the window is full) rather than only at the wall, and scales
    // with the model's context size. The rest of numCtx is reserved for the
    // system prompt, current-turn tool output, reasoning, and the response.
    // The fraction is user-configurable via the workspace's historyFraction
    // (a 1-100 percentage) and defaults to 50%.
    const maxHistTokens = Math.floor(maxCtx * clampHistoryFraction(workspace.historyFraction ?? DEFAULT_HISTORY_FRACTION_PERCENT));

    const msgTokens = (m) => {
      if (m.role === 'system' && !m.metadata?.error) return 0;
      const content = m.role === 'tool' && typeof m.metadata?.wireContent === 'string' ? m.metadata.wireContent : m.content;
      const str = typeof content === 'string' ? content : JSON.stringify(content);
      return estimateContextTokens(str, workspace.model) +
        (m.role === 'user' && m.metadata?.promptContext ? estimateContextTokens(m.metadata.promptContext, workspace.model) : 0);
    };

    const historyTokens = this.messages.reduce((total, message) => total + msgTokens(message), 0);
    if (historyTokens <= maxHistTokens) return;

    // Walk backwards to find the cut point against the working-window budget
    const targetHistTokens = Math.floor(maxHistTokens * HISTORY_PRUNING_RETAIN_FRACTION);
    let used = 0;
    let keepFrom = this.messages.length;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const tk = msgTokens(this.messages[i]);
      if (used + tk > targetHistTokens) {
        keepFrom = i + 1;
        break;
      }
      used += tk;
      keepFrom = i;
    }

    // Always keep at least the last pair so user+assistant stays together
    if (keepFrom > this.messages.length - 2) {
      keepFrom = Math.max(0, this.messages.length - 2);
    }

    if (this.messages[keepFrom]?.role === 'tool') {
      let groupStart = keepFrom;
      while (groupStart > 0 && this.messages[groupStart - 1].role === 'tool') groupStart--;
      if (groupStart > 0 && this.messages[groupStart - 1].role === 'assistant' && this.messages[groupStart - 1].metadata?.toolCalls?.length) {
        keepFrom = groupStart - 1;
      }
    }

    if (keepFrom <= 0) {
      return; // Nothing to prune
    }

    // ── Structured summarization ──────────────────────────────────────────
    // The raw archive is the stable append-only coordinate space. Each message
    // carries an archiveIndex (Phase 1A), so we derive the pruned block's line
    // range directly from those stamped indices instead of length arithmetic,
    // which drifted once summaries (not persisted) diverged from the archive.
    const prunedMsgs = this.messages.slice(0, keepFrom);

    // Use the archive indices of the real (non-summary) conversation turns.
    const indexed = prunedMsgs.filter(m => m.archiveIndex != null && !m.metadata?.isConversationSummary);
    let archiveStart;
    let archiveEnd;
    if (indexed.length > 0) {
      const indices = indexed.map(m => m.archiveIndex).sort((a, b) => a - b);
      archiveStart = indices[0];
      archiveEnd   = indices[indices.length - 1];
    } else {
      // Backward-compat fallback for pre-archiveIndex archives. The tail
      // invariant holds here only until summaries are persisted; acceptable
      // for legacy data that predates archiveIndex stamping.
      const fullArchive = workspaces.getChatHistory(this.workspaceId, null, 0, { includeHidden: true });
      archiveStart = Math.max(0, fullArchive.length - this.messages.length);
      archiveEnd   = archiveStart + keepFrom - 1;
    }

    const summaryText = summarizeBlock(prunedMsgs, archiveStart, archiveEnd);
    const priorSummary = typeof workspace.conversationSummary === 'string' ? workspace.conversationSummary.trim() : '';
    const foldedSummary = summaryText
      ? compactRollingSummary(priorSummary ? `${priorSummary}\n...\n${summaryText}` : summaryText, summaryCharLimit(workspace))
      : priorSummary;
    this.messages.splice(0, keepFrom);
    workspaces.updateWorkspace(this.workspaceId, {
      conversationSummary: foldedSummary,
      conversationPrunedThrough: Math.max(workspace.conversationPrunedThrough ?? -1, archiveEnd)
    });
    this.messages = this.messages.filter(m => !m.metadata?.isConversationSummary);
    logger.debug({ workspaceId: this.workspaceId, prunedCount: keepFrom, archiveStart, archiveEnd }, '[ChatView] Pruned history; archived messages remain available');
  }

  /**
   * Format an active tool's manifest into a human-readable string for the LLM.
   * Called fresh on every request so it always reflects the current active tool.
   * @param {Object|null} active - {toolId, port, manifest} or null
   * @returns {string|null} Formatted block or null if no active tool
   */
  _formatManifest(active) {
    if (!active || !active.manifest) return null;

    const m     = active.manifest;
    const name  = m.name || m.application || m.id || active.toolId;
    const parts = [
      `Active tool: ${name}`,
      active.port ? `Port: ${active.port}`          : null,
      m.description ? `Description: ${m.description}`: null,
      active.uiUrl ? `Web UI: ${active.uiUrl}`      : null,
    ].filter(Boolean);

    // Capabilities (also surfaced via the tool system prompt; kept here so the
    // manifest block is self-contained even when that prompt is absent).
    if (Array.isArray(m.capabilities) && m.capabilities.length > 0) {
      parts.push(`Capabilities: ${m.capabilities.join(', ')}`);
    }

    // Quick start + pre-check — the first thing the model should do.
    if (m.quick_start) {
      parts.push(`Quick start: ${m.quick_start}`);
    }
    if (m.pre_check) {
      parts.push(`Pre-check (verify the tool is live): ${m.pre_check}`);
    }

    // JSON-RPC methods (bridge_context.json uses `methods`, not `tools`).
    if (m.methods && typeof m.methods === 'object') {
      const methodNames = Object.keys(m.methods);
      if (methodNames.length > 0) {
        parts.push(`Methods: ${methodNames.join(', ')}`);
      }
    }

    // Legacy `tools` block (older manifest format).
    if (m.tools && typeof m.tools === 'object') {
      for (const [block, funcs] of Object.entries(m.tools)) {
        if (funcs && typeof funcs === 'object') {
          const entries = Object
            .entries(funcs)
            .map(([fn, sig]) =>
              `  - ${fn}${sig ? `: ${sig}` : ''}`
            )
            .filter(Boolean)
            .join('\n');
          if (entries) parts.push(`${block}:\n${entries}`);
        }
      }
    }

    // Reference docs auto-loaded into CodeView.
    const docs = this._formatToolDocs(active);
    if (docs) parts.push(docs);

    // Tool notes (model-documented pitfalls & solutions).
    const notes = this._formatToolNotes(active);
    if (notes) parts.push(notes);

    parts.push('---\nTool manifest injected live — not a hallucination or guess.');
    return parts.join('\n');
  }

  /**
   * Build a summary of the active tool's notes (auto-loaded into CodeView),
   * so the model knows prior pitfalls/solutions exist and how to read/edit them.
   * @param {Object|null} active - {toolId, port, manifest} or null
   * @returns {string|null}
   */
  _formatToolNotes(active) {
    if (!active || !active.toolId) return null;
    const toolNotes = require('./toolNotes');
    const perTool = toolNotes.summarize(active.toolId);
    const global = toolNotes.summarize('global');

    const lines = ['Tool notes (model-documented pitfalls & solutions, auto-loaded into CodeView):'];
    lines.push(`  - tool-notes-${active.toolId} (${perTool.total} notes: ${perTool.open} open, ${perTool.verified} verified)`);
    lines.push(`  - tool-notes-global (${global.total} notes: ${global.open} open, ${global.verified} verified)`);
    lines.push('Read with cv_get_content("<workspace>"), edit with cv_write_file, save with cv_save.');
    lines.push('When you hit a problem or find a workaround, append a note (status "resolved"); mark it "verified" once re-confirmed.');
    lines.push('Each note is a JSON object in the file\'s `notes` array:');
    lines.push('{ "id": "n_abc123", "problem": "...", "solution": "...", "status": "open", "created_at": 1728000000, "updated_at": 1728000000 }');
    lines.push('Status lifecycle: open → resolved (fix found, not re-confirmed) → verified (re-tested and works); superseded when a newer note replaces it.');
    return lines.join('\n');
  }

  /**
   * Build a summary of the active tool's tooldocs (auto-loaded into CodeView),
   * so the model knows the reference docs exist and how to read them.
   * @param {Object|null} active - {toolId, port, manifest} or null
   * @returns {string|null}
   */
  _formatToolDocs(active) {
    if (!active || !active.toolId) return null;
    const fs = require('fs');
    const path = require('path');
    const svc = globalStore.getService(active.toolId);
    const workingDir = svc && svc.workingDir;
    if (!workingDir) return null;

    const tooldocsPath = path.join(workingDir, 'tooldocs');
    let files = [];
    try {
      if (!fs.existsSync(tooldocsPath) || !fs.statSync(tooldocsPath).isDirectory()) return null;
      files = fs.readdirSync(tooldocsPath, { recursive: true })
        .filter(f => {
          try { return fs.statSync(path.join(tooldocsPath, f)).isFile(); } catch { return false; }
        })
        .sort();
    } catch {
      return null;
    }
    if (files.length === 0) return null;

    const names = files.map(f => `tool-${active.toolId}-${f.replace(/[\\/]/g, '-')}`);
    return [
      'Reference docs (auto-loaded into CodeView):',
      ...names.map(n => `  - ${n}`),
      'Read them with cv_get_content("<workspace>") or cv_get_lines("<workspace>", start, end).',
    ].join('\n');
  }

  _getBridgeToolEntries() {
    const entries = [];
    const seen = new Set();

    const add = (toolId, info = {}) => {
      if (!toolId) return;
      const key = `${toolId}:${info.port || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({
        toolId,
        port: info.port,
        status: info.status || (globalStore.getProcess(toolId) ? 'running' : 'unknown'),
        uiUrl: info.uiUrl,
        manifest: info.manifest || null
      });
    };

    const active = globalStore.getActiveTool();
    if (active) add(active.toolId, active);

    const services = globalStore.getAllServices ? globalStore.getAllServices() : {};
    for (const [toolId, info] of Object.entries(services)) {
      add(toolId, info);
    }

    return entries.filter(entry => entry.port && entry.manifest);
  }

  _formatInstalledTools() {
    const entries = this._getBridgeToolEntries();
    if (!entries.length) return null;

    const lines = ['Installed tools (already connected — do NOT launch or hunt for these applications):'];
    for (const entry of entries) {
      const manifest = entry.manifest || {};
      const name = manifest.name || manifest.application || manifest.id || entry.toolId;
      const desc = manifest.description ? ` — ${manifest.description}` : '';
      const status = entry.status || 'unknown';
      lines.push(`- ${name} (id: ${entry.toolId}, port: ${entry.port}, status: ${status})${desc}`);
    }
    lines.push('To use one, call its jsonrpc_* / mcp_* tools (or activate it). Do not start a new process for any listed application.');
    return lines.join('\n');
  }

  _formatCodexBridgeGuidance() {
    const entries = this._getBridgeToolEntries();
    if (!entries.length) return null;

    const lines = [
      'Song bridge tools available to local Codex:',
      'These tools are already launched and owned by Song. Use their TCP JSON-line bridge; do not start a separate application process for any listed tool.'
    ];

    let hasBlender = false;
    for (const entry of entries) {
      const manifest = entry.manifest || {};
      const appName = manifest.application || manifest.name || manifest.id || entry.toolId;
      const haystack = `${entry.toolId} ${appName} ${manifest.description || ''}`;
      if (/blender/i.test(haystack)) hasBlender = true;

      lines.push([
        `Tool id: ${entry.toolId}`,
        `Application: ${appName}`,
        `Port: ${entry.port}`,
        `Status: ${entry.status || 'unknown'}`,
        manifest.description ? `Description: ${manifest.description}` : null
      ].filter(Boolean).join('\n'));

      const manifestText = this._formatManifest(entry);
      if (manifestText) lines.push(manifestText);
    }

    lines.push(
      'TCP protocol: connect to 127.0.0.1:<port> and send exactly one line of JSON.',
      'Ping request: {"ping":true}',
      'Code request: {"id":1,"code":"...python code to run in the bridge context..."}',
      'Use a short python3 socket script, nc, or another TCP client to talk to the registered port. Do not use shell commands to launch the bridged application.'
    );

    if (hasBlender) {
      lines.push(
        'Blender-specific rule: do not run /Applications/Blender.app/Contents/MacOS/Blender, blender, open -a Blender, or any command that starts a new Blender process. The Song Blender bridge is already running; inspect and control Blender through the bridge port above.'
      );
    }

    return lines.join('\n\n');
  }

  _buildCodexPrompt(prompt, context = {}, workspace = {}, options = {}) {
    const parts = this._buildCommonSystemParts(context, workspace, options);

    const bridgeGuidance = this._formatCodexBridgeGuidance();
    if (bridgeGuidance) parts.push(bridgeGuidance);

    if (typeof workspace.conversationSummary === 'string' && workspace.conversationSummary.trim()) {
      parts.push(`Prior conversation (summarized - use turn_lookup(line_start, line_end) to retrieve full text):\n${workspace.conversationSummary.trim()}`);
    }

    parts.push(`User request:\n${prompt}`);
    return parts.join('\n\n');
  }

  /**
   * Edit a message
   * @param {string} messageId - Message ID
   * @param {string} newContent - New content
   * @returns {Object|null} Edited message or null
   */
  editMessage(messageId, newContent) {
    const message = this.messages.find(m => m.id === messageId);
    if (!message || message.role !== 'assistant') {
      return null;
    }
    
    message.content = newContent;
    message.edited = true;
    message.timestamp = Date.now();
    
    this.eventEmitter.emit('message-edited', message);
    return message;
  }
  
  /**
   * Send a user message and get AI response
   * @param {string} content - User message content
   * @param {Object} options - Send options
   * @returns {Promise<Object>} Response result
   */
  async sendMessage(content, options = {}) {
    // Queue the message to prevent race conditions
    const previousPromise = this.sendMessagePromise;
    let resolvePromise;
    this.sendMessagePromise = new Promise(resolve => { resolvePromise = resolve; });
    
    try {
      await previousPromise;
      return await this._sendMessageInternal(content, options);
    } finally {
      resolvePromise();
    }
  }

async _sendMessageInternal(content, options = {}) {
     this._isResponding = true;
  const abortController = new AbortController();
  this.abortController = abortController;
     this.eventEmitter.emit('busy-changed', this.workspaceId, true);
     try {
     // Add user message
     const userMsg = this.addMessage('user', content, options.metadata);
     
     // Add "typing" assistant message placeholder
     const typingMsg = this.addMessage('assistant', '...', { typing: true });
     let workspace = null;
     
     try {
       // Get workspace and validate
       workspace = this.getWorkspace();
       if (!workspace) {
         throw wrap(new Error('Workspace not found'), codes.WORKSPACE_NOT_FOUND, { workspaceId: this.workspaceId });
       }

      const hasAttachments = options.metadata?.imageAttachments?.length || options.metadata?.documentAttachments?.length;
      const directInternalAnswer = hasAttachments ? null : buildDirectInternalAnswer(content, this.messages, options);
       if (directInternalAnswer) {
         this.messages = this.messages.filter(m => m.id !== typingMsg.id);
         const assistantMsg = this.addMessage('assistant', directInternalAnswer.content, {
           provider: 'internal',
           model: directInternalAnswer.toolName,
           internalTool: directInternalAnswer.toolName,
           internalToolContext: directInternalAnswer.context,
           streamingCompleted: true,
           ...options.metadata
         });
         return {
           success: true,
           message: assistantMsg,
           context: directInternalAnswer.context,
           citations: []
         };
       }

      const routeResolution = await waitForAbort(routeResolver.resolveAutoRoute(workspace, content, options), abortController.signal);
       workspace = routeResolution.workspace || workspace;
       const provider = routeResolution.provider || providers.getProvider(workspace.provider);
       if (!provider) {
         throw wrap(new Error('Provider not found: ' + workspace.provider), codes.PROVIDER_NOT_FOUND, { providerId: workspace.provider });
       }

// Use provider API key (persisted per-provider) with env fallback
         const providerWithAuth = {
           ...provider,
           apiKey: provider.apiKey || process.env.OPENAI_API_KEY || ''
         };

        const context = await waitForAbort(this.buildContext(content, workspace, options), abortController.signal);
        if (provider.id !== 'codex') {
          userMsg.metadata.promptContext = this._buildTurnContext(context, workspace);
          workspaces.setChatMessagePromptContext(this.workspaceId, userMsg.id, userMsg.metadata.promptContext);
        }
      
      // Update typing message with context
      typingMsg.citations = context.retrievedDocuments || [];
      typingMsg.metadata.contextSize = context.retrievedDocuments?.length || 0;
      
      this.eventEmitter.emit('message-updated', this.workspaceId, typingMsg);
      
      // Stream response
      const streamOptions = {
        ...options,
        routeDecision: routeResolution.routeDecision || null,
        streamMessageId: typingMsg.id,
        signal: abortController.signal
      };
      const result = await this.streamResponse(content, context, workspace, providerWithAuth, streamOptions);
      
      // Remove typing placeholder
      this.messages = this.messages.filter(m => m.id !== typingMsg.id);

      const hasVisibleResult = ChatView._hasVisibleText(result?.content) ||
        ChatView._hasVisibleText(result?.reasoning);
      const hasToolCalls = Array.isArray(result?.toolCalls) && result.toolCalls.length > 0;
      if (!hasVisibleResult) {
        const emptyMessage = hasToolCalls
          ? 'The model completed tool work but did not return a final answer.'
          : 'The selected model completed without returning visible response content.';
        throw wrap(
          new Error(emptyMessage),
          codes.EMPTY_RESPONSE,
          { provider: workspace.provider, model: workspace.model, toolCallCount: hasToolCalls ? result.toolCalls.length : 0 }
        );
      }

      // Add assistant response (text answer).
      //
      // When the agentic loop finishes a turn it already emits a finalized
      // chronological assistant bubble via 'assistant-stream-ended', and that
      // handler persists the message to the archive. The two paths produce
      // different ids, so a naive addMessage here would write a SECOND assistant
      // message and the model would receive the reply twice on the next request.
      // Reconcile instead: if a finalized chronological assistant bubble exists
      // for this turn, enrich it in place with the full result metadata rather
      // than duplicating it. When tools are disabled (or the Codex/React path),
      // no chronological bubble exists and addMessage remains the only writer.
      const resultMetadata = {
        citations: result.citations,
        contextSize: result.contextSize,
        tokens: result.tokens,
        outputTokens: result.outputTokens,
        inputTokens: result.inputTokens,
        tps: result.tps,
        ...(result.responseMetrics || {}),
        model: workspace.model,
        provider: workspace.provider,
        ...routeResolver.routeMetadata(routeResolution.routeDecision),
        duration: result.duration,
        reasoning: result.reasoning,
        wireReasoning: result.wireReasoning,
        wireReasoningOrigin: result.wireReasoningOrigin,
        streamingCompleted: true, // Flag to indicate this is the final message after streaming
        ...options.metadata
      };

      const currentUserMessageIndex = this.messages.findIndex(message => message.id === userMsg.id);
      const streamedAssistant = (currentUserMessageIndex < 0 ? [] : this.messages.slice(currentUserMessageIndex + 1))
        .filter(m => m.role === 'assistant' && m.metadata?.isChronological)
        .pop();

      let assistantMsg;
      if (streamedAssistant && streamedAssistant.metadata?.streaming === false) {
        // Enrich the streaming-sourced bubble instead of adding a duplicate.
        assistantMsg = streamedAssistant;
        assistantMsg.content = result.content;
        assistantMsg.reasoning = result.reasoning;
        assistantMsg.metadata = { ...assistantMsg.metadata, ...resultMetadata };
        this.eventEmitter.emit('message-updated', this.workspaceId, assistantMsg);
      } else {
        assistantMsg = this.addMessage('assistant', result.content, resultMetadata);
      }

      // HOPE sidecar: fire the silent shadow response in parallel and log the
      // correction delta. Fire-and-forget — never blocks or throws into the
      // chat path. Only fires when the expert produced a real text answer.
      if (hopeSidecar.isEnabled() && ChatView._hasVisibleText(result.content)) {
        try {
          hopeSidecar.fireShadow(content, result.content, this.workspaceId);
        } catch (err) {
          logger.debug({ err: err.message }, '[ChatView] HopeSidecar fire failed');
        }
      }

      // Persist tool-call bubbles — skip ones already created inline via 'in-progress' status event
      const toolCalls = result.toolCalls || [];
      logger.debug({
        toolCallCount: toolCalls.length,
        firstToolResult: toolCalls[0]?.result?.slice(0, 100),
        firstToolResultLength: toolCalls[0]?.result?.length
      }, '[ChatView] Persisting tool calls');
      
      for (let ti = 0; ti < toolCalls.length; ti++) {
        const tc = toolCalls[ti];
        const existing = tc.id
          ? this.messages.find(m => m.role === 'tool' && m.metadata?.toolCallId === tc.id)
          : null;

        // Get the actual tool result - this is what's important for Ollama
        const toolResult = tc.result || tc.error || 'No result';
        let toolResultStr = String(toolResult);
        
        logger.debug({
          toolCallId: tc.id,
          resultLength: toolResultStr.length,
          resultEnd: toolResultStr.slice(-50)
        }, '[ChatView] Tool result before persisting');
        
        if (existing) {
          // Already created inline — update with actual result and final status
          existing.content = toolResultStr;
          if (tc.id && this._pendingToolStatuses.has(tc.id)) {
            existing.metadata.toolStatus = this._pendingToolStatuses.get(tc.id).status;
            this._pendingToolStatuses.delete(tc.id);
          } else if (existing.metadata.toolStatus === 'in-progress') {
            existing.metadata.toolStatus = 'completed';
          }
          this.eventEmitter.emit('message-updated', this.workspaceId, existing);
          continue;
        }

        // Create new tool message with actual result
        logger.debug({
          toolCallId: tc.id,
          toolName: tc.name,
          resultLength: toolResultStr.length
        }, '[ChatView] Creating new tool message');
        const toolMsg = this.addMessage('tool', toolResultStr, { 
          toolIndex: ti, 
          toolStatus: 'completed',
          toolName: tc.name,
          toolArgs: tc.args,
          toolCallId: tc.id || null
        });
        this.eventEmitter.emit('message-updated', this.workspaceId, toolMsg);
      }

      return {
        success: true,
        message: assistantMsg,
        context: result.context,
        citations: result.citations
      };

    } catch (error) {
      // Remove typing placeholder
      this.messages = this.messages.filter(m => m.id !== typingMsg.id);

      // Handle abort after preserving any partial assistant/tool context.
      if (error.name === 'AbortError' || (error.message && error.message.includes('abort'))) {
        this.preserveInterruptedTurn(workspace, options, {
          success: false,
          error: { code: 'ABORTED', message: 'Request cancelled by user' }
        }, 'stopped by user');
        this.addMessage('system', 'Stopped by user');
        return { success: false, error: { code: 'ABORTED', message: 'Request cancelled by user' } };
      }

      // Standardize error shape
      const errResult = isErrorResult(error)
        ? error
        : result(
            error.code || codes.INTERNAL_ERROR,
            error.message || String(error),
            { originalError: error.stack || String(error) }
          );

      if (!this.preserveInterruptedTurn(workspace, options, errResult, 'interrupted by error')) {
        // No partial context to preserve - just add the error message.
        // INTERNAL_ERROR is the generic wrapper around a plain thrown Error,
        // so its code carries no information for the reader — drop it and show
        // the message itself. Specific codes stay prefixed.
        const isGenericCode = errResult.error.code === codes.INTERNAL_ERROR;
        const displayMsg = (errResult.error.details?.originalError && !isGenericCode)
          ? `${errResult.error.code}: ${errResult.error.message}`
          : errResult.error.message;
        this.addMessage('system', `Error: ${displayMsg}`, { error: true, errorCode: errResult.error.code });
      }

      logger.error(
        { err: error, workspaceId: this.workspaceId, code: errResult.error.code },
        '[ChatView] sendMessage error'
      );

      return errResult;
    }
    } finally {
      if (this.abortController === abortController) this.abortController = null;
      this._isResponding = false;
      this.eventEmitter.emit('busy-changed', this.workspaceId, false);
    }
  }
  
  /**
   * Build context for a message (RAG pipeline)
   */
  async buildContext(query, workspace, options = {}) {
    const ragMode = workspace.ragMode || 'rag';
    let vectorResults = [];
    const requestContext = await buildRequestContext(query, this.messages);

    switch (ragMode) {
      case 'off':
        // No documents — skip RAG entirely
        break;

      case 'full':
        // Feed all enabled document chunks as context (no search)
        vectorResults = await this._getFullDocuments(workspace);
        break;

      case 'summary':
        // Vector search + per-chunk summaries for agentic lookup
        vectorResults = await this._getSummaryDocuments(query, workspace, options);
        break;

      case 'rag':
      default:
        // Current behavior: hybrid vector + keyword search
        if (workspace.chatMode !== 'query' || options.skipVectorSearch !== true) {
          const enhancedQuery = this.buildEnhancedQuery(query, workspace);
          vectorResults = await this.vectorSearch(enhancedQuery, workspace, options);
        }
        break;
    }

    // Build system prompt
    const systemPrompt = this.buildSystemPrompt(workspace, vectorResults);

    return {
      systemPrompt,
      stableSystemPrompt: this.buildSystemPrompt(workspace, vectorResults, { includeTurnInstructions: false }),
      requestContext,
      retrievedDocuments: vectorResults
    };
  }
  
  /**
   * Build enhanced query using chat history
   */
  buildEnhancedQuery(query, workspace) {
    // DISABLED: was injecting last 3 turns into vector search query,
    // causing those turns to be backfed through RAG into the system prompt.
    // TODO: re-enable with a proper dedup strategy
    return query;

    // --- OLD CODE (disabled) ---
    // if (workspace.chatMode === 'query') {
    //   return query;
    // }
    // 
    // const recentHistory = this.getRelevantHistory(workspace.chatMode);
    // if (recentHistory.length === 0) {
    //   return query;
    // }
    // 
    // const context = recentHistory
    //   .slice(-3)
    //   .map(msg => `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`)
    //   .join('\n');
    // 
    // return `Context:\n${context}\n\nCurrent question: ${query}`;
  }
  
  /**
   * Vector search for relevant documents
   */
  async vectorSearch(query, workspace, options = {}) {
    const vectorStore = require('./vectorStore');
    const topN = options.topN || workspace.topN || 4;
    const threshold = options.threshold || workspace.similarityThreshold || 0.25;

    try {
      const results = await vectorStore.search(
        this.workspaceId,
        query,
        topN,
        threshold
      );

      return results || [];
    } catch (error) {
      logger.error(
        { err: error, workspaceId: this.workspaceId, query: query?.slice(0, 100) },
        '[ChatView] Vector search error'
      );
      // Return empty results to allow continued conversation without RAG context
      // Error is logged and surfaced via the standardized logger
      return [];
    }
  }

  /**
   * Full-document mode: load all enabled document chunks as context.
   * No search — every enabled chunk is fed to the model.
   */
  async _getFullDocuments(workspace) {
    try {
      const vectorStore = require('./vectorStore');
      const docs = await vectorStore.listDocuments(this.workspaceId);

      if (!docs || docs.length === 0) return [];

      // Only include enabled documents
      const enabled = docs.filter(d => d.enabled);
      if (enabled.length === 0) return [];

      // Load all chunks for enabled documents via a zero-threshold search
      // (search with threshold 0 returns all enabled chunks)
      const allResults = await vectorStore.search(
        this.workspaceId,
        '',           // empty query matches all
        workspace.topN || 50,  // generous limit
        0.0            // no threshold — return everything
      );

      // search() already filters by enabled=1, so all results are from enabled docs.
      // Still filter by enabled sources for safety.
      const enabledSources = new Set(enabled.map(d => d.source));
      const filtered = (allResults || []).filter(r => enabledSources.has(r.source));

      logger.info(
        { count: filtered.length, sources: enabled.length },
        '[ChatView] Full-document mode: loaded all enabled chunks'
      );

      return filtered;
    } catch (error) {
      logger.error({ err: error }, '[ChatView] Full-document mode error');
      return [];
    }
  }

  /**
   * Summary mode: vector search + per-chunk summaries for agentic lookup.
   * Each retrieved chunk is summarized into a concise bullet point.
   */
  async _getSummaryDocuments(query, workspace, options = {}) {
    try {
      // First, do a normal vector search to find relevant chunks
      const enhancedQuery = this.buildEnhancedQuery(query, workspace);
      const searchResults = await this.vectorSearch(enhancedQuery, workspace, options);

      if (!searchResults || searchResults.length === 0) return [];

      // Generate a concise summary for each chunk
      const summarized = searchResults.map((doc, i) => {
        const text = (doc.content || doc.text || '').trim();
        // Create a brief summary: first ~200 chars + indicator of remaining length
        const maxPreview = 200;
        let summary;
        if (text.length <= maxPreview) {
          summary = text;
        } else {
          // Take first ~200 chars, break at word boundary
          const preview = text.slice(0, maxPreview);
          const lastSpace = preview.lastIndexOf(' ');
          summary = (lastSpace > 100 ? preview.slice(0, lastSpace) : preview) +
                    ` … [+${text.length - maxPreview} more chars]`;
        }

        return {
          ...doc,
          content: `[Chunk ${i + 1} Summary] ${summary}`,
          originalContent: text,
          isSummary: true
        };
      });

      logger.info(
        { count: summarized.length },
        '[ChatView] Summary mode: generated per-chunk summaries'
      );

      return summarized;
    } catch (error) {
      logger.error({ err: error }, '[ChatView] Summary mode error');
      return [];
    }
  }
  
  /**
   * Build system prompt
   */
  buildSystemPrompt(workspace, retrievedDocs, { includeTurnInstructions = true } = {}) {
    // Use the shared prompt builder for the base prompt (includes default Kairo context or custom prompt)
    let prompt = workspaces.buildSystemPrompt(workspace, retrievedDocs, { includeTurnInstructions });

    // Add citation instructions when documents are present (specific to chat view formatting)
    if (includeTurnInstructions && retrievedDocs.length > 0) {
      prompt += `\n\nWhen referencing information from the documents, cite the document number ` +
                `[Document 1], [Document 2], etc.`;
    }

    return prompt;
  }

  /**
   * Render the `[Document N]` block for retrieved RAG documents, or null when
   * there is nothing to inject. This is the single place document content is
   * formatted into the system message (citation instruction included); both the
   * main provider path and the Codex path render docs through here.
   */
  _renderRetrievedDocuments(docs) {
    if (!docs || docs.length === 0) return null;
    const docContext = docs
      .map((d, i) => `[Document ${i + 1}] ${d.name || ''}:\n${d.content || ''}`)
      .join('\n\n');
    return `Relevant context from documents:\n${docContext}\n\nWhen referencing document content, cite as [Document N].`;
  }

  _buildTurnContext(context, workspace) {
    const parts = [];
    if (context.requestContext) parts.push(context.requestContext);
    const documents = this._renderRetrievedDocuments(context.retrievedDocuments);
    if (documents) parts.push(documents);
    if (workspace.chatMode === 'query' && !context.retrievedDocuments?.length) {
      parts.push(workspaces.queryRefusalInstruction(workspace));
    }
    return parts.join('\n\n');
  }

  /**
   * Assemble the common system-message parts shared by both assembly paths:
   * base system prompt (plus the team preamble when a tool-specific prompt is
   * active), realtime request context, and RAG documents. Path-specific parts
  * (installed-tools list vs bridge guidance and user request)
   * are appended by the caller so each path owns its extras.
   */
  _buildCommonSystemParts(context, workspace, options = {}) {
    const parts = [];
    const sysPrompt = options.systemPrompt || context.systemPrompt || workspace.systemPrompt || null;
    if (sysPrompt) {
      // When a tool-specific prompt is active, keep the team framing alive.
      if (options.systemPrompt) {
        parts.push(systemPrompt.getTeamPreamble());
      }
      parts.push(sysPrompt);
    }

    if (context.requestContext) {
      parts.push(context.requestContext);
    }

    const docBlock = this._renderRetrievedDocuments(context.retrievedDocuments);
    if (docBlock) {
      parts.push(docBlock);
    }

    return parts;
  }

  /**
   * Extract hidden reasoning/thinking blocks from assistant content.
   * Supports common formats like ･･････ and Thought: ...
   * @param {string} content
   * @returns {{ reasoning: string, visibleContent: string }}
   */
  _extractReasoningFromContent(content) {
    if (!content || typeof content !== 'string') {
      return { reasoning: '', visibleContent: content || '' };
    }

    let reasoningParts = [];
    let visibleContent = content;

    // <thinking> blocks (be more specific to avoid false matches)
    visibleContent = visibleContent.replace(/<thinking>([\s\S]*?)<\/thinking>/gi, (_, thought) => {
      const text = (thought || '').trim();
      // Extract <thinking> blocks regardless of content - if it's in a thinking block, it's reasoning
      if (text) {
        reasoningParts.push(text);
        return '';
      }
      return _; // Don't remove if empty
    });

    // <thinking>...</thinking> blocks (Qwen / GLM / vLLM style).
    // These are the most common reasoning format for vLLM reasoning models and
    // were previously being stripped by parseLocalModelOutput without being
    // surfaced as reasoning — so the raw reasoning never reached the chat.
    visibleContent = visibleContent.replace(/<thinking>([\s\S]*?)<\/think>/gi, (_, thought) => {
      const text = (thought || '').trim();
      if (text) {
        reasoningParts.push(text);
        return '';
      }
      return _;
    });

    //  thinking...  response blocks (DeepSeek-R1 style, no "ing").
    // Mirrors the streaming path (buildStreamPreview) so non-streaming responses
    // surface the same reasoning the live stream would.
    visibleContent = visibleContent.replace(/ thinking([\s\S]*?)<\/think>/gi, (_, thought) => {
      const text = (thought || '').trim();
      if (text) {
        reasoningParts.push(text);
        return '';
      }
      return _;
    });

    // [thinking] blocks
    visibleContent = visibleContent.replace(/\[thinking\]([\s\S]*?)\[\/thinking\]/gi, (_, thought) => {
      const text = (thought || '').trim();
      if (text) reasoningParts.push(text);
      return '';
    });

    // [Thought] blocks
    visibleContent = visibleContent.replace(/\[Thought\]([\s\S]*?)\[\/Thought\]/gi, (_, thought) => {
      const text = (thought || '').trim();
      if (text) reasoningParts.push(text);
      return '';
    });

    // Thought: prefixes at start of content (be careful not to remove normal sentences)
    visibleContent = visibleContent.replace(/^[\s]*Thought:[\s]*([^\r\n]+?)(?=[\r\n]{2}|[\r\n]*$)/gim, (_, thought) => {
      const text = (thought || '').trim();
      if (text) reasoningParts.push(text);
      return '';
    });

    // Clean up extra whitespace that may have been left behind
    visibleContent = visibleContent.replace(/[\r\n]{3,}/g, '\n\n');

    return {
      reasoning: reasoningParts.join('\n\n').trim(),
      visibleContent: visibleContent.trim()
    };
  }

  /**
   * Strip common leading word(s) from content when they also appear at
   * the start of reasoning. This handles vLLM models that leak the beginning
   * of their reasoning into the content field before switching to the
   * reasoning field.
   *
   * Example: content="The\n\nHi!" + reasoning="The user is greeting..."
   *          → strips "The" from content → "Hi!"
   *
   * @param {string} content - May contain leaked reasoning prefix
   * @param {string} reasoning - The separate reasoning field
   * @returns {string} Content with leaked prefix removed
   */
  _stripReasoningPrefix(content, reasoning) {
    if (!content || typeof content !== 'string') return content || '';
    if (!reasoning || typeof reasoning !== 'string' || !reasoning.trim()) return content;

    // Find common leading characters
    let i = 0;
    const minLen = Math.min(content.length, reasoning.length);
    while (i < minLen && content[i] === reasoning[i]) i++;

    if (i === 0) return content; // No overlap

    // Backtrack to a word boundary. If the common prefix ends mid-word,
    // first step back to the start of that word, then skip trailing whitespace.
    let j = i;
    if (j < content.length && !/\s/.test(content[j])) {
      while (j > 0 && !/\s/.test(content[j - 1])) j--;
    }
    while (j > 0 && /\s/.test(content[j - 1])) j--;

    const stripped = content.slice(j).trim();
    
    return stripped;
  }

  /**
   * Strip ･･････ blocks from plain assistant content.
   * @param {string} content
   * @returns {string}
   */
  _stripToolCallBlocks(content) {
    if (!content || typeof content !== 'string') return '';
    return content.replace(/<tool_call>\s*[\s\S]*?\s*<\/tool_call>/g, '').trim();
  }

  _sanitizeModelOutput(content) {
    return sanitizeLocalModelOutput(content);
  }

  _historyContentForModel(message) {
    if (!message || typeof message.content === 'undefined' || message.content === null) {
      return '';
    }
    const rawContent = typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content);
    if (message.role !== 'assistant') {
      return rawContent;
    }
    return this._sanitizeModelOutput(rawContent);
  }

  _isReusableHistoryMessage(message) {
    if (!message || message.role === 'system') {
      return false;
    }

    const metadata = message.metadata || {};
    const isInterrupted = message.interrupted || metadata.interrupted;
    const isIncomplete = message.streamingCompleted === false || metadata.streamingCompleted === false;
    const hasError = message.errorCode || metadata.errorCode || message.errorContext || metadata.errorContext;
    const isTransient = metadata.typing || metadata.isConversationSummary;

    if (isInterrupted || isIncomplete || hasError || isTransient) {
      return false;
    }

    const rawContent = typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content || '');
    const modelContent = this._historyContentForModel(message).trim();
    if (rawContent.trim() && !modelContent) {
      return false;
    }

    return true;
  }
  
  _prepareToolResult(content, workspace) {
    const limit = Math.max(2048, Math.min(64000, Math.floor((workspace.numCtx || DEFAULT_NUM_CTX) * 0.6)));
    if (content.length <= limit) return { wireContent: content };
    const digest = crypto.createHash('sha256').update(this.workspaceId).update('\0').update(content).digest('hex');
    const stashName = `tool-result-${digest}`;
    this._restoreToolResultStash(stashName, content);
    return {
      wireContent: `${content.slice(0, Math.floor(limit * 0.8))}\n\n[Tool result truncated. Full result is in CodeView workspace "${stashName}"; use cv_get_lines or cv_get_content to inspect it.]`,
      stashName
    };
  }

  _restoreToolResultStash(stashName, content) {
    if (!stashName) return;
    const codeview = require('./codeview');
    if (!codeview.cv_info(stashName).success) codeview.cv_open_in_memory(stashName, content);
  }

  _comparePromptPrefix(body, providerId, endpoint) {
    const hash = (value, canonical = true) => crypto.createHash('sha256').update(JSON.stringify(value ?? null, canonical ? (_key, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item : undefined)).digest('hex');
    const { messages = [], tools, system, ...settings } = body;
    const current = {
      provider: hash([providerId, endpoint, body.model]),
      tools: hash(tools),
      system: hash([system, messages.filter(message => message.role === 'system')]),
      systemValue: hash(system),
      settings: hash(settings),
      toolsWireOrder: hash(tools, false),
      systemWireOrder: hash(system, false),
      settingsWireOrder: hash(settings, false),
      messages: messages.map(message => ({ role: message.role, hash: hash(message), wireOrder: hash(message, false) }))
    };
    const previous = this._lastPromptFingerprint;
    this._lastPromptFingerprint = current;
    if (!previous) return { baseline: true, messageCount: current.messages.length };
    let commonMessages = 0;
    while (commonMessages < previous.messages.length && commonMessages < current.messages.length &&
      previous.messages[commonMessages].hash === current.messages[commonMessages].hash) commonMessages++;
    return {
      baseline: false,
      providerChanged: previous.provider !== current.provider,
      toolsChanged: previous.tools !== current.tools,
      systemChanged: previous.system !== current.system,
      settingsChanged: previous.settings !== current.settings,
      previousMessageCount: previous.messages.length,
      messageCount: current.messages.length,
      commonMessages,
      firstChangedRole: current.messages[commonMessages]?.role || null,
      serializationOrderChanged: (previous.tools === current.tools && previous.toolsWireOrder !== current.toolsWireOrder) ||
        (previous.systemValue === current.systemValue && previous.systemWireOrder !== current.systemWireOrder) ||
        (previous.settings === current.settings && previous.settingsWireOrder !== current.settingsWireOrder) ||
        current.messages.slice(0, commonMessages).some((message, index) => message.wireOrder !== previous.messages[index].wireOrder),
      previousPrefixPreserved: commonMessages === previous.messages.length
    };
  }

  _compareAssistantReplay(snapshot, messages) {
    const assistant = [...messages].reverse().find(message => message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length);
    if (!assistant) return { replayFound: false };
    const sourceCalls = snapshot.toolCalls || [];
    const replayCalls = assistant.tool_calls;
    const sourceReasoning = snapshot.reasoningFields || {};
    const replayReasoning = ['reasoning', 'reasoning_content', 'thinking'].filter(field => typeof assistant[field] === 'string');
    const reasoningSources = Object.keys(sourceReasoning).filter(field => typeof sourceReasoning[field] === 'string' && sourceReasoning[field].length);
    return {
      replayFound: true,
      contentChanged: (snapshot.content ?? '') !== (assistant.content ?? ''),
      reasoningSources,
      reasoningReplayedFields: replayReasoning,
      reasoningMismatchFields: reasoningSources.filter(field => !replayReasoning.some(replayField => assistant[replayField] === sourceReasoning[field])),
      sourceToolCount: sourceCalls.length,
      replayToolCount: replayCalls.length,
      toolNamesChanged: sourceCalls.length !== replayCalls.length || sourceCalls.some((call, index) => call.function?.name !== replayCalls[index]?.function?.name),
      toolIdsChanged: sourceCalls.length !== replayCalls.length || sourceCalls.some((call, index) => call.id !== replayCalls[index]?.id),
      toolArgumentsChanged: sourceCalls.length !== replayCalls.length || sourceCalls.some((call, index) => JSON.stringify(call.function?.arguments) !== JSON.stringify(replayCalls[index]?.function?.arguments))
    };
  }

  _fitRequestToBudget(body, workspace) {
    const estimate = value => estimateContextTokens(value, body.model);
    const messages = body.messages || [];
    const maxCtx = workspace.numCtx || DEFAULT_NUM_CTX;
    const outputTokens = body.max_tokens ?? body.options?.num_predict ?? workspace.maxTokens ?? 4096;
    const promptBudget = Math.max(0, maxCtx - outputTokens);
    const historyBudget = Math.floor(maxCtx * clampHistoryFraction(workspace.historyFraction ?? DEFAULT_HISTORY_FRACTION_PERCENT));
    const baseTokens = estimate({ ...body, messages: [] });
    const groups = [];

    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      const group = { messages: [message], protected: message.role === 'system' };
      if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        while (index + 1 < messages.length && messages[index + 1].role === 'tool') {
          group.messages.push(messages[++index]);
        }
      }
      for (const item of group.messages) {
        const cost = estimate(item) + 1 + (Array.isArray(item._songImages) ? item._songImages.length * 4096 : 0);
        group.tokens = (group.tokens || 0) + cost;
        group.historyTokens = (group.historyTokens || 0) + (item.role === 'system' ? 0 : cost);
      }
      groups.push(group);
    }

    for (let index = groups.length - 1; index >= 0; index--) {
      if (groups[index].messages.some(message => message.role === 'user')) {
        groups[index].protected = true;
        break;
      }
    }
    if (groups.length > 0) groups[groups.length - 1].protected = true;

    let totalTokens = baseTokens + groups.reduce((total, group) => total + group.tokens, 0);
    let historyTokens = groups.reduce((total, group) => total + group.historyTokens, 0);
    const shouldPrune = historyTokens > historyBudget || totalTokens > promptBudget;
    const historyTarget = Math.floor(historyBudget * HISTORY_PRUNING_RETAIN_FRACTION);
    let removed = 0;
    const notice = 'Earlier conversation messages were omitted from this request. Use turn_lookup to inspect the conversation archive.';
    const hasNotice = (typeof body.system === 'string' && body.system.includes(notice)) ||
      messages.some(message => message.role === 'system' && typeof message.content === 'string' && message.content.includes(notice));
    const noticeTokens = hasNotice ? 0 : estimate({ role: 'system', content: notice }) + 1;
    for (const group of groups) {
      if (!shouldPrune) break;
      if (totalTokens + (removed ? noticeTokens : 0) <= promptBudget && historyTokens <= historyTarget) break;
      if (group.protected) continue;
      group.removed = true;
      totalTokens -= group.tokens;
      historyTokens -= group.historyTokens;
      removed += group.messages.length;
    }

    if (totalTokens + (removed ? noticeTokens : 0) > promptBudget) {
      throw new Error('The system prompt, tools, current request, or latest tool exchange exceeds the context budget. Reduce their size or increase the context window.');
    }
    if (removed > 0) {
      logger.warn({ workspaceId: this.workspaceId, removed, estimatedPromptTokens: totalTokens, promptBudget, historyBudget }, '[ChatView] Pruned request history to fit context budget');
      const keptMessages = groups.filter(group => !group.removed).flatMap(group => group.messages);
      if (hasNotice) return { ...body, messages: keptMessages };
      if (typeof body.system === 'string') {
        return { ...body, system: `${body.system}\n\n${notice}`, messages: keptMessages };
      }
      const systemIndex = keptMessages.findIndex(message => message.role === 'system');
      if (systemIndex >= 0) {
        keptMessages[systemIndex] = { ...keptMessages[systemIndex], content: `${keptMessages[systemIndex].content}\n\n${notice}` };
      } else {
        keptMessages.unshift({ role: 'system', content: notice });
      }
      return { ...body, messages: keptMessages };
    }
    return body;
  }

  _fitActiveRequestToBudget(body, workspace, messages) {
    Object.assign(body, this._fitRequestToBudget(body, workspace));
    if (body.messages !== messages) {
      messages.splice(0, messages.length, ...body.messages);
    }
  }
  
  /**
   * Validate and format tools for specific providers
   * @param {Array} tools - Array of tool definitions
   * @param {string} providerId - Provider identifier
   * @returns {Object} { valid: boolean, tools: Array, errors: Array }
   */
  _validateAndFormatTools(tools, providerId) {
    const errors = [];
    const validatedTools = [];
    
    if (!Array.isArray(tools)) {
      errors.push('Tools must be an array');
      return { valid: false, tools: [], errors };
    }
    
    for (let i = 0; i < tools.length; i++) {
      const tool = tools[i];
      
      // Basic validation
      if (!tool.type) {
        errors.push(`Tool ${i}: Missing type field`);
        continue;
      }
      
      if (!tool.function) {
        errors.push(`Tool ${i}: Missing function field`);
        continue;
      }
      
      if (!tool.function.name) {
        errors.push(`Tool ${i}: Missing function.name field`);
        continue;
      }
      
      // Validate parameters structure
      if (tool.function.parameters) {
        if (typeof tool.function.parameters !== 'object') {
          errors.push(`Tool ${i}: parameters must be an object`);
          continue;
        }
        
        // Validate properties structure
        if (tool.function.parameters.properties) {
          if (typeof tool.function.parameters.properties !== 'object') {
            errors.push(`Tool ${i}: parameters.properties must be an object`);
            continue;
          }
        }
        
        // Validate required array
        if (tool.function.parameters.required) {
          if (!Array.isArray(tool.function.parameters.required)) {
            errors.push(`Tool ${i}: parameters.required must be an array`);
            continue;
          }
        }
      }
      
      // Provider-specific formatting
      if (providerId === 'ollama') {
        // Ollama expects a specific tool structure based on their documentation
        // Format according to Ollama's tool calling specification
        const formattedTool = {
          type: tool.type || 'function',
          function: {
            name: tool.function.name,
            description: tool.function.description || '',
            // Ensure parameters are properly structured for Ollama with correct defaults
            parameters: tool.function.parameters ? {
              type: tool.function.parameters.type || 'object',
              properties: tool.function.parameters.properties || {},
              required: tool.function.parameters.required || []
            } : {
              type: 'object',
              properties: {},
              required: []
            }
          }
        };
        
        // Validate that the formatted tool can be serialized
        try {
          JSON.stringify(formattedTool);
          validatedTools.push(formattedTool);
        } catch (serializeError) {
          errors.push(`Tool ${i}: Cannot serialize to JSON - ${serializeError.message}`);
        }
      } else {
        // For other providers, use the original tool definition
        try {
          JSON.stringify(tool);
          validatedTools.push(tool);
        } catch (serializeError) {
          errors.push(`Tool ${i}: Cannot serialize to JSON - ${serializeError.message}`);
        }
      }
    }
    
    // For Ollama, also add model property to specify which model should handle tool calling
    if (providerId === 'ollama') {
      return {
        valid: errors.length === 0,
        tools: validatedTools,
        errors
      };
    }
    
    return {
      valid: errors.length === 0,
      tools: validatedTools,
      errors
    };
  }
  
  /**
   * Stream response from provider — unified for all provider types
   */
  async streamResponse(prompt, context, workspace, provider, options = {}) {
    const startTime = Date.now();
    const response = await this.callProvider(prompt, context, workspace, provider, options);

    // FIX: Use proper type checks instead of || so empty-string content
    // doesn't get replaced by the entire response object.
    const rawContentStr = typeof response.content === 'string'
      ? response.content
      : (typeof response === 'string' ? response : '');
    let contentStr = this._sanitizeModelOutput(rawContentStr);
    if (!contentStr && rawContentStr.trim()) {
      contentStr = 'The selected local model returned only chat-template control tokens instead of an answer. Try a model profile that matches this model family, or switch to a provider with a compatible chat template.';
    }

    const durationMs = Date.now() - startTime;
    const outputTokens = Number(response.outputTokens) > 0
      ? Number(response.outputTokens)
      : Math.floor(contentStr.length / 4);
    const metrics = response.responseMetrics || {};
    const tps = metrics.tps ?? null;

    return {
      content: contentStr,
      reasoning: response.reasoning || '',
      citations: context.retrievedDocuments || [],
      contextSize: context.retrievedDocuments?.length || 0,
      tokens: outputTokens,
      outputTokens,
      inputTokens: Number(response.inputTokens) || 0,
      tps,
      responseMetrics: metrics,
      toolCalls: Array.isArray(response.toolCalls)
        ? response.toolCalls
        : [],
      duration: durationMs
    };
  }
  
  /**
   * Call provider API — real HTTP implementation with agentic tool loop
   */
  async callProvider(prompt, context, workspace, provider, options) {
    // ── Codex SDK branch ─────────────────────────────────────────────────────
    if (provider.id === 'codex') {
      logger.info({ workspaceId: workspace.id }, '[ChatView] Using Codex SDK - Cohira shell tools suppressed');
      const { callCodexProvider } = require('./codexAdapter');
      const streamMessageId = options.streamMessageId || uuid.v4();
      let streamedContent = '';
      let streamedReasoning = '';
      let codexStatus = 'Codex starting';
      const codexClock = new GenerationClock();

      this._partialAssistantContent = '';
      this._partialReasoning = '';
      this._executedToolCalls = [];
      this._currentTurnToolCalls.clear();

      const emitCodexChunk = (contentDelta = '', reasoningDelta = '') => {
        if (!contentDelta && !reasoningDelta) return;
        this.eventEmitter.emit('assistant-stream-chunk', this.workspaceId, {
          content: contentDelta,
          reasoning: reasoningDelta,
          timestamp: Date.now()
        });
      };

      const updateCodexMessage = () => {
        const message = this.messages.find(m => m.id === streamMessageId);
        if (!message) return;

        message.content = streamedContent || codexStatus || '';
        message.reasoning = streamedReasoning || null;
        message.metadata = {
          ...(message.metadata || {}),
          typing: true,
          streaming: true,
          provider: 'codex',
          codexStatus
        };
        message.timestamp = Date.now();
        this.eventEmitter.emit('message-updated', this.workspaceId, message);
      };

      const codexOptions = {
        ...options,
        onCodexEvent: (event, state) => {
          if (!event || !event.type) return;

          if (event.type === 'thread.started') {
            codexStatus = 'Codex thread started';
            updateCodexMessage();
            return;
          }

          if (event.type === 'turn.started') {
            codexStatus = 'Codex running';
            updateCodexMessage();
            return;
          }

          if (event.type === 'text.delta') {
            if (!event.completedItem) codexClock.output();
            streamedContent = event.content || state?.content || `${streamedContent}${event.delta || ''}`;
            emitCodexChunk(event.delta || '', '');
            updateCodexMessage();
            return;
          }

          if (event.type === 'reasoning.delta') {
            if (!event.completedItem) codexClock.output();
            streamedReasoning = event.reasoning || state?.reasoning || `${streamedReasoning}${event.delta || ''}`;
            emitCodexChunk('', event.delta || '');
            updateCodexMessage();
            return;
          }

          if (event.type === 'status') {
            codexStatus = event.message || codexStatus;
            updateCodexMessage();
            return;
          }

          if (event.type === 'tool.started' && event.tool) {
            codexClock.pause();
            codexStatus = `${event.tool.name} running`;
            this.eventEmitter.emit('tool-call-started', this.workspaceId, {
              ...event.tool,
              status: 'in-progress',
              timestamp: Date.now()
            });
            updateCodexMessage();
            return;
          }

          if (event.type === 'tool.updated' && event.tool) {
            this.eventEmitter.emit('tool-call-status', this.workspaceId, {
              ...event.tool,
              status: event.tool.status || 'in-progress',
              timestamp: Date.now()
            });
            return;
          }

          if (event.type === 'tool.completed' && event.tool) {
            codexClock.pause();
            codexStatus = `${event.tool.name} ${event.tool.status || 'completed'}`;
            this.eventEmitter.emit('tool-call-completed', this.workspaceId, {
              ...event.tool,
              timestamp: Date.now()
            });
            updateCodexMessage();
            return;
          }

          if (event.type === 'error') {
            codexStatus = `Codex error: ${event.message || 'unknown error'}`;
            updateCodexMessage();
            return;
          }

          if (event.type === 'turn.completed') {
            codexStatus = 'Codex complete';
            updateCodexMessage();
          }
        }
      };

      const bridgeTools = this._getBridgeToolEntries();
      const codexWorkspace = bridgeTools.length > 0 && typeof workspace.codexNetworkAccess !== 'boolean'
        ? { ...workspace, codexNetworkAccess: true }
        : workspace;
      const codexPrompt = this._buildCodexPrompt(prompt, context, codexWorkspace, options);
      codexStatus = 'Preparing Codex...';
      updateCodexMessage();
      const codexResult = await callCodexProvider(codexPrompt, context, codexWorkspace, provider, codexOptions);

      // Persist new thread ID if created
      if (codexResult._codexThreadId && codexResult._codexThreadId !== workspace.codexThreadId) {
        const workspaces = require('./workspaces');
        workspaces.updateWorkspace(workspace.id, { codexThreadId: codexResult._codexThreadId });
        logger.info({ workspaceId: workspace.id, threadId: codexResult._codexThreadId }, '[ChatView] Codex thread ID persisted');
      }

      streamedContent = codexResult.content || streamedContent || '';
      streamedReasoning = codexResult.reasoning || streamedReasoning || '';
      codexStatus = 'Codex complete';
      updateCodexMessage();

      const codexUsage = usageMeter.createSample({ providerId: 'codex', input: codexPrompt, output: codexResult.content || '', usage: codexResult.usage, usageScope: 'turn' });
      const telemetry = codexResult.responseTelemetry;
      const responseMetrics = codexClock.metrics(telemetry?.usage || codexResult.usage,
        codexResult.content || '', codexResult.reasoning || '', { codexGenerationMs: telemetry?.generationDuration });
      if (telemetry?.generationDuration > 0) responseMetrics.throughputSource = telemetry.source;
      responseMetrics.generatedTokenScope = telemetry?.scope || 'codex-turn';
      if (responseMetrics.tps == null) responseMetrics.timingUnavailableReason = 'No measurable output interval was supplied; loading, prefill and tool time were excluded.';
      logger.info({ ...responseMetrics, turnOutputTokens: codexUsage.outputTokens }, '[ChatView] Codex response metrics');
      const codexToolCalls = Array.isArray(codexResult.toolCalls) ? codexResult.toolCalls : [];
      await usageMeter.recordUsage({
        workspaceId: workspace.id,
        providerId: provider.id,
        model: workspace.model || provider.models?.[0] || 'codex',
        requestId: options.routeDecision?.requestId || streamMessageId,
        ...codexUsage,
        cloud: options.routeDecision?.selectedMode ? options.routeDecision.selectedMode === 'cloud-api' : true,
        metadata: routeResolver.routeMetadata(options.routeDecision, {
          source: 'chat',
          providerType: 'codex',
          threadId: codexResult._codexThreadId || workspace.codexThreadId || null,
          toolCallCount: codexToolCalls.length,
          toolNames: codexToolCalls.map(call => call.name || call.function?.name || call.type || 'tool').slice(0, 20),
          rawUsage: codexResult.usage || null
        })
      });

      return {
        content: codexResult.content || '',
        reasoning: codexResult.reasoning || '',
        toolCalls: codexResult.toolCalls || [],
        citations: [],
        responseMetrics,
        outputTokens: codexUsage.outputTokens || 0,
        inputTokens: codexUsage.inputTokens || 0
      };
    }
    // ──────────────────────────────────────────────────────────────────────────

    const { agenticLoop, getEnabledToolDefinitions } = require('./shellTools');
    const TOOL_DEFINITIONS = getEnabledToolDefinitions();
    let endpoint = provider.endpoint;
    let chatPath = provider.chatCompletionsEndpoint || '/v1/chat/completions';
    let model = workspace.model || (provider.models && provider.models[0]) || '';
    const usageSamples = [];
    let lastResponseMetrics = null;
    const usageRequestId = uuid.v4();

    if (provider.managedLocalInference || provider.id === 'cohira-local') {
      const localInference = require('./localInferenceManager');
      const runtime = await localInference.ensureRunning(workspace, provider);
      endpoint = runtime.endpoint;
      model = runtime.model;
      chatPath = '/v1/chat/completions';
      logger.info({
        workspaceId: workspace.id,
        backend: runtime.backend,
        endpoint,
        model
      }, '[ChatView] Using Cohira-managed local inference');
    }

    // Ollama's native API is the only endpoint that honors num_ctx/num_predict
    // (via `options`). A stale persisted chatCompletionsEndpoint (e.g. the old
    // '/v1/chat/completions') must not override the native path, otherwise the
    // native body is sent to the OpenAI-compatible endpoint and num_ctx is
    // silently dropped.
    if (provider.apiFormat === 'ollama') {
      chatPath = '/api/chat';
    }

    const usesNativeOllamaApi = provider.apiFormat === 'ollama' || chatPath === '/api/chat';
    const reasoningOrigin = !usesNativeOllamaApi && provider.id === 'localai'
      ? crypto.createHash('sha256').update(JSON.stringify([provider.id, endpoint, model])).digest('hex')
      : null;
    const images = require('./imageAttachments');
    const supportsImages = images.visionEnabled(workspace, provider.id, workspace.model || model) &&
      (usesNativeOllamaApi || provider.apiFormat === 'openai-compatible' || provider.managedLocalInference);
    const remoteImagesAllowed = workspace.allowRemoteImages === true || (!images.isRemoteEndpoint(endpoint) &&
      (!(usesNativeOllamaApi || provider.id === 'ollama') || !supportsImages || await images.isLocalOllamaModel(endpoint, model)));
    const canSendImages = supportsImages && remoteImagesAllowed;
    if (options.metadata?.imageAttachments?.length && !canSendImages) {
      throw new Error(!supportsImages
        ? 'Enable image support for the selected model in Model Configuration.'
        : 'Enable sending images to remote providers in Model Configuration, or verify that the Ollama model is local.');
    }
    const toolFormatProviderId = usesNativeOllamaApi ? 'ollama' : provider.id;
    const isLocalChatTemplateProvider = !!provider.managedLocalInference ||
      ['cohira-local', 'ollama', 'vllm', 'llama_cpp', 'lmstudio', 'localai'].includes(provider.id);

    // ── Debug logging ──────────────────────────────────────────────────────────
    // Enable with: workspace.debug = true  OR  env DEBUG_MODEL=1
    const debug = workspace.debug || process.env.DEBUG_MODEL === '1';
    const tag   = `[Model:${provider.id}/${model}]`;
    const dlog  = (...a) => { if (debug) {
      try { logger.debug({ tag, msg: a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') }); } catch(e) { /* swallow */ }
    } };
    const derr  = (...a) => { try { logger.error({ tag, msg: a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') }); } catch(e) {} }; // errors always logged
    // ──────────────────────────────────────────────────────────────────────────

    dlog('callProvider START | endpoint:', endpoint, '| model:', model);

    if (!endpoint) {
      throw new Error(
        `The "${provider.id}" provider has no address configured. ` +
        `Open Configuration (the gear icon) → Models, pick a provider, and enter its address.`
      );
    }
    if (!model) {
      throw new Error(
        `No model is selected for "${provider.id}". ` +
        `Pick one from the Model dropdown at the top of the window, ` +
        `or open Configuration (the gear icon) → Models to set one up.`
      );
    }

    // Build base messages array
    const messages = [];

    // Consolidate ALL system-level content into a SINGLE system message at position 0.
    // vLLM and many OpenAI-compatible providers reject requests with multiple system messages.
    // Base system prompt (+ team preamble), request context, and RAG documents are
    // rendered by the shared helper; the remaining parts are path-specific.
    const systemParts = this._buildCommonSystemParts({ ...context, systemPrompt: context.stableSystemPrompt || context.systemPrompt, requestContext: '', retrievedDocuments: [] }, workspace, options);

    // Installed tools list — so the model knows what's connected without hunting.
    {
      const installedText = this._formatInstalledTools();
      if (installedText) {
        systemParts.push(installedText);
      }
    }

    // Active tool manifest — fresh every request; auto-updates when active tool changes
    {
      const active     = globalStore.getActiveTool();
      const manifestText = this._formatManifest(active);
      if (manifestText) {
        systemParts.push(manifestText);
      }
    }

    if (typeof workspace.conversationSummary === 'string' && workspace.conversationSummary.trim()) {
      systemParts.push(`Prior conversation (summarized - use turn_lookup(line_start, line_end) to retrieve full text):\n${workspace.conversationSummary.trim()}`);
    }

    // Push as a single system message
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') });
    }

      const historyMsgs = [];
      const allHistory = this.messages
        .filter(m => m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || (m.role === 'system' && m.metadata?.error))
        .filter(m => this._isReusableHistoryMessage(m));
      const incompleteCalls = new Set();
      const incompleteAssistants = new Set();
      const pairedResults = new Set();
      const currentTurnContext = this._buildTurnContext(context, workspace);
      const latestHistoryMessage = allHistory[allHistory.length - 1];
      for (let index = 0; index < allHistory.length; index++) {
        const assistant = allHistory[index];
        const calls = assistant.role === 'assistant' ? assistant.metadata?.toolCalls : null;
        if (!Array.isArray(calls) || !calls.length) continue;
        const results = [];
        for (let next = index + 1; next < allHistory.length && allHistory[next].role === 'tool'; next++) results.push(allHistory[next]);
        const resultIds = results.map(result => result.metadata?.toolCallId || result.tool_call_id);
        if (resultIds.length !== calls.length || calls.some(call => !resultIds.includes(call.id))) {
          incompleteAssistants.add(assistant);
          for (const result of results) incompleteCalls.add(result);
        } else {
          for (const result of results) pairedResults.add(result);
        }
      }

      // Iterate backwards to keep the most recent messages
      for (let i = allHistory.length - 1; i >= 0; i--) {
        const m = allHistory[i];
        const toolCalls = incompleteAssistants.has(m) ? null : m.metadata?.toolCalls;
        const contentStr = m.role === 'tool' && typeof m.metadata?.wireContent === 'string'
          ? m.metadata.wireContent : this._historyContentForModel(m);
        if (!contentStr.trim() && !toolCalls?.length) {
          continue;
        }

        if (m.role === 'tool') {
          this._restoreToolResultStash(m.metadata?.stashName, m.content);
          if (incompleteCalls.has(m)) {
            historyMsgs.unshift({ role: 'user', syntheticImage: true, content: `Interrupted tool ${m.metadata?.toolName || 'call'} returned:\n${contentStr}`, imageAttachments: m.metadata?.imageAttachments });
            continue;
          }
          if (m.metadata?.toolName === 'image_open' && m.metadata.imageAttachments?.length && !pairedResults.has(m)) {
            historyMsgs.unshift({ role: 'user', syntheticImage: true, content: `Previously opened image: ${m.metadata.imageAttachments.map(image => image.name).join(', ')}`, imageAttachments: m.metadata.imageAttachments });
            continue;
          }
          // Skip tool messages that are just placeholders/summaries (from old inline creation)
          // These have format like "list_dir({\"path\":\"/home/psion/song\"})"
          if (m.metadata?.toolStatus === 'in-progress' && /^[a-z_]+\([^)]*\)$/.test(m.content)) {
            logger.debug({
              toolCallId: m.metadata?.toolCallId,
              contentPreview: m.content.slice(0, 50),
              message: 'Skipping placeholder tool message'
            }, '[ChatView] Skipping summary placeholder');
            continue; // Skip this placeholder message
          }

          historyMsgs.unshift({
            role: m.role,
            content: contentStr,
            imageAttachments: m.metadata?.imageAttachments,
            tool_call_id: m.metadata?.toolCallId || m.tool_call_id,
            // Ollama's native API pairs tool results to calls by the FUNCTION
            // name, not the call id. Carry it forward so the Ollama branch can
            // emit a resolvable tool_name (fixes "has no resolvable tool name").
            tool_name: m.metadata?.toolName || m.tool_name || null
          });
        } else {
          historyMsgs.unshift({
            role: m.role === 'system' ? 'user' : m.role,
            content: m.role === 'system' ? `System Error: ${contentStr}` :
              (m.role === 'user' && (m.metadata?.promptContext || (m === latestHistoryMessage && currentTurnContext))
                ? `${m.metadata?.promptContext || currentTurnContext}\n\nUser request:\n${contentStr}` : contentStr),
            imageAttachments: m.metadata?.imageAttachments,
            wireReasoning: m.role === 'assistant' && reasoningOrigin && m.metadata?.wireReasoningOrigin === reasoningOrigin ? m.metadata.wireReasoning : undefined,
            tool_calls: toolCalls
          });
        }
      }

      let pendingHistoryImages = [];
      for (const [historyIndex, m] of historyMsgs.entries()) {
      // Build message object based on role
      if (m.role === 'tool') {
        // Strip special/control tokens from persisted tool results before
        // re-sending them to the provider (prevents "special token is not
        // allowed" errors from strict tokenizers like Ollama).
        const contentToUse = stripSpecialTokens(
          typeof m.content === 'string' ? m.content : String(m.content || '')
        );

        // Debug: Check if tool message content is valid
        if (typeof m.content !== 'string') {
          logger.warn({
            providerId: provider.id,
            role: m.role,
            contentType: typeof m.content,
            message: 'Tool message content is not a string'
          }, '[ChatView] Invalid tool message content');
        } else {
          // Log first and last few characters
          const contentStart = m.content.slice(0, 30);
          const contentEnd = m.content.slice(-30);
          logger.debug({
            providerId: provider.id,
            role: m.role,
            contentLength: m.content.length,
            contentStart: contentStart + '...',
            contentEnd: '...' + contentEnd,
          }, '[ChatView] Building tool message from history');
        }
        // Tool message content is a plain string for all providers.
        // The array-of-parts format is only for vision-enabled user messages.
        const toolContent = contentToUse;

        messages.push({
          role: m.role,
          content: toolContent,
          // Ollama's native API uses tool_name (the FUNCTION name, not the call
          // id); OpenAI-compatible APIs use tool_call_id.
          ...(usesNativeOllamaApi
            ? { tool_name: m.tool_name || m.metadata?.toolName || m.metadata?.toolCallId }
            : { tool_call_id: m.metadata?.toolCallId || m.tool_call_id || m.tool_name }
          )
        });
        if (Array.isArray(m.imageAttachments)) pendingHistoryImages.push(...m.imageAttachments);
        if (pendingHistoryImages.length && historyMsgs[historyIndex + 1]?.role !== 'tool') {
          messages.push({ role: 'user', content: 'Images opened by the image_open tool:', _songImages: pendingHistoryImages, _songSyntheticImage: true });
          pendingHistoryImages = [];
        }
      } else if (m.role === 'assistant' && m.tool_calls && Array.isArray(m.tool_calls)) {
        // Native Ollama adds an index field to each tool call function.
        let formattedToolCalls = m.tool_calls;
        if (usesNativeOllamaApi) {
          formattedToolCalls = m.tool_calls.map((tc, index) => {
            const { id, ...rest } = tc;
            let args = tc.function.arguments;
            if (typeof args === 'string') {
              try { args = JSON.parse(args); } catch (_) {}
            }
            return { ...rest, function: { ...tc.function, arguments: args, index } };
          });
        } else {
          formattedToolCalls = m.tool_calls.map(tc => ({
            ...tc,
            type: tc.type || 'function',
            function: { ...tc.function, arguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments || {}) }
          }));
        }
        messages.push({ 
          role: m.role, 
          content: m.content || null,
          ...(typeof m.wireReasoning === 'string' && m.wireReasoning ? { reasoning_content: m.wireReasoning } : {}),
          tool_calls: formattedToolCalls
        });
      } else {
        messages.push({
          role: m.role,
          content: m.content,
          ...(typeof m.wireReasoning === 'string' && m.wireReasoning ? { reasoning_content: m.wireReasoning } : {}),
          ...(m.imageAttachments?.length ? { _songImages: m.imageAttachments } : {}),
          ...(m.syntheticImage ? { _songSyntheticImage: true } : {})
        });
      }
    }
    
     // Debug: Check the last message before sending
     if (messages.length > 0) {
       const lastMsg = messages[messages.length - 1];
       if (lastMsg.role === 'tool') {
         // Handle both string content (Ollama) and array content (vLLM/OpenAI)
         const contentStr = Array.isArray(lastMsg.content)
           ? lastMsg.content.map(part => part.text || '').join('')
           : lastMsg.content;
         logger.debug({
           providerId: provider.id,
           contentType: Array.isArray(lastMsg.content) ? 'array' : 'string',
           contentLength: contentStr?.length,
           contentEnd: contentStr?.slice(-50),
           hasClosingBrace: contentStr?.includes('}'),
           fullContent: contentStr  // Log full content for debugging
         }, '[ChatView] Last tool message before send');
       }
     }
     
     // CRITICAL: Verify all tool messages have valid content before sending
     const invalidToolMsgs = messages.filter(m => {
       if (m.role !== 'tool') return false;
       // Handle both string content (Ollama) and array content (vLLM/OpenAI)
       if (Array.isArray(m.content)) {
         // Array format: check if it has at least one part with text
         return !m.content.length || !m.content.some(part => part.text && part.text.length > 0);
       }
       // String format: must be a non-empty string
       return !m.content || typeof m.content !== 'string' || m.content.length === 0;
     });
     if (invalidToolMsgs.length > 0) {
       logger.error({
         providerId: provider.id,
         invalidCount: invalidToolMsgs.length,
         invalidMessages: invalidToolMsgs.map(m => ({
           contentLength: Array.isArray(m.content) ? m.content.length : m.content?.length,
           contentType: Array.isArray(m.content) ? 'array' : typeof m.content,
           contentPreview: Array.isArray(m.content)
             ? JSON.stringify(m.content).slice(0, 50)
             : m.content?.slice(0, 50),
           tool_call_id: m.tool_call_id
         }))
       }, '[ChatView] CRITICAL: Invalid tool messages detected');
     }
     
     // DEBUG: Log tool message content lengths
     const toolMsgs = messages.filter(m => m.role === 'tool');
     if (toolMsgs.length > 0) {
       logger.debug({
         providerId: provider.id,
         toolMessageCount: toolMsgs.length,
         toolMessages: toolMsgs.map(m => {
           // Handle both string content (Ollama) and array content (vLLM/OpenAI)
           const contentStr = Array.isArray(m.content)
             ? m.content.map(part => part.text || '').join('')
             : m.content;
           return {
             contentLength: contentStr?.length,
             contentType: Array.isArray(m.content) ? 'array' : 'string',
             endsWithNewline: contentStr?.endsWith('\n'),
             lastLine: contentStr?.split('\n').pop()
           };
         })
       }, '[ChatView] Tool messages being sent to provider');
     }

    if (!historyMsgs.length || (historyMsgs[historyMsgs.length - 1].role !== 'user' && historyMsgs[historyMsgs.length - 1].role !== 'tool')) {
      messages.push({ role: 'user', content: currentTurnContext ? `${currentTurnContext}\n\nUser request:\n${prompt}` : prompt });
    }

    // Tools: OpenAI-compatible → native tool_calls; Ollama → ReAct text loop; Anthropic → off for now; Codex → off (has built-in tools)
    const enableTools = workspace.enableTools !== false &&
                        provider.id !== 'anthropic' &&
                        provider.id !== 'codex';
    const useReact    = false;

    // Add tool-use instruction to system prompt when tools are enabled
    if (enableTools && TOOL_DEFINITIONS && TOOL_DEFINITIONS.length > 0) {
      const toolNames = TOOL_DEFINITIONS.map(t => t.function.name).join(', ');
      // Native tool calling (OpenAI-compatible AND Ollama /api/chat) uses the
      // `tools` array in the request body — the model emits a `tool_calls`
      // array, not text. Do NOT append a text-format instruction here; a
      // leftover "respond in this exact format" stub made the model emit
      // pseudo-calls like `QUICK(CALLER_NAME:TOOL_NAME=...)` as plain text.
      const toolInstruction = `\n\nYou have access to the following tools: ${toolNames}. When a user request can be fulfilled by using a tool, you MUST use the appropriate tool. Do not just describe what you could do - actually call the tool.`;
      
      // Add to the last system message or create a new one
      const lastSysMsg = messages.filter(m => m.role === 'system').pop();
      if (lastSysMsg) {
        lastSysMsg.content += toolInstruction;
      } else {
        messages.unshift({ role: 'system', content: 'You are a helpful AI assistant.' + toolInstruction });
      }
    }

    // Anthropic requires a single top-level system prompt
    if (provider.id === 'anthropic') {
      const systemMessages = messages.filter(m => m.role === 'system');
      const combinedSystemPrompt = systemMessages.map(m => m.content).join('\n\n');
      
      // Remove system messages from the main array
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'system') {
          messages.splice(i, 1);
        }
      }
      
      // We will pass combinedSystemPrompt in the body later
      options._anthropicSystemPrompt = combinedSystemPrompt;
    }

    // Stream logging: track turn index for multi-turn tool calls
    let turnIndex = 0;
    let pendingReplaySnapshot = null;

    // callOnce: takes a messages array + optional tools array, returns choice object or string
    const self = this;
    const defaultStreamMode = workspace.streamEnabled !== false && provider.id !== 'codex';
    const callOnce = (msgs, tools, forceStreamMode = null, accumulatedState = null) => new Promise((complete, reject) => {
      const currentTurn = turnIndex++;
      const generationClock = new GenerationClock();
      let responseTiming = {};
      const streamMode = forceStreamMode === null ? defaultStreamMode : !!forceStreamMode;
      let sourceMessage = null;
      const resolve = response => {
        response.responseMetrics = generationClock.metrics(response.usage, response.content || '', response.reasoning || '', responseTiming);
        if (response.toolCalls?.length) {
          const reasoningFields = sourceMessage
            ? Object.fromEntries(['reasoning', 'reasoning_content', 'thinking'].filter(field => typeof sourceMessage[field] === 'string').map(field => [field, sourceMessage[field]]))
            : streamState.rawReasoningFields;
          pendingReplaySnapshot = {
            turn: currentTurn,
            content: sourceMessage ? sourceMessage.content : streamState.rawContent,
            reasoningFields,
            toolCalls: sourceMessage?.tool_calls || Array.from(streamState.rawToolCalls.entries()).sort((left, right) => left[0] - right[0]).map(([, call]) => call),
            streamedToolCalls: !sourceMessage
          };
        }
        complete(response);
      };
      
      // Prepare body with proper tool formatting
      const body = {
        model,
        messages: msgs,
        temperature: workspace.temperature ?? 0.7,
        max_tokens: workspace.maxTokens || 2048,
        stream: streamMode
      };

      if (streamMode && !usesNativeOllamaApi && provider.id !== 'anthropic') body.stream_options = { include_usage: true };

      if (provider.id === 'localai' && !usesNativeOllamaApi) {
        const thinking = workspace.modelGenSettings?.[`localai::${model}`]?.openaiApiThinking;
        if (thinking === 'template_on' || thinking === 'template_off') {
          body.chat_template_kwargs = { enable_thinking: thinking === 'template_on' };
        } else if (['effort_none', 'effort_minimal', 'effort_low', 'effort_medium', 'effort_high', 'effort_xhigh'].includes(thinking)) {
          body.reasoning_effort = thinking.slice('effort_'.length);
        }
      }

      // Add conditional sampling parameters
      if (workspace.topP != null) {
        body.top_p = workspace.topP;
      }
      if (workspace.frequencyPenalty != null) {
        body.frequency_penalty = workspace.frequencyPenalty;
      }
      if (workspace.presencePenalty != null) {
        body.presence_penalty = workspace.presencePenalty;
      }
      // top_k is only supported by some providers
      if (workspace.topK != null && (provider.id === 'anthropic' || provider.id === 'openrouter' || usesNativeOllamaApi)) {
        body.top_k = workspace.topK;
      }
      // Stop-sequence handling across providers, each with a different cap:
      //  - vLLM 0.28 validates `stop` as a STRING and caps a list at 4, so skip
      //    the server-side stop array entirely (the sequences are already
      //    stripped client-side by localModelOutput.js).
      //  - Ollama's native /api/chat caps `options.stop` at 4
      //    ("too many stop sequences; maximum is 4").
      //  - LocalAI and other strict OpenAI-compatible local servers (llama.cpp,
      //    LM Studio) also reject more than 4 ("stop takes at most 4 strings").
      // SONG defines 13 LOCAL_MODEL_STOP_SEQUENCES, so any provider except vLLM
      // must be capped to 4. Client-side stripping remains the real defense.
      const isVllm = provider.id === 'vllm';
      if (isLocalChatTemplateProvider && !isVllm) {
        const configuredStops = Array.isArray(workspace.stop) ? workspace.stop : [];
        const stops = [...new Set([...configuredStops, ...LOCAL_MODEL_STOP_SEQUENCES])];
        body.stop = stops.slice(0, 4);
      }

      // Add tools with validation for proper formatting
      if (tools && tools.length) {
        // Validate and format tools for the specific provider
        const validatedTools = self._validateAndFormatTools(tools, toolFormatProviderId);
        if (validatedTools.valid) {
          body.tools = validatedTools.tools;
          body.tool_choice = provider.id === 'anthropic' ? { type: 'auto' } : 'auto';
        } else {
          logger.warn({ providerId: provider.id, errors: validatedTools.errors }, '[ChatView] Tool validation failed');
        }
      }

      // Ollama's native /api/chat endpoint takes num_ctx / num_predict inside
      // `options` (the OpenAI-compatible /v1/chat/completions endpoint has no
      // num_ctx field and silently drops it). The native branch below handles
      // this correctly now that the Ollama definition uses apiFormat 'ollama'.
      if (usesNativeOllamaApi) {
        body.options = {
          temperature: body.temperature,
          num_ctx: workspace.numCtx || 4096,
          num_predict: workspace.maxTokens || 2048
        };
        if (body.top_p != null) {
          body.options.top_p = body.top_p;
          delete body.top_p;
        }
        if (workspace.topK != null) {
          body.options.top_k = workspace.topK;
        }
        if (body.stop) {
          body.options.stop = body.stop;
          delete body.stop;
        }
        // Ollama's repeat_penalty must be finite and > 0 (default 1.1). The
        // workspace default frequencyPenalty is 0, which Ollama rejects, so
        // only map it when it's a positive value.
        if (body.frequency_penalty != null && body.frequency_penalty > 0) {
          body.options.repeat_penalty = body.frequency_penalty;
        }
        delete body.frequency_penalty;
        delete body.temperature;
        delete body.max_tokens;
        // Don't delete tools and tool_choice - Ollama supports them at root level

        const thinking = provider.id === 'ollama' ? workspace.modelGenSettings?.[`ollama::${model}`]?.ollamaThink : null;
        if (typeof thinking === 'boolean' || (typeof thinking === 'string' && thinking.length > 0)) {
          body.think = thinking;
        }
      }
      
      if (provider.id === 'anthropic' && options._anthropicSystemPrompt) {
        body.system = options._anthropicSystemPrompt;
      }

      // DEBUG: Log the body before serialization
      const toolMsgsInBody = body.messages?.filter(m => m.role === 'tool') || [];
      if (toolMsgsInBody.length > 0) {
        logger.debug({
          providerId: provider.id,
          toolMsgCount: toolMsgsInBody.length,
          lastToolMsgLength: toolMsgsInBody[toolMsgsInBody.length - 1]?.content?.length
        }, '[ChatView] Body before JSON.stringify');
      }
      
      const visionLimits = images.visionLimits(workspace, provider.id, workspace.model || model);
      if (canSendImages) {
        // Keep the current turn's images and retain older turns newest-first
        // while they fit the per-model limits. Anything dropped becomes a
        // text placeholder so the model keeps the context of what it saw.
        // Runs before the budget fit so token estimates reflect what is sent.
        body.messages = images.retainImages(body.messages, visionLimits);
      }
      self._fitActiveRequestToBudget(body, workspace, msgs);

      const hasImages = body.messages.some(message => Array.isArray(message._songImages) && message._songImages.length);
      if (hasImages && canSendImages) {
        const imageRoot = require('electron').app.getPath('userData');
        body.messages = images.providerMessages(body.messages, {
          root: imageRoot,
          workspaceId: self.workspaceId,
          nativeOllama: usesNativeOllamaApi,
          ...visionLimits
        });
      } else if (hasImages) {
        body.messages = body.messages.map(({ _songImages, _songSyntheticImage, ...message }) => message);
      }

      if (pendingReplaySnapshot) {
        streamLogger.info({
          workspaceId: self.workspaceId,
          providerId: provider.id,
          model,
          turn: currentTurn,
          responseTurn: pendingReplaySnapshot.turn,
          streamedToolCalls: pendingReplaySnapshot.streamedToolCalls,
          ...self._compareAssistantReplay(pendingReplaySnapshot, body.messages)
        }, 'assistant-replay');
        pendingReplaySnapshot = null;
      }
      
      // Validate body structure before serializing
      let bodyStr;
      try {
        bodyStr = JSON.stringify(body);
      } catch (serializeError) {
        logger.error({ 
          err: serializeError.message, 
          requestSummary: summarizeRequestBody(body),
          providerId: provider.id
        }, '[ChatView] Failed to serialize request body');
        throw new Error(`Failed to serialize request body: ${serializeError.message}`);
      }

      streamLogger.info({
        workspaceId: self.workspaceId,
        providerId: provider.id,
        model,
        turn: currentTurn,
        ...self._comparePromptPrefix(body, provider.id, endpoint)
      }, 'prompt-prefix');
      
      // Additional validation: Check if body is too large
      const MAX_BODY_SIZE = 1000000; // 1MB limit
      if (bodyStr.length > MAX_BODY_SIZE) {
        logger.warn({
          providerId: provider.id,
          model,
          bodyLength: bodyStr.length,
          maxLength: MAX_BODY_SIZE,
          message: 'Request body exceeds maximum size - possible truncation issues'
        }, '[ChatView] Request body size warning');
      }
      
      // Debug: Check if the last character is a closing brace
      const lastChar = bodyStr.slice(-1);
      const secondToLast = bodyStr.slice(-2, -1);
      if (lastChar !== '}') {
        logger.error({
          providerId: provider.id,
          model,
          lastChar,
          secondToLast,
          bodyLength: bodyStr.length,
          message: 'Request body does not end with closing brace - possible truncation'
        }, '[ChatView] CRITICAL: Request body appears truncated');
      }
      
      // Validate JSON structure before sending
      try {
        JSON.parse(bodyStr);
      } catch (parseError) {
        logger.error({
          providerId: provider.id,
          model,
          error: parseError.message,
          requestSummary: summarizeRequestBody(body, bodyStr),
          message: 'Request body JSON validation failed'
        }, '[ChatView] Request body JSON validation failed');
        throw new Error(`Request body JSON validation failed: ${parseError.message}`);
      }

      // Context Display: if enabled, push the full request body to the
      // non-focus-stealing context display window so the user can inspect
      // exactly what is being sent to the model (system prompt, tool
      // descriptions, RAG context, conversation history, sampling params).
      if (workspace.contextDisplay) {
        try {
          const displayBody = hasImages ? { ...body, messages: images.redactedMessages(body.messages) } : body;
          windowManager.sendContextToDisplay({
            workspaceId: self.workspaceId,
            providerId: provider.id,
            model,
            turn: currentTurn,
            body: displayBody,
            bodyStr: hasImages ? JSON.stringify(displayBody) : bodyStr
          });
        } catch (ctxErr) {
          logger.warn({ err: ctxErr.message }, '[ChatView] Failed to send context to display window');
        }
      }

      // Log request metadata for debugging when debug mode is enabled.
      if (debug) {
        logger.debug({ 
          providerId: provider.id, 
          model,
          requestSummary: summarizeRequestBody(body, bodyStr)
        }, '[ChatView] Request metadata');
      }
      const url = new URL(chatPath, endpoint);
      const isHttps = url.protocol === 'https:';

      // Stream log: request event
      streamLogger.info({
        workspaceId: self.workspaceId,
        providerId: provider.id,
        model,
        turn: currentTurn,
        endpoint: url.toString(),
        messageCount: msgs.length,
        toolCount: tools ? tools.length : 0,
        toolsInBody: tools ? tools.map(t => t.function.name) : [],
        bodyHasTools: 'tools' in body,
        requestSummary: summarizeRequestBody(body, bodyStr)
      }, 'stream-request');

      dlog('──────────────────────────────────────────');
      dlog('REQUEST →', url.toString());
      dlog('messages:', msgs.length, '| tools:', tools ? tools.length : 0);
        if (debug) {
        logger.debug({
          tag,
          messages: summarizeMessages(msgs),
          tools: summarizeTools(tools),
          bodyBytes: bodyStr.length
        }, 'provider request summary');
      }

      const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      };
      if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`;
      if (provider.id === 'anthropic') {
        headers['x-api-key'] = provider.apiKey || '';
        headers['anthropic-version'] = '2023-06-01';
        delete headers['Authorization'];
      }
      if (provider.id === 'openrouter') {
        headers['HTTP-Referer'] = 'https://cohira.local';
        headers['X-Title'] = 'Cohira';
      }

      const reqStart = Date.now();
      
	      // Use accumulated state if provided (for multi-turn tool loops), otherwise create fresh state.
	      // Agentic tool loops may pass an object that only contains bookkeeping
	      // fields; normalize it before stream preview code reads tool call state.
	      const streamState = accumulatedState || {};
	      if (typeof streamState.rawContent !== 'string') {
	        streamState.rawContent = '';
	      }
	      if (typeof streamState.reasoning !== 'string') {
	        streamState.reasoning = '';
	      }
        if (!streamState.rawReasoningFields) {
          streamState.rawReasoningFields = {};
        }
	      if (!streamState.toolCalls || typeof streamState.toolCalls.entries !== 'function') {
	        streamState.toolCalls = new Map();
	      }
        if (!streamState.rawToolCalls || typeof streamState.rawToolCalls.entries !== 'function') {
          streamState.rawToolCalls = new Map();
        }
	      if (!Object.prototype.hasOwnProperty.call(streamState, 'usage')) {
	        streamState.usage = null;
	      }
	      if (!Object.prototype.hasOwnProperty.call(streamState, 'finishReason')) {
	        streamState.finishReason = null;
	      }
      
      // Track if this is using accumulated state (for progressive updates)
      const isAccumulated = !!accumulatedState;
      let previousContent = streamState.rawContent;
      let previousReasoning = streamState.reasoning;
      
	      let streamLineBuffer = '';
	      let streamEventName = '';
	      let streamEventData = [];
        let streamHasCompletionMarker = false;
	      let streamCompletedByRepetitionGuard = false;
	      let streamEnded = false;
	      let activeRequest = null;
	      const canStopRepeatedLocalOutput = ['cohira-local', 'ollama', 'vllm', 'llama_cpp', 'lmstudio', 'localai'].includes(provider.id);

	      const buildStreamPreview = () => {
	        // Strip leaked reasoning prefix from content (vLLM quirk only — reasoning
	        // models like deepseek stream reasoning in a separate field, so their
	        // content must not be prefix-stripped or the opening words get lost).
	        const cleanedContent = isVllm
	          ? self._stripReasoningPrefix(streamState.rawContent || '', streamState.reasoning || '')
	          : (streamState.rawContent || '');
	        // Streaming-aware reasoning split: handle  thinking... response blocks
	        // token-by-token so reasoning streams live (before the closing tag
	        // arrives) instead of only appearing once the block is complete.
	        const raw = cleanedContent || '';
	        let reasoningFromContent = { reasoning: '', visibleContent: raw };
	        const thinkOpen = raw.search(/<think>/i);
	        if (thinkOpen >= 0) {
	          const before = raw.slice(0, thinkOpen);
	          const after = raw.slice(thinkOpen);
	          const thinkClose = after.search(/<\/think>/i);
	          if (thinkClose >= 0) {
	            // Complete block: reasoning between tags, content after </think>
	            reasoningFromContent.reasoning = after.slice(0, thinkClose).replace(/^<think>/i, '').trim();
	            reasoningFromContent.visibleContent = before + after.slice(thinkClose).replace(/^<\/think>/i, '');
	          } else {
	            // Unclosed: everything after <think> is streaming reasoning
	            reasoningFromContent.reasoning = after.replace(/^<think>/i, '').trim();
	            reasoningFromContent.visibleContent = before;
	          }
	        } else {
	          // No <think> tag — fall back to the other reasoning patterns.
	          reasoningFromContent = self._extractReasoningFromContent(raw);
	        }
	        const localOutput = parseLocalModelOutput(self._stripToolCallBlocks(
	          reasoningFromContent.visibleContent || raw || ''
	        ));
	        const visibleContent = localOutput.content;
	        const reasoning = [streamState.reasoning, reasoningFromContent.reasoning]
	          .filter(Boolean)
	          .join('\n\n')
	          .trim();
	        const finalToolCalls = Array.from(streamState.toolCalls.entries())
	          .sort((a, b) => a[0] - b[0])
	          .map(([, tc]) => tc)
	          .filter(Boolean);
	        return {
	          content: visibleContent,
	          reasoning,
	          tool_calls: finalToolCalls,
	          repetitionDetected: localOutput.repetitionDetected
	        };
	      };

	      const finishStreamOnRepeatedOutput = (preview) => {
	        if (!streamMode || !canStopRepeatedLocalOutput || streamCompletedByRepetitionGuard) {
	          return false;
	        }
	        if (!preview?.repetitionDetected || !ChatView._hasVisibleText(preview.content)) {
	          return false;
	        }

	        streamCompletedByRepetitionGuard = true;
	        const finalToolCalls = Array.isArray(preview.tool_calls) ? preview.tool_calls : [];
	        streamLogger.warn({
	          workspaceId: self.workspaceId,
	          providerId: provider.id,
	          model,
	          turn: currentTurn,
	          responseFormat: 'streamed',
	          contentLength: preview.content.length,
	          toolCallCount: finalToolCalls.length,
	          duration: Date.now() - reqStart,
	          errorReason: 'local-model-repetition-loop'
	        }, 'stream-response-repetition-guard');

	        if (activeRequest) {
	          activeRequest.destroy();
	        }
	        resolve({
	          content: preview.content,
	          toolCalls: finalToolCalls,
	          reasoning: preview.reasoning || '',
            wireReasoning: reasoningOrigin ? streamState.reasoning : undefined,
	          usage: streamState.usage || null
	        });
	        return true;
	      };

	      const updateStreamingMessage = () => {
	        if (!streamMode) {
	          return;
	        }
        
        const preview = buildStreamPreview();
        
        // Use the currentStreamMessageId from accumulatedState (set by agenticLoop)
        // This ensures updates go to the correct chronological bubble
        const targetMessageId = accumulatedState?.currentStreamMessageId || options.streamMessageId;
        
        if (!targetMessageId) {
          return;
        }
        
        const message = self.messages.find(m => m.id === targetMessageId);
        if (!message) {
          return;
        }
        
        message.content = preview.content || message.content || '';
        message.reasoning = preview.reasoning || null;
        message.metadata = {
          ...(message.metadata || {}),
          streaming: true,
          streamingToolCalls: preview.tool_calls?.length || 0,
          isStreamingUpdate: true, // Flag to indicate this is a streaming update
          turnNumber: accumulatedState?.turnNumber || message.metadata?.turnNumber
        };
        message.timestamp = Date.now();
        
        // Emit message-updated event for the renderer to update the bubble
        self.eventEmitter.emit('message-updated', self.workspaceId, message);
        
	        // Emit assistant-stream-chunk to accumulate partial content for error recovery
	        self.eventEmitter.emit('assistant-stream-chunk', self.workspaceId, {
	          content: preview.content || '',
	          reasoning: preview.reasoning || '',
	          replace: true,
	          timestamp: Date.now()
	        });

	        finishStreamOnRepeatedOutput(preview);
	      };

      const mergeToolCallDelta = (toolCalls) => {
        if (!Array.isArray(toolCalls)) return;
        toolCalls.forEach((tc, idx) => {
          const index = typeof tc.index === 'number' ? tc.index : idx;
          const raw = streamState.rawToolCalls.get(index) || { function: {} };
          if (tc.id) raw.id = tc.id;
          if (tc.type) raw.type = tc.type;
          if (typeof tc.function?.name === 'string') raw.function.name = (raw.function.name || '') + tc.function.name;
          if (typeof tc.function?.arguments === 'string') raw.function.arguments = (raw.function.arguments || '') + tc.function.arguments;
          else if (tc.function?.arguments && typeof tc.function.arguments === 'object') raw.function.arguments = tc.function.arguments;
          streamState.rawToolCalls.set(index, raw);
          const existing = streamState.toolCalls.get(index) || {
            id: tc.id || uuid.v4(),
            type: tc.type || 'function',
            function: { name: '', arguments: '' }
          };
          if (tc.id) existing.id = tc.id;
          if (tc.type) existing.type = tc.type;
          if (tc.function) {
            if (typeof tc.function.name === 'string') existing.function.name += tc.function.name;
            if (typeof tc.function.arguments === 'string') existing.function.arguments += tc.function.arguments;
            else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
              existing.function.arguments += JSON.stringify(tc.function.arguments);
            }
          }
          streamState.toolCalls.set(index, existing);
        });
      };

      const handleStreamObject = (parsed, eventName = '') => {
        if (!parsed || typeof parsed !== 'object') return;
        const recordReasoningFields = value => {
          for (const field of ['reasoning', 'reasoning_content', 'thinking']) {
            if (typeof value[field] === 'string') streamState.rawReasoningFields[field] = (streamState.rawReasoningFields[field] || '') + value[field];
          }
        };
        if (parsed.done === true || parsed.type === 'message_stop' || eventName === 'message_stop' || parsed.choices?.[0]?.finish_reason === 'stop') {
          streamHasCompletionMarker = true;
        }
        // Usage-only final frames have choices: []; preserve cumulative counters
        // instead of adding snapshots or losing input counts from message_start.
        responseTiming = { ...responseTiming, ...parsed };
        const reported = parsed.usage || parsed.message?.usage || parsed.x_groq?.usage ||
          (parsed.eval_count != null ? parsed : null) ||
          (parsed.usageMetadata ? parsed : null) ||
          (parsed['amazon-bedrock-invocationMetrics'] ? parsed : null);
        if (reported) streamState.usage = { ...(streamState.usage || {}), ...reported };
        const delta = parsed.choices?.[0]?.delta || parsed.delta || parsed.message || {};
        if (delta.content || delta.text || delta.thinking || delta.reasoning || delta.reasoning_content ||
            delta.partial_json || delta.tool_calls?.length || parsed.text || parsed.content_block?.text) generationClock.output();
        if (parsed.type === 'message_start') return;
        if (parsed.type === 'content_block_start') {
          const block = parsed.content_block || {};
          if (block.type === 'tool_use') mergeToolCallDelta([{ index: parsed.index, id: block.id, type: 'function', function: { name: block.name, arguments: Object.keys(block.input || {}).length ? JSON.stringify(block.input) : '' } }]);
          else if (block.text) streamState.rawContent += block.text;
          else if (block.thinking) streamState.reasoning += block.thinking;
          updateStreamingMessage(); return;
        }
        if (parsed.type === 'content_block_delta') {
          if (delta.text) streamState.rawContent += delta.text;
          if (delta.thinking) streamState.reasoning += delta.thinking;
          if (delta.partial_json) mergeToolCallDelta([{ index: parsed.index, function: { arguments: delta.partial_json } }]);
          updateStreamingMessage(); return;
        }
        if (parsed.type === 'message_delta') { streamState.finishReason = delta.stop_reason; return; }

        if (parsed.choices && parsed.choices[0]) {
          const choice = parsed.choices[0];
          if (choice.finish_reason) {
            streamState.finishReason = choice.finish_reason;
          }
          const delta = choice.delta || choice.message || {};
          recordReasoningFields(delta);
          if (typeof delta.content === 'string') streamState.rawContent += delta.content;
          if (typeof delta.reasoning === 'string') streamState.reasoning += delta.reasoning;
          if (typeof delta.reasoning_content === 'string') streamState.reasoning += delta.reasoning_content;
          if (typeof delta.thinking === 'string') streamState.reasoning += delta.thinking;
          if (Array.isArray(delta.tool_calls)) mergeToolCallDelta(delta.tool_calls);
          updateStreamingMessage();
          return;
        }

        if (parsed.message) {
          const msg = parsed.message;
          recordReasoningFields(msg);
          if (typeof msg.content === 'string') streamState.rawContent += msg.content;
          if (typeof msg.reasoning === 'string') streamState.reasoning += msg.reasoning;
          if (typeof msg.reasoning_content === 'string') streamState.reasoning += msg.reasoning_content;
          if (typeof msg.thinking === 'string') streamState.reasoning += msg.thinking;
          if (Array.isArray(msg.tool_calls)) {
            streamState.toolCalls.clear();
            streamState.rawToolCalls.clear();
            mergeToolCallDelta(msg.tool_calls);
          }
          updateStreamingMessage();
          return;
        }

        if (Array.isArray(parsed.content)) {
          parsed.content.forEach(part => {
            if (!part) return;
            recordReasoningFields(part);
            if (typeof part.text === 'string') streamState.rawContent += part.text;
            if (typeof part.thinking === 'string') streamState.reasoning += part.thinking;
            if (typeof part.reasoning === 'string') streamState.reasoning += part.reasoning;
            if (typeof part.reasoning_content === 'string') streamState.reasoning += part.reasoning_content;
          });
          updateStreamingMessage();
          return;
        }

        if (typeof parsed.text === 'string') {
          streamState.rawContent += parsed.text;
          updateStreamingMessage();
          return;
        }

        if (eventName === 'message_stop' || parsed.type === 'message_stop' || parsed.done === true) {
          // Ollama native /api/chat signals the stop reason via `done_reason`
          // (e.g. "length", "stop", "tool_calls"). Surface it so truncated
          // outputs (reasoning consuming the full num_predict budget) are
          // visible in stream.log instead of looking like a clean stop.
          if (parsed.done_reason) {
            streamState.finishReason = parsed.done_reason;
          }
          if (parsed.message && typeof parsed.message.content === 'string' && !streamState.rawContent) {
            streamState.rawContent = parsed.message.content;
          }
          updateStreamingMessage();
        }
      };

      const flushStreamEvent = () => {
        const payload = streamEventData.join('\n').trim();
        const eventName = streamEventName;
        streamEventName = '';
        streamEventData = [];
        if (payload === '[DONE]') {
          streamHasCompletionMarker = true;
          return;
        }
        if (!payload) return;
        try {
          handleStreamObject(JSON.parse(payload), eventName);
        } catch (_) {
          if (payload) {
            streamState.rawContent += payload;
            updateStreamingMessage();
          }
        }
      };

	      const req = require(isHttps ? 'https' : 'http').request(
        {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + (url.search || ''),
          method: 'POST',
          headers,
          timeout: 600000,
          signal: options.signal || null
        },
	        (res) => {
	          dlog('headers:', JSON.stringify(res.headers));
	          let data = '';
	          res.on('data', chunk => {
	            if (streamCompletedByRepetitionGuard) {
	              return;
	            }
	            const chunkStr = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
		            data += chunkStr;
            if (!streamMode) {
              return;
            }

            streamLineBuffer += chunkStr;
            let newlineIndex;
            while ((newlineIndex = streamLineBuffer.indexOf('\n')) !== -1) {
              const rawLine = streamLineBuffer.slice(0, newlineIndex).replace(/\r$/, '');
              streamLineBuffer = streamLineBuffer.slice(newlineIndex + 1);

              if (!rawLine.trim()) {
                flushStreamEvent();
                continue;
              }

              if (rawLine.startsWith('event:')) {
                flushStreamEvent();
                streamEventName = rawLine.slice(6).trim();
                continue;
              }

              if (rawLine.startsWith('data:')) {
                streamEventData.push(rawLine.slice(5).trimStart());
                continue;
              }

              // Skip SSE comment lines (e.g. OpenRouter keepalive ": OPENROUTER PROCESSING")
              if (rawLine.startsWith(':')) {
                continue;
              }

              flushStreamEvent();

              if (rawLine.startsWith('{') || rawLine.startsWith('[')) {
                try {
                  handleStreamObject(JSON.parse(rawLine));
                } catch (_) {
                  streamState.rawContent += rawLine;
                  updateStreamingMessage();
                }
              } else {
                streamState.rawContent += rawLine;
                updateStreamingMessage();
              }
            }
	          });
	          res.on('error', err => {
	            if (streamCompletedByRepetitionGuard) {
	              return;
	            }
	            streamLogger.error({
	              workspaceId: self.workspaceId,
	              providerId: provider.id,
	              model,
	              turn: currentTurn,
	              duration: Date.now() - reqStart,
	              errorReason: 'response-stream-error',
	              errorMessage: err.message
	            }, 'stream-response-error');
	            derr('Response stream error:', err.message);
	            reject(new Error(`Response stream error: ${err.message}`));
	          });
            res.on('end', async () => {
	            if (streamCompletedByRepetitionGuard) {
	              return;
	            }
		            if (res.statusCode >= 400) {
		              let errorMsg = `Provider returned ${res.statusCode}`;
		              if (data && data.length > 0) {
                    errorMsg += `: ${data.slice(0, 300)}`;
		                if (res.statusCode === 401 || res.statusCode === 403) {
		                  errorMsg += ' (check API key)';
		                }
		              }

		              // Special handling for Ollama JSON errors
		              if (usesNativeOllamaApi && data.includes('Value looks like object, but can\'t find closing')) {
		                errorMsg += ' (Malformed JSON in request - check tool call formatting)';
		                logger.error({
		                  workspaceId: self.workspaceId,
		                  providerId: provider.id,
		                  model,
		                  turn: currentTurn,
		                  statusCode: res.statusCode,
		                  requestSummary: summarizeRequestBody(body, bodyStr),
                      errorBody: hasImages ? '[omitted for image privacy]' : data.slice(0, 500)
		                }, '[ChatView] Ollama JSON formatting error - review tool call structure');
		              }

		              streamLogger.warn({
		                workspaceId: self.workspaceId,
		                providerId: provider.id,
		                model,
		                turn: currentTurn,
		                statusCode: res.statusCode,
		                responseBytes: data.length,
		                duration: Date.now() - reqStart,
                    errorBody: hasImages ? '[omitted for image privacy]' : data.slice(0, 500)
		              }, 'stream-response-error');
                  derr(`HTTP ${res.statusCode} error body:`, hasImages ? '[omitted for image privacy]' : data.slice(0, 500));
		              return reject(new Error(errorMsg));
            }

            if (streamMode) {
              flushStreamEvent();
              if (streamLineBuffer.trim()) {
                const leftover = streamLineBuffer.trim();
                streamLineBuffer = '';
                if (leftover === '[DONE]' || leftover === 'data: [DONE]') {
                  streamHasCompletionMarker = true;
                } else if (leftover) {
                  try {
                    handleStreamObject(JSON.parse(leftover));
                  } catch (_) {
                    streamState.rawContent += leftover;
                  }
                }
              }

              const preview = buildStreamPreview();
              const finalToolCalls = preview.tool_calls;

              if (!streamHasCompletionMarker && finalToolCalls.length === 0 && ChatView._hasVisibleText(preview.content)) {
                try {
                  await require('timers/promises').setTimeout(10000, undefined, { signal: options.signal || undefined });
                } catch (error) {
                  return reject(error);
                }
              }

              // Check if we're still processing tool calls before declaring empty response
              // Instead of await, we use setTimeout to delay the check
              if (!ChatView._hasVisibleText(preview.content) && finalToolCalls.length === 0) {
                // Wait a bit to see if tool results arrive
                setTimeout(() => {
                  const updatedPreview = buildStreamPreview();
                  const updatedToolCalls = updatedPreview.tool_calls;
                  
                  // Check again after delay, but only if we're not still processing tools
                  if (!ChatView._hasVisibleText(updatedPreview.content) && updatedToolCalls.length === 0) {
                    const errMsg = 'Provider returned empty assistant output (no content, no tool_calls)';
                    streamLogger.error({
                      workspaceId: self.workspaceId,
                      providerId: provider.id,
                      model,
                      turn: currentTurn,
                      statusCode: res.statusCode,
                      responseBytes: data.length,
                      duration: Date.now() - reqStart,
                      errorReason: 'empty-assistant-output'
                    }, 'stream-response-error');
                    return reject(new Error(errMsg));
                  }
                  
                  // If we passed the empty check, proceed with normal resolution
                  streamLogger.info({
                    workspaceId: self.workspaceId,
                    providerId: provider.id,
                    model,
                    turn: currentTurn,
                    statusCode: res.statusCode,
                    responseFormat: 'streamed',
                    contentLength: updatedPreview.content.length,
                    toolCallCount: updatedToolCalls.length,
                    responseBytes: data.length,
                    duration: Date.now() - reqStart,
                    finishReason: streamState.finishReason || null,
                    content: updatedPreview.content,
                    toolCalls: updatedToolCalls
                  }, 'stream-response');

                  return resolve({
                    content: updatedPreview.content,
                    toolCalls: updatedToolCalls,
                    reasoning: updatedPreview.reasoning || '',
                    wireReasoning: reasoningOrigin ? streamState.reasoning : undefined,
                    usage: streamState.usage || null
                  });
                }, 100);
                return; // Exit early to avoid double resolution
              }

              streamLogger.info({
                workspaceId: self.workspaceId,
                providerId: provider.id,
                model,
                turn: currentTurn,
                statusCode: res.statusCode,
                responseFormat: 'streamed',
                contentLength: preview.content.length,
                toolCallCount: finalToolCalls.length,
                responseBytes: data.length,
                duration: Date.now() - reqStart,
                finishReason: streamState.finishReason || null,
                content: preview.content,
                toolCalls: finalToolCalls,
                rawContentHead: (streamState.rawContent || '').slice(0, 400),
                reasoningLen: (streamState.reasoning || '').length,
                previewReasoningLen: (preview.reasoning || '').length
              }, 'stream-response');

              return resolve({
                content: preview.content,
                toolCalls: finalToolCalls,
                reasoning: preview.reasoning || '',
                wireReasoning: reasoningOrigin ? streamState.reasoning : undefined,
                usage: streamState.usage || null
              });
            }

            try {
              const parsed = JSON.parse(data);
              responseTiming = parsed;
              dlog('PARSED:', hasImages ? '[omitted for image privacy]' : JSON.stringify(parsed).slice(0, 500));
              // OpenAI / LM Studio / OpenAI-compatible API format
              if (parsed.choices && parsed.choices[0]) {
                const choice = parsed.choices[0];
                const msg = choice.message || {};
                sourceMessage = msg;
                const rawContent = (typeof msg.content === 'string') ? msg.content : '';
                // Strip leaked reasoning prefix from content (vLLM quirk only).
                const cleanedContent = isVllm
                  ? self._stripReasoningPrefix(rawContent, msg.reasoning || '')
                  : rawContent;
                const extractedReasoning = self._extractReasoningFromContent(cleanedContent);
                const wireReasoning = typeof msg.reasoning === 'string' ? msg.reasoning : (typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '');
                const reasoning = wireReasoning || extractedReasoning.reasoning || '';
                const finalToolCalls = (Array.isArray(msg.tool_calls) && msg.tool_calls.length)
                  ? msg.tool_calls
                  : [];
                const finalContentSource = extractedReasoning.visibleContent || msg.content || (!finalToolCalls.length && typeof msg.reasoning === 'string' && msg.reasoning) || '';
                const finalContent = self._sanitizeModelOutput(finalContentSource);

                // Check if we're still processing tool calls before declaring empty response
                // Instead of await, we use setTimeout to delay the check
                if (!finalContent && finalToolCalls.length === 0) {
                  // Wait a bit to see if tool results arrive
                  setTimeout(() => {
                    // Check again after delay
                    if (!finalContent && finalToolCalls.length === 0) {
                      const errMsg = 'Provider returned empty assistant output (no content, no tool_calls)';
                      streamLogger.error({
                        workspaceId: self.workspaceId,
                        providerId: provider.id,
                        model,
                        turn: currentTurn,
                        statusCode: res.statusCode,
                        responseBytes: data.length,
                        duration: Date.now() - reqStart,
                        errorReason: 'empty-assistant-output'
                      }, 'stream-response-error');
                      return reject(new Error(errMsg));
                    }
                    
                    // If we passed the empty check, proceed with normal resolution
                    dlog('→ OpenAI format | content length:', finalContent.length, '| tool_calls:', finalToolCalls.length);
                    // Stream log: success (OpenAI format)
                    streamLogger.info({
                      workspaceId: self.workspaceId,
                      providerId: provider.id,
                      model,
                      turn: currentTurn,
                      statusCode: res.statusCode,
                      responseFormat: 'openai',
                      contentLength: finalContent.length,
                      toolCallCount: finalToolCalls.length,
                      responseBytes: data.length,
                      duration: Date.now() - reqStart,
                      finishReason: choice.finish_reason || null,
                      content: finalContent,
                      toolCalls: finalToolCalls
                    }, 'stream-response');
                    resolve({ content: finalContent, toolCalls: finalToolCalls, reasoning: reasoning || '', wireReasoning: reasoningOrigin ? wireReasoning : undefined, usage: parsed.usage || (parsed.eval_count != null || parsed.usageMetadata || parsed.meta?.tokens || parsed['amazon-bedrock-invocationMetrics'] ? parsed : null) });
                  }, 100);
                  return; // Exit early to avoid double resolution
                }

                dlog('→ OpenAI format | content length:', finalContent.length, '| tool_calls:', finalToolCalls.length);
                // Stream log: success (OpenAI format)
                streamLogger.info({
                  workspaceId: self.workspaceId,
                  providerId: provider.id,
                  model,
                  turn: currentTurn,
                  statusCode: res.statusCode,
                  responseFormat: 'openai',
                  contentLength: finalContent.length,
                  toolCallCount: finalToolCalls.length,
                  responseBytes: data.length,
                  duration: Date.now() - reqStart,
                  content: finalContent,
                  toolCalls: finalToolCalls
                }, 'stream-response');
resolve({ content: finalContent, toolCalls: finalToolCalls, reasoning: reasoning || '', wireReasoning: reasoningOrigin ? wireReasoning : undefined, usage: parsed.usage || (parsed.eval_count != null || parsed.usageMetadata || parsed.meta?.tokens || parsed['amazon-bedrock-invocationMetrics'] ? parsed : null) });
                // Ollama format (also supports tool_calls since v0.3)
              } else if (parsed.message) {
                const omsg = parsed.message;
                sourceMessage = omsg;
                const rawContent = (typeof omsg.content === 'string') ? omsg.content : '';
                // Strip leaked reasoning prefix from content (vLLM quirk only).
                const cleanedContent = isVllm
                  ? self._stripReasoningPrefix(rawContent, omsg.reasoning || '')
                  : rawContent;
                const extractedReasoning = self._extractReasoningFromContent(cleanedContent);
                const reasoning = omsg.reasoning || extractedReasoning.reasoning || '';
                const finalToolCalls = (Array.isArray(omsg.tool_calls) && omsg.tool_calls.length)
                  ? omsg.tool_calls
                  : [];
                const finalContentSource = extractedReasoning.visibleContent || omsg.content || (!finalToolCalls.length && typeof omsg.reasoning === 'string' && omsg.reasoning) || '';
                const finalContent = self._sanitizeModelOutput(finalContentSource);

                // Check if we're still processing tool calls before declaring empty response
                // Instead of await, we use setTimeout to delay the check
                if (!finalContent && finalToolCalls.length === 0) {
                  // Wait a bit to see if tool results arrive
                  setTimeout(() => {
                    // Check again after delay
                    if (!finalContent && finalToolCalls.length === 0) {
                      const errMsg = 'Provider returned empty assistant output (no content, no tool_calls)';
                      streamLogger.error({
                        workspaceId: self.workspaceId,
                        providerId: provider.id,
                        model,
                        turn: currentTurn,
                        statusCode: res.statusCode,
                        responseBytes: data.length,
                        duration: Date.now() - reqStart,
                        errorReason: 'empty-assistant-output'
                      }, 'stream-response-error');
                      return reject(new Error(errMsg));
                    }
                    
                    // If we passed the empty check, proceed with normal resolution
                    dlog('→ Ollama format | content length:', finalContent.length, '| tool_calls:', finalToolCalls.length);
                    // Stream log: success (Ollama format)
                    streamLogger.info({
                      workspaceId: self.workspaceId,
                      providerId: provider.id,
                      model,
                      turn: currentTurn,
                      statusCode: res.statusCode,
                      responseFormat: 'ollama',
                      contentLength: finalContent.length,
                      toolCallCount: finalToolCalls.length,
                      responseBytes: data.length,
                      duration: Date.now() - reqStart,
                      content: finalContent,
                      toolCalls: finalToolCalls
                    }, 'stream-response');
                    resolve({ content: finalContent, toolCalls: finalToolCalls, reasoning: reasoning || '', usage: parsed.usage || (parsed.eval_count != null || parsed.usageMetadata || parsed.meta?.tokens || parsed['amazon-bedrock-invocationMetrics'] ? parsed : null) });
                  }, 100);
                  return; // Exit early to avoid double resolution
                }

                dlog('→ Ollama format | content length:', finalContent.length, '| tool_calls:', finalToolCalls.length);
                // Stream log: success (Ollama format)
                streamLogger.info({
                  workspaceId: self.workspaceId,
                  providerId: provider.id,
                  model,
                  turn: currentTurn,
                  statusCode: res.statusCode,
                  responseFormat: 'ollama',
                  contentLength: finalContent.length,
                  toolCallCount: finalToolCalls.length,
                  responseBytes: data.length,
                  duration: Date.now() - reqStart,
                  content: finalContent,
                  toolCalls: finalToolCalls
                }, 'stream-response');
resolve({ content: finalContent, toolCalls: finalToolCalls, reasoning: reasoning || '', usage: parsed.usage || (parsed.eval_count != null || parsed.usageMetadata || parsed.meta?.tokens || parsed['amazon-bedrock-invocationMetrics'] ? parsed : null) });
              // Anthropic format
              } else if (parsed.content && Array.isArray(parsed.content)) {
                const text = parsed.content.map(c => c.text || '').join('');
                const reasoning = parsed.content
                  .filter(c => c.type === 'thinking')
                  .map(c => c.thinking || '')
                  .join('');
                // Strip leaked reasoning prefix from content (vLLM quirk only).
                const cleanedText = isVllm
                  ? self._stripReasoningPrefix(text, reasoning)
                  : text;
                const extractedReasoning = self._extractReasoningFromContent(cleanedText);
                const finalText = self._sanitizeModelOutput(extractedReasoning.visibleContent || cleanedText);
                const finalReasoning = reasoning || extractedReasoning.reasoning || '';
                dlog('→ Anthropic format | content length:', text.length);
                // Stream log: success (Anthropic format)
                streamLogger.info({
                  workspaceId: self.workspaceId,
                  providerId: provider.id,
                  model,
                  turn: currentTurn,
                  statusCode: res.statusCode,
                  responseFormat: 'anthropic',
                  contentLength: finalText.length,
                  toolCallCount: 0,
                  responseBytes: data.length,
                  duration: Date.now() - reqStart,
                  content: finalText,
                  toolCalls: []
                }, 'stream-response');
resolve({ content: finalText, toolCalls: [], reasoning: finalReasoning || '', usage: parsed.usage || (parsed.eval_count != null || parsed.usageMetadata || parsed.meta?.tokens || parsed['amazon-bedrock-invocationMetrics'] ? parsed : null) });
              } else {
                // Stream log: unrecognized format error
                streamLogger.error({
                  workspaceId: self.workspaceId,
                  providerId: provider.id,
                  model,
                  turn: currentTurn,
                  statusCode: res.statusCode,
                  responseBytes: data.length,
                  duration: Date.now() - reqStart,
                  errorReason: 'unrecognized-response-format',
                  responseSample: hasImages ? '[omitted for image privacy]' : JSON.stringify(parsed).slice(0, 400)
                }, 'stream-response-error');
                derr('Unrecognised response structure:', hasImages ? '[omitted for image privacy]' : JSON.stringify(parsed).slice(0, 400));
                reject(new Error(hasImages ? 'Unexpected response format for image request.' : `Unexpected response format: ${data.slice(0, 300)}`));
              }
            } catch (e) {
              // Stream log: JSON parse error
              streamLogger.error({
                workspaceId: self.workspaceId,
                providerId: provider.id,
                model,
                turn: currentTurn,
                statusCode: res.statusCode,
                responseBytes: data.length,
                duration: Date.now() - reqStart,
                errorReason: 'json-parse-error',
                errorMessage: hasImages ? 'Image request response could not be parsed.' : e.message,
                rawSample: hasImages ? '[omitted for image privacy]' : data.slice(0, 300)
              }, 'stream-response-error');
              derr('JSON parse error:', hasImages ? '[omitted for image privacy]' : e.message, '| raw:', hasImages ? '[omitted for image privacy]' : data.slice(0, 300));
              reject(new Error(hasImages ? 'Failed to parse image request response.' : `Failed to parse provider response: ${e.message}`));
            }
          });
        }
	      );
	      activeRequest = req;
	      req.on('error', err => {
	        if (streamCompletedByRepetitionGuard) {
	          return;
	        }
	        // Stream log: network error
        streamLogger.error({
          workspaceId: self.workspaceId,
          providerId: provider.id,
          model,
          turn: currentTurn,
          duration: Date.now() - reqStart,
          errorReason: 'network-error',
          errorMessage: err.message
        }, 'stream-response-error');
        derr('Request error:', err.message);
        reject(new Error(`Request failed: ${err.message}`));
	      });
	      req.on('timeout', () => {
	        if (streamCompletedByRepetitionGuard) {
	          return;
	        }
	        // Stream log: timeout error
        streamLogger.error({
          workspaceId: self.workspaceId,
          providerId: provider.id,
          model,
          turn: currentTurn,
          duration: Date.now() - reqStart,
          errorReason: 'request-timeout'
        }, 'stream-response-error');
        derr('Request timed out after 120s');
        req.destroy();
        reject(new Error('Request timed out'));
      });
      dlog('sending', bodyStr.length, 'bytes...');
      dlog('body has tools:', 'tools' in body, '| tool_choice:', body.tool_choice);
      if (body.tools) {
        dlog('tools in body:', body.tools.map(t => t.function.name).join(', '));
      }
      
      // CRITICAL DEBUG: Log exact bytes being sent
      // Find the tool message content in the body
      const toolContentMatch = bodyStr.match(/"content":"([^"]*)"/g);
      const lastToolContent = toolContentMatch ? toolContentMatch[toolContentMatch.length - 1] : null;
      
      logger.error({
        providerId: provider.id,
        bodyLength: bodyStr.length,
        bodyByteLength: Buffer.byteLength(bodyStr),
        contentLengthHeader: headers['Content-Length'],
        last50Chars: hasImages ? '[image request]' : bodyStr.slice(-50),
        endsWithBrace: bodyStr.endsWith('}'),
        lastToolContentPreview: lastToolContent ? lastToolContent.slice(0, 100) : 'none',
        lastToolContentCharCodes: lastToolContent ? [...lastToolContent.slice(-10)].map(c => c.charCodeAt(0)) : [],
        message: 'CRITICAL: About to send HTTP request'
      }, '[ChatView] CRITICAL: About to send HTTP request');
      
      // Add additional validation before sending
      if (bodyStr.length > 900000) { // 900KB warning threshold
        logger.warn({
          providerId: provider.id,
          bodyLength: bodyStr.length,
          message: 'Large request body - potential truncation risk'
        }, '[ChatView] Large request body warning');
      }
      
      // Send the request body in one shot — Node handles backpressure correctly
      req.write(bodyStr, 'utf8');
      req.end();
    });

    // Wrap callOnce with fallback logic: retry once on specific errors with stream:false fallback
    let retryAttempt = 0;
    const callOnceWithFallback = async (msgs, tools, forceStreamMode = null, accumulatedState = null) => {
      try {
        retryAttempt = 0;
        return await callOnce(msgs, tools, forceStreamMode, accumulatedState);
      } catch (error) {
        // Determine if error is retryable (HTTP 5xx, timeout, JSON parse error)
        // Do NOT retry on: auth errors (4xx), client errors, tool call errors
        const isRetryable =
          error.message.includes('500') ||
          error.message.includes('502') ||
          error.message.includes('503') ||
          error.message.includes('504') ||
          error.message.includes('timeout') ||
          error.message.includes('json-parse') ||
          error.message.includes('ECONNREFUSED');

        if (isRetryable && retryAttempt === 0) {
          retryAttempt++;
          dlog(`[FALLBACK] Retrying with stream:false after error: ${error.message}`);
          streamLogger.warn({
            workspaceId: self.workspaceId,
            providerId: provider.id,
            model,
            errorReason: 'streaming-fallback-triggered',
            originalError: error.message,
            retryAttempt
          }, 'stream-fallback');

          // Retry with explicit stream:false (already default, but ensuring here)
          // The fallback is implicit since callOnce already uses stream:false
          // This retry will use the exact same logic, which should help with transient errors
          return await callOnce(msgs, tools, false, accumulatedState);
        }

        // If not retryable or already retried, throw the original error
        throw error;
      }
    };

    // Capture reasoning from first response, then pass through agenticLoop
    let capturedReasoning = '';
    let lastWireReasoning;
    const callOnceWithReasoningCapture = async (msgs, tools, forceStreamMode = null, accumulatedState = null) => {
      const response = await withRetry(
        () => callOnceWithFallback(msgs, tools, forceStreamMode, accumulatedState),
        {
          maxRetries: 2,
          backoffMs: 1000,
          timeoutMs: 600000,
          operation: `callProvider/${provider.id}/${model}`,
        }
      );
      // Capture reasoning from the first call (before any tool execution)
      if (capturedReasoning === '' && response.reasoning) {
        capturedReasoning = response.reasoning;
      }
      lastWireReasoning = response.wireReasoning;
      lastResponseMetrics = response.responseMetrics;
      usageSamples.push(usageMeter.createSample({
        providerId: provider.id,
        input: msgs,
        output: response.content || '',
        usage: response.usage
      }));
      const requestUsage = usageMeter.normalizeUsage(response.usage);
      const usageSource = response.usage?.last_token_usage || response.usage?.info?.last_token_usage ||
        response.usage?.usage?.last_token_usage || response.usage;
      const reportedCachedTokens = usageSource?.prompt_tokens_details?.cached_tokens ??
        usageSource?.input_tokens_details?.cache_read_input_tokens ?? usageSource?.cached_input_tokens ??
        usageSource?.cached_tokens ?? usageSource?.cachedTokens;
      streamLogger.info({
        workspaceId: self.workspaceId,
        providerId: provider.id,
        model,
        turn: turnIndex - 1,
        inputTokens: requestUsage?.inputTokens ?? null,
        cachedTokens: reportedCachedTokens == null ? null : requestUsage?.cachedTokens ?? null
      }, 'prompt-cache-usage');
      return response;
    };

dlog('starting agenticLoop | enableTools:', enableTools, '| useReact:', useReact);
  const rawResult = await agenticLoop(callOnceWithReasoningCapture, messages, { enableTools, useReact, isOllama: usesNativeOllamaApi, reasoningField: reasoningOrigin ? 'reasoning_content' : null, reasoningOrigin, toolContext: {
       workingDir: workspace.workingDir,
       workspaceId: this.workspaceId,
       openImage: filePath => {
         const imageAttachment = images.storeImage(filePath, { root: require('electron').app.getPath('userData'), workspaceId: this.workspaceId, workingDir: workspace.workingDir, restrictToWorkingDir: true });
         const status = canSendImages ? 'The image is included in the next model request.' : (!supportsImages ? 'The selected model is not configured for image input.' : 'Sending images to this remote provider is disabled.');
         return { imageAttachment, sendToModel: canSendImages, content: `Opened ${imageAttachment.name} (${imageAttachment.mimeType}, ${imageAttachment.size} bytes). ${status}\n\n![Image](${imageAttachment.url})` };
       }
     }, eventEmitter: this.eventEmitter, workspaceId: this.workspaceId, signal: options.signal,
       prepareToolResult: content => this._prepareToolResult(content, workspace) });
     
     const resultContent = typeof rawResult === 'object' && rawResult !== null ? rawResult.content : rawResult;
     const toolCalls = typeof rawResult === 'object' && rawResult !== null ? rawResult.toolCalls : [];
     dlog('agenticLoop done | response length:', resultContent.length);
     const aggregateUsage = usageSamples.length
       ? usageMeter.aggregateSamples(usageSamples)
       : usageMeter.estimateUsage(messages, resultContent);
     await usageMeter.recordUsage({
       workspaceId: workspace.id,
       providerId: provider.id,
       model,
       requestId: options.routeDecision?.requestId || usageRequestId,
       ...aggregateUsage,
       cloud: options.routeDecision?.selectedMode ? options.routeDecision.selectedMode === 'cloud-api' : usageMeter.isCloudProvider(provider),
       metadata: routeResolver.routeMetadata(options.routeDecision, {
         source: 'chat',
         providerEndpoint: endpoint,
         internalCallCount: usageSamples.length,
         toolCallCount: Array.isArray(toolCalls) ? toolCalls.length : 0,
         usageSource: aggregateUsage.source || '',
         usageAggregation: aggregateUsage.aggregation || '',
         ignoredProviderUsageReason: aggregateUsage.ignoredProviderUsageReason || ''
       })
     });
     // Return object with both content and reasoning, plus actual token usage
     return {
       content: resultContent,
       reasoning: capturedReasoning,
      wireReasoning: lastWireReasoning,
      wireReasoningOrigin: reasoningOrigin,
       toolCalls,
       responseMetrics: lastResponseMetrics,
       outputTokens: aggregateUsage.outputTokens || 0,
       inputTokens: aggregateUsage.inputTokens || 0
     };
  }
  
  /**
   * Regenerate the last assistant response
   */
  async regenerateLastResponse() {
    const lastUserIdx = this.messages.map(m => m.role).lastIndexOf('user');
    if (lastUserIdx === -1 || lastUserIdx >= this.messages.length - 1) {
      return null;
    }
    
    // Remove the last assistant response
    const lastAssistantIdx = this.messages.findIndex((m, i) => 
      i > lastUserIdx && m.role === 'assistant'
    );
    
    if (lastAssistantIdx !== -1) {
      this.messages.splice(lastAssistantIdx, 1);
    }
    
    // Get the user message content
    const userMsg = this.messages[lastUserIdx];
    
    // Send again
    return this.sendMessage(userMsg.content, userMsg.metadata);
  }
  
  /**
   * Clear all messages
   */
  clearMessages() {
    this.messages = [];
    workspaces.clearChatHistory(this.workspaceId);
    this.eventEmitter.emit('cleared');
  }
  
  /**
   * Get all messages
   */
  getMessages() {
    return [...this.messages];
  }

  /**
   * Whether this view currently has an in-flight model turn (sendMessage).
   * Used by the auto-resume logic to avoid injecting a push event while the
   * model is already running (the agenticLoop buffers those itself).
   */
  isBusy() {
    return this._isResponding === true;
  }
  
  /**
   * Subscribe to events
   */
  on(event, callback) {
    this.eventEmitter.on(event, callback);
    return () => this.eventEmitter.removeListener(event, callback);
  }
  
  /**
   * Destroy the chat view
   */
  destroy() {
    this.eventEmitter.removeAllListeners();
    if (this.abortController) {
      this.abortController.abort();
    }
  }
}

// ============================================
// CHAT VIEW MANAGER
// ============================================

class ChatViewManager {
  constructor() {
    this.views = new Map();
    this.eventEmitter = new EventEmitter();
    this.eventEmitter.setMaxListeners(20);
  }
  
  /**
   * Create or get a chat view for a workspace
   */
  getView(workspaceId) {
    if (!this.views.has(workspaceId)) {
      const view = new ChatView(workspaceId);
      this.views.set(workspaceId, view);
      
      // Forward events with namespaced listeners for proper cleanup
      const messageAddedHandler = (wid, msg) => {
        this.eventEmitter.emit('message-added', wid, msg);
      };
      
      const messageUpdatedHandler = (wid, msg) => {
        this.eventEmitter.emit('message-updated', wid, msg);
      };

      const toolCallStatusHandler = (wid, status) => {
        this.eventEmitter.emit('tool-call-status', wid, status);
      };

      const assistantStreamStartedHandler = (wid, data) => {
        this.eventEmitter.emit('assistant-stream-started', wid, data);
      };

      const assistantStreamEndedHandler = (wid, data) => {
        this.eventEmitter.emit('assistant-stream-ended', wid, data);
      };

      const toolCallStartedHandler = (wid, data) => {
        this.eventEmitter.emit('tool-call-started', wid, data);
      };

      const toolCallCompletedHandler = (wid, data) => {
        this.eventEmitter.emit('tool-call-completed', wid, data);
      };

      const busyChangedHandler = (wid, isBusy) => {
        this.eventEmitter.emit('busy-changed', wid, isBusy);
      };
      
      view.on('message-added', messageAddedHandler);
      view.on('message-updated', messageUpdatedHandler);
      view.on('tool-call-status', toolCallStatusHandler);
      view.on('assistant-stream-started', assistantStreamStartedHandler);
      view.on('assistant-stream-ended', assistantStreamEndedHandler);
      view.on('tool-call-started', toolCallStartedHandler);
      view.on('tool-call-completed', toolCallCompletedHandler);
      view.on('busy-changed', busyChangedHandler);
      
      // Store handlers for cleanup
      view._messageAddedHandler = messageAddedHandler;
      view._messageUpdatedHandler = messageUpdatedHandler;
      view._toolCallStatusHandler = toolCallStatusHandler;
      view._assistantStreamStartedHandler = assistantStreamStartedHandler;
      view._assistantStreamEndedHandler = assistantStreamEndedHandler;
      view._toolCallStartedHandler = toolCallStartedHandler;
      view._toolCallCompletedHandler = toolCallCompletedHandler;
      view._busyChangedHandler = busyChangedHandler;
    }
    
    return this.views.get(workspaceId);
  }
  
  /**
   * Close a chat view
   */
  closeView(workspaceId) {
    const view = this.views.get(workspaceId);
    if (view) {
      // Clean up event listeners before destroying
      if (view._messageAddedHandler) {
        view.eventEmitter.removeListener('message-added', view._messageAddedHandler);
      }
      if (view._messageUpdatedHandler) {
        view.eventEmitter.removeListener('message-updated', view._messageUpdatedHandler);
      }
        if (view._toolCallStatusHandler) {
          view.eventEmitter.removeListener('tool-call-status', view._toolCallStatusHandler);
        }
      if (view._assistantStreamStartedHandler) {
        view.eventEmitter.removeListener('assistant-stream-started', view._assistantStreamStartedHandler);
      }
      if (view._assistantStreamEndedHandler) {
        view.eventEmitter.removeListener('assistant-stream-ended', view._assistantStreamEndedHandler);
      }
      if (view._toolCallStartedHandler) {
        view.eventEmitter.removeListener('tool-call-started', view._toolCallStartedHandler);
      }
      if (view._toolCallCompletedHandler) {
        view.eventEmitter.removeListener('tool-call-completed', view._toolCallCompletedHandler);
      }
      if (view._busyChangedHandler) {
        view.eventEmitter.removeListener('busy-changed', view._busyChangedHandler);
      }
      view.destroy();
      this.views.delete(workspaceId);
    }
  }
  
  /**
   * Close all views
   */
  closeAllViews() {
    this.views.forEach((view, id) => {
      // Clean up event listeners before destroying
      if (view._messageAddedHandler) {
        view.eventEmitter.removeListener('message-added', view._messageAddedHandler);
      }
      if (view._messageUpdatedHandler) {
        view.eventEmitter.removeListener('message-updated', view._messageUpdatedHandler);
      }
        if (view._toolCallStatusHandler) {
          view.eventEmitter.removeListener('tool-call-status', view._toolCallStatusHandler);
        }
      if (view._assistantStreamStartedHandler) {
        view.eventEmitter.removeListener('assistant-stream-started', view._assistantStreamStartedHandler);
      }
      if (view._assistantStreamEndedHandler) {
        view.eventEmitter.removeListener('assistant-stream-ended', view._assistantStreamEndedHandler);
      }
      if (view._toolCallStartedHandler) {
        view.eventEmitter.removeListener('tool-call-started', view._toolCallStartedHandler);
      }
      if (view._toolCallCompletedHandler) {
        view.eventEmitter.removeListener('tool-call-completed', view._toolCallCompletedHandler);
      }
      if (view._busyChangedHandler) {
        view.eventEmitter.removeListener('busy-changed', view._busyChangedHandler);
      }
      view.destroy();
    });
    this.views.clear();
  }
  
  /**
   * Subscribe to events
   */
  on(event, callback) {
    this.eventEmitter.on(event, callback);
    return () => this.eventEmitter.removeListener(event, callback);
  }
  
  /**
   * Get all active views
   */
  getAllViews() {
    return Array.from(this.views.entries()).map(([id, view]) => ({
      workspaceId: id,
      messages: view.getMessages()
    }));
  }
}

// ============================================
// EXPORTS
// ============================================

const chatViewManager = new ChatViewManager();

module.exports = {
  ChatView,
  ChatViewManager,
  chatViewManager
};
