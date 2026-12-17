/**
 * @file Renderer workspace module.
 * @description Workspace loading, history management, and session import/export.
 */

// ====== LOAD WORKSPACES ======
let workspaceSwitchToken = 0;

/**
 * Switch the active workspace: sync global store, reload settings, model
 * selectors, and chat history. Shared by the workspace <select> and the tab bar.
 * @param {string|null} workspaceId - Workspace to activate, or null to clear.
 * @param {Object} [opts]
 * @param {string} [opts.statusMessage] - Optional user-facing status line.
 * @returns {Promise<void>}
 */
async function switchWorkspace(workspaceId, opts = {}) {
  const targetWorkspaceId = workspaceId || null;
  const switchToken = ++workspaceSwitchToken;
  workspaceRenderGeneration++;
  const previousWorkspaceId = currentWorkspaceId;
  const isCurrentSwitch = () =>
    switchToken === workspaceSwitchToken && currentWorkspaceId === targetWorkspaceId;

  currentWorkspaceId = targetWorkspaceId;
  workspaceReadyId = null;
  if (previousWorkspaceId !== targetWorkspaceId) {
    clearMessages();
    if (typeof renderPendingImages === 'function') renderPendingImages();
  }
  if (typeof renderProcessingState === 'function') renderProcessingState();

  // Sync with global store (also stashes/restores per-workspace active tool).
  if (window.songApi && window.songApi.setCurrentWorkspace) {
    try {
      await window.songApi.setCurrentWorkspace(targetWorkspaceId);
    } catch (err) {
      console.warn('[Renderer] Failed to sync workspace to global store:', err);
    }
  }
  if (!isCurrentSwitch()) return;

  if (targetWorkspaceId) {
    if (opts.statusMessage) appendSystemMessage(opts.statusMessage);
    // Load workspace settings (including showReasoning)
    try {
      const workspace = await window.songApi.getWorkspace(targetWorkspaceId);
      if (isCurrentSwitch() && workspace) {
        shellCurrentWorkspace = workspace;
        workspaceSettings = { showReasoning: workspace.showReasoning || false };
        window.workspaceSettings = workspaceSettings;
      }
    } catch (err) {
      console.warn('[Renderer] Failed to load workspace settings:', err);
    }
    if (!isCurrentSwitch()) return;
    await syncShellSelectorsToWorkspace(targetWorkspaceId);
    if (!isCurrentSwitch()) return;
    await loadWorkspaceHistory(targetWorkspaceId);
    if (!isCurrentSwitch()) return;
    // If this tab has an in-flight turn, re-attach its unpersisted streaming
    // assistant bubble and in-progress tool bubbles so ongoing stream updates
    // (and eventual completion events) can target them after switching back.
    await renderInFlightTurn(targetWorkspaceId);
  } else {
    await syncShellSelectorsToWorkspace(null);
    if (!isCurrentSwitch()) return;
    clearMessages();
  }
  if (!isCurrentSwitch()) return;

  if (typeof syncProcessingState === 'function') {
    await syncProcessingState(targetWorkspaceId);
  }
  if (isCurrentSwitch()) {
    workspaceReadyId = targetWorkspaceId;
    if (typeof renderProcessingState === 'function') renderProcessingState();
  }
}

/**
 * Re-render a workspace's in-flight turn after switching back to its tab.
 * Persisted history has already been drawn by loadWorkspaceHistory; this adds
 * only the not-yet-persisted entries (streaming assistant + in-progress tools)
 * so the live stream can resume targeting the correct bubbles.
 * @param {string} workspaceId
 * @returns {Promise<void>}
 */
async function renderInFlightTurn(workspaceId) {
  if (!workspaceId || !window.songApi?.getLiveMessages) return;
  try {
    const { messages, busy } = await window.songApi.getLiveMessages(workspaceId);
    if (currentWorkspaceId !== workspaceId || !busy || !Array.isArray(messages)) return;

    for (const msg of messages) {
      const meta = msg.metadata || {};
      if (msg.role === 'assistant' && meta.isChronological && meta.streaming && msg.id) {
        createStreamingAssistantBubble(msg.id, meta.turnNumber || 0, workspaceId);
        updateStreamingAssistantBubble(msg.id, msg.content || '', msg.reasoning || '');
      } else if (msg.role === 'tool' && meta.toolStatus === 'in-progress' && meta.isChronological) {
        appendMessage('tool', msg.content || '', null, null, msg.timestamp, {
          ...meta,
          messageId: msg.id || (meta.toolCallId ? `tool-${meta.toolCallId}` : null)
        });
      }
    }
  } catch (err) {
    console.warn('[Workspace] Failed to re-render in-flight turn:', err);
  }
}

/**
 * Load workspaces from the main process, auto-select the first one,
 * sync settings, and load its chat history.
 * @returns {Promise<void>}
 */
async function loadWorkspaces() {
  if (!window.songApi || !window.songApi.getWorkspaces) return;
  try {
    const workspaces = await window.songApi.getWorkspaces();
    if (workspaceSelectorEl) {
      workspaceSelectorEl.innerHTML = '<option value="">Select Workspace</option>';
      (workspaces || []).forEach(ws => {
        const opt = document.createElement('option');
        opt.value = ws.id;
        opt.textContent = ws.name || ws.id;
        workspaceSelectorEl.appendChild(opt);
      });
    }

    if (workspaces && workspaces.length > 0) {
      let selectedWorkspace = workspaces[0];
      if (window.songApi.getActiveWorkspace) {
        try {
          const activeWorkspaceId = await window.songApi.getActiveWorkspace();
          selectedWorkspace = workspaces.find(ws => ws.id === activeWorkspaceId) || selectedWorkspace;
        } catch (err) {
          console.warn('[Renderer] Failed to read active workspace:', err);
        }
      }

      if (workspaceSelectorEl) {
        workspaceSelectorEl.value = selectedWorkspace.id;
      }

      await switchWorkspace(selectedWorkspace.id);
    } else {
      await syncShellSelectorsToWorkspace(null);
    }
  } catch (err) {
    console.warn('[Renderer] Could not load workspaces:', err.message);
  }
}


// ====== CLEAR HISTORY HANDLER ======
/**
 * Clear conversation history for the current workspace after confirmation.
 * Reloads the window to reset transient state.
 * @returns {Promise<void>}
 */
async function handleClearHistory() {
  const workspaceId = currentWorkspaceId;
  if (!workspaceId) {
    console.warn('[Renderer] No active workspace to clear');
    return;
  }
  
  // Confirm with user. Use the native Electron dialog (via IPC) instead of
  // window.confirm() — the synchronous GTK confirm() dialog does not reliably
  // return keyboard focus to the main window on Linux/X11, leaving the chat
  // input unable to accept focus after clearing history.
  let confirmed = false;
  if (window.songApi && window.songApi.confirmDialog) {
    const res = await window.songApi.confirmDialog('Clear all conversation history for this workspace?');
    confirmed = !!(res && res.confirmed);
  } else {
    confirmed = confirm('Clear all conversation history for this workspace?');
  }
  if (!confirmed) return;
  
  try {
    await window.songApi.clearWorkspaceHistory(workspaceId);
    if (currentWorkspaceId !== workspaceId) return;
    // Reload messages for current workspace (clearMessages() resets the UI and
    // in-memory history; no full window reload is needed).
    await loadWorkspaceHistory(workspaceId);
    if (currentWorkspaceId === workspaceId) appendSystemMessage('Conversation history cleared');
  } catch (error) {
    console.error('[Renderer] Failed to clear history:', error);
    if (currentWorkspaceId === workspaceId) {
      appendSystemMessage(`Error clearing history: ${formatUserError(error)}`, { error: true });
    }
  }
}


// ====== SAVE SESSION HANDLER ======
/**
 * Export the current workspace session to a file.
 * @returns {Promise<void>}
 */
async function handleSaveSession() {
  const workspaceId = currentWorkspaceId;
  if (!workspaceId) {
    appendSystemMessage('No active workspace to save.', { error: true });
    return;
  }
  
  try {
    const result = await window.songApi.exportWorkspace(workspaceId);
    if (currentWorkspaceId !== workspaceId) return;
    if (result && result.success) {
      appendSystemMessage(`Session exported to: ${result.path || 'file'}`);
    } else if (result && !result.cancelled) {
      appendSystemMessage(`Export failed: ${result.error || 'Unknown error'}`, { error: true });
    }
  } catch (error) {
    console.error('[Renderer] Failed to save session:', error);
    if (currentWorkspaceId === workspaceId) {
      appendSystemMessage(`Error saving session: ${formatUserError(error)}`, { error: true });
    }
  }
}


// ====== LOAD SESSION HANDLER ======
/**
 * Import a workspace session from a file and reload the workspace list.
 * @returns {Promise<void>}
 */
async function handleLoadSession() {
  try {
    const result = await window.songApi.importWorkspace();
    if (result && result.success) {
      appendSystemMessage(`Session imported: ${result.name || 'workspace'}`);
      // Reload workspaces list and select the newly imported workspace.
      // importWorkspace() returns `workspaceId` (not `id`).
      const importedId = result.workspaceId || result.id;
      await loadWorkspaces();
      if (importedId && workspaceSelectorEl) {
        workspaceSelectorEl.value = importedId;
        await switchWorkspace(importedId);
      }
    } else if (result && !result.cancelled) {
      appendSystemMessage(`Import failed: ${result.error || 'Unknown error'}`, { error: true });
    }
  } catch (error) {
    console.error('[Renderer] Failed to load session:', error);
    appendSystemMessage(`Error loading session: ${formatUserError(error)}`, { error: true });
  }
}
