/**
 * @file Renderer UI streaming module.
 * @description Typing indicators, stream rows, reasoning updates, and progressive message display.
 */

// ====== TYPING INDICATOR (sequential reasoning/content blocks) ======
// Each mode switch creates a NEW block — no reuse.
// Think → block, chat → new block, think again → another new block.
let _streamState = {
  prevContentLen: 0,
  prevReasoningLen: 0,
  currentMode: null,        // 'reasoning' | 'content'
  blocks: [],               // ordered list of { el, type, content }
  hasProcessedFinalMessage: false // Flag to prevent duplicate processing
};

/**
 * Ensure the typing indicator element exists in the DOM.
 * Creates it if missing; resets stream state if needed.
 * @returns {HTMLElement} The typing indicator element.
 */
function ensureTypingIndicator() {
  const existingIndicator = document.getElementById('typingIndicator');
  if (existingIndicator) return existingIndicator;
  
  // Create new typing indicator
  const el = document.createElement('div');
  el.className = 'typing-indicator';
  el.id = 'typingIndicator';
  el.innerHTML = `<div class="msg-avatar bot-avatar">S</div><div class="msg-time">...</div>`;
  messagesContainer.appendChild(el);
  scrollToBottom();
  
  // Reset stream state if it was cleared
  if (!_streamState.blocks) {
    _streamState = { prevContentLen: 0, prevReasoningLen: 0, currentMode: null, blocks: [], hasProcessedFinalMessage: false };
  }
  
  return el;
}

/**
 * Update reasoning display during tool execution.
 * Shows reasoning in a temporary panel while tools are running.
 * @param {string} reasoning - Reasoning text to display.
 * @returns {void}
 */
function updateReasoningDuringToolExecution(reasoning) {
  if (!reasoning || !reasoning.trim()) return;
  
  // Find or create reasoning block
  let reasoningBlock = _streamState.blocks.find(b => b.type === 'reasoning');
  if (reasoningBlock) {
    // Update existing reasoning block
    const bubble = reasoningBlock.el.querySelector('.msg-bubble');
    if (bubble) {
      bubble.innerHTML = `<div class="stream-reasoning-block">${renderMessageContent(reasoning)}</div>`;
    }
    reasoningBlock.content = reasoning;
  } else {
    // Create new reasoning block
    const row = createStreamRow('reasoning', reasoning);
    messagesContainer.appendChild(row);
    _streamState.blocks.push({ el: row, type: 'reasoning', content: reasoning });
  }
  
  _streamState.prevReasoningLen = reasoning.length;
  scrollToBottom();
}

/**
 * Create and show a fresh typing indicator, clearing any previous one.
 * @returns {void}
 */
function showTypingIndicator() {
  removeTypingIndicator();
  const el = document.createElement('div');
  el.className = 'typing-indicator';
  el.id = 'typingIndicator';
  el.innerHTML = `<div class="msg-avatar bot-avatar">S</div><div class="msg-time">...</div>`;
  messagesContainer.appendChild(el);
  _streamState = { prevContentLen: 0, prevReasoningLen: 0, currentMode: null, blocks: [], hasProcessedFinalMessage: false };
  scrollToBottom();
}

/**
 * Update the streaming indicator with new content and/or reasoning.
 * Creates or updates independent reasoning and content blocks as the stream progresses.
 * @param {string} [content=''] - Current accumulated content text.
 * @param {string} [reasoning=''] - Current accumulated reasoning text.
 * @returns {void}
 */
function updateStreamingIndicator(content = '', reasoning = '') {
  const contentGrew = content.length > _streamState.prevContentLen;
  const reasoningGrew = reasoning.length > _streamState.prevReasoningLen;

  // Diagnostic log — helps debug streaming behavior
  console.log(`[Stream] c=${content.length} r=${reasoning.length} | cGrew=${contentGrew} rGrew=${reasoningGrew} | mode=${_streamState.currentMode} | blocks=${_streamState.blocks.length}`);

  // Update BOTH content and reasoning blocks if they exist and grew
  // This fixes the issue where only one block updates when both grow simultaneously

  // Update/create reasoning block if reasoning grew or exists
  if (reasoningGrew || reasoning.length > 0) {
    const reasoningBlock = _streamState.blocks.find(b => b.type === 'reasoning');
    if (reasoningBlock) {
      // Update existing reasoning block in place
      const bubble = reasoningBlock.el.querySelector('.msg-bubble');
      if (bubble) bubble.innerHTML = `<div class="stream-reasoning-block">${renderMessageContent(reasoning)}</div>`;
      reasoningBlock.content = reasoning;
    } else {
      // New reasoning block — create an independent message row
      const row = createStreamRow('reasoning', reasoning || 'Thinking…');
      // Insert reasoning block before any content blocks to ensure proper order
      const contentBlock = _streamState.blocks.find(b => b.type === 'content');
      if (contentBlock) {
        // Insert before the first content block
        messagesContainer.insertBefore(row, contentBlock.el);
      } else {
        // No content blocks yet, append to end
        messagesContainer.appendChild(row);
      }
      _streamState.blocks.push({ el: row, type: 'reasoning', content: reasoning });
    }
  }

  // Update/create content block if content grew or exists
  if (contentGrew || content.length > 0) {
    const contentBlock = _streamState.blocks.find(b => b.type === 'content');
    if (contentBlock) {
      // Update existing content block in place
      const bubble = contentBlock.el.querySelector('.msg-bubble');
      if (bubble) bubble.innerHTML = renderMessageContent(content);
      contentBlock.content = content;
    } else {
      // New content block — create an independent message row
      const row = createStreamRow('content', content || '');
      // Insert content block after any reasoning blocks to ensure proper order
      const reasoningBlocks = _streamState.blocks.filter(b => b.type === 'reasoning');
      if (reasoningBlocks.length > 0) {
        // Insert after the last reasoning block
        const lastReasoningBlock = reasoningBlocks[reasoningBlocks.length - 1];
        const nextSibling = lastReasoningBlock.el.nextSibling;
        if (nextSibling) {
          messagesContainer.insertBefore(row, nextSibling);
        } else {
          messagesContainer.appendChild(row);
        }
      } else {
        // No reasoning blocks yet, append to end
        messagesContainer.appendChild(row);
      }
      _streamState.blocks.push({ el: row, type: 'content', content: content });
    }
  }

  _streamState.prevContentLen = content.length;
  _streamState.prevReasoningLen = reasoning.length;

  scrollToBottom();
}

/**
 * Create a standalone message row for a streaming block.
 * @param {string} type - Block type: 'reasoning' or 'content'.
 * @param {string} text - Raw text for the block.
 * @returns {HTMLElement} The constructed streaming row element.
 */
function createStreamRow(type, text) {
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const row = document.createElement('div');
  row.className = 'msg-row msg-assistant';

  const avatar = document.createElement('div');
  avatar.className = 'msg-avatar bot-avatar';
  avatar.textContent = 'S';

  const wrap = document.createElement('div');
  wrap.className = 'msg-bubble-wrap';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  // Process text to remove embedded reasoning patterns for streaming display
  let processedText = text || '';
  if (processedText) {
    // Remove common reasoning patterns from streaming content
    processedText = processedText.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    processedText = processedText.replace(/\[thinking\][\s\S]*?\[\/thinking\]/gi, '');
    processedText = processedText.replace(/･･[\s\S]*?･･/gi, '');
    processedText = processedText.replace(/\[Thought\][\s\S]*?\[\/Thought\]/gi, '');
    processedText = processedText.replace(/^[\s]*Thought:[\s]*[^\r\n]*/gim, '');
    processedText = processedText.replace(/[\r\n][\s]*Reasoning:[\s]*[^\r\n]*/gi, '');
    processedText = processedText.replace(/[\r\n][\s]*Thoughts:[\s]*[^\r\n]*/gi, '');
    // Clean up extra whitespace
    processedText = processedText.replace(/[\r\n]{3,}/g, '\n\n').trim();
  }

  if (type === 'reasoning') {
    bubble.innerHTML = `<div class="stream-reasoning-block">${renderMessageContent(processedText)}</div>`;
  } else {
    bubble.innerHTML = renderMessageContent(processedText);
  }

  const time = document.createElement('div');
  time.className = 'msg-time';
  time.textContent = timeStr;

  wrap.appendChild(bubble);
  wrap.appendChild(time);
  row.appendChild(avatar);
  row.appendChild(wrap);

  return row;
}

/**
 * Remove the typing indicator from the DOM.
 * Preserves any streaming blocks as separate messages for chronological alignment.
 * @returns {void}
 */
function removeTypingIndicator() {
  const el = document.getElementById('typingIndicator');
  if (el) {
    // Just remove the typing indicator - keep all streaming blocks as separate messages
    // This preserves chronological alignment with tool calls
    el.remove();

    // Convert each streaming block to a permanent message in history
    // but keep them as separate entries so they align with tool calls
    const now = new Date();
    
    for (const block of _streamState.blocks) {
      if (block.content && block.content.trim()) {
        // Add each block as its own history entry
        messageHistory.push({
          role: 'assistant',
          content: block.content,
          timestamp: now.getTime(),
          reasoning: block.type === 'reasoning' ? block.content : null
        });
        
        // Update the block's appearance to be permanent (remove streaming styling)
        const bubble = block.el.querySelector('.msg-bubble');
        if (bubble) {
          bubble.classList.remove('stream-reasoning-block');
        }
      }
    }
  }
  _streamState = { prevContentLen: 0, prevReasoningLen: 0, currentMode: null, blocks: [], hasProcessedFinalMessage: true };
  scrollToBottom();
}
