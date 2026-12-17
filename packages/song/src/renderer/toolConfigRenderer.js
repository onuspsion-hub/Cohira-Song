/**
 * toolConfigRenderer.js
 * Renderer logic for the Tool Configuration window.
 * Loaded by toolConfig.html inside its Electron BrowserWindow.
 *
 * Tools are installed via the installer and auto-appear here.
 * Edits auto-save on window blur, window close, or tool selection change.
 */

// ============================================================================
// STATE
// ============================================================================

/** @type {Array<{toolId:string, port:number|null, status:string, manifest:any}>} */
let allTools = [];

/** toolId of the currently selected tool, or null */
let selectedToolId = null;

/** Whether the detail form has unsaved edits */
let _isDirty = false;

// ============================================================================
// DOM REFS
// ============================================================================

const pluginListEl      = document.getElementById('plugin-list');
const noPluginsMsgEl    = document.getElementById('no-plugins-msg');
const emptyStateEl      = document.getElementById('empty-state');
const detailPanelEl     = document.getElementById('detail-panel');
const statusBarEl       = document.getElementById('status-bar');

// Detail panel refs
const detailToolIdEl    = document.getElementById('detail-tool-id');
const detailToolHostEl  = document.getElementById('detail-tool-host');
const detailStatusBadge = document.getElementById('detail-status-badge');
const detailPortEl      = document.getElementById('detail-port');
const detailStatusSel   = document.getElementById('detail-status-select');
const detailLaunchCmdEl = document.getElementById('detail-launch-cmd');
const detailWorkingDirEl= document.getElementById('detail-working-dir');
const detailUiUrlEl     = document.getElementById('detail-ui-url');
const manifestJsonEl    = document.getElementById('manifest-json');
const detailEnableBtn   = document.getElementById('detail-enable-btn');
const detailDisableBtn  = document.getElementById('detail-disable-btn');
const detailRemoveBtn   = document.getElementById('detail-remove-btn');
const detailLaunchBtn   = document.getElementById('detail-launch-btn');
const detailStopBtn     = document.getElementById('detail-stop-btn');

// Toolbar refs
const refreshBtn        = document.getElementById('refresh-btn');
const removeAllBtn      = document.getElementById('remove-all-btn');
const installDefaultsBtn = document.getElementById('install-defaults-btn');

// ============================================================================
// HELPERS
// ============================================================================

function setStatus(msg, type = '') {
  statusBarEl.textContent = msg;
  statusBarEl.className = type;
}

function clearStatus() {
  statusBarEl.textContent = 'Ready.';
  statusBarEl.className = '';
}

function parseJsonField(el, fieldName) {
  const raw = el.value.trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`${fieldName} is not valid JSON: ${e.message}`);
  }
}

function statusClass(status) {
  const valid = ['running', 'idle', 'stopped', 'error', 'disabled'];
  return valid.includes(status) ? status : 'unknown';
}

// ============================================================================
// DIRTY TRACKING — mark form as having unsaved edits
// ============================================================================

function _markDirty() {
  _isDirty = true;
}

// Attach input/change listeners to all editable fields
const _editableFields = [
  detailPortEl,
  detailStatusSel,
  detailLaunchCmdEl,
  detailWorkingDirEl,
  detailUiUrlEl,
  manifestJsonEl
];

_editableFields.forEach(el => {
  if (!el) return;
  el.addEventListener('input', _markDirty);
  el.addEventListener('change', _markDirty);
});

// ============================================================================
// AUTO-SAVE — flush pending edits to main process
// ============================================================================

async function _flushEdits() {
  if (!_isDirty || !selectedToolId) return;
  _isDirty = false;

  let manifest;
  try {
    manifest = parseJsonField(manifestJsonEl, 'Manifest JSON');
  } catch (e) {
    setStatus(e.message, 'error');
    return;
  }

  const port          = detailPortEl.value ? parseInt(detailPortEl.value, 10) : null;
  const status        = detailStatusSel.value;
  const launchCommand = detailLaunchCmdEl.value.trim() || null;
  const workingDir    = detailWorkingDirEl.value.trim() || null;
  const uiUrl         = detailUiUrlEl.value.trim()     || null;

  try {
    if (manifest !== undefined) {
      await songApi.updateToolManifest(selectedToolId, manifest);
    }
    if (port !== null) {
      await songApi.updateToolPort(selectedToolId, port);
    }
    await songApi.setToolStatus(selectedToolId, status);
    await songApi.updateToolExtra(selectedToolId, { launchCommand, workingDir, uiUrl });

    setStatus('✓ Saved', 'ok');
    setTimeout(clearStatus, 1500);
  } catch (err) {
    setStatus(`Save failed: ${err.message}`, 'error');
  }
}

// ============================================================================
// EVENT-DRIVEN SAVE TRIGGERS
// ============================================================================

// Save when user switches away from this window
window.addEventListener('blur', () => {
  _flushEdits();
});

// Save when window is closed
window.addEventListener('beforeunload', () => {
  // Synchronous flush — we can't await in beforeunload, but invoke is fast
  _flushEdits();
});

// ============================================================================
// RENDER TOOL LIST (single unified list)
// ============================================================================

function renderToolList() {
  pluginListEl.innerHTML = '';

  if (allTools.length === 0) {
    noPluginsMsgEl.style.display = 'block';
    return;
  }

  noPluginsMsgEl.style.display = 'none';

  allTools.forEach(tool => {
    const li = document.createElement('li');
    li.dataset.toolId = tool.toolId;
    if (tool.toolId === selectedToolId) {
      li.classList.add('selected');
    }

    const sc = statusClass(tool.status);
    const displayName = tool.manifest?.application || tool.manifest?.name || tool.toolId;
    li.innerHTML = `
      <span class="status-dot ${sc}"></span>
      <span class="tool-name" title="${tool.toolId}">${displayName}</span>
      <span class="tool-port">${tool.port != null ? ':' + tool.port : ''}</span>
    `;

    li.addEventListener('click', () => selectTool(tool.toolId));
    pluginListEl.appendChild(li);
  });
}

// ============================================================================
// SHOW / HIDE PANELS
// ============================================================================

function showEmpty() {
  emptyStateEl.style.display  = 'flex';
  detailPanelEl.style.display = 'none';
  selectedToolId = null;
  renderToolList();
}

function showDetail(toolId) {
  emptyStateEl.style.display  = 'none';
  detailPanelEl.style.display = 'flex';

  const tool = allTools.find(t => t.toolId === toolId);
  if (!tool) { showEmpty(); return; }

  selectedToolId = toolId;
  _isDirty = false; // fresh load, not dirty
  renderToolList();

  detailToolIdEl.textContent    = tool.manifest?.application || tool.manifest?.name || tool.toolId;
  detailToolHostEl.textContent  = tool.port != null ? `port ${tool.port}` : 'no port registered';

  const sc = statusClass(tool.status);
  detailStatusBadge.textContent = tool.status || 'unknown';
  detailStatusBadge.className   = `status-badge ${sc}`;

  detailPortEl.value        = tool.port != null ? tool.port : '';
  detailStatusSel.value     = tool.status || 'idle';
  detailLaunchCmdEl.value   = tool.launchCommand || '';
  detailWorkingDirEl.value  = tool.workingDir    || '';
  detailUiUrlEl.value       = tool.uiUrl         || '';
  manifestJsonEl.value      = tool.manifest
    ? JSON.stringify(tool.manifest, null, 2)
    : '';

  // Launch/Stop button visibility
  const canLaunch = !!(tool.launchCommand);
  if (detailLaunchBtn) detailLaunchBtn.style.display = canLaunch ? '' : 'none';
  if (detailStopBtn)   detailStopBtn.style.display   = canLaunch ? '' : 'none';
}

// ============================================================================
// SELECT TOOL — flush current edits before switching
// ============================================================================

async function selectTool(toolId) {
  if (selectedToolId && selectedToolId !== toolId) {
    await _flushEdits();
  }
  showDetail(toolId);
}

// ============================================================================
// LOAD TOOLS (single unified list)
// ============================================================================

async function loadTools() {
  try {
    const tools = await songApi.listTools();
    allTools = tools || [];
    renderToolList();

    // If previously selected tool still exists, refresh its detail
    if (selectedToolId) {
      const still = allTools.find(t => t.toolId === selectedToolId);
      if (still) {
        // Refresh detail without clobbering user edits
        const sc = statusClass(still.status);
        detailStatusBadge.textContent = still.status || 'unknown';
        detailStatusBadge.className   = `status-badge ${sc}`;
      } else {
        showEmpty();
      }
    }
  } catch (err) {
    setStatus(`Failed to load tools: ${err.message}`, 'error');
  }
}

// ============================================================================
// DETAIL PANEL ACTIONS
// ============================================================================

if (detailLaunchBtn) {
  detailLaunchBtn.addEventListener('click', async () => {
    if (!selectedToolId) return;
    detailLaunchBtn.disabled = true;
    try {
      const res = await songApi.launchTool(selectedToolId);
      if (res.success) {
        setStatus(`▶ Launching "${selectedToolId}"…`, 'info');
      } else {
        setStatus(`Launch failed: ${res.error}`, 'error');
      }
      await loadTools();
    } catch (err) {
      setStatus(`Launch error: ${err.message}`, 'error');
    } finally {
      detailLaunchBtn.disabled = false;
    }
  });
}

if (detailStopBtn) {
  detailStopBtn.addEventListener('click', async () => {
    if (!selectedToolId) return;
    detailStopBtn.disabled = true;
    try {
      const res = await songApi.stopTool(selectedToolId);
      if (res.success) {
        setStatus(`■ Stopped "${selectedToolId}".`, 'ok');
      } else {
        setStatus(`Stop failed: ${res.error}`, 'error');
      }
      await loadTools();
    } catch (err) {
      setStatus(`Stop error: ${err.message}`, 'error');
    } finally {
      detailStopBtn.disabled = false;
    }
  });
}

detailEnableBtn.addEventListener('click', async () => {
  if (!selectedToolId) return;
  try {
    await songApi.setToolStatus(selectedToolId, 'idle');
    setStatus(`✓ Tool "${selectedToolId}" enabled.`, 'ok');
    await loadTools();
  } catch (err) {
    setStatus(`Enable failed: ${err.message}`, 'error');
  }
});

detailDisableBtn.addEventListener('click', async () => {
  if (!selectedToolId) return;
  try {
    await songApi.setToolStatus(selectedToolId, 'disabled');
    setStatus(`✓ Tool "${selectedToolId}" disabled.`, 'ok');
    await loadTools();
  } catch (err) {
    setStatus(`Disable failed: ${err.message}`, 'error');
  }
});

detailRemoveBtn.addEventListener('click', async () => {
  if (!selectedToolId) return;
  const confirmed = window.confirm(
    `Remove tool "${selectedToolId}"?\n\nThis will unregister it from Song.`
  );
  if (!confirmed) return;

  try {
    await songApi.removeTool(selectedToolId);
    setStatus(`Tool "${selectedToolId}" removed.`, 'ok');
    selectedToolId = null;
    await loadTools();
    showEmpty();
  } catch (err) {
    setStatus(`Remove failed: ${err.message}`, 'error');
  }
});

// ============================================================================
// TOOLBAR ACTIONS
// ============================================================================

refreshBtn.addEventListener('click', async () => {
  setStatus('Refreshing…', 'info');
  await songApi.rescanPlugins();
  await loadTools();
  setStatus('Refreshed.', 'ok');
  setTimeout(clearStatus, 2000);
});

if (removeAllBtn) {
  removeAllBtn.addEventListener('click', async () => {
    const confirmed = window.confirm(
      'Remove ALL registered tools?\n\nThis will unregister every tool from Song. Installed tool files are not deleted.'
    );
    if (!confirmed) return;

    removeAllBtn.disabled = true;
    try {
      await songApi.clearAllTools();
      setStatus('✓ All tools removed.', 'ok');
      selectedToolId = null;
      await loadTools();
      showEmpty();
    } catch (err) {
      setStatus(`Remove all failed: ${err.message}`, 'error');
    } finally {
      removeAllBtn.disabled = false;
    }
  });
}

if (installDefaultsBtn) {
  installDefaultsBtn.addEventListener('click', async () => {
    installDefaultsBtn.disabled = true;
    setStatus('Installing default tools…', 'info');
    try {
      const result = await songApi.installBundledTools();
      if (result.success) {
        const msg = result.installed.length > 0
          ? `✓ Installed ${result.installed.length} tool(s): ${result.installed.join(', ')}`
          : '✓ No new tools to install (all already present).';
        setStatus(msg, 'ok');
      } else {
        setStatus(`Install completed with errors: ${result.failed.length} failed.`, 'error');
      }
      await loadTools();
    } catch (err) {
      setStatus(`Install defaults failed: ${err.message}`, 'error');
    } finally {
      installDefaultsBtn.disabled = false;
    }
  });
}

// ============================================================================
// LIVE UPDATES VIA IPC
// ============================================================================

if (typeof songApi.onServicesUpdated === 'function') {
  songApi.onServicesUpdated((updatedServices) => {
    allTools = updatedServices || [];
    renderToolList();

    // Refresh detail panel if the selected tool changed
    if (selectedToolId) {
      const tool = allTools.find(t => t.toolId === selectedToolId);
      if (tool) {
        // Update status badge without clobbering user edits in text fields
        const sc = statusClass(tool.status);
        detailStatusBadge.textContent = tool.status || 'unknown';
        detailStatusBadge.className   = `status-badge ${sc}`;
      } else {
        showEmpty();
      }
    }
  });
}

// ============================================================================
// THEME
// ============================================================================

function themeVarsFromPayload(theme) {
  if (!theme || typeof theme !== 'object') return {};
  if (theme.vars && typeof theme.vars === 'object') return theme.vars;
  return theme;
}

function applyTheme(vars) {
  vars = themeVarsFromPayload(vars);
  if (!vars || typeof vars !== 'object') return;
  const root = document.documentElement;
  Object.entries(vars).forEach(([key, val]) => {
    if (key.startsWith('--')) root.style.setProperty(key, val);
  });
}

async function initTheme() {
  try {
    const theme = await window.songApi.getTheme();
    applyTheme(theme);
    window.songApi.onThemeUpdated(applyTheme);
  } catch (err) {
    console.warn('[ToolConfig] Could not load theme:', err.message);
  }
}

// ============================================================================
// BOOT
// ============================================================================

(async () => {
  initTheme();
  await loadTools();
  showEmpty();
})();
