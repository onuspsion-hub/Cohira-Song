/**
 * @file Renderer chat input module.
 * @description Chat input handling, auto-resize, send/stop commands, and message submission.
 */

// ====== PROCESSING STATE ======
const pendingImagesByWorkspace = new Map();
const pendingDocumentsByWorkspace = new Map();
const busyByWorkspace = new Map();
const busyVersionByWorkspace = new Map();
const processingSyncTokenByWorkspace = new Map();

function renderPendingAttachments() {
  const container = document.getElementById('imageAttachments');
  if (!container) return;
  container.replaceChildren();
  const imageList = pendingImagesByWorkspace.get(currentWorkspaceId) || [];
  const documentList = pendingDocumentsByWorkspace.get(currentWorkspaceId) || [];

  const appendItem = (attachment, index, collection, type) => {
    const item = document.createElement('div');
    item.className = 'image-attachment';
    item.title = attachment.modelPrompt || (type === 'image'
      ? `Image attachment: ${attachment.name}`
      : `Document attachment: ${attachment.name}`);

    if (type === 'image') {
      const preview = document.createElement('img');
      preview.src = attachment.url;
      preview.alt = attachment.name;
      item.appendChild(preview);
    } else {
      const icon = document.createElement('span');
      icon.className = 'document-attachment-icon';
      icon.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
      item.appendChild(icon);
    }

    const name = document.createElement('span');
    name.textContent = attachment.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '\u00d7';
    remove.title = `Remove ${attachment.name}`;
    remove.setAttribute('aria-label', `Remove ${attachment.name}`);
    remove.addEventListener('click', () => {
      collection.splice(index, 1);
      renderPendingAttachments();
    });
    item.append(name, remove);
    container.appendChild(item);
  };

  imageList.forEach((attachment, index) => appendItem(attachment, index, imageList, 'image'));
  documentList.forEach((attachment, index) => appendItem(attachment, index, documentList, 'document'));
}

function renderPendingImages() {
  renderPendingAttachments();
}

async function attachImage(filePath = undefined) {
  const workspaceId = currentWorkspaceId;
  if (!workspaceId) {
    appendSystemMessage('Select a workspace before attaching an image.', true);
    return;
  }
  const images = pendingImagesByWorkspace.get(workspaceId) || [];
  if (images.length >= 4) {
    appendSystemMessage('A message can contain up to four images.', true);
    return;
  }

  const result = await window.songApi.selectImage(workspaceId, filePath);
  if (result?.error) { appendSystemMessage(result.error, true); return; }
  if (!result?.attachment) return;
  images.push(result.attachment);
  pendingImagesByWorkspace.set(workspaceId, images);
  renderPendingAttachments();
}

async function attachDroppedImages(files) {
  if (!currentWorkspaceId) {
    appendSystemMessage('Select a workspace before attaching images.', true);
    return;
  }

  const supported = files.filter(file =>
    file.path && /\.(png|jpe?g|gif|webp)$/i.test(file.name || file.path)
  );
  if (supported.length === 0) {
    appendSystemMessage('Drop a PNG, JPEG, GIF, or WebP image on the image button.', true);
    return;
  }
  if (supported.length < files.length) {
    appendSystemMessage('Only PNG, JPEG, GIF, and WebP files can be attached as images.', true);
  }

  for (const file of supported) {
    if ((pendingImagesByWorkspace.get(currentWorkspaceId) || []).length >= 4) {
      appendSystemMessage('A message can contain up to four images.', true);
      break;
    }
    await attachImage(file.path);
  }
}
/**
 * Toggle the processing (sending) state of the chat UI.
 * Updates send button appearance and title.
 * @param {boolean} active - True when a message is being sent.
 * @returns {void}
 */
function renderProcessingState() {
  isProcessing = !!(currentWorkspaceId && busyByWorkspace.get(currentWorkspaceId));
  sendBtn.disabled = !!currentWorkspaceId && workspaceReadyId !== currentWorkspaceId;
  if (isProcessing) {
    sendBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';
    sendBtn.title = 'Stop';
    sendBtn.setAttribute('aria-label', 'Stop');
    sendBtn.classList.add('stop-btn');
  } else {
    sendBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>';
    sendBtn.title = 'Send (Enter)';
    sendBtn.setAttribute('aria-label', 'Send');
    sendBtn.classList.remove('stop-btn');
  }
}

function setProcessing(active, workspaceId = currentWorkspaceId) {
  if (workspaceId) {
    busyByWorkspace.set(workspaceId, !!active);
    busyVersionByWorkspace.set(workspaceId, (busyVersionByWorkspace.get(workspaceId) || 0) + 1);
  }
  renderProcessingState();
}

/**
 * Abort the current chat request and reset UI state.
 * @returns {Promise<void>}
 */
async function stopCommand() {
  const workspaceId = currentWorkspaceId;
  if (!workspaceId || !window.songApi?.abortChat) return;

  await window.songApi.abortChat(workspaceId);
  if (currentWorkspaceId === workspaceId) removeTypingIndicator();
  await syncProcessingState(workspaceId);
}

/**
 * Sync the send/stop button (and the shared isProcessing flag) to the given
 * workspace's ACTUAL busy state. Called on tab/workspace switch so the input
 * reflects the newly-active workspace rather than whatever tab last sent a
 * message — otherwise a background tab's in-flight turn leaves the button
 * stuck as "stop" (and handleSend() would abort the wrong workspace).
 * @param {string|null} workspaceId - Workspace being activated, or null.
 * @returns {Promise<void>}
 */
async function syncProcessingState(workspaceId) {
  renderPendingAttachments();
  if (!workspaceId) {
    renderProcessingState();
    return;
  }

  const syncToken = (processingSyncTokenByWorkspace.get(workspaceId) || 0) + 1;
  processingSyncTokenByWorkspace.set(workspaceId, syncToken);
  const observedBusyVersion = busyVersionByWorkspace.get(workspaceId) || 0;
  renderProcessingState();
  if (!window.songApi?.getLiveMessages) return;

  try {
    const { busy } = await window.songApi.getLiveMessages(workspaceId);
    if (
      processingSyncTokenByWorkspace.get(workspaceId) !== syncToken ||
      (busyVersionByWorkspace.get(workspaceId) || 0) !== observedBusyVersion
    ) return;
    setProcessing(!!busy, workspaceId);
  } catch (err) {
    if (
      processingSyncTokenByWorkspace.get(workspaceId) === syncToken &&
      (busyVersionByWorkspace.get(workspaceId) || 0) === observedBusyVersion
    ) {
      console.warn('[Renderer] Could not sync workspace busy state:', err);
      setProcessing(false, workspaceId);
    }
  }
}


// ====== SEND CHAT MESSAGE TO LLM ======
/**
 * Send a chat message to the LLM via IPC.
 * Handles streaming and non-streaming responses.
 * @param {string} content - The message text to send.
 * @returns {Promise<void>}
 */
async function sendCommand(content) {
  const workspaceId = currentWorkspaceId;
  const hasPendingImages = (pendingImagesByWorkspace.get(workspaceId) || []).length > 0;
  const hasPendingDocuments = (pendingDocumentsByWorkspace.get(workspaceId) || []).length > 0;
  if (!content.trim() && !hasPendingImages && !hasPendingDocuments) return;

  const renderGeneration = workspaceRenderGeneration;
  if (!workspaceId) {
    appendSystemMessage('No workspace selected — please pick one in the toolbar.', true);
    return;
  }
  if (workspaceReadyId !== workspaceId) {
    appendSystemMessage('Workspace is still loading. Please try sending again in a moment.', true);
    return;
  }

  const imageAttachments = [...(pendingImagesByWorkspace.get(workspaceId) || [])];
  const documentAttachments = [...(pendingDocumentsByWorkspace.get(workspaceId) || [])];
  pendingImagesByWorkspace.delete(workspaceId);
  pendingDocumentsByWorkspace.delete(workspaceId);
  renderPendingAttachments();

  const displayContent = content.trim();
  const attachmentPrompts = documentAttachments.map(document => document.modelPrompt).filter(Boolean);
  const attachmentFallback = imageAttachments.length && documentAttachments.length
    ? 'Please inspect the attached images and documents.'
    : imageAttachments.length
      ? 'Please inspect the attached image.'
      : 'Please inspect the attached document.';
  const modelContent = [displayContent || attachmentFallback, ...attachmentPrompts].filter(Boolean).join('\n\n');
  const attachmentMetadata = {
    displayContent,
    modelPrompt: modelContent,
    imageAttachments,
    documentAttachments,
  };

  appendMessage('user', displayContent, null, false, null, attachmentMetadata);
  chatInput.value = '';
  chatInput.style.height = 'auto';
  setProcessing(true, workspaceId);
  
  // Reset the chronological-bubble flag for this send. The streaming path
  // (assistant-stream-started) sets it back to true when a bubble is created.
  resetChronologicalBubbleFlag(workspaceId);
  
  // Don't show old typing indicator - new chronological system handles this
  // via assistant-stream-started events

  try {
    const options = { metadata: attachmentMetadata };
    const toolContext = workspaceToolContexts.get(workspaceId);
    const activeTool = toolContext || (workspaceReadyId === workspaceId
      ? { id: activeToolId, systemPrompt: currentSystemPrompt }
      : null);
    if (activeTool?.id && activeTool.systemPrompt) {
      options.systemPrompt = activeTool.systemPrompt;
    }

    const response = await window.songApi.sendChatMessage(workspaceId, modelContent, options);
    
    // Small delay to allow any in-flight streaming events to arrive and be processed
    // This ensures late-arriving chunks are handled before we finalize
    await new Promise(resolve => setTimeout(resolve, 50));
    
    // The new chronological system handles message display via IPC events:
    // - assistant-stream-started: creates the bubble
    // - message-updated: updates content during streaming
    // - assistant-stream-ended: finalizes the bubble
    // 
    // Only handle non-streaming responses or errors here
    
    // Check if we got a non-streaming response (no chronological events were sent).
    // Use the persistent flag rather than _streamingBubbles.size, because the
    // bubble is already finalized (and removed from the map) by the time
    // sendChatMessage resolves — so size is always 0 here.
    const hasChronologicalBubble = wasChronologicalBubbleCreated(workspaceId);
    
    if (!hasChronologicalBubble) {
      // No chronological bubble was created - handle as non-streaming response
      const text =
        response?.message?.content ??
        response?.content ??
        (typeof response === 'string' ? response : null);

      const reasoning = response?.message?.reasoning ?? null;

      if (text && currentWorkspaceId === workspaceId) {
        const responseMessageId = response?.message?.id;
        const alreadyRendered = responseMessageId && Array.from(
          messagesContainer.querySelectorAll('[data-message-id]')
        ).some(row => row.dataset.messageId === String(responseMessageId));

        if (alreadyRendered) {
          // History or a late stream event already rendered this response.
        } else if (renderGeneration !== workspaceRenderGeneration && !responseMessageId) {
          await loadWorkspaceHistory(workspaceId);
        } else {
          try {
            appendMessage('assistant', text, reasoning, false, response?.message?.timestamp, {
              ...(response?.message?.metadata || {}),
              ...(responseMessageId ? { messageId: responseMessageId } : {})
            });
          } catch (e) {
            appendSystemMessage(`Render error: ${formatUserError(e)}`, true);
          }
        }
      } else if (response?.error && currentWorkspaceId === workspaceId) {
        appendSystemMessage(`Error: ${formatUserError(response.error)}`, true);
      }
    }
    // If hasChronologicalBubble is true, the IPC events already handled everything
    
  } catch (error) {
    if (currentWorkspaceId === workspaceId) {
      appendSystemMessage(`Error: ${formatUserError(error)}`, true);
    }
    console.error('[Renderer] sendChatMessage error:', error);
  } finally {
    await syncProcessingState(workspaceId);
    clearChronologicalBubbleFlag(workspaceId);
    // Only focus chat input if no webview tool is active — otherwise
    // the user may be interacting with the tool and we'd steal focus.
    if (currentWorkspaceId === workspaceId && !_webviewCurrentUrl) {
      chatInput.focus();
    }
  }
}


// ====== HANDLE SEND ======
/**
 * Handle send button click: stop if processing, otherwise send message.
 * @returns {void}
 */
function handleSend() {
  if (workspaceReadyId !== currentWorkspaceId) return;
  if (isProcessing) {
    stopCommand();
    return;
  }
  const content = chatInput.value.trim();
  const hasImages = (pendingImagesByWorkspace.get(currentWorkspaceId) || []).length > 0;
  const hasDocuments = (pendingDocumentsByWorkspace.get(currentWorkspaceId) || []).length > 0;
  if (!content && !hasImages && !hasDocuments) return;

  sendCommand(content);
}


// ====== AUTO-RESIZE TEXTAREA ======
/**
 * Set up textarea auto-resize, link delegation, and right-click context menu.
 * @returns {void}
 */
function setupAutoResize() {
  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = Math.min(chatInput.scrollHeight, 120) + 'px';
    // Re-anchor scroll after layout reflow caused by textarea growing
    requestAnimationFrame(() => scrollToBottom());
  });

  document.addEventListener('keydown', handleEditableClipboardShortcut);
  document.addEventListener('keydown', handleGlobalClipboardShortcut);
  document.addEventListener('contextmenu', (e) => {
    const editableTarget = typeof getEditableTarget === 'function' ? getEditableTarget(e.target) : null;
    if (editableTarget || messagesContainer.contains(e.target)) {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, e.target);
    }
  });

  messagesContainer.addEventListener('scroll', () => {
    const atBottom = isMessagesAtBottom();
    if (isAutoScrolling()) {
      if (atBottom) _pinToBottom = true;
      return;
    }
    _pinToBottom = atBottom;

    // Load more history when scrolling to top
    if (messagesContainer.scrollTop < 50 && !isLoadingHistory && hasMoreHistory && currentWorkspaceId) {
      loadWorkspaceHistory(currentWorkspaceId, true);
    }
  });

  // Delegated click handler for chat links — opens in default browser
  messagesContainer.addEventListener('click', (e) => {
    const link = e.target.closest('.chat-link');
    if (!link) return;
    e.preventDefault();
    const url = link.getAttribute('href');
    if (url && window.songApi && window.songApi.openExternal) {
      window.songApi.openExternal(url);
    }
  });

  // Delegated click handler for chat images — opens a lightbox
  messagesContainer.addEventListener('click', (e) => {
    const img = e.target.closest('img.chat-image');
    if (!img) return;
    e.preventDefault();
    openImageLightbox(img.getAttribute('src'), img.getAttribute('alt') || '');
  });

}

/**
 * Open a full-screen lightbox showing an image at natural size.
 * Clicking outside, pressing Esc, or clicking the close button dismisses it.
 * @param {string} src - Image source URL.
 * @param {string} alt - Alt text for the image.
 */
function openImageLightbox(src, alt) {
  if (!src) return;
  closeImageLightbox();

  const overlay = document.createElement('div');
  overlay.className = 'image-lightbox';

  const img = document.createElement('img');
  img.src = src;
  img.alt = alt;
  let zoom = 1;
  const setZoom = (value) => {
    zoom = Math.min(8, Math.max(0.05, value));
    img.style.width = `${Math.max(1, img.naturalWidth * zoom)}px`;
  };
  const fitImage = () => setZoom(Math.min(1, window.innerWidth * 0.94 / img.naturalWidth, window.innerHeight * 0.9 / img.naturalHeight));
  img.addEventListener('load', fitImage);

  const controls = document.createElement('div');
  controls.className = 'lightbox-controls';
  for (const [label, symbol, action] of [
    ['Zoom out', '\u2212', () => setZoom(zoom / 1.25)],
    ['Fit image', '\u229e', fitImage],
    ['Zoom in', '+', () => setZoom(zoom * 1.25)]
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.textContent = symbol;
    button.addEventListener('click', action);
    controls.appendChild(button);
  }

  const closeBtn = document.createElement('div');
  closeBtn.className = 'lightbox-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('role', 'button');
  closeBtn.setAttribute('aria-label', 'Close');

  overlay.appendChild(img);
  overlay.appendChild(controls);
  overlay.appendChild(closeBtn);
  document.body.appendChild(overlay);

  const dismiss = () => closeImageLightbox();
  overlay.addEventListener('click', (e) => {
    // Clicking the image itself does nothing; clicking the backdrop closes.
    if (e.target === overlay) dismiss();
  });
  closeBtn.addEventListener('click', dismiss);

  const onKey = (e) => {
    if (e.key === 'Escape') {
      dismiss();
    }
  };
  overlay._lightboxKeyHandler = onKey;
  document.addEventListener('keydown', onKey);
}

/**
 * Remove the lightbox overlay if present.
 */
function closeImageLightbox() {
  const existing = document.querySelector('.image-lightbox');
  if (existing) {
    document.removeEventListener('keydown', existing._lightboxKeyHandler);
    existing.remove();
  }
}
