/* Monaco tool — the human's half of the shared editor.
 *
 * Connects to the tool's WebSocket (/ws/ui), which is bound to the SAME
 * document store the AI edits through monaco.execute(...). Either side writes,
 * both sides see it:
 *
 *   AI  → document_changed event → this editor updates the buffer + cursor
 *   human → edit message → server bumps the version → AI sees it on next read
 *
 * Monaco is loaded from the vendored min build in ../vendor/vs (no CDN).
 */

/* global monaco, require, self */

const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://')
  + location.host + '/ws/ui';

let ws = null;
let reconnectDelay = 500;
let connected = false;

let editor = null;
let monacoReady = false;

let docs = [];            // summaries from the server
let activeId = null;
let models = new Map();   // doc_id -> monaco model
let versions = new Map(); // doc_id -> version we have applied
let pendingEdits = new Map(); // doc_id -> content received before monaco loaded
let suppressModelEvent = false;
let notifyOnHumanEdit = false;
let cursorTimer = null;

const $ = (id) => document.getElementById(id);

/* ── Monaco bootstrap ────────────────────────────────────── */

// Point the AMD loader at our vendored copy and give Monaco a worker factory.
self.MonacoEnvironment = {
  getWorkerUrl: function (moduleId, label) {
    return 'vendor/vs/base/worker/workerMain.js';
  },
};

function loadMonaco() {
  return new Promise((resolve, reject) => {
    require.config({ paths: { vs: 'vendor/vs' } });
    require(['vs/editor/editor.main'], function () {
      resolve();
    }, function (err) {
      reject(err);
    });
  });
}

/* ── status helpers ──────────────────────────────────────── */

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function setConn(text, cls) {
  const el = $('sb-conn');
  el.textContent = text;
  el.className = 'sb-item' + (cls ? ' ' + cls : '');
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/* ── WebSocket ───────────────────────────────────────────── */

function connect() {
  setConn('connecting…');
  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    connected = true;
    reconnectDelay = 500;
    setConn('connected', 'sb-ok');
    send({ type: 'hello' });
  };

  ws.onclose = () => {
    connected = false;
    setConn('disconnected', 'sb-bad');
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 5000);
  };

  ws.onerror = () => {
    setConn('connection error', 'sb-bad');
  };

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    handleMessage(msg);
  };
}

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(obj));
}

/* ── message handling ────────────────────────────────────── */

function handleMessage(msg) {
  switch (msg.type) {
    case 'snapshot':
      applySnapshot(msg);
      break;
    case 'document':
      onDocumentLoaded(msg);
      break;
    case 'document_created':
      if (msg.source !== 'human') resync();
      break;
    case 'document_changed':
      onRemoteChange(msg);
      break;
    case 'document_deleted':
      onRemoteDelete(msg);
      break;
    case 'document_renamed':
      refreshList();
      break;
    case 'active_changed':
      if (msg.source !== 'human') setActive(msg.doc_id, true);
      break;
    case 'document_saved':
      if (msg.source !== 'human') setStatus('saved by AI: ' + msg.path, 'ok');
      refreshList();
      break;
    case 'rpc_result':
      break;
    default:
      break;
  }
}

function applySnapshot(snap) {
  docs = snap.documents || [];
  activeId = snap.active_id || null;
  notifyOnHumanEdit = !!snap.notify_on_human_edit;
  renderNotifyButton();
  renderList();
  if (activeId) {
    openDocument(activeId);
  } else {
    showEmpty(true);
  }
}

function onRemoteChange(msg) {
  if (msg.source === 'human') {
    // Echo of our own edit — just refresh the list for the version number.
    if (msg.doc_id) versions.set(msg.doc_id, msg.version);
    refreshList();
    return;
  }

  // The AI changed a document.
  const docId = msg.doc_id;
  if (docId) versions.set(docId, msg.version);

  if (docId === activeId) {
    applyContent(docId, msg.content);
    setStatus('AI edited ' + (msg.title || docId), 'ok');
  } else {
    setStatus('AI edited ' + (msg.title || docId), '');
  }
  refreshList();
}

function onRemoteDelete(msg) {
  if (models.has(msg.doc_id)) {
    const m = models.get(msg.doc_id);
    models.delete(msg.doc_id);
    versions.delete(msg.doc_id);
    if (!suppressModelEvent) m.dispose();
  }
  if (activeId === msg.doc_id) {
    activeId = null;
    showEmpty(true);
  }
  refreshList();
}

/* ── documents list ──────────────────────────────────────── */

function renderList() {
  const list = $('doc-list');
  list.innerHTML = '';
  $('list-empty').classList.toggle('hidden', docs.length > 0);

  for (const d of docs) {
    const li = document.createElement('li');
    li.className = d.id === activeId ? 'active' : '';
    li.dataset.id = d.id;

    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = d.title + (d.dirty ? ' ●' : '');

    const sub = document.createElement('span');
    sub.className = 'item-sub';
    sub.textContent = d.language + ' · v' + d.version + ' · ' + d.lines + ' lines';

    li.appendChild(title);
    li.appendChild(sub);
    li.onclick = () => {
      setActive(d.id, false);
      send({ type: 'active', doc_id: d.id });
    };
    list.appendChild(li);
  }
  renderMeta();
}

let refreshTimer = null;

function refreshList() {
  // Debounced: a human edit echoes back as a document_changed event per
  // keystroke, and we do not want an HTTP round trip for each one.
  if (refreshTimer) return;
  refreshTimer = setTimeout(async () => {
    refreshTimer = null;
    try {
      const r = await fetch('api/snapshot', { cache: 'no-store' });
      const snap = await r.json();
      docs = snap.documents || [];
      if (snap.active_id && snap.active_id !== activeId && !activeId) {
        activeId = snap.active_id;
      }
      renderList();
    } catch (_) { /* ignore */ }
  }, 400);
}

/* Full resync: fetch the snapshot and open whatever is active. Used after the
 * AI creates a document, so the new buffer appears without a manual refresh. */
function resync() {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  fetch('api/snapshot', { cache: 'no-store' })
    .then((r) => r.json())
    .then((snap) => {
      docs = snap.documents || [];
      notifyOnHumanEdit = !!snap.notify_on_human_edit;
      renderNotifyButton();
      renderList();
      if (snap.active_id && snap.active_id !== activeId) {
        activeId = snap.active_id;
        openDocument(activeId);
      }
    })
    .catch(() => {});
}

/* ── editor ──────────────────────────────────────────────── */

function showEmpty(show) {
  $('editor-empty').classList.toggle('hidden', !show);
  $('editor-host').classList.toggle('hidden', show);
  $('doc-title').textContent = show ? 'no document' : '';
  $('doc-meta').textContent = '';
  if (show) {
    $('sb-lang').textContent = '';
    $('sb-ver').textContent = '';
  }
}

/* Keep the topbar meta line and the statusbar language/version in sync with
 * the active document. One place, so they can never drift apart. */
function renderMeta() {
  const summary = docs.find((d) => d.id === activeId);
  if (!summary) {
    $('doc-meta').textContent = '';
    $('sb-lang').textContent = '';
    $('sb-ver').textContent = '';
    return;
  }
  const meta = summary.language + ' · v' + summary.version
    + (summary.file_path ? ' · ' + summary.file_path : '');
  $('doc-meta').textContent = meta;
  $('sb-lang').textContent = summary.language;
  $('sb-ver').textContent = 'v' + summary.version + (summary.dirty ? ' (unsaved)' : '');
  $('sb-ai').textContent = summary.dirty ? 'unsaved changes' : '';
}

function setActive(docId, fromServer) {
  if (!docId || docId === activeId) return;
  activeId = docId;
  renderList();
  openDocument(docId);
}

function openDocument(docId) {
  const summary = docs.find((d) => d.id === docId);
  if (!summary) return;

  showEmpty(false);
  $('doc-title').textContent = summary.title;
  renderMeta();

  if (!monacoReady) {
    // Remember what to open once Monaco finishes loading.
    window.__pendingOpen = docId;
    return;
  }

  let model = models.get(docId);
  if (!model) {
    const content = pendingEdits.get(docId) || '';
    pendingEdits.delete(docId);
    model = monaco.editor.createModel(content, summary.language || 'plaintext');
    models.set(docId, model);
    wireModel(docId, model);
  }

  editor.setModel(model);
  versions.set(docId, summary.version);

  // The snapshot carries summaries only — ask for this document's text.
  send({ type: 'open', doc_id: docId });
}

function onDocumentLoaded(msg) {
  if (!msg || !msg.doc_id) return;
  docs = docs.map((d) => (d.id === msg.doc_id
    ? { ...d, title: msg.title, language: msg.language, version: msg.version,
        dirty: msg.dirty, file_path: msg.file_path }
    : d));

  if (msg.doc_id === activeId) {
    $('doc-title').textContent = msg.title;
  }

  versions.set(msg.doc_id, msg.version);
  applyContent(msg.doc_id, msg.content);
  renderList();
  renderMeta();
}

function applyContent(docId, content) {
  if (typeof content !== 'string') return;
  if (!monacoReady) {
    pendingEdits.set(docId, content);
    return;
  }
  let model = models.get(docId);
  if (!model) {
    const summary = docs.find((d) => d.id === docId);
    model = monaco.editor.createModel(content, (summary && summary.language) || 'plaintext');
    models.set(docId, model);
    wireModel(docId, model);
  } else if (model.getValue() !== content) {
    // Preserve the human's cursor/scroll while swapping in the AI's text.
    suppressModelEvent = true;
    const viewState = editor.getModel() === model ? editor.saveViewState() : null;
    model.setValue(content);
    if (viewState) editor.restoreViewState(viewState);
    suppressModelEvent = false;
  }
}

let editTimer = null;

function wireModel(docId, model) {
  model.onDidChangeContent(() => {
    if (suppressModelEvent) return;
    setStatus('edited — unsaved', '');
    // Coalesce keystrokes: one edit message per ~250 ms of typing.
    if (editTimer) clearTimeout(editTimer);
    editTimer = setTimeout(() => {
      editTimer = null;
      send({ type: 'edit', doc_id: docId, content: model.getValue() });
    }, 250);
  });

  model.onDidChangeLanguage(() => {
    // nothing to do; language is set by the server's summary
  });
}

function onCursorChange() {
  if (!editor || !activeId) return;
  if (cursorTimer) return;
  cursorTimer = setTimeout(() => {
    cursorTimer = null;
    const pos = editor.getPosition();
    if (!pos) return;
    const sel = editor.getSelection();
    const msg = {
      type: 'cursor',
      doc_id: activeId,
      line: pos.lineNumber,
      column: pos.column,
    };
    if (sel && !sel.isEmpty()) {
      msg.selection_end = { line: sel.endLineNumber, column: sel.endColumn };
    }
    send(msg);
    $('sb-pos').textContent = 'Ln ' + pos.lineNumber + ', Col ' + pos.column;
  }, 250);
}

/* ── open dialog ─────────────────────────────────────────── */

let browsePath = null;

function openDialog() {
  $('open-dialog').classList.remove('hidden');
  $('open-status').textContent = '';
  browseTo(browsePath || '');
  $('open-path-input').focus();
}

function closeDialog() {
  $('open-dialog').classList.add('hidden');
}

function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

async function browseTo(path) {
  const url = path ? 'api/browse?path=' + encodeURIComponent(path) : 'api/browse';
  let data;
  try {
    const r = await fetch(url, { cache: 'no-store' });
    data = await r.json();
  } catch (_) {
    $('open-status').textContent = 'could not reach the tool';
    $('open-status').className = 'status error';
    return;
  }
  if (data.error) {
    $('open-status').textContent = data.error;
    $('open-status').className = 'status error';
    return;
  }

  browsePath = data.path;
  $('open-path-input').value = data.path;
  $('open-status').textContent = '';
  $('open-status').className = 'status';

  const list = $('open-list');
  list.innerHTML = '';
  $('open-empty').classList.toggle('hidden', data.entries.length > 0);

  for (const e of data.entries) {
    const li = document.createElement('li');
    li.dataset.path = e.path;

    const icon = document.createElement('span');
    icon.className = 'entry-icon' + (e.is_dir ? ' dir' : '');
    icon.textContent = e.is_dir ? '▸' : '·';

    const name = document.createElement('span');
    name.className = 'entry-name';
    name.textContent = e.name;

    li.appendChild(icon);
    li.appendChild(name);

    if (e.is_dir) {
      li.onclick = () => browseTo(e.path);
      li.ondblclick = () => browseTo(e.path);
    } else {
      const size = document.createElement('span');
      size.className = 'entry-size';
      size.textContent = fmtSize(e.size);
      li.appendChild(size);
      li.onclick = () => { $('open-path-input').value = e.path; };
      li.ondblclick = () => openPath(e.path);
    }
    list.appendChild(li);
  }
}

async function openPath(path) {
  const p = (path || '').trim();
  if (!p) return;
  const r = await fetch('api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'open_file', params: { path: p } }),
  }).catch(() => null);
  const data = r ? await r.json().catch(() => ({})) : {};
  if (data.error) {
    $('open-status').textContent = data.error + (data.hint ? ' — ' + data.hint : '');
    $('open-status').className = 'status error';
    return;
  }
  closeDialog();
  setStatus('opened ' + (data.title || data.doc_id), 'ok');
  resync();
}

function wireOpenDialog() {
  $('btn-open').onclick = openDialog;
  $('open-close').onclick = closeDialog;
  $('open-cancel').onclick = closeDialog;
  $('open-up').onclick = () => {
    if (browsePath) {
      const parent = browsePath.replace(/\/[^/]+\/?$/, '') || '/';
      browseTo(parent);
    }
  };
  $('open-go').onclick = () => browseTo($('open-path-input').value.trim());
  $('open-path-input').onkeydown = (e) => {
    if (e.key === 'Enter') browseTo($('open-path-input').value.trim());
    if (e.key === 'Escape') closeDialog();
  };
  $('open-confirm').onclick = () => openPath($('open-path-input').value);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('open-dialog').classList.contains('hidden')) closeDialog();
  });
}

/* ── buttons ─────────────────────────────────────────────── */

function renderNotifyButton() {
  const b = $('btn-notify');
  b.textContent = 'Notify AI: ' + (notifyOnHumanEdit ? 'on' : 'off');
  b.classList.toggle('on', notifyOnHumanEdit);
}

function wireButtons() {
  $('btn-new').onclick = async () => {
    // Create through the same HTTP shim the model uses.
    await fetch('api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_document',
        params: { title: 'untitled', language: 'plaintext', content: '' },
      }),
    }).catch(() => {});
    resync();
  };

  $('btn-save').onclick = async () => {
    if (!activeId) return;
    await fetch('api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save_file', params: { doc_id: activeId } }),
    }).catch(() => {});
    setStatus('saved', 'ok');
    refreshList();
  };

  $('btn-notify').onclick = async () => {
    notifyOnHumanEdit = !notifyOnHumanEdit;
    renderNotifyButton();
    send({ type: 'rpc', action: 'set_notifications', params: { notify_on_human_edit: notifyOnHumanEdit } });
  };

  $('btn-refresh').onclick = () => refreshList();
}

/* ── boot ────────────────────────────────────────────────── */

async function boot() {
  wireButtons();
  wireOpenDialog();
  connect();

  try {
    await loadMonaco();
  } catch (err) {
    setStatus('Monaco failed to load: ' + err, 'error');
    return;
  }

  monacoReady = true;

  editor = monaco.editor.create($('editor-host'), {
    value: '',
    language: 'plaintext',
    theme: 'vs-dark',
    automaticLayout: true,
    fontSize: 13,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderWhitespace: 'selection',
  });

  editor.onDidChangeCursorPosition(onCursorChange);
  editor.onDidChangeCursorSelection(onCursorChange);

  if (window.__pendingOpen) {
    const id = window.__pendingOpen;
    window.__pendingOpen = null;
    openDocument(id);
  }
}

boot();
