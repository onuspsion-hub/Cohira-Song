/**
 * @file Renderer UI context menu module.
 * @description Right-click context menu for message bubbles with copy and paste actions.
 */

// ====== CONTEXT MENU ======
let _contextMenu = null;

function isEditableTarget(target) {
  if (!target) return false;
  if (target.closest) {
    const editableAncestor = target.closest('textarea,input,[contenteditable="true"]');
    if (editableAncestor && editableAncestor !== target) {
      return isEditableTarget(editableAncestor);
    }
  }
  const tag = target.tagName ? target.tagName.toLowerCase() : '';
  return target.isContentEditable || tag === 'textarea' || tag === 'input';
}

function getEditableTarget(target) {
  if (!target) return null;
  if (isEditableTarget(target)) {
    const tag = target.tagName ? target.tagName.toLowerCase() : '';
    if (target.isContentEditable || tag === 'textarea' || tag === 'input') return target;
  }
  return target.closest ? target.closest('textarea,input,[contenteditable="true"]') : null;
}

function canEditTarget(target) {
  const editableTarget = getEditableTarget(target);
  return !!editableTarget && !editableTarget.readOnly && !editableTarget.disabled;
}

function getSelectionTextForTarget(target) {
  if (isEditableTarget(target) && typeof target.selectionStart === 'number') {
    return String(target.value || '').slice(target.selectionStart, target.selectionEnd);
  }
  const selection = window.getSelection();
  return selection ? selection.toString() : '';
}

function getEditableSelectionRange(target) {
  if (!isEditableTarget(target) || typeof target.selectionStart !== 'number') return null;
  return { start: target.selectionStart, end: target.selectionEnd };
}

function restoreEditableSelection(target, range) {
  if (!range || !isEditableTarget(target) || typeof target.setSelectionRange !== 'function') return;
  target.focus();
  target.setSelectionRange(range.start, range.end);
}

async function readClipboardText() {
  if (window.songApi?.readClipboardText) return window.songApi.readClipboardText();
  return navigator.clipboard?.readText ? navigator.clipboard.readText() : '';
}

async function writeClipboardText(text) {
  if (window.songApi?.writeClipboardText) {
    await window.songApi.writeClipboardText(text);
    return;
  }
  if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
}

function insertTextIntoTarget(target, text) {
  if (!canEditTarget(target) || text == null) return;

  if (typeof target.setRangeText === 'function' && typeof target.selectionStart === 'number') {
    const start = target.selectionStart;
    const end = target.selectionEnd;
    target.setRangeText(text, start, end, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.focus();
    return;
  }

  if (target.isContentEditable) {
    target.focus();
    document.execCommand('insertText', false, text);
  }
}

async function copyFromTarget(target, selectedText = getSelectionTextForTarget(target)) {
  if (selectedText) await writeClipboardText(selectedText);
  return selectedText;
}

async function cutFromTarget(target, selectedText = getSelectionTextForTarget(target), selectionRange = null) {
  if (!canEditTarget(target)) return;
  restoreEditableSelection(target, selectionRange);
  selectedText = await copyFromTarget(target, selectedText);
  if (!selectedText) return;
  insertTextIntoTarget(target, '');
}

async function pasteIntoTarget(target) {
  const text = await readClipboardText();
  const editableTarget = getEditableTarget(target);
  const destination = canEditTarget(editableTarget) ? editableTarget : document.getElementById('chatInput');
  insertTextIntoTarget(destination, text);
}

function insertSelectionIntoChat(selectedText) {
  insertTextIntoTarget(document.getElementById('chatInput'), selectedText);
}

function selectAllInTarget(target) {
  if (isEditableTarget(target) && typeof target.select === 'function') {
    target.focus();
    target.select();
    return;
  }
  document.execCommand('selectAll');
}

function addContextMenuItem(menu, label, enabled, handler) {
  const item = document.createElement('div');
  item.className = 'context-menu-item';
  item.textContent = label;
  item.style.cssText = `
    padding: 6px 12px; cursor: ${enabled ? 'pointer' : 'default'};
    display: flex; align-items: center; gap: 6px;
    opacity: ${enabled ? '1' : '0.4'};
  `;
  if (enabled) {
    item.addEventListener('mouseenter', () => item.style.background = 'var(--surface2)');
    item.addEventListener('mouseleave', () => item.style.background = '');
    item.addEventListener('click', async () => {
      await handler();
      closeContextMenu();
    });
  }
  menu.appendChild(item);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeDuplicatedReasoning(content, reasoning) {
  let processed = typeof content === 'string' ? content : String(content || '');
  const normalizedReasoning = typeof reasoning === 'string' ? reasoning.trim() : '';
  if (!processed || !normalizedReasoning) return processed;

  if (processed.includes(normalizedReasoning)) {
    return processed.split(normalizedReasoning).join('');
  }

  const parts = normalizedReasoning.split(/\s+/).filter(Boolean);
  if (!parts.length) return processed;

  const flexiblePattern = parts.map(escapeRegExp).join('[\\s\\S]*?');
  if (flexiblePattern.length > 20000) {
    return processed;
  }

  try {
    return processed.replace(new RegExp(flexiblePattern, 'gi'), '');
  } catch (err) {
    console.warn('[Renderer] Skipping reasoning de-duplication regex:', err);
    return processed;
  }
}

function closeContextMenu() {
  if (_contextMenu) {
    _contextMenu.remove();
    _contextMenu = null;
  }
}

/**
 * Show a right-click context menu at the given screen coordinates.
 * Provides editable-field actions when invoked from input/textarea fields.
 * @param {number} x - Horizontal screen coordinate in pixels.
 * @param {number} y - Vertical screen coordinate in pixels.
 * @param {HTMLElement} [target] - Element that received the contextmenu event.
 * @returns {void}
 */
function showContextMenu(x, y, target = document.activeElement) {
  // Remove any existing menu
  closeContextMenu();

  const menuTarget = getEditableTarget(target) || target;
  const editable = isEditableTarget(menuTarget);
  const canEdit = canEditTarget(menuTarget);
  const selectedText = getSelectionTextForTarget(menuTarget);
  const selectionRange = getEditableSelectionRange(menuTarget);
  const hasSelection = selectedText.length > 0;

  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.style.cssText = `
    position: fixed; left: ${x}px; top: ${y}px; z-index: 10000;
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 6px; padding: 4px 0; min-width: 140px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    font-size: 12px; color: var(--text);
  `;

  if (editable) {
    addContextMenuItem(menu, 'Cut', canEdit && hasSelection, () => cutFromTarget(menuTarget, selectedText, selectionRange));
    addContextMenuItem(menu, 'Copy', hasSelection, () => copyFromTarget(menuTarget, selectedText));
    addContextMenuItem(menu, 'Paste', canEdit, () => pasteIntoTarget(menuTarget));
    addContextMenuItem(menu, 'Select All', true, () => selectAllInTarget(menuTarget));
  } else {
    addContextMenuItem(menu, 'Copy', hasSelection, () => copyFromTarget(target, selectedText));
    addContextMenuItem(menu, 'Insert Selection into Chat', hasSelection, () => insertSelectionIntoChat(selectedText));
    addContextMenuItem(menu, 'Paste into Chat', true, () => pasteIntoTarget(document.getElementById('chatInput')));
  }

  document.body.appendChild(menu);
  _contextMenu = menu;

  // Remove menu on any click outside
  const removeMenu = (e) => {
    if (!menu.contains(e.target)) {
      closeContextMenu();
      document.removeEventListener('click', removeMenu);
      document.removeEventListener('contextmenu', removeMenu);
    }
  };
  setTimeout(() => {
    document.addEventListener('click', removeMenu);
    document.addEventListener('contextmenu', removeMenu);
  }, 0);
}

async function handleEditableClipboardShortcut(event) {
  const target = getEditableTarget(event.target);
  if (!target || (!canEditTarget(target) && !isEditableTarget(target))) return;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

  const key = event.key.toLowerCase();
  if (!['a', 'c', 'v', 'x'].includes(key)) return;

  event.preventDefault();
  if (key === 'a') selectAllInTarget(target);
  if (key === 'c') await copyFromTarget(target);
  if (key === 'v') await pasteIntoTarget(target);
  if (key === 'x') await cutFromTarget(target);
}

async function handleGlobalClipboardShortcut(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (isEditableTarget(event.target)) return;

  const key = event.key.toLowerCase();
  if (key === 'c') {
    const selectedText = getSelectionTextForTarget(event.target);
    if (!selectedText) return;
    event.preventDefault();
    await writeClipboardText(selectedText);
  }

  if (key === 'v') {
    event.preventDefault();
    await pasteIntoTarget(document.getElementById('chatInput'));
  }
}

/**
 * Build the inner HTML for an assistant message bubble.
 * Processes content to remove embedded reasoning patterns and optionally renders a reasoning block.
 * @param {string} content - The assistant message content.
 * @param {string|null} [reasoning=null] - Optional reasoning text to display separately.
 * @returns {string} HTML string for the bubble content.
 */
function buildAssistantBubbleHtml(content, reasoning = null) {
  const normalizedReasoning = typeof reasoning === 'string' ? reasoning.trim() : '';
  // Process content to remove any embedded reasoning patterns that might have been missed
  let processedContent = typeof content === 'string' ? content : String(content || '');
  
  // Only process if we have reasoning to avoid unnecessary regex operations
  if (normalizedReasoning) {
    // Remove any instances of the reasoning from the content to prevent duplication
    // This handles cases where the model includes reasoning in both the reasoning field and content
    if (processedContent && normalizedReasoning) {
      processedContent = removeDuplicatedReasoning(processedContent, normalizedReasoning);
      // Also remove common reasoning block patterns
      processedContent = processedContent.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
      processedContent = processedContent.replace(/\[thinking\][\s\S]*?\[\/thinking\]/gi, '');
      processedContent = processedContent.replace(/･･[\s\S]*?･･/gi, '');
      processedContent = processedContent.replace(/\[Thought\][\s\S]*?\[\/Thought\]/gi, '');
      processedContent = processedContent.replace(/^[\s]*Thought:[\s]*[^\r\n]*/gim, '');
      processedContent = processedContent.replace(/[\r\n][\s]*Reasoning:[\s]*[^\r\n]*/gi, '');
      processedContent = processedContent.replace(/[\r\n][\s]*Thoughts:[\s]*[^\r\n]*/gi, '');
      // Clean up extra whitespace
      processedContent = processedContent.replace(/[\r\n]{3,}/g, '\n\n').trim();
    }
  }
  
let contentHtml = renderMessageContent(processedContent);

  if (normalizedReasoning && window.workspaceSettings?.showReasoning) {
    const reasoningHtml = `<div class="reasoning-block">
<div class="reasoning-header">Reasoning</div>
<div class="reasoning-content">${renderMessageContent(normalizedReasoning)}</div>
</div>`;
    contentHtml = reasoningHtml + contentHtml;
  }

  return contentHtml;
}

/**
 * Create a collapsible tool call bubble element.
 * @param {string} content - Tool result content.
 * @param {Object} metadata - Tool call metadata (toolName, toolArgs, toolStatus, etc.).
 * @param {string|null} msgId - Optional message ID for data attribute tracking.
 * @returns {HTMLElement} The created tool bubble element.
 */
function createToolBubble(content, metadata, msgId) {
  const bubble = document.createElement('div');
  bubble.className = metadata?.imageAttachments?.length ? 'msg-tool-bubble' : 'msg-tool-bubble collapsed';
  if (msgId) bubble.dataset.msgId = msgId;
  if (!hasRenderableToolContent(content, metadata)) {
    bubble.classList.add('malformed');
    bubble.dataset.empty = 'true';
    return bubble;
  }
  
  // Apply status-based styling if available
  if (metadata && metadata.toolStatus) {
    bubble.classList.add(metadata.toolStatus);
  }
  
  // Create header with toggle
  const header = document.createElement('div');
  header.className = 'msg-tool-bubble-header';
  
  const title = document.createElement('div');
  title.className = 'msg-tool-bubble-title';
  const toolSummary = getToolSummary(content, metadata) || 'Tool call';
  title.textContent = toolSummary;
  if (!toolSummary || !toolSummary.trim()) title.dataset.empty = 'true';
  
  const toggle = document.createElement('div');
  toggle.className = 'msg-tool-bubble-toggle';
  toggle.innerHTML = '&#x25BC;'; // Down arrow
  
  header.appendChild(title);
  header.appendChild(toggle);
  
  // Create detailed content (visible when expanded)
  const detailContent = document.createElement('div');
  detailContent.className = 'msg-tool-bubble-content';
  detailContent.innerHTML = renderToolDetails(content, metadata);
  appendImagePreviews(detailContent, metadata?.imageAttachments);
  
  bubble.appendChild(header);
  bubble.appendChild(detailContent);
  
  // Click handler: toggle collapsed class + force parent reflow
  header.addEventListener('click', () => {
    bubble.classList.toggle('collapsed');
    // Force the messages flex container to recalculate layout after display toggle
    const mc = document.getElementById('messagesContainer');
    if (mc) void mc.offsetHeight;
  });
  
  return bubble;
}

/**
 * Update the detailed content inside an existing tool bubble.
 * @param {HTMLElement} bubble - The tool bubble element to update.
 * @param {string} content - New tool result content.
 * @param {Object} metadata - Updated tool call metadata.
 * @returns {void}
 */
function updateToolBubbleContent(bubble, content, metadata) {
  if (!hasRenderableToolContent(content, metadata)) {
    bubble.classList.add('malformed');
    bubble.dataset.empty = 'true';
    return;
  }
  bubble.classList.remove('malformed');
  delete bubble.dataset.empty;

  const title = bubble.querySelector('.msg-tool-bubble-title');
  if (title) {
    title.textContent = getToolSummary(content, metadata) || 'Tool call';
    delete title.dataset.empty;
  }

  // Update detailed content
  const detailContent = bubble.querySelector('.msg-tool-bubble-content');
  if (detailContent) {
    detailContent.innerHTML = renderToolDetails(content, metadata);
    appendImagePreviews(detailContent, metadata?.imageAttachments);
    if (metadata?.imageAttachments?.length) bubble.classList.remove('collapsed');
  }
}

function hasRenderableToolContent(content, metadata) {
  if (metadata?.hiddenPlaceholder || metadata?.migratedMalformedTool) return false;
  if (metadata?.toolName) return true;
  if (metadata?.toolArgs && Object.keys(metadata.toolArgs).length > 0) return true;
  return typeof content === 'string' && content.trim().length > 0;
}

/**
 * Get a short summary string for a tool call.
 * @param {string} content - Tool result content.
 * @param {Object} metadata - Tool call metadata.
 * @returns {string} Summary string (e.g. "toolName(args)" or content preview).
 */
function getToolSummary(content, metadata) {
  let summary;
  if (metadata && metadata.toolName) {
    // Try to extract function name and brief args from metadata
    const argsPreview = metadata.toolArgs ? 
      JSON.stringify(metadata.toolArgs).substring(0, 30) + '...' : 
      '...';
    summary = `${metadata.toolName}(${argsPreview})`;
  } else if (content) {
    // Fallback to content preview with line count
    const lineCount = (content.match(/\n/g) || []).length + 1;
    const charCount = content.length;
    if (charCount > 50) {
      summary = `${lineCount} lines, ${charCount} chars - ${content.substring(0, 50)}...`;
    } else {
      summary = `${lineCount} lines, ${charCount} chars - ${content}`;
    }
  } else {
    summary = '';
  }
  return summary;
}

/**
 * Render detailed HTML for a tool call result.
 * @param {string} content - Tool result content.
 * @param {Object} metadata - Tool call metadata.
 * @returns {string} HTML string with structured tool details.
 */
function renderToolDetails(content, metadata) {
  let details = '<div class="tool-details">';
  
  // Tool name
  if (metadata && metadata.toolName) {
    details += `<div class="tool-param">
      <div class="tool-param-name">Function</div>
      <div class="tool-param-value">${escapeHtml(metadata.toolName)}</div>
    </div>`;
  }
  
  // Tool arguments
  if (metadata && metadata.toolArgs) {
    details += `<div class="tool-param">
      <div class="tool-param-name">Arguments</div>
      <div class="tool-param-value"><pre>${escapeHtml(JSON.stringify(metadata.toolArgs, null, 2))}</pre></div>
    </div>`;
  }
  
  // Tool call ID
  if (metadata && metadata.toolCallId) {
    details += `<div class="tool-param">
      <div class="tool-param-name">Call ID</div>
      <div class="tool-param-value">${escapeHtml(metadata.toolCallId)}</div>
    </div>`;
  }
  
  // Status
  if (metadata && metadata.toolStatus) {
    details += `<div class="tool-param">
      <div class="tool-param-name">Status</div>
      <div class="tool-param-value">${escapeHtml(metadata.toolStatus)}</div>
    </div>`;
  }
  
  // Content (tool result) - FULL CONTENT with line/character count
  if (content) {
    const lineCount = (content.match(/\n/g) || []).length + 1;
    details += `<div class="tool-param">
      <div class="tool-param-name">Result (${lineCount} lines, ${content.length} characters)</div>
      <div class="tool-param-value"><pre>${escapeHtml(content)}</pre></div>
    </div>`;
  }
  
  details += '</div>';
  console.log('[renderToolDetails] RETURN html length:', details.length);
  return details;
}
