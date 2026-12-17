/**
 * @file Configuration window sessions tab module.
 * @description Session export, import, and management.
 */

// ============================================================
// Sessions Tab
// ============================================================

let sessionsList = [];
let selectedSessionId = null;

async function initSessionsTab() {
  document.getElementById('btn-refresh-sessions').addEventListener('click', loadSessions);
  document.getElementById('btn-import-session').addEventListener('click', importSession);
  document.getElementById('btn-export-session').addEventListener('click', exportSession);
  document.getElementById('btn-delete-session').addEventListener('click', deleteSession);

  await loadSessions();
}

async function loadSessions() {
  try {
    sessionsList = await window.songApi.getWorkspaces() || [];
    renderSessionsList();
    renderSessionsStats();
  } catch (err) {
    showStatus('Failed to load sessions: ' + err.message, 'error');
  }
}

function renderSessionsList() {
  const container = document.getElementById('sessions-list');
  container.innerHTML = '';

  if (sessionsList.length === 0) {
    container.innerHTML = '<div class="empty-state"><strong>No sessions</strong>Create a workspace or import a saved session.</div>';
    return;
  }

  sessionsList.forEach(session => {
    const item = document.createElement('div');
    item.className = 'list-item' + (session.id === selectedSessionId ? ' selected' : '');

    const msgCount = (session.chatHistory || []).length;
    const dateStr = session.updatedAt ? new Date(session.updatedAt).toLocaleDateString() : '';

    item.innerHTML = `
      <div class="list-item-content">
        <div class="list-item-title">${escapeHtml(session.name || 'Untitled')}</div>
        <div class="list-item-subtitle">${msgCount} messages · ${dateStr}</div>
      </div>
    `;

    item.addEventListener('click', () => selectSession(session.id));
    container.appendChild(item);
  });
}

function renderSessionsStats() {
  const statsEl = document.getElementById('sessions-stats');
  const total = sessionsList.length;
  const totalMessages = sessionsList.reduce((sum, s) => sum + (s.chatHistory || []).length, 0);
  statsEl.textContent = `${total} session(s) · ${totalMessages} total messages`;
}

function selectSession(id) {
  selectedSessionId = id;
  renderSessionsList();

  const session = sessionsList.find(s => s.id === id);
  if (!session) {
    document.getElementById('session-detail-placeholder').style.display = 'block';
    document.getElementById('session-detail-panel').style.display = 'none';
    return;
  }

  document.getElementById('session-detail-placeholder').style.display = 'none';
  document.getElementById('session-detail-panel').style.display = 'block';

  document.getElementById('session-detail-name').value = session.name || 'Untitled';
  document.getElementById('session-detail-messages').textContent = `${(session.chatHistory || []).length} messages`;
  document.getElementById('session-detail-provider').textContent = `${session.provider || '—'} / ${session.model || '—'}`;
  document.getElementById('session-detail-created').textContent = session.createdAt
    ? new Date(session.createdAt).toLocaleString()
    : '—';
}

async function exportSession() {
  if (!selectedSessionId) {
    showStatus('Select a session first.', 'error');
    return;
  }

  try {
    const result = await window.songApi.exportWorkspace(selectedSessionId);
    if (result.canceled) return;
    if (result.success) {
      showStatus('Session exported.', 'success');
    } else {
      showStatus('Export failed: ' + (result.error || 'Unknown error'), 'error');
    }
  } catch (err) {
    showStatus('Export failed: ' + err.message, 'error');
  }
}

async function importSession() {
  try {
    const result = await window.songApi.importWorkspace();
    if (result.canceled) return;
    if (result.success) {
      showStatus(`Session "${result.name}" imported.`, 'success');
      await loadSessions();
    } else {
      showStatus('Import failed: ' + (result.error || 'Unknown error'), 'error');
    }
  } catch (err) {
    showStatus('Import failed: ' + err.message, 'error');
  }
}

async function deleteSession() {
  if (!selectedSessionId) {
    showStatus('Select a session first.', 'error');
    return;
  }

  const session = sessionsList.find(s => s.id === selectedSessionId);
  if (!confirm(`Delete session "${session?.name || 'Untitled'}"?\n\nThis cannot be undone.`)) return;

  try {
    await window.songApi.deleteWorkspace(selectedSessionId);
    showStatus('Session deleted.', 'success');
    selectedSessionId = null;
    await loadSessions();
    document.getElementById('session-detail-placeholder').style.display = 'block';
    document.getElementById('session-detail-panel').style.display = 'none';
  } catch (err) {
    showStatus('Delete failed: ' + err.message, 'error');
  }
}
