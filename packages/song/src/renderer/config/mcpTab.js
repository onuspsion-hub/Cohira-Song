/**
 * @file MCP Servers configuration tab.
 * @description UI for managing MCP server connections.
 */

// ============================================================
// State
// ============================================================

let mcpServers = [];
let selectedServerId = null;
let currentTransport = 'stdio';

// ============================================================
// Initialization
// ============================================================

async function initMcpTab() {
  // Setup event listeners
  document.getElementById('btn-refresh-mcp').addEventListener('click', loadMcpServers);
  document.getElementById('btn-add-mcp-server').addEventListener('click', addNewServer);
  document.getElementById('btn-save-mcp-server').addEventListener('click', saveServer);
  document.getElementById('btn-test-mcp-server').addEventListener('click', testServer);
  document.getElementById('btn-connect-mcp-server').addEventListener('click', connectSelectedServer);
  document.getElementById('btn-disconnect-mcp-server').addEventListener('click', disconnectSelectedServer);
  document.getElementById('btn-delete-mcp-server').addEventListener('click', deleteSelectedServer);

  // Transport toggle
  document.getElementById('mcp-transport-stdio').addEventListener('click', () => setTransport('stdio'));
  document.getElementById('mcp-transport-sse').addEventListener('click', () => setTransport('sse'));

  // Listen for MCP events from main process
  window.songApi.mcpOnServerStatusChanged((data) => {
    console.log('[McpTab] Server status changed:', data);
    updateServerStatusInList(data.serverId, data.status, data.error);
    if (selectedServerId === data.serverId) {
      refreshDetailPanel(data.serverId);
    }
  });

  window.songApi.mcpOnToolsChanged((tools) => {
    console.log('[McpTab] Tools changed, count:', tools.length);
    if (selectedServerId) {
      refreshToolsList(selectedServerId);
    }
  });

  // Load servers in background
  loadMcpServers().catch(err => console.error('[McpTab] Background load failed:', err));
}

// ============================================================
// Data Loading
// ============================================================

async function loadMcpServers() {
  const container = document.getElementById('mcp-server-list');
  container.innerHTML = '<div class="loading">Loading MCP servers...</div>';

  try {
    const result = await window.songApi.mcpListServers();
    if (!result.success) {
      container.innerHTML = `<div class="text-muted text-small" style="padding: 16px; text-align: center; color: #ff4444;">Error: ${result.error || 'Failed to load'}</div>`;
      return;
    }

    mcpServers = result.servers || [];
    renderServerList();
  } catch (err) {
    console.error('[McpTab] Failed to load servers:', err);
    container.innerHTML = `<div class="text-muted text-small" style="padding: 16px; text-align: center; color: #ff4444;">Error: ${err.message}</div>`;
  }
}

// ============================================================
// Rendering
// ============================================================

function renderServerList() {
  const container = document.getElementById('mcp-server-list');

  if (mcpServers.length === 0) {
    container.innerHTML = `<div class="empty-state">
        <strong>No MCP servers</strong>Add a stdio or SSE server to expose tools.
      </div>`;
    return;
  }

  container.innerHTML = '';
  for (const server of mcpServers) {
    const item = document.createElement('div');
    item.className = 'list-item' + (server.id === selectedServerId ? ' selected' : '');
    item.dataset.serverId = server.id;

    const statusClass = getStatusClass(server.status);
    const dotStatus = statusClass.replace('status-', '');

    item.innerHTML = `
      <span class="status-dot ${dotStatus}"></span>
      <div class="list-item-content">
        <div class="list-item-title">${escapeHtml(server.name)}</div>
        <div class="list-item-subtitle">${escapeHtml(server.id)} · ${server.transport}</div>
      </div>
      <span class="badge badge-info">${server.toolCount || 0} tools</span>
    `;

    item.addEventListener('click', () => selectServer(server.id));
    container.appendChild(item);
  }
}

function getStatusClass(status) {
  switch (status) {
    case 'connected': return 'status-running';
    case 'connecting': return 'status-idle';
    case 'error': return 'status-error';
    case 'disconnected':
    default: return 'status-stopped';
  }
}

function updateServerStatusInList(serverId, status, error) {
  const server = mcpServers.find(s => s.id === serverId);
  if (server) {
    server.status = status;
    server.error = error || null;
    renderServerList();
  }
}

// ============================================================
// Selection & Detail Panel
// ============================================================

function selectServer(serverId) {
  selectedServerId = serverId;
  renderServerList(); // Re-render to update selection highlight

  const server = mcpServers.find(s => s.id === serverId);
  if (!server) {
    showEmptyDetail();
    return;
  }

  document.getElementById('mcp-detail-empty').style.display = 'none';
  document.getElementById('mcp-detail-form').style.display = 'block';

  // Populate form
  document.getElementById('mcp-server-name').value = server.name || '';
  document.getElementById('mcp-server-id').value = server.id || '';
  document.getElementById('mcp-server-id').readOnly = true; // ID cannot be changed after creation
  document.getElementById('mcp-auto-connect').checked = server.autoConnect !== false;
  document.getElementById('mcp-enabled').checked = server.enabled !== false;

  // Transport
  setTransport(server.transport || 'stdio');

  // Transport-specific fields
  if (server.transport === 'stdio') {
    document.getElementById('mcp-command').value = server.command || '';
    document.getElementById('mcp-args').value = (server.args || []).join(' ');
    document.getElementById('mcp-env').value = Object.entries(server.env || {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
  } else if (server.transport === 'sse') {
    document.getElementById('mcp-url').value = server.url || '';
    const tokenInput = document.getElementById('mcp-token');
    tokenInput.value = '';
    tokenInput.dataset.configured = server.tokenConfigured ? 'true' : 'false';
    tokenInput.placeholder = server.tokenConfigured ? 'Token configured - leave blank to keep' : 'Bearer token';
  }

  // Show/hide connect/disconnect buttons based on status
  updateActionButtons(server.status);

  // Load tools
  refreshToolsList(serverId);
}

function showEmptyDetail() {
  document.getElementById('mcp-detail-empty').style.display = 'block';
  document.getElementById('mcp-detail-form').style.display = 'none';
  document.getElementById('mcp-tools-section').style.display = 'none';
}

function refreshDetailPanel(serverId) {
  if (selectedServerId === serverId) {
    const server = mcpServers.find(s => s.id === serverId);
    if (server) {
      updateActionButtons(server.status);
      refreshToolsList(serverId);
    }
  }
}

function updateActionButtons(status) {
  const connectBtn = document.getElementById('btn-connect-mcp-server');
  const disconnectBtn = document.getElementById('btn-disconnect-mcp-server');

  if (status === 'connected') {
    connectBtn.style.display = 'none';
    disconnectBtn.style.display = 'block';
  } else {
    connectBtn.style.display = 'block';
    disconnectBtn.style.display = 'none';
  }
}

// ============================================================
// Transport Toggle
// ============================================================

function setTransport(transport) {
  currentTransport = transport;

  const stdioBtn = document.getElementById('mcp-transport-stdio');
  const sseBtn = document.getElementById('mcp-transport-sse');
  const stdioFields = document.getElementById('mcp-stdio-fields');
  const sseFields = document.getElementById('mcp-sse-fields');

  if (transport === 'stdio') {
    stdioBtn.classList.add('btn-primary');
    sseBtn.classList.remove('btn-primary');
    stdioFields.style.display = 'block';
    sseFields.style.display = 'none';
  } else {
    stdioBtn.classList.remove('btn-primary');
    sseBtn.classList.add('btn-primary');
    stdioFields.style.display = 'none';
    sseFields.style.display = 'block';
  }
}

// ============================================================
// CRUD Operations
// ============================================================

function addNewServer() {
  selectedServerId = null;
  renderServerList();

  document.getElementById('mcp-detail-empty').style.display = 'none';
  document.getElementById('mcp-detail-form').style.display = 'block';

  // Clear form
  document.getElementById('mcp-server-name').value = '';
  document.getElementById('mcp-server-id').value = '';
  document.getElementById('mcp-server-id').readOnly = false;
  document.getElementById('mcp-command').value = '';
  document.getElementById('mcp-args').value = '';
  document.getElementById('mcp-env').value = '';
  document.getElementById('mcp-url').value = '';
  document.getElementById('mcp-token').value = '';
  document.getElementById('mcp-auto-connect').checked = true;
  document.getElementById('mcp-enabled').checked = true;

  setTransport('stdio');
  updateActionButtons('disconnected');
  document.getElementById('mcp-tools-section').style.display = 'none';
}

async function saveServer() {
  const id = document.getElementById('mcp-server-id').value.trim();
  const name = document.getElementById('mcp-server-name').value.trim();
  const transport = currentTransport;
  const autoConnect = document.getElementById('mcp-auto-connect').checked;
  const enabled = document.getElementById('mcp-enabled').checked;

  if (!id) {
    showStatus('Server ID is required', 'error');
    return;
  }
  if (!name) {
    showStatus('Server name is required', 'error');
    return;
  }

  const config = {
    id,
    name,
    transport,
    autoConnect,
    enabled
  };

  if (transport === 'stdio') {
    const command = document.getElementById('mcp-command').value.trim();
    const argsStr = document.getElementById('mcp-args').value.trim();
    const envStr = document.getElementById('mcp-env').value.trim();

    if (!command) {
      showStatus('Command is required for stdio transport', 'error');
      return;
    }

    config.command = command;
    config.args = argsStr ? argsStr.split(/\s+/) : [];
    config.env = {};

    if (envStr) {
      for (const line of envStr.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          config.env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
        }
      }
    }
  } else if (transport === 'sse') {
    const url = document.getElementById('mcp-url').value.trim();
    if (!url) {
      showStatus('URL is required for SSE transport', 'error');
      return;
    }
    config.url = url;
    const tokenInput = document.getElementById('mcp-token');
    const token = tokenInput.value.trim();
    if (token || !mcpServers.some(s => s.id === id && s.tokenConfigured)) {
      config.token = token;
    }
  }

  try {
    let result;
    const isNew = !mcpServers.some(s => s.id === id);

    if (isNew) {
      result = await window.songApi.mcpAddServer(config);
    } else {
      result = await window.songApi.mcpUpdateServer(id, config);
    }

    if (result.success) {
      showStatus(isNew ? '✓ Server added' : '✓ Server saved', 'success');
      await loadMcpServers();
      selectServer(id);
    } else {
      showStatus(`✗ ${result.error || 'Save failed'}`, 'error');
    }
  } catch (err) {
    console.error('[McpTab] Save failed:', err);
    showStatus(`✗ Save failed: ${err.message}`, 'error');
  }
}

async function testServer() {
  const transport = currentTransport;
  const config = { id: selectedServerId, transport };

  if (transport === 'stdio') {
    config.command = document.getElementById('mcp-command').value.trim();
    config.args = document.getElementById('mcp-args').value.trim().split(/\s+/).filter(Boolean);
    const envStr = document.getElementById('mcp-env').value.trim();
    config.env = {};
    if (envStr) {
      for (const line of envStr.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          config.env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
        }
      }
    }
    if (!config.command) {
      showStatus('Command is required', 'error');
      return;
    }
  } else {
    config.url = document.getElementById('mcp-url').value.trim();
    config.token = document.getElementById('mcp-token').value.trim();
    if (!config.url) {
      showStatus('URL is required', 'error');
      return;
    }
  }

  showStatus('Testing connection...', '');

  try {
    const result = await window.songApi.mcpTestServer(config);
    if (result.success) {
      showStatus(`✓ Connection successful! Found ${result.tools?.length || 0} tools.`, 'success');
    } else {
      showStatus(`✗ Connection failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[McpTab] Test failed:', err);
    showStatus(`✗ Test failed: ${err.message}`, 'error');
  }
}

async function connectSelectedServer() {
  if (!selectedServerId) return;

  showStatus('Connecting...', '');
  try {
    const result = await window.songApi.mcpConnectServer(selectedServerId);
    if (result.success) {
      showStatus(`✓ Connected. Found ${result.tools?.length || 0} tools.`, 'success');
      await loadMcpServers();
      selectServer(selectedServerId);
    } else {
      showStatus(`✗ Connection failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[McpTab] Connect failed:', err);
    showStatus(`✗ Connect failed: ${err.message}`, 'error');
  }
}

async function disconnectSelectedServer() {
  if (!selectedServerId) return;

  showStatus('Disconnecting...', '');
  try {
    const result = await window.songApi.mcpDisconnectServer(selectedServerId);
    if (result.success) {
      showStatus('✓ Disconnected', 'success');
      await loadMcpServers();
      selectServer(selectedServerId);
    } else {
      showStatus(`✗ Disconnect failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[McpTab] Disconnect failed:', err);
    showStatus(`✗ Disconnect failed: ${err.message}`, 'error');
  }
}

async function deleteSelectedServer() {
  if (!selectedServerId) return;

  const server = mcpServers.find(s => s.id === selectedServerId);
  if (!server) return;

  if (!confirm(`Are you sure you want to delete "${server.name}"?`)) {
    return;
  }

  try {
    const result = await window.songApi.mcpRemoveServer(selectedServerId);
    if (result.success) {
      showStatus('✓ Server deleted', 'success');
      selectedServerId = null;
      await loadMcpServers();
      showEmptyDetail();
    } else {
      showStatus(`✗ Delete failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[McpTab] Delete failed:', err);
    showStatus(`✗ Delete failed: ${err.message}`, 'error');
  }
}

// ============================================================
// Tools List
// ============================================================

async function refreshToolsList(serverId) {
  const section = document.getElementById('mcp-tools-section');
  const container = document.getElementById('mcp-tools-list');

  try {
    const result = await window.songApi.mcpGetServerTools(serverId);
    if (!result.success || !result.tools || result.tools.length === 0) {
      section.style.display = 'none';
      return;
    }

    section.style.display = 'block';
    container.innerHTML = '';

    for (const tool of result.tools) {
      const item = document.createElement('div');
      item.style.padding = '8px 12px';
      item.style.borderBottom = '1px solid var(--border)';
      item.style.fontSize = '12px';

      const schema = tool.inputSchema || {};
      const required = (schema.required || []).join(', ');
      const props = schema.properties ? Object.keys(schema.properties).join(', ') : 'none';

      item.innerHTML = `
        <div style="font-weight: 500;">${escapeHtml(tool.name)}</div>
        <div style="color: var(--text-muted); margin-top: 2px;">${escapeHtml(tool.description || 'No description')}</div>
        <div style="color: var(--text-faint); font-size: 11px; margin-top: 4px;">
          Args: ${escapeHtml(props)}${required ? ` · Required: ${escapeHtml(required)}` : ''}
        </div>
      `;
      container.appendChild(item);
    }
  } catch (err) {
    console.error('[McpTab] Failed to load tools:', err);
    section.style.display = 'none';
  }
}

// ============================================================
// Helpers
// ============================================================

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showStatus(message, type) {
  const status = document.getElementById('status-message');
  if (!status) return;
  status.textContent = message;
  status.className = 'status-message' + (type ? ' ' + type : '');
  if (type === 'success') {
    setTimeout(() => { status.textContent = ''; }, 6000);
  }
}
