/**
 * @file Renderer IPC event listeners module.
 * @description DOM event listeners for buttons, inputs, selectors, and sidebar interactions.
 */

// ====== CHAT-ONLY MODE (shared helper) ======
/**
 * Enter or exit chat-only sidebar mode.
 * @param {boolean} entering - True to enter chat-only mode, false to exit.
 * @returns {Promise<void>}
 */
async function setChatOnlyMode(entering) {
  const sidebarWidth = chatSidebar ? Math.round(chatSidebar.getBoundingClientRect().width) : null;
  if (entering) {
    document.body.classList.add('chat-only');
    if (sidebarWidth) {
      document.body.style.setProperty('--chat-only-sidebar-width', `${sidebarWidth}px`);
    }
  } else {
    document.body.classList.remove('chat-only');
    document.body.style.removeProperty('--chat-only-sidebar-width');
  }
  if (chatOnlyBtn) {
    chatOnlyBtn.style.color = entering ? 'var(--accent)' : '';
    chatOnlyBtn.style.background = entering ? 'rgba(0,0,0,0.12)' : '';
  }
  localStorage.setItem('chatOnlyMode', entering ? 'true' : 'false');
  try {
    await window.songApi.setChatOnlyMode(entering, sidebarWidth);
  } catch (_) { /* main process handles it */ }
}

// ====== EVENT LISTENERS ======
/**
 * Attach all DOM event listeners for the chat UI.
 * @returns {void}
 */
function setupEventListeners() {
  // Send button click
  sendBtn.addEventListener('click', handleSend);
  document.getElementById('attachImageBtn').addEventListener('click', () => attachImage());

  // Open document in CodeView or prepare its path in the chat composer
  uploadBtn.addEventListener('click', () => handleOpenDocument());
  setupChatFileDrop();
  
  // Clear history button
  clearHistoryBtn.addEventListener('click', handleClearHistory);
  
  // Save session button
  if (saveSessionBtn) {
    saveSessionBtn.addEventListener('click', handleSaveSession);
  }
  
  // Load session button
  if (loadSessionBtn) {
    loadSessionBtn.addEventListener('click', handleLoadSession);
  }
  
  // Enter key to send (Shift+Enter for new line)
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });
  
  // Collapse/expand chat sidebar (collapse button removed from UI; the
  // sidebarToggle expand control is still wired so an already-collapsed
  // sidebar can be re-expanded)
  if (collapseChatBtn) {
    collapseChatBtn.addEventListener('click', () => {
      chatSidebar.classList.add('collapsed');
      sidebarToggle.style.display = 'block';
      if (sidebarResizeHandle) sidebarResizeHandle.style.display = 'none';
    });
  }

  sidebarToggle.addEventListener('click', () => {
    chatSidebar.classList.remove('collapsed');
    sidebarToggle.style.display = 'none';
    if (sidebarResizeHandle) sidebarResizeHandle.style.display = '';
  });

  // ====== FLIP SIDEBAR SIDE ======
  if (flipSideBtn) {
    flipSideBtn.addEventListener('click', () => {
      const isRight = document.body.classList.toggle('sidebar-right');
      localStorage.setItem('sidebarSide', isRight ? 'right' : 'left');
    });
  }

  // ====== CHAT-ONLY MODE ======
  if (chatOnlyBtn) {
    chatOnlyBtn.addEventListener('click', async () => {
      const entering = !document.body.classList.contains('chat-only');
      await setChatOnlyMode(entering);
    });
  }
  
  // Toggle system prompt section (removed from UI; kept guarded in case it returns)
  if (systemPromptHeader && systemPromptSection && systemPromptToggle) {
    systemPromptHeader.addEventListener('click', () => {
      systemPromptSection.classList.toggle('collapsed');
      systemPromptToggle.textContent = systemPromptSection.classList.contains('collapsed') ? '▶' : '▼';
    });
  }
  
  // Native status card stop button
  if (nativeStopBtn) {
    nativeStopBtn.addEventListener('click', async () => {
      if (!activeToolId) return;
      try {
        const res = await window.songApi.stopTool(activeToolId);
        if (!res.success) appendSystemMessage(`Stop failed: ${formatUserError(res)}`, true);
      } catch (err) {
        appendSystemMessage(`Stop error: ${formatUserError(err)}`, true);
      }
    });
  }

  // ====== START / STOP TOGGLE BUTTON ======
  if (startStopBtn) {
    startStopBtn.addEventListener('click', async () => {
      if (!activeToolId) return;
      const running = startStopBtn.classList.contains('running');
      startStopBtn.disabled = true;
      try {
        const res = running
          ? await window.songApi.stopTool(activeToolId)
          : await window.songApi.launchTool(activeToolId);
        if (!res.success) {
          appendSystemMessage(`${running ? 'Stop' : 'Launch'} failed: ${formatUserError(res)}`, true);
        }
      } catch (err) {
        appendSystemMessage(`${running ? 'Stop' : 'Launch'} error: ${formatUserError(err)}`, true);
      } finally {
        startStopBtn.disabled = false;
      }
    });
  }

  // Track embedded state for native tools
  window._nativeToolEmbedded = false;

  if (toolConfigBtn) {
    toolConfigBtn.addEventListener('click', async () => {
      try {
        if (window.songApi?.openConfiguration) {
          const result = await window.songApi.openConfiguration('models');
          if (result?.success === false) {
            appendSystemMessage(`Configuration failed: ${formatUserError(result.error || result)}`, true);
          }
          return;
        }

        if (window.songApi?.openModelConfig) {
          await window.songApi.openModelConfig(currentWorkspaceId || null);
          return;
        }

        appendSystemMessage('Configuration is unavailable in this build.', true);
      } catch (err) {
        appendSystemMessage(`Could not open configuration: ${formatUserError(err)}`, true);
      }
    });
  }

  // Tool selector — activate selected tool and auto-attach its UI
  // NOTE: loadWebviewUrl is called from handleActiveToolChanged (via ipc 'active-tool-changed')
  // so we only set the active tool here to avoid duplicate loadWebviewUrl calls.
  if (toolSelectorEl) {
    toolSelectorEl.addEventListener('change', async () => {
      const toolId = toolSelectorEl.value;
      if (!toolId) {
        if (window.songApi && window.songApi.setActiveTool) {
          await window.songApi.setActiveTool(null, null, null);
        }
        updateStartStopButtons(null);
        window._nativeToolEmbedded = false;
        // Clear webview if tool is deselected
        showPlaceholder();
        return;
      }
      const tool = (window._lastToolList || []).find(t => t.toolId === toolId);
      // Reset embedded state when switching to a different tool
      if (activeToolId !== toolId) {
        window._nativeToolEmbedded = false;
      }
      updateStartStopButtons(tool || null, null, window._nativeToolEmbedded);
      if (tool && window.songApi && window.songApi.setActiveTool) {
        await window.songApi.setActiveTool(tool.toolId, tool.port, tool.manifest || {});
      }
      // handleActiveToolChanged (fired by ipcSync.setActiveTool) will handle
      // showing the webview or native card — no need to do it here too.
    });
  }

  // Workspace selector
  if (workspaceSelectorEl) {
    workspaceSelectorEl.addEventListener('change', async () => {
      const workspaceId = workspaceSelectorEl.value || null;
      const label = workspaceId
        ? workspaceSelectorEl.options[workspaceSelectorEl.selectedIndex].text
        : '';
      await switchWorkspace(workspaceId, { statusMessage: workspaceId ? `Workspace: ${label}` : undefined });
    });
  }

  // Update BrowserView bounds on window resize
  window.addEventListener('resize', () => {
    sendToolPanelBounds();
  });

  // Re-sync tool panel bounds when the display scale factor changes (the
  // window's DIP dimensions change, so the WebContentsView / native tool
  // windows would otherwise keep stale bounds and slide off the pane).
  if (window.songApi && window.songApi.onDisplayScaleChanged) {
    window.songApi.onDisplayScaleChanged(() => {
      // Wait a tick for the renderer to reflow at the new scale before reading
      // the fresh panel rect.
      setTimeout(() => sendToolPanelBounds(), 150);
    });
  }

  // Also observe #tool-panel layout changes (sidebar collapse, CSS transitions, etc.)
  // ResizeObserver fires when the element's content rect changes, which is more
  // precise than window resize for catching flex layout shifts.
  if (typeof ResizeObserver !== 'undefined' && toolPanel) {
    const ro = new ResizeObserver((entries) => {
      if (!activeToolId) return;
      for (const entry of entries) {
        const cr = entry.contentRect;
        console.log('[Renderer] ResizeObserver fire:', {
          width: Math.round(cr.width), height: Math.round(cr.height),
          sidebar: chatSidebar ? chatSidebar.getBoundingClientRect().width : 'N/A'
        });
        sendToolPanelBounds();
      }
    });
    ro.observe(toolPanel);
  }
}

// ====== SIDEBAR RESIZE ======
/**
 * Set up draggable sidebar resize handle.
 * @returns {void}
 */
function setupSidebarResize() {
  if (!sidebarResizeHandle || !chatSidebar) return;
  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  sidebarResizeHandle.addEventListener('mousedown', (e) => {
    dragging = true;
    startX = e.clientX;
    startWidth = chatSidebar.getBoundingClientRect().width;
    sidebarResizeHandle.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const isRight = document.body.classList.contains('sidebar-right');
    const delta = isRight ? (startX - e.clientX) : (e.clientX - startX);
    const newWidth = Math.max(180, startWidth + delta); /* Reduced minimum width */
    chatSidebar.style.width = newWidth + 'px';
    chatSidebar.style.minWidth = '180px'; /* Match the CSS min-width */
    sendToolPanelBounds();
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    sidebarResizeHandle.classList.remove('resizing');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // Zero out inline min-width so the sidebar can freely shrink on window resize
    chatSidebar.style.minWidth = '';
    sendToolPanelBounds();
  });
}

function setupChatFileDrop() {
  const imageButton = document.getElementById('attachImageBtn');
  setupFileDropTarget(uploadBtn, files => {
    const paths = files.map(file => file.path).filter(Boolean);
    if (paths.length !== files.length) {
      appendSystemMessage('Could not read the dropped file path.', true);
      return;
    }
    handleOpenDocument(paths);
  });
  setupFileDropTarget(imageButton, attachDroppedImages);
}

function setupFileDropTarget(target, onDrop) {
  if (!target) return;
  let dragDepth = 0;
  const hasFiles = event => Array.from(event.dataTransfer?.types || []).includes('Files');
  const clearHighlight = () => {
    dragDepth = 0;
    target.classList.remove('file-drop-target');
  };

  target.addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth++;
    target.classList.add('file-drop-target');
  });

  target.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    target.classList.add('file-drop-target');
  });

  target.addEventListener('dragleave', event => {
    if (!hasFiles(event)) return;
    event.stopPropagation();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) target.classList.remove('file-drop-target');
  });

  target.addEventListener('drop', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    clearHighlight();
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length === 0) {
      appendSystemMessage('No files were found in the drop.', true);
      return;
    }
    Promise.resolve()
      .then(() => onDrop(files))
      .catch(error => {
        console.error('[Renderer] File drop failed:', error);
        appendSystemMessage(`✗ File drop failed: ${error.message || error}`, true);
      });
  });
}

// ====== TOOL PACKAGE DRAG & DROP ======
/**
 * Set up drag-and-drop handling for `.songtool` package files.
 * Dropping a package onto the window installs it via the main process.
 * @returns {void}
 */
function setupToolPackageDrop() {
  if (!window.songApi || !window.songApi.installToolPackage) return;

  const isSongtoolFile = (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) return false;
    return Array.from(files).some((f) => f.name && f.name.toLowerCase().endsWith('.songtool'));
  };

  window.addEventListener('dragover', (e) => {
    if (!isSongtoolFile(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('drop', async (e) => {
    if (!isSongtoolFile(e)) return;
    e.preventDefault();

    const files = Array.from(e.dataTransfer.files);
    const pkg = files.find((f) => f.name && f.name.toLowerCase().endsWith('.songtool'));
    if (!pkg) return;

    appendSystemMessage(`📦 Installing tool package "${pkg.name}"...`);
    try {
      const result = await window.songApi.installToolPackage(pkg.path);
      if (result.success) {
        appendSystemMessage(`✅ Tool "${result.toolId}" installed successfully (port ${result.port || 'auto'})`);
      } else {
        appendSystemMessage(`❌ Install failed: ${result.error || 'Unknown error'}`, true);
      }
    } catch (err) {
      appendSystemMessage(`❌ Install error: ${err.message}`, true);
    }
  });
}
