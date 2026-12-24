/**
 * @file Renderer tool selector module.
 * @description Tool selector rendering and start/stop/detach button state updates.
 * The main selector only shows dockable local services — tools with a launch
 * command that can be started, stopped, and (if native) docked. JSON-RPC
 * endpoint methods are managed from the configuration window, not this picker.
 */

// ====== RENDER TOOL SELECTOR ======
/**
 * Render the tool selector dropdown with dockable local services.
 * @param {Array<Object>} tools - List of tool objects with toolId, status, manifest, port, etc.
 * @returns {void}
 */
function renderToolSelector(tools) {
  if (!toolSelectorEl) return;
  window._lastToolList = tools || [];
  const current = toolSelectorEl.value;

  toolSelectorEl.innerHTML = '<option value="">No tool</option>';

  // Filter to dockable tools: must have a launch command.
  // Native tools (no uiUrl) can be docked; web tools can be detached.
  const dockableTools = (tools || []).filter(tool => !!(tool.launchCommand));

  if (dockableTools.length === 0) return;

  const localGroup = document.createElement('optgroup');
  localGroup.label = 'Dockable Tools';

  // Sort: running/launching first, then idle, then stopped/error
  const statusOrder = { running: 0, launching: 1, stopping: 1, idle: 2, stopped: 3, error: 4, disabled: 5 };
  const sortedTools = [...dockableTools].sort((a, b) => {
    const orderA = statusOrder[a.status] ?? 99;
    const orderB = statusOrder[b.status] ?? 99;
    if (orderA !== orderB) return orderA - orderB;
    const nameA = a.manifest?.name || a.manifest?.application || a.toolId;
    const nameB = b.manifest?.name || b.manifest?.application || b.toolId;
    return nameA.localeCompare(nameB);
  });

  sortedTools.forEach(tool => {
    const opt = document.createElement('option');
    opt.value = tool.toolId;

    const statusEmoji = { running: '🟢', launching: '🚀', idle: '🟡', stopped: '⚫', error: '🔴', disabled: '⚫' }[tool.status] || '⚫';
    const displayName = tool.manifest?.name || tool.manifest?.application || tool.toolId;
    const dockableIndicator = tool.uiUrl ? '🌐' : '📌'; // web vs native dockable
    const portLabel = tool.port ? ` :${tool.port}` : '';

    opt.textContent = `${statusEmoji} ${dockableIndicator} ${displayName}${portLabel}`;
    opt.title = tool.uiUrl
      ? `${displayName} — web tool (can be detached)`
      : `${displayName} — native tool (can be docked)`;

    localGroup.appendChild(opt);
  });

  toolSelectorEl.appendChild(localGroup);

  // Restore selection if the tool is still present
  const stillAvailable = sortedTools.find(t => t.toolId === current);
  const stillActive = sortedTools.find(t => t.toolId === activeToolId);
  if (stillAvailable) {
    toolSelectorEl.value = current;
  } else if (stillActive) {
    toolSelectorEl.value = activeToolId;
  }

  // Re-evaluate start/stop buttons now that we have fresh tool data.
  if (activeToolId) {
    const activeTool = sortedTools.find(t => t.toolId === activeToolId) || null;
    updateStartStopButtons(activeTool, null, window._nativeToolEmbedded);
  }
}


// ====== UPDATE START / STOP / DETACH / REDOCK BUTTON VISIBILITY ======
/**
 * Update start/stop/detach/redock button visibility based on tool state.
 * @param {Object|null} tool - The tool object or null if no tool.
 * @param {string} [overrideStatus] - Optional status override to force a specific state.
 * @param {boolean} [isEmbedded] - Optional embedded state for native tools.
 * @returns {void}
 */
function updateStartStopButtons(tool, overrideStatus, isEmbedded = null) {
  if (!startStopBtn) return;
  if (!tool) {
    startStopBtn.style.display = 'none';
    return;
  }
  const hasLaunchCmd = !!(tool.launchCommand);
  if (!hasLaunchCmd) {
    startStopBtn.style.display = 'none';
    return;
  }
  // If an overrideStatus is explicitly provided, trust it over the tool's
  // cached state. This ensures the UI reflects the *actual* event that
  // just happened (e.g. tool stopped) rather than stale list data.
  const running = overrideStatus
    ? (['running', 'launching', 'stopping'].includes(overrideStatus))
    : ((['running', 'launching', 'stopping'].includes(tool.status)) || tool.isRunning);
  startStopBtn.style.display = '';
  startStopBtn.classList.toggle('running', running);
  startStopBtn.textContent = (overrideStatus || tool.status) === 'stopping' ? 'Stopping…' : running ? '■ Stop' : '▶ Start';
  startStopBtn.dataset.tip = running ? 'Stop the running tool.' : 'Start the selected tool.';
  startStopBtn.disabled = ['launching', 'stopping'].includes(overrideStatus || tool.status);
}

