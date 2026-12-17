/**
 * @file Renderer UI chronological streaming module.
 * @description Streaming bubble creation, updates, and finalization for strict chronological message ordering.
 */

// ====== CHRONOLOGICAL STREAMING HELPERS ======
// These functions support the new chronological message sequencing system
// where messages appear in strict order: assistant → tool → assistant → etc.

// Track current streaming bubbles by message ID
const _streamingBubbles = new Map();

// Tracks whether a chronological streaming bubble was created for each
// workspace, so overlapping sends in different tabs cannot affect fallbacks.
const _chronologicalBubbleCreatedByWorkspace = new Map();

/**
 * Reset the "chronological bubble created" flag. Called at the start of a send.
 * @returns {void}
 */
function resetChronologicalBubbleFlag(workspaceId) {
  if (workspaceId) _chronologicalBubbleCreatedByWorkspace.set(workspaceId, false);
}

/**
 * Whether a chronological streaming bubble was created during the current send.
 * @returns {boolean}
 */
function wasChronologicalBubbleCreated(workspaceId) {
  return !!_chronologicalBubbleCreatedByWorkspace.get(workspaceId);
}

/**
 * Clear a completed workspace's chronological fallback state.
 * @param {string} workspaceId
 * @returns {void}
 */
function clearChronologicalBubbleFlag(workspaceId) {
  if (workspaceId) _chronologicalBubbleCreatedByWorkspace.delete(workspaceId);
}

/**
 * Create a new streaming assistant bubble for a turn.
 * Creates the bubble immediately and updates it as content streams in.
 * @param {string} messageId - Unique message identifier.
 * @param {number} turnNumber - Turn number for ordering.
 * @returns {void}
 */
function createStreamingAssistantBubble(messageId, turnNumber, workspaceId = currentWorkspaceId) {
  // Remove any existing typing indicator first
  removeTypingIndicator();
  
  const container = messagesContainer;
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  
  // Create the message row
  const row = document.createElement('div');
  row.className = 'msg-row msg-assistant streaming';
  row.dataset.messageId = messageId;
  row.dataset.turnNumber = turnNumber;
  
  // Avatar
  const avatar = document.createElement('div');
  avatar.className = 'msg-avatar bot-avatar';
  avatar.textContent = 'S';
  
  // Bubble wrapper
  const wrap = document.createElement('div');
  wrap.className = 'msg-bubble-wrap';
  
  // Bubble (initially empty with streaming indicator)
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble streaming-content';
  bubble.innerHTML = '<span class="streaming-cursor">▊</span>';
  
  // Timestamp
  const time = document.createElement('div');
  time.className = 'msg-time';
  time.textContent = timeStr;
  
  wrap.appendChild(bubble);
  wrap.appendChild(time);
  row.appendChild(avatar);
  row.appendChild(wrap);
  
  // Add to container
  container.appendChild(row);
  scrollToBottom();
  
  // Track this bubble for updates
  _streamingBubbles.set(messageId, {
    row,
    bubble,
    content: '',
    reasoning: '',
    startTime: Date.now()
  });
  
  // Mark that a chronological bubble was created for this send
  if (workspaceId) _chronologicalBubbleCreatedByWorkspace.set(workspaceId, true);
  
  console.log('[createStreamingAssistantBubble] Created bubble for:', messageId);
}

/**
 * Update a streaming assistant bubble with new content.
 * Called as content streams in from the model.
 * @param {string} messageId - Unique message identifier.
 * @param {string} content - New content text.
 * @param {string} reasoning - New reasoning text.
 * @returns {void}
 */
function updateStreamingAssistantBubble(messageId, content, reasoning) {
  const bubbleData = _streamingBubbles.get(messageId);
  if (!bubbleData) {
    console.warn('[updateStreamingAssistantBubble] No bubble found for:', messageId);
    return;
  }
  
  // Update stored content
  if (content !== undefined) bubbleData.content = content;
  if (reasoning !== undefined) bubbleData.reasoning = reasoning;
  
  // Build the HTML content
  let html = '';
  
  // Add reasoning if present and enabled
  if (bubbleData.reasoning && bubbleData.reasoning.trim() && window.workspaceSettings?.showReasoning) {
    html += `<div class="stream-reasoning-block">${renderMessageContent(bubbleData.reasoning)}</div>`;
  }
  
  // Add main content
  if (bubbleData.content && bubbleData.content.trim()) {
    html += renderMessageContent(bubbleData.content);
  }
  
  // Add streaming cursor if content is still coming
  html += '<span class="streaming-cursor">▊</span>';
  
  // Update the bubble
  bubbleData.bubble.innerHTML = html;
  scrollToBottom();
}

/**
 * Finalize a streaming assistant bubble when the turn completes.
 * Removes streaming indicators and adds the message to history.
 * @param {string} messageId - Unique message identifier.
 * @param {string} finalContent - Final content text.
 * @param {string} finalReasoning - Final reasoning text.
 * @returns {void}
 */
function finalizeStreamingAssistantBubble(messageId, finalContent, finalReasoning) {
  const bubbleData = _streamingBubbles.get(messageId);
  if (!bubbleData) {
    console.warn('[finalizeStreamingAssistantBubble] No bubble found for:', messageId);
    return;
  }

  const content = typeof finalContent === 'string' ? finalContent : bubbleData.content || '';
  const reasoning = typeof finalReasoning === 'string' ? finalReasoning : bubbleData.reasoning || '';

  if (!content.trim() && !reasoning.trim()) {
    if (bubbleData.row && bubbleData.row.parentNode) {
      bubbleData.row.parentNode.removeChild(bubbleData.row);
    }
    _streamingBubbles.delete(messageId);
    console.log('[finalizeStreamingAssistantBubble] Removed empty bubble for:', messageId);
    return;
  }
  
  // Just remove the streaming cursor - content is already there
  const cursor = bubbleData.bubble.querySelector('.streaming-cursor');
  if (cursor) {
    cursor.remove();
  }
  
  // Remove streaming CSS classes
  bubbleData.bubble.classList.remove('streaming-content');
  bubbleData.row.classList.remove('streaming');
  
  // Convert stream-reasoning-block to reasoning-block (remove streaming styling)
  const reasoningBlock = bubbleData.bubble.querySelector('.stream-reasoning-block');
  if (reasoningBlock) {
    reasoningBlock.classList.remove('stream-reasoning-block');
    reasoningBlock.classList.add('reasoning-block');
  }
  
  // Update stored content with final values
  bubbleData.content = content;
  bubbleData.reasoning = reasoning;
  
  // Compute and display tokens-per-second (wall-clock from bubble creation to finalize)
  const elapsedMs = Date.now() - (bubbleData.startTime || Date.now());
  const estimatedTokens = Math.floor(content.length / 4);
  if (estimatedTokens > 0 && elapsedMs > 0) {
    const tps = estimatedTokens / (elapsedMs / 1000);
    const timeEl = bubbleData.row.querySelector('.msg-time');
    if (timeEl) {
      const tpsEl = document.createElement('span');
      tpsEl.className = 'msg-tps';
      tpsEl.textContent = ` · ${tps.toFixed(1)} tok/s`;
      timeEl.appendChild(tpsEl);
    }
  }
  
  // Add to message history (only once at the end)
  const now = new Date();
  messageHistory.push({
    role: 'assistant',
    content: bubbleData.content,
    timestamp: now.getTime(),
    reasoning: bubbleData.reasoning || null
  });
  
  // Clean up tracking
  _streamingBubbles.delete(messageId);
  
  console.log('[finalizeStreamingAssistantBubble] Finalized bubble for:', messageId);
  scrollToBottom();
}

/**
 * Clear all streaming bubbles (used when stopping or resetting).
 * Removes all tracked streaming rows from the DOM.
 * @returns {void}
 */
function clearStreamingBubbles() {
  _streamingBubbles.forEach((bubbleData, messageId) => {
    if (bubbleData.row && bubbleData.row.parentNode) {
      bubbleData.row.parentNode.removeChild(bubbleData.row);
    }
  });
  _streamingBubbles.clear();
}
