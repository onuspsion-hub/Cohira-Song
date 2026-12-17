/**
 * @file Renderer tool state module.
 * @description Active tool change handlers, system prompt building, and status updates.
 */

// ====== HANDLE ACTIVE TOOL CHANGED ======
/**
 * Handle active tool change events from the main process.
 * Updates tool ID, system prompt, status indicator, and UI panels.
 * @param {Object|null} payload - Tool payload with id, port, manifest, etc.
 * @returns {void}
 */
function handleActiveToolChanged(payload) {
  const hasWorkspaceScope = !!payload && Object.prototype.hasOwnProperty.call(payload, 'workspaceId');
  const workspaceId = hasWorkspaceScope ? payload.workspaceId : currentWorkspaceId;
  const toolId = payload?.id || null;
  const manifest = payload?.manifest || {};
  const systemPrompt = toolId ? buildSystemPromptFromManifest(manifest) : '';

  if (workspaceId) {
    workspaceToolContexts.set(workspaceId, {
      id: toolId,
      port: toolId ? payload.port || null : null,
      systemPrompt
    });
  }

  if (hasWorkspaceScope && workspaceId !== currentWorkspaceId) return;

  if (!toolId) {
    activeToolId = null;
    activeToolPort = null;
    currentSystemPrompt = '';
    updateStatusIndicator('stopped', 'No external tool active');
    updateSystemPromptDisplay('No external tool active.\nSelect or start an external tool to see its context prompt.');
    appendSystemMessage('No external tool active');
    updateStartStopButtons(null);
    window._nativeToolEmbedded = false;
    showPlaceholder();
    return;
  }
  
  activeToolId = toolId;
  activeToolPort = payload.port || null;
  if (toolSelectorEl && toolSelectorEl.value !== activeToolId) {
    toolSelectorEl.value = activeToolId || '';
  }
  const tool = (window._lastToolList || []).find(t => t.toolId === payload.id) || null;
  const toolType = payload.type || (tool && tool.type) || null;
  const uiUrl = payload.uiUrl || (tool && tool.uiUrl) || null;
  
  const newPrompt = systemPrompt;
  if (newPrompt !== currentSystemPrompt) {
    currentSystemPrompt = newPrompt;
    updateSystemPromptDisplay(newPrompt);
    appendSystemMessage(`Active tool changed: ${payload.id}`);
  }
  
  const status = manifest.status || 'running';
  updateStatusIndicator(status, `${payload.id} is running`);
  updateStartStopButtons(tool || { toolId: payload.id, uiUrl }, null, window._nativeToolEmbedded);

  // If this tool is configured to enter chat-only mode on activation, do so —
  // but only if it is ALREADY running. If it's not running yet, the start
  // button must stay visible so the user can launch it first; the chat-only
  // switch then happens on the tool:launched event.
  const isRunning = tool && (tool.isRunning || tool.status === 'running' || tool.status === 'launching');
  if (payload.chatOnlyOnActivate && isRunning && typeof setChatOnlyMode === 'function') {
    setChatOnlyMode(true);
  }
  
  // Use explicit type field to decide webview vs native, fall back to uiUrl heuristic.
  // IMPORTANT: Do NOT call showPlaceholder() here — the tool may not be running
  // yet, and showPlaceholder() would hide the WebContentsView and clear any
  // in-progress load. The webview loads when the tool is actually launched
  // (tool:launched event).
  if (toolType === 'webview' || uiUrl) {
    // Web tool selected. If it is ALREADY running, (re)show its webview — the
    // tool:launched event only fires on process spawn, so switching back to a
    // running web tool would otherwise leave the previous tool's panel visible.
    const isRunning = tool && (tool.status === 'running' || tool.status === 'launching' || tool.isRunning);
    if (isRunning && uiUrl) {
      loadWebviewUrl(uiUrl);
    }
    // else: not running yet — leave panel alone, webview loads on launch.
  } else if (tool) {
    showNativeCard(payload.id);
    // Only send panel bounds (which triggers embed) if the tool is not
    // configured to start undocked. Undocked tools wait for the Dock button.
    // tool.dockedByDefault is the effective (service-level) value seeded from
    // the manifest and overridable via the config window checkbox.
    const dockedByDefault = tool.dockedByDefault !== false;
    if (dockedByDefault) {
      sendToolPanelBounds();
    }
  } else {
    showPlaceholder();
  }

  console.log(`[Renderer] Active tool changed to: ${payload.id} (type: ${toolType || 'unknown'})`);
}


// ====== HANDLE TOOL REDOCKED ======
/**
 * Handle tool redocked events from the main process.
 * Re-sends panel bounds for native tools.
 * @param {Object} payload - Redock payload with toolId.
 * @returns {void}
 */
function handleToolRedocked(payload) {
  const { toolId } = payload;
  console.log(`[Renderer] Tool redocked: ${toolId}`);
  // Native tools now use a status card; redocking just means re-sending bounds.
  if (toolId === activeToolId) {
    showNativeCard(toolId);
    sendToolPanelBounds();
  }
}


// ====== BUILD SYSTEM PROMPT FROM MANIFEST ======
/**
 * Build a system prompt string from a tool manifest.
 * @param {Object} manifest - Tool manifest with name, id, version, description, capabilities, contextHints, systemPrompt.
 * @returns {string} Assembled system prompt text.
 */
function buildSystemPromptFromManifest(manifest) {
  const lines = [];
  
  // Tool identification
  if (manifest.name) {
    lines.push(`Tool: ${manifest.name}`);
  }
  if (manifest.id) {
    lines.push(`ID: ${manifest.id}`);
  }
  if (manifest.version) {
    lines.push(`Version: ${manifest.version}`);
  }
  
  // Description
  if (manifest.description) {
    lines.push('');
    lines.push(`Description:`);
    lines.push(manifest.description);
  }
  
  // Capabilities
  if (manifest.capabilities && manifest.capabilities.length > 0) {
    lines.push('');
    lines.push(`Capabilities:`);
    manifest.capabilities.forEach(cap => {
      lines.push(`  - ${cap}`);
    });
  }

  // Quick start + pre-check — the first thing the model should do.
  if (manifest.quick_start) {
    lines.push('');
    lines.push(`Quick start: ${manifest.quick_start}`);
  }
  if (manifest.pre_check) {
    lines.push('');
    lines.push(`Pre-check (verify the tool is live): ${manifest.pre_check}`);
  }
  
  // Context assembly hints (if present)
  if (manifest.contextHints) {
    lines.push('');
    lines.push(`Context Hints:`);
    Object.entries(manifest.contextHints).forEach(([key, value]) => {
      lines.push(`  ${key}: ${value}`);
    });
  }
  
  // System prompt override (highest priority)
  if (manifest.systemPrompt) {
    lines.push('');
    lines.push(`--- System Prompt ---`);
    lines.push(manifest.systemPrompt);
  }
  
  // Default prompt if nothing else
  if (lines.length === 0) {
    lines.push(`Tool: ${manifest.id || 'Unknown'}`);
    lines.push('Description: No description available');
  }
  
  return lines.join('\n');
}


// ====== HANDLE TOOL STATUS UPDATED ======
/**
 * Handle tool status update events from the main process.
 * Updates status indicator and start/stop buttons for the active tool.
 * @param {Object} payload - Status payload with id, status, and optional error.
 * @returns {void}
 */
function handleToolStatusUpdated(payload) {
  const { id, status, error } = payload;
  
  // Only update indicator if this is the active tool or status is significant
  const isActiveTool = id === activeToolId;
  
  let statusText = '';
  switch (status) {
    case 'running':
      statusText = `${id} is running`;
      break;
    case 'idle':
      statusText = `${id} is idle`;
      break;
    case 'stopped':
      statusText = `${id} is stopped`;
      break;
    case 'error':
      statusText = error ? `${id}: ${error}` : `${id} has an error`;
      break;
    default:
      statusText = `${id}: ${status}`;
  }
  
  // Always update if active tool, or if status changed to error/stopped
  if (isActiveTool || status === 'error' || status === 'stopped') {
    updateStatusIndicator(status, statusText);
  }

  // Sync start/stop buttons for the active tool so they reflect reality
  if (isActiveTool) {
    const tool = (window._lastToolList || []).find(t => t.toolId === id);
    updateStartStopButtons(tool || null, status, window._nativeToolEmbedded);
  }
  
  // Show error messages in chat
  if (status === 'error' && error) {
    appendSystemMessage(`Error in ${id}: ${formatUserError(error)}`);
  }
  
  console.log(`[Renderer] Tool status updated: ${id} -> ${status}`);
}


// ====== UPDATE STATUS INDICATOR ======
/**
 * Update the status indicator dot and text.
 * @param {string} status - Tool status: 'running', 'idle', 'stopped', or 'error'.
 * @param {string} text - Status description text.
 * @returns {void}
 */
function updateStatusIndicator(status, text) {
  // Remove all status classes
  statusIndicator.classList.remove('running', 'idle', 'stopped', 'error');
  
  // Add appropriate class
  if (status === 'running' || status === 'idle') {
    statusIndicator.classList.add(status === 'running' ? 'running' : 'idle');
  } else if (status === 'error') {
    statusIndicator.classList.add('error');
  } else {
    statusIndicator.classList.add('stopped');
  }
  
  statusText.textContent = text;
}


// ====== UPDATE SYSTEM PROMPT DISPLAY ======
/**
 * Update the system prompt display and auto-expand when a real prompt arrives.
 * @param {string} prompt - System prompt text.
 * @returns {void}
 */
function updateSystemPromptDisplay(prompt) {
  // The "Context" accordion was removed from the UI; this function is now a
  // no-op (kept as a stub so call sites don't need to change).
  void prompt;
}
