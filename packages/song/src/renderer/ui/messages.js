/**
 * @file Renderer UI messages module.
 * @description Message appending, element creation, and chat history loading.
 */

/**
 * Format a tokens-per-second label from message metadata.
 * Uses per-call generated tokens and generation-only timing. Estimates are
 * explicitly labeled; request/loading/tool time is never a timing fallback.
 * @param {Object} [metadata={}] - Assistant message metadata.
 * @returns {string} A "X.X tok/s" label, or empty string if unavailable.
 */
function formatTpsLabel(metadata = {}) {
  if (!metadata || metadata.generatedTokens == null || !Number.isFinite(Number(metadata.generatedTokens))) return '';
  const count = Number(metadata.generatedTokens);
  if (count < 0) return '';
  const tps = Number(metadata.tps);
  const estimated = metadata.tokenUsageEstimated === true ? ' (est)' : '';
  return `${count} tokens` + (tps > 0 ? ` · ${tps.toFixed(1)} tok/s${estimated}` : estimated);

}

// Share the same footer for live replies, restored history and paged history.
// These values come from the completed response's saved metrics.
function appendResponseMetrics(timeElement, metadata = {}) {
  if (!timeElement) return;
  timeElement.querySelector?.('.msg-tps')?.remove();
  const label = formatTpsLabel(metadata);
  if (!label) return;
  const stats = document.createElement('span');
  stats.className = 'msg-tps';
  stats.textContent = ` · ${label}`;
  timeElement.appendChild(stats);
}

/**
 * Append a message to the chat UI and message history.
 * Handles user, assistant, system, and tool messages with appropriate rendering.
 * @param {string} role - Message role: 'user', 'assistant', 'system', or 'tool'.
 * @param {string} content - Message content text.
 * @param {string|null} [reasoning=null] - Optional reasoning text for assistant messages.
 * @param {boolean} [_toolCallFlag=false] - Internal flag indicating a tool call message.
 * @param {number|null} [timestamp=null] - Unix timestamp for the message.
 * @param {Object} [metadata={}] - Additional metadata (toolName, toolArgs, toolStatus, etc.).
 * @returns {void}
 */
function appendImagePreviews(container, attachments) {
  if (!Array.isArray(attachments)) return;
  for (const attachment of attachments) {
    if (typeof attachment?.url !== 'string' || !attachment.url.startsWith('song-media:')) continue;
    const image = document.createElement('img');
    image.className = 'chat-image';
    image.src = attachment.url;
    image.alt = attachment.name || 'Image';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.title = 'Open full-size image';
    container.appendChild(image);
  }
}

function appendUserAttachmentChips(container, metadata = {}) {
  const attachments = [
    ...(Array.isArray(metadata.imageAttachments) ? metadata.imageAttachments.map(item => ({ ...item, kind: 'image' })) : []),
    ...(Array.isArray(metadata.documentAttachments) ? metadata.documentAttachments : []),
  ];
  if (!attachments.length) return;

  const row = document.createElement('div');
  row.className = 'chat-attachment-chips';
  for (const attachment of attachments) {
    const chip = document.createElement('div');
    chip.className = 'chat-attachment-chip';
    chip.title = attachment.modelPrompt || metadata.modelPrompt || (attachment.kind === 'image'
      ? `Image sent to the model: ${attachment.name || 'image'}`
      : `Document sent to the model: ${attachment.name || 'document'}`);
    chip.setAttribute('aria-label', chip.title);

    if (attachment.kind === 'image' && attachment.url?.startsWith('song-media:')) {
      const image = document.createElement('img');
      image.className = 'chat-attachment-thumb';
      image.src = attachment.url;
      image.alt = attachment.name || 'Image attachment';
      image.loading = 'lazy';
      image.decoding = 'async';
      chip.appendChild(image);
    } else {
      const icon = document.createElement('span');
      icon.className = 'chat-attachment-icon';
      icon.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
      chip.appendChild(icon);
    }

    const name = document.createElement('span');
    name.className = 'chat-attachment-name';
    name.textContent = attachment.name || (attachment.kind === 'image' ? 'Image' : 'Document');
    chip.appendChild(name);
    row.appendChild(chip);
  }
  container.appendChild(row);
}

function appendMessage(role, content, reasoning = null, _toolCallFlag = false, timestamp = null, metadata = {}) {
  removeTypingIndicator();

  const container = messagesContainer;
  const now = timestamp ? new Date(timestamp) : new Date();
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const normalizedContent = typeof content === 'string' ? content : String(content || '');
  const normalizedReasoning = typeof reasoning === 'string' ? reasoning.trim() : '';

  // Real conversation content is arriving — the "Start here" guide has done
  // its job. System notices (errors, status lines) do NOT remove it: those are
  // exactly the moments a new user still needs the instructions.
  if (role !== 'system') removeEmptyChatGuide();

  // Tool-call bubble: centred one-liner, no avatar, distinct styling
  if (role === 'tool' || _toolCallFlag) {
    const msgId = metadata && metadata.messageId
      ? String(metadata.messageId)
      : (metadata?.toolCallId ? `tool-${metadata.toolCallId}` : null);
    console.log('[appendMessage] tool called. msgId:', msgId, 'metadata:', JSON.stringify(metadata), 'content length:', content?.length, 'content preview:', content?.slice(0, 100));
    let el = null;
    if (msgId) el = container.querySelector(`.msg-tool-bubble[data-msg-id="${msgId}"]`);

    if (el) {
      // Update existing bubble
      updateToolBubbleContent(el, content, metadata);
      // Update status classes
      el.classList.remove('in-progress', 'completed', 'failed');
      if (metadata && metadata.toolStatus) el.classList.add(metadata.toolStatus);
      // Update data attributes
      el.dataset.updated = String(Date.now());
      // Update history entry if present
      const hist = messageHistory.find(h => h.messageId === msgId);
      if (hist) { hist.content = content; hist.metadata = metadata; hist.timestamp = now.getTime(); }
      scrollToBottom();
      return;
    }

    // Create new collapsible bubble
    el = createToolBubble(content, metadata, msgId);
    container.appendChild(el);
    scrollToBottom();
    messageHistory.push({ role, content, timestamp: now.getTime(), metadata, messageId: msgId });
    return;
  }

  if (role === 'system') {
    const el = document.createElement('div');
    el.className = 'msg-system';
    el.textContent = content;
    container.appendChild(el);
    scrollToBottom();
    messageHistory.push({ role, content, timestamp: now.getTime() });
    return;
  }

  if (role === 'assistant' && !normalizedContent.trim() && !normalizedReasoning) {
    console.warn('[appendMessage] Suppressed empty assistant message');
    return;
  }

  const row = document.createElement('div');
  row.className = `msg-row msg-${role}`;
  if (metadata?.messageId) row.dataset.messageId = String(metadata.messageId);

  // Avatar
  const avatar = document.createElement('div');
  if (role === 'user') {
    avatar.className = 'msg-avatar user-avatar';
    avatar.textContent = 'U';
  } else {
    avatar.className = 'msg-avatar bot-avatar';
    avatar.textContent = 'S';
  }

  // Bubble wrapper
  const wrap = document.createElement('div');
  wrap.className = 'msg-bubble-wrap';

  // Bubble
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  
  bubble.innerHTML = role === 'assistant'
    ? buildAssistantBubbleHtml(normalizedContent, normalizedReasoning || null)
    : renderMessageContent(normalizedContent);
  if (role === 'user') appendUserAttachmentChips(bubble, metadata);
  else appendImagePreviews(bubble, metadata.imageAttachments);

  // Timestamp
  const time = document.createElement('div');
  time.className = 'msg-time';
  time.textContent = timeStr;

  // TPS label for assistant messages (when token/duration metadata is present)
  if (role === 'assistant') {
    appendResponseMetrics(time, metadata);
  }

  wrap.appendChild(bubble);
  wrap.appendChild(time);

  if (role === 'user') {
    row.appendChild(wrap);
    row.appendChild(avatar);
  } else {
    row.appendChild(avatar);
    row.appendChild(wrap);
  }

  container.appendChild(row);
  scrollToBottom();
  // Double-RAF: wait for DOM paint + any image/markdown expansion before re-checking scroll
  requestAnimationFrame(() => requestAnimationFrame(() => scrollToBottom()));
  messageHistory.push({ role, content: normalizedContent, timestamp: now.getTime(), reasoning: normalizedReasoning || null, metadata });
}


/**
 * Append a system message (info or error) to the chat UI.
 * @param {string} content - The system message text.
 * @param {boolean} [isError=false] - Whether to style the message as an error.
 * @returns {void}
 */
function appendSystemMessage(content, isError = false) {
  const el = document.createElement('div');
  el.className = 'msg-system' + (isError ? ' msg-error' : '');
  el.textContent = content;
  messagesContainer.appendChild(el);
  scrollToBottom();
}

/**
 * Build the empty-chat "what do I do now?" guide shown when a workspace has no
 * messages yet. Plain-language steps, in the order a new user has to do them.
 * @returns {string} HTML for the guide block.
 */
function buildEmptyChatGuide() {
  return `
    <div class="chat-guide" id="chatGuide">
      <strong>Start here</strong>
      <ol>
        <li>Pick an AI provider and model in the <em>Provider</em> and <em>Model</em> boxes at the top of the window.</li>
        <li>No models listed? Click the <em>gear</em> icon and add a provider on the <em>Models</em> tab.</li>
        <li>Type a message below and press Enter.</li>
      </ol>
      <p>Optional: add a tool (Blender, ComfyUI, and more) from <em>gear → External Tools</em>.</p>
    </div>
  `;
}

/**
 * Remove the empty-chat guide. Called as soon as real content exists so it
 * never sits above a loaded conversation.
 * @returns {void}
 */
function removeEmptyChatGuide() {
  const guide = document.getElementById('chatGuide');
  if (guide) guide.remove();
}


/**
 * Clear all messages from the UI and reset the in-memory history.
 * @returns {void}
 */
function clearMessages() {
  messagesContainer.innerHTML = `
    <div class="msg-divider"><span>Today</span></div>
    ${buildEmptyChatGuide()}
  `;
  messageHistory = [];
  // Drop any tracked streaming bubbles whose DOM rows are now detached (they
  // belong to a different workspace's in-flight turn). Defined in
  // chronologicalStream.js; guard against load-order.
  if (typeof clearStreamingBubbles === 'function') clearStreamingBubbles();
}


// ====== LOAD WORKSPACE HISTORY ======
let currentHistoryOffset = 0;
const HISTORY_PAGE_SIZE = 100;
let isLoadingHistory = false;
let historyLoadingWorkspaceId = null;
let historyLoadToken = 0;
let hasMoreHistory = true;

/**
 * Load chat history for a workspace from the main process.
 * Supports pagination for infinite scroll.
 * @param {string} workspaceId - The workspace ID to load history for.
 * @param {boolean} [loadMore=false] - If true, prepend older messages; otherwise replace the view.
 * @returns {Promise<void>}
 */
async function loadWorkspaceHistory(workspaceId, loadMore = false) {
  if (!window.songApi || !workspaceId || workspaceId !== currentWorkspaceId) return;
  if (isLoadingHistory && historyLoadingWorkspaceId === workspaceId) return;
  
  isLoadingHistory = true;
  historyLoadingWorkspaceId = workspaceId;
  const loadToken = ++historyLoadToken;
  
  try {
    if (!loadMore) {
      currentHistoryOffset = 0;
      hasMoreHistory = true;
      clearMessages();
    }

    if (!hasMoreHistory) {
      return;
    }

    // Initial load fetches the FULL history so the user can scroll back through
    // the entire session. Subsequent "load more" requests (scroll-to-top) page in
    // older messages in HISTORY_PAGE_SIZE chunks.
    const limit = loadMore ? HISTORY_PAGE_SIZE : null;
    const requestedOffset = loadMore ? currentHistoryOffset : 0;
    const history = await window.songApi.getChatHistory(workspaceId, limit, requestedOffset);
    if (loadToken !== historyLoadToken || workspaceId !== currentWorkspaceId) return;
    
    if (loadMore && history.length < HISTORY_PAGE_SIZE) {
      hasMoreHistory = false;
    }
    if (!loadMore) {
      hasMoreHistory = false;
    }
    
    currentHistoryOffset += history.length;

    // Save current scroll position and height
    const oldScrollHeight = messagesContainer.scrollHeight;
    const oldScrollTop = messagesContainer.scrollTop;

    // Prepend messages if loading more, otherwise append
    const fragment = document.createDocumentFragment();
    
      for (const msg of history) {
        const role = msg.role === 'user' ? 'user' :
                     msg.role === 'assistant' ? 'assistant' :
                     msg.role === 'tool' ? 'tool' : 'system';
        
        // Build metadata: history stores attachment fields at top level, live messages nest them.
        let meta = {
          ...Object.fromEntries(['generatedTokens', 'tokenUsageEstimated', 'generationDuration', 'throughputSource', 'generatedTokenScope', 'tps'].filter(k => msg[k] !== undefined).map(k => [k, msg[k]])),
          ...(msg.metadata || {}),
          ...(msg.imageAttachments ? { imageAttachments: msg.imageAttachments } : {}),
          ...(msg.documentAttachments ? { documentAttachments: msg.documentAttachments } : {}),
          ...(typeof msg.displayContent === 'string' ? { displayContent: msg.displayContent } : {}),
          ...(typeof msg.modelPrompt === 'string' ? { modelPrompt: msg.modelPrompt } : {}),
        };
        if (msg.toolName) meta = { ...meta, toolName: msg.toolName, toolArgs: msg.toolArgs, toolStatus: msg.toolStatus, toolCallId: msg.toolCallId, messageId: msg.id };
        else meta = { ...meta, messageId: msg.id };
        
        // Create message element (simplified version of appendMessage for prepending)
        const row = createMessageElement(role, msg.content, msg.reasoning || msg.metadata?.reasoning || null, msg.timestamp, meta);
      
      if (loadMore) {
        fragment.insertBefore(row, fragment.firstChild);
      } else {
        fragment.appendChild(row);
      }
    }
    
    if (loadMore) {
      messagesContainer.insertBefore(fragment, messagesContainer.firstChild);
      // Restore scroll position
      messagesContainer.scrollTop = oldScrollTop + (messagesContainer.scrollHeight - oldScrollHeight);
    } else {
      messagesContainer.appendChild(fragment);
      // This workspace has history, so the "Start here" guide must go — it
      // would otherwise sit above a loaded conversation.
      if (history.length > 0) removeEmptyChatGuide();
      setTimeout(() => {
        if (workspaceId === currentWorkspaceId) scrollToBottom(true);
      }, 50);
    }
    
  } catch (err) {
    if (loadToken !== historyLoadToken || workspaceId !== currentWorkspaceId) return;
    console.error('[Renderer] Failed to load history:', err);
    appendSystemMessage(`Error loading history: ${formatUserError(err)}`, true);
  } finally {
    if (loadToken === historyLoadToken) {
      isLoadingHistory = false;
      historyLoadingWorkspaceId = null;
    }
  }
}

/**
 * Create a message DOM element for a given role and content.
 * Used when prepending history messages (as opposed to appending live messages).
 * @param {string} role - Message role: 'user', 'assistant', 'system', or 'tool'.
 * @param {string} content - Message content text.
 * @param {string|null} reasoning - Optional reasoning text for assistant messages.
 * @param {number|null} timestamp - Unix timestamp for the message.
 * @param {Object} [metadata={}] - Additional metadata for tool messages.
 * @returns {HTMLElement} The constructed message row element.
 */
function createMessageElement(role, content, reasoning, timestamp, metadata = {}) {
  const now = timestamp ? new Date(timestamp) : new Date();
  const visibleContent = role === 'user' && typeof metadata.displayContent === 'string'
    ? metadata.displayContent
    : content;
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (role === 'system') {
    const el = document.createElement('div');
    el.className = 'msg-system';
    el.textContent = content;
    return el;
  }

  if (role === 'tool') {
    return createToolBubble(content, metadata, metadata?.messageId || null);
  }

  const normalizedReasoning = typeof reasoning === 'string' ? reasoning.trim() : '';

  const row = document.createElement('div');
  row.className = `msg-row msg-${role}`;
  if (metadata?.messageId) row.dataset.messageId = String(metadata.messageId);

  // Avatar
  const avatar = document.createElement('div');
  if (role === 'user') {
    avatar.className = 'msg-avatar user-avatar';
    avatar.textContent = 'U';
  } else {
    avatar.className = 'msg-avatar bot-avatar';
    avatar.textContent = 'S';
  }

  // Bubble wrapper
  const wrap = document.createElement('div');
  wrap.className = 'msg-bubble-wrap';

  // Bubble
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  
  bubble.innerHTML = role === 'assistant'
    ? buildAssistantBubbleHtml(content, reasoning)
    : renderMessageContent(visibleContent || '');
  if (role === 'user') appendUserAttachmentChips(bubble, metadata);
  else appendImagePreviews(bubble, metadata.imageAttachments);

  // Timestamp
  const time = document.createElement('div');
  time.className = 'msg-time';
  time.textContent = timeStr;

  if (role === 'assistant') appendResponseMetrics(time, metadata);

  wrap.appendChild(bubble);
  wrap.appendChild(time);

  if (role === 'user') {
    row.appendChild(wrap);
    row.appendChild(avatar);
  } else {
    row.appendChild(avatar);
    row.appendChild(wrap);
  }
  
  return row;
}
