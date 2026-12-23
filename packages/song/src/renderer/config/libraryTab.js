/**
 * @file Configuration window library tab module.
 * @description Document library, upload, search, and RAG settings.
 */

// ============================================================
// Library Tab
// ============================================================

let libraryDocuments = [];
let ragMode = 'rag';
let ragTopN = 4;
let ragThreshold = 0.25;

async function initLibraryTab() {
  // Setup event listeners
  document.getElementById('btn-refresh-library').addEventListener('click', loadLibraryDocuments);
  document.getElementById('btn-add-document').addEventListener('click', uploadLibraryDocument);
  document.getElementById('btn-library-search').addEventListener('click', testLibrarySearch);
  document.getElementById('btn-save-rag-settings').addEventListener('click', saveRagSettings);

  // RAG threshold slider
  const thresholdSlider = document.getElementById('rag-threshold');
  const thresholdValue = document.getElementById('rag-threshold-value');
  thresholdSlider.addEventListener('input', () => {
    thresholdValue.textContent = thresholdSlider.value;
  });

  // Load data
  await loadLibraryDocuments();
  await loadRagSettings();
}

async function loadLibraryDocuments() {
  if (!currentWorkspaceId) return;

  try {
    const result = await window.songApi.listDocumentsExtended(currentWorkspaceId);
    if (result.success) {
      libraryDocuments = result.documents || [];
      renderLibraryDocumentList();
      renderLibraryStats();
    }
  } catch (error) {
    console.error('[Library] Failed to load documents:', error);
  }
}

function renderLibraryDocumentList() {
  const container = document.getElementById('library-doc-list');
  container.innerHTML = '';

  if (libraryDocuments.length === 0) {
    container.innerHTML = '<div class="empty-state"><strong>No documents</strong>Add documents to enable library search and RAG context.</div>';
    return;
  }

  libraryDocuments.forEach(doc => {
    const item = document.createElement('div');
    item.className = 'list-item library-doc-item';

    const typeLabel = (doc.type || 'doc').toUpperCase();
    const dateStr = doc.addedAt ? new Date(doc.addedAt).toLocaleDateString() : '';

    item.innerHTML = `
      <span class="badge badge-info">${escapeHtml(typeLabel)}</span>
      <div class="list-item-content">
        <div class="list-item-title" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</div>
        <div class="list-item-subtitle">${doc.chunks} chunks · ${dateStr}</div>
      </div>
      <label class="inline-toggle" data-tip="On = the AI may use this document when answering. Off = Song keeps it but ignores it.">
        <input type="checkbox" ${doc.enabled ? 'checked' : ''} data-source="${doc.source}" class="library-doc-toggle">
        <span>${doc.enabled ? 'On' : 'Off'}</span>
      </label>
      <button class="btn btn-small" data-source="${escapeHtml(doc.source)}" data-name="${escapeHtml(doc.name)}" data-tip="Remove this document from the workspace. The original file on your computer is not touched.">Remove</button>
    `;

    // Toggle enable/disable
    item.querySelector('.library-doc-toggle').addEventListener('change', async (e) => {
      const source = e.target.dataset.source;
      const enabled = e.target.checked;
      try {
        await window.songApi.setDocumentEnabled(currentWorkspaceId, source, enabled);
        showStatus(`Document "${source}" ${enabled ? 'enabled' : 'disabled'}.`, 'success');
        await loadLibraryDocuments();
      } catch (err) {
        showStatus('Failed to toggle document: ' + err.message, 'error');
      }
    });

    // Delete document
    item.querySelector('.btn-small').addEventListener('click', async (e) => {
      e.stopPropagation();
      const source = e.target.dataset.source;
      const name = e.target.dataset.name;
      if (!confirm(`Remove "${name}"?\n\nThis will delete all chunks for this document.`)) return;
      try {
        await window.songApi.deleteDocument(currentWorkspaceId, source);
        showStatus(`Document "${name}" removed.`, 'success');
        await loadLibraryDocuments();
      } catch (err) {
        showStatus('Failed to remove document: ' + err.message, 'error');
      }
    });

    container.appendChild(item);
  });
}

function renderLibraryStats() {
  const statsEl = document.getElementById('library-stats');
  const total = libraryDocuments.length;
  const enabled = libraryDocuments.filter(d => d.enabled).length;
  const totalChunks = libraryDocuments.reduce((sum, d) => sum + d.chunks, 0);
  statsEl.textContent = `${total} doc(s) · ${enabled} enabled · ${totalChunks} chunks`;
}

async function uploadLibraryDocument() {
  if (!currentWorkspaceId) {
    showStatus('No workspace selected.', 'error');
    return;
  }

  showStatus('Opening file picker…', 'info');
  try {
    const result = await window.songApi.uploadDocument(currentWorkspaceId);
    if (result.canceled) return;

    if (result.uploaded > 0) {
      showStatus(`Uploaded ${result.uploaded}/${result.total} file(s).`, 'success');
    }
    if (result.failed > 0) {
      const errors = result.files.filter(f => !f.success).map(f => f.fileName).join(', ');
      showStatus(`${result.failed} file(s) failed: ${errors}`, 'error');
    }
    await loadLibraryDocuments();
  } catch (err) {
    showStatus('Upload failed: ' + err.message, 'error');
  }
}

async function testLibrarySearch() {
  if (!currentWorkspaceId) return;

  const query = document.getElementById('library-search-query').value.trim();
  if (!query) return;

  const resultsContainer = document.getElementById('library-search-results');
  const resultsList = document.getElementById('library-search-list');

  try {
    const result = await window.songApi.testDocumentSearch(currentWorkspaceId, query);
    resultsContainer.style.display = 'block';

    if (!result.success || !result.results || result.results.length === 0) {
      resultsList.innerHTML = '<div class="text-muted text-small">No results found.</div>';
      return;
    }

    resultsList.innerHTML = result.results.slice(0, 5).map((r, i) => `
      <div style="padding: 8px; margin-bottom: 6px; background: var(--surface); border: 1px solid var(--border); border-radius: 4px; font-size: 12px;">
        <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
          <span style="font-weight: 600; color: var(--text);">#${i + 1}</span>
          <span style="color: var(--text-muted);">score: ${(r.score || r.similarity || 0).toFixed(3)}</span>
        </div>
        <div style="color: var(--text); line-height: 1.4; max-height: 60px; overflow: hidden;">${escapeHtml(r.text || r.content || '')}</div>
        <div style="font-size: 10px; color: var(--text-faint); margin-top: 4px;">source: ${escapeHtml(r.source || 'unknown')}</div>
      </div>
    `).join('');
  } catch (err) {
    resultsList.innerHTML = `<div class="text-muted text-small">Search failed: ${err.message}</div>`;
  }
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

async function loadRagSettings() {
  if (!currentWorkspaceId) return;

  try {
    const workspace = await window.songApi.getWorkspace(currentWorkspaceId);
    if (workspace) {
      ragMode = workspace.ragMode || workspace.chatMode || 'rag';
      ragTopN = workspace.ragTopN || workspace.topN || 4;
      ragThreshold = workspace.ragThreshold || workspace.similarityThreshold || 0.25;

      document.getElementById('rag-mode').value = ragMode;
      document.getElementById('rag-topn').value = ragTopN;
      document.getElementById('rag-threshold').value = ragThreshold;
      document.getElementById('rag-threshold-value').textContent = ragThreshold;
    }
  } catch (err) {
    console.error('[Library] Failed to load RAG settings:', err);
  }
}

async function saveRagSettings() {
  if (!currentWorkspaceId) return;

  ragMode = document.getElementById('rag-mode').value;
  ragTopN = parseInt(document.getElementById('rag-topn').value, 10) || 4;
  ragThreshold = parseFloat(document.getElementById('rag-threshold').value) || 0.25;

  try {
    await window.songApi.updateWorkspace(currentWorkspaceId, {
      ragMode,
      ragTopN,
      ragThreshold,
      topN: ragTopN,
      similarityThreshold: ragThreshold
    });
    showStatus('RAG settings saved.', 'success');
  } catch (err) {
    showStatus('Failed to save RAG settings: ' + err.message, 'error');
  }
}
