/**
 * @file JSON-RPC Endpoints configuration tab.
 * @description UI for managing JSON-RPC 2.0 endpoint connections.
 */

// ============================================================
// State
// ============================================================

let jsonRpcEndpoints = [];
let selectedEndpointId = null;

// ============================================================
// Initialization
// ============================================================

async function initJsonRpcTab() {
  // Setup event listeners
  document.getElementById('btn-refresh-jsonrpc').addEventListener('click', loadEndpoints);
  document.getElementById('btn-add-jsonrpc-endpoint').addEventListener('click', addNewEndpoint);
  document.getElementById('btn-save-jsonrpc-endpoint').addEventListener('click', saveEndpoint);
  document.getElementById('btn-test-jsonrpc-endpoint').addEventListener('click', testEndpoint);
  document.getElementById('btn-connect-jsonrpc-endpoint').addEventListener('click', connectSelectedEndpoint);
  document.getElementById('btn-disconnect-jsonrpc-endpoint').addEventListener('click', disconnectSelectedEndpoint);
  document.getElementById('btn-delete-jsonrpc-endpoint').addEventListener('click', deleteSelectedEndpoint);

  // Listen for JSON-RPC events from main process
  window.songApi.jsonrpcOnEndpointStatusChanged((data) => {
    console.log('[JsonRpcTab] Endpoint status changed:', data);
    updateEndpointStatusInList(data.endpointId, data.status, data.error);
    if (selectedEndpointId === data.endpointId) {
      refreshDetailPanel(data.endpointId);
    }
  });

  window.songApi.jsonrpcOnToolsChanged((tools) => {
    console.log('[JsonRpcTab] Tools changed, count:', tools.length);
    if (selectedEndpointId) {
      refreshToolsList(selectedEndpointId);
    }
  });

  // Load endpoints in background
  loadEndpoints().catch(err => console.error('[JsonRpcTab] Background load failed:', err));
}

// ============================================================
// Data Loading
// ============================================================

async function loadEndpoints() {
  const container = document.getElementById('jsonrpc-endpoint-list');
  container.innerHTML = '<div class="loading">Loading JSON-RPC endpoints...</div>';

  try {
    const result = await window.songApi.jsonrpcListEndpoints();
    if (!result.success) {
      container.innerHTML = `<div class="text-muted text-small" style="padding: 16px; text-align: center; color: #ff4444;">Error: ${result.error || 'Failed to load'}</div>`;
      return;
    }

    jsonRpcEndpoints = result.endpoints || [];
    renderEndpointList();
  } catch (err) {
    console.error('[JsonRpcTab] Failed to load endpoints:', err);
    container.innerHTML = `<div class="text-muted text-small" style="padding: 16px; text-align: center; color: #ff4444;">Error: ${err.message}</div>`;
  }
}

// ============================================================
// Rendering
// ============================================================

function renderEndpointList() {
  const container = document.getElementById('jsonrpc-endpoint-list');

  if (jsonRpcEndpoints.length === 0) {
    container.innerHTML = `<div class="empty-state">
        <strong>No JSON-RPC endpoints</strong>Add an HTTP endpoint to expose methods as tools.
      </div>`;
    return;
  }

  container.innerHTML = '';
  for (const endpoint of jsonRpcEndpoints) {
    const item = document.createElement('div');
    item.className = 'list-item' + (endpoint.id === selectedEndpointId ? ' selected' : '');
    item.dataset.endpointId = endpoint.id;

    const statusClass = getStatusClass(endpoint.status);

    item.innerHTML = `
      <span class="status-dot ${statusClass}"></span>
      <div class="list-item-content">
        <div class="list-item-title">${escapeHtml(endpoint.name)}</div>
        <div class="list-item-subtitle">${escapeHtml(endpoint.url)}</div>
      </div>
    `;

    item.addEventListener('click', () => selectEndpoint(endpoint.id));
    container.appendChild(item);
  }
}

function getStatusClass(status) {
  switch (status) {
    case 'connected': return 'connected';
    case 'connecting': return 'connecting';
    case 'error': return 'error';
    case 'disabled': return 'disabled';
    default: return 'disconnected';
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function updateEndpointStatusInList(endpointId, status, error) {
  const endpoint = jsonRpcEndpoints.find(e => e.id === endpointId);
  if (endpoint) {
    endpoint.status = status;
    if (error) endpoint.error = error;
  }
  renderEndpointList();
}

// ============================================================
// Selection & Detail Panel
// ============================================================

function selectEndpoint(endpointId) {
  selectedEndpointId = endpointId;
  renderEndpointList(); // Re-render to update selection highlight

  const endpoint = jsonRpcEndpoints.find(e => e.id === endpointId);
  if (!endpoint) {
    showEmptyDetail();
    return;
  }

  document.getElementById('jsonrpc-detail-empty').style.display = 'none';
  document.getElementById('jsonrpc-detail-form').style.display = 'block';

  // Populate form
  document.getElementById('jsonrpc-endpoint-name').value = endpoint.name || '';
  document.getElementById('jsonrpc-endpoint-id').value = endpoint.id || '';
  document.getElementById('jsonrpc-endpoint-id').readOnly = true; // ID cannot be changed after creation
  document.getElementById('jsonrpc-endpoint-url').value = endpoint.url || '';
  const tokenInput = document.getElementById('jsonrpc-endpoint-token');
  tokenInput.value = '';
  tokenInput.dataset.configured = endpoint.tokenConfigured ? 'true' : 'false';
  tokenInput.placeholder = endpoint.tokenConfigured ? 'Token configured - leave blank to keep' : 'Bearer token';
  document.getElementById('jsonrpc-endpoint-headers').value = Object.entries(endpoint.headers || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  document.getElementById('jsonrpc-endpoint-methods').value = endpoint.methods
    ? JSON.stringify(endpoint.methods, null, 2)
    : '';
  document.getElementById('jsonrpc-auto-connect').checked = endpoint.autoConnect !== false;
  document.getElementById('jsonrpc-enabled').checked = endpoint.enabled !== false;

  // Show/hide connect/disconnect buttons based on status
  updateActionButtons(endpoint.status);

  // Load tools
  refreshToolsList(endpointId);
}

function showEmptyDetail() {
  document.getElementById('jsonrpc-detail-empty').style.display = 'block';
  document.getElementById('jsonrpc-detail-form').style.display = 'none';
  document.getElementById('jsonrpc-tools-section').style.display = 'none';
}

function refreshDetailPanel(endpointId) {
  if (selectedEndpointId === endpointId) {
    const endpoint = jsonRpcEndpoints.find(e => e.id === endpointId);
    if (endpoint) {
      updateActionButtons(endpoint.status);
      refreshToolsList(endpointId);
    }
  }
}

function updateActionButtons(status) {
  const connectBtn = document.getElementById('btn-connect-jsonrpc-endpoint');
  const disconnectBtn = document.getElementById('btn-disconnect-jsonrpc-endpoint');

  if (status === 'connected') {
    connectBtn.style.display = 'none';
    disconnectBtn.style.display = 'block';
  } else {
    connectBtn.style.display = 'block';
    disconnectBtn.style.display = 'none';
  }
}

// ============================================================
// CRUD Operations
// ============================================================

function addNewEndpoint() {
  selectedEndpointId = null;
  renderEndpointList();

  document.getElementById('jsonrpc-detail-empty').style.display = 'none';
  document.getElementById('jsonrpc-detail-form').style.display = 'block';

  // Clear form
  document.getElementById('jsonrpc-endpoint-name').value = '';
  document.getElementById('jsonrpc-endpoint-id').value = '';
  document.getElementById('jsonrpc-endpoint-id').readOnly = false;
  document.getElementById('jsonrpc-endpoint-url').value = '';
  document.getElementById('jsonrpc-endpoint-token').value = '';
  document.getElementById('jsonrpc-endpoint-headers').value = '';
  document.getElementById('jsonrpc-endpoint-methods').value = '';
  document.getElementById('jsonrpc-auto-connect').checked = true;
  document.getElementById('jsonrpc-enabled').checked = true;

  updateActionButtons('disconnected');
  document.getElementById('jsonrpc-tools-section').style.display = 'none';
}

async function saveEndpoint() {
  const id = document.getElementById('jsonrpc-endpoint-id').value.trim();
  const name = document.getElementById('jsonrpc-endpoint-name').value.trim();
  const url = document.getElementById('jsonrpc-endpoint-url').value.trim();
  const token = document.getElementById('jsonrpc-endpoint-token').value.trim();
  const headersStr = document.getElementById('jsonrpc-endpoint-headers').value.trim();
  const methodsStr = document.getElementById('jsonrpc-endpoint-methods').value.trim();
  const autoConnect = document.getElementById('jsonrpc-auto-connect').checked;
  const enabled = document.getElementById('jsonrpc-enabled').checked;

  if (!id) {
    showStatus('Endpoint ID is required', 'error');
    return;
  }
  if (!name) {
    showStatus('Endpoint name is required', 'error');
    return;
  }
  if (!url) {
    showStatus('URL is required', 'error');
    return;
  }

  // Parse headers
  const headers = {};
  if (headersStr) {
    for (const line of headersStr.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        headers[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
      }
    }
  }

  // Parse methods
  let methods = [];
  if (methodsStr) {
    try {
      methods = JSON.parse(methodsStr);
      if (!Array.isArray(methods)) {
        showStatus('Methods must be a JSON array', 'error');
        return;
      }
    } catch (err) {
      showStatus(`Invalid JSON in methods: ${err.message}`, 'error');
      return;
    }
  }

  const config = {
    id,
    name,
    url,
    headers,
    methods,
    autoConnect,
    enabled
  };
  if (token || !jsonRpcEndpoints.some(e => e.id === id && e.tokenConfigured)) {
    config.token = token;
  }

  try {
    let result;
    const isNew = !jsonRpcEndpoints.some(e => e.id === id);

    if (isNew) {
      result = await window.songApi.jsonrpcAddEndpoint(config);
    } else {
      result = await window.songApi.jsonrpcUpdateEndpoint(id, config);
    }

    if (result.success) {
      showStatus(isNew ? '✓ Endpoint added' : '✓ Endpoint saved', 'success');
      await loadEndpoints();
      selectEndpoint(id);
    } else {
      showStatus(`✗ ${result.error || 'Save failed'}`, 'error');
    }
  } catch (err) {
    console.error('[JsonRpcTab] Save failed:', err);
    showStatus(`✗ Save failed: ${err.message}`, 'error');
  }
}

async function testEndpoint() {
  const url = document.getElementById('jsonrpc-endpoint-url').value.trim();
  const token = document.getElementById('jsonrpc-endpoint-token').value.trim();
  const headersStr = document.getElementById('jsonrpc-endpoint-headers').value.trim();
  const methodsStr = document.getElementById('jsonrpc-endpoint-methods').value.trim();

  if (!url) {
    showStatus('URL is required', 'error');
    return;
  }

  // Parse headers
  const headers = {};
  if (headersStr) {
    for (const line of headersStr.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        headers[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
      }
    }
  }

  // Parse methods
  let methods = [];
  if (methodsStr) {
    try {
      methods = JSON.parse(methodsStr);
      if (!Array.isArray(methods)) {
        showStatus('Methods must be a JSON array', 'error');
        return;
      }
    } catch (err) {
      showStatus(`Invalid JSON in methods: ${err.message}`, 'error');
      return;
    }
  }

  const config = { id: selectedEndpointId, url, token, headers, methods };

  showStatus('Testing connection...', '');

  try {
    const result = await window.songApi.jsonrpcTestEndpoint(config);
    if (result.success) {
      showStatus(`✓ Connection successful! Found ${result.methods?.length || 0} methods.`, 'success');
    } else {
      showStatus(`✗ Connection failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[JsonRpcTab] Test failed:', err);
    showStatus(`✗ Test failed: ${err.message}`, 'error');
  }
}

async function connectSelectedEndpoint() {
  if (!selectedEndpointId) return;

  showStatus('Connecting...', '');
  try {
    const result = await window.songApi.jsonrpcConnectEndpoint(selectedEndpointId);
    if (result.success) {
      showStatus(`✓ Connected. Found ${result.methods?.length || 0} methods.`, 'success');
      await loadEndpoints();
      selectEndpoint(selectedEndpointId);
    } else {
      showStatus(`✗ Connection failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[JsonRpcTab] Connect failed:', err);
    showStatus(`✗ Connect failed: ${err.message}`, 'error');
  }
}

async function disconnectSelectedEndpoint() {
  if (!selectedEndpointId) return;

  showStatus('Disconnecting...', '');
  try {
    const result = await window.songApi.jsonrpcDisconnectEndpoint(selectedEndpointId);
    if (result.success) {
      showStatus('✓ Disconnected', 'success');
      await loadEndpoints();
      selectEndpoint(selectedEndpointId);
    } else {
      showStatus(`✗ Disconnect failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[JsonRpcTab] Disconnect failed:', err);
    showStatus(`✗ Disconnect failed: ${err.message}`, 'error');
  }
}

async function deleteSelectedEndpoint() {
  if (!selectedEndpointId) return;

  if (!confirm(`Delete endpoint "${selectedEndpointId}"?`)) return;

  try {
    const result = await window.songApi.jsonrpcRemoveEndpoint(selectedEndpointId);
    if (result.success) {
      showStatus('✓ Endpoint deleted', 'success');
      selectedEndpointId = null;
      await loadEndpoints();
      showEmptyDetail();
    } else {
      showStatus(`✗ Delete failed: ${result.error}`, 'error');
    }
  } catch (err) {
    console.error('[JsonRpcTab] Delete failed:', err);
    showStatus(`✗ Delete failed: ${err.message}`, 'error');
  }
}

// ============================================================
// Tools List
// ============================================================

async function refreshToolsList(endpointId) {
  const section = document.getElementById('jsonrpc-tools-section');
  const container = document.getElementById('jsonrpc-tools-list');

  try {
    const result = await window.songApi.jsonrpcGetEndpointTools(endpointId);
    if (!result.success || !result.tools || result.tools.length === 0) {
      section.style.display = 'none';
      return;
    }

    section.style.display = 'block';
    container.innerHTML = '';

    for (const tool of result.tools) {
      const item = document.createElement('div');
      item.style.padding = '8px 0';
      item.style.borderBottom = '1px solid var(--border)';
      item.innerHTML = `
        <div style="font-weight:500;font-size:13px;">${escapeHtml(tool.name)}</div>
        <div class="text-muted text-small">${escapeHtml(tool.description || 'No description')}</div>
      `;
      container.appendChild(item);
    }
  } catch (err) {
    console.error('[JsonRpcTab] Failed to load tools:', err);
    section.style.display = 'none';
  }
}

// ============================================================
// Status Display
// ============================================================

function showStatus(message, type) {
  // Look for existing status element or create one
  let statusEl = document.getElementById('jsonrpc-status-message');
  if (!statusEl) {
    statusEl = document.createElement('div');
    statusEl.id = 'jsonrpc-status-message';
    statusEl.style.marginTop = '8px';
    statusEl.style.fontSize = '13px';
    statusEl.style.textAlign = 'center';
    const form = document.getElementById('jsonrpc-detail-form');
    if (form) {
      form.insertBefore(statusEl, form.firstChild);
    }
  }

  statusEl.textContent = message;
  statusEl.style.color = type === 'error' ? '#ff4444' : type === 'success' ? '#44ff44' : 'var(--text-muted)';

  // Auto-clear after 5s for success messages
  if (type === 'success') {
    setTimeout(() => {
      if (statusEl.textContent === message) {
        statusEl.textContent = '';
      }
    }, 5000);
  }
}
