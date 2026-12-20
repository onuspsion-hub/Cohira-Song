/* DocSmith UI — document library, preview, and markdown source editor.
 *
 * The AI and the human share one document library. The AI renders documents
 * via docsmith.execute; this panel lists them, previews them, and lets the
 * human edit the markdown source and re-render. Both paths run the same
 * validator, so a human edit that breaks a table is rejected with the same
 * hint the model would get.
 */

const POLL_MS = 1500;

let docs = [];
let currentStem = null;
let currentDoc = null;
let mode = 'preview';          // 'preview' | 'edit'
let dirty = false;
let lastSnapshot = '';
let pollTimer = null;
let knownStems = null;         // stems seen so far; null until first poll

const $ = (id) => document.getElementById(id);

/* ── helpers ───────────────────────────────────────────────── */

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function apiGet(path) {
  const r = await fetch(path, { cache: 'no-store' });
  const body = await r.json().catch(() => ({ error: 'bad json' }));
  if (!r.ok || body.error) throw new Error(body.error || ('HTTP ' + r.status));
  return body;
}

async function apiPost(path, payload) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const body = await r.json().catch(() => ({ error: 'bad json' }));
  return body;                     // validation errors are 200 + {valid:false}
}

function showBanner(html, kind) {
  let el = $('banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'banner';
    el.className = 'banner';
    $('pane-main') || document.querySelector('.pane-main').prepend(el);
  }
  el.className = 'banner ' + (kind || 'error');
  el.innerHTML = html;
  el.classList.remove('hidden');
}

function clearBanner() {
  const el = $('banner');
  if (el) el.remove();
}

/* ── document list ─────────────────────────────────────────── */

async function refreshDocs() {
  try {
    const data = await apiGet('/api/documents');
    docs = data.documents || [];
    // Seed the "seen" set so documents that already existed are not treated
    // as new arrivals by the poller.
    if (knownStems === null) knownStems = stemSet(docs);
    renderList();
    // If nothing is selected yet, open the newest document.
    if (!currentStem && docs.length) selectDoc(docs[0].stem);
  } catch (e) {
    setStatus('cannot reach DocSmith', 'err');
  }
}

function renderList() {
  const list = $('doc-list');
  list.innerHTML = '';
  $('list-empty').classList.toggle('hidden', docs.length > 0);
  if (!docs.length) return;

  for (const d of docs) {
    const li = document.createElement('li');
    if (d.stem === currentStem) li.classList.add('active');
    const fmts = (d.formats || []).join(' · ');
    li.innerHTML =
      '<span class="doc-name">' + escapeHtml(d.title) + '</span>' +
      '<span class="doc-meta">' + escapeHtml(fmts) +
      (d.editable ? '' : ' · read-only') + '</span>';
    li.onclick = () => selectDoc(d.stem);
    list.appendChild(li);
  }
}

/* ── selecting a document ──────────────────────────────────── */

async function selectDoc(stem) {
  if (dirty && !confirm('Discard unsaved edits to the current document?')) return;
  currentStem = stem;
  dirty = false;
  clearBanner();
  try {
    currentDoc = await apiGet('/api/document/' + encodeURIComponent(stem));
  } catch (e) {
    setStatus(e.message, 'err');
    return;
  }
  $('doc-title').textContent = currentDoc.title || '';
  const fmts = currentDoc.formats || [];
  const sel = $('format-select');
  sel.value = fmts.includes('html') ? 'html' : (fmts[0] || 'html');

  renderList();
  if (!currentDoc.editable) {
    // Read-only: explain it once, up front, rather than only when Edit is clicked.
    showBanner('<strong>Read-only</strong>' +
      'This document was rendered before DocSmith kept an editable source, so ' +
      'its markdown is not available. Ask the AI to re-render it to get an ' +
      'editable copy.', 'error');
    if (mode === 'edit') mode = 'preview';
  }
  applyMode();
}

/* ── preview / edit mode ───────────────────────────────────── */

function applyMode() {
  const preview = mode === 'preview';
  $('preview-pane').classList.toggle('hidden', !preview);
  $('edit-pane').classList.toggle('hidden', preview);
  $('main-empty').classList.toggle('hidden', !!currentStem);
  $('btn-preview').classList.toggle('primary', preview);
  $('btn-edit').classList.toggle('primary', !preview);
  $('btn-edit').disabled = !currentDoc || !currentDoc.editable;
  $('btn-save').classList.toggle('hidden', preview);

  if (preview) {
    if (currentStem) {
      $('preview-frame').src = '/doc/' + encodeURIComponent(currentStem) + '?t=' + Date.now();
    } else {
      $('preview-frame').src = 'about:blank';
    }
  } else {
    renderEditor();
  }
}

/* ── editor ────────────────────────────────────────────────── */

function renderEditor() {
  if (!currentDoc) return;
  $('edit-title').value = currentDoc.title || '';
  const meta = currentDoc.metadata || {};
  $('edit-author').value = meta.author || '';
  $('edit-date').value = meta.date || '';

  const wrap = $('sections');
  wrap.innerHTML = '';
  const sections = currentDoc.sections || {};
  const sectionMeta = currentDoc.section_meta || [];

  // Ordered by the schema, so the document reads in the right order.
  for (const m of sectionMeta) {
    if (!(m.key in sections)) continue;
    const box = document.createElement('div');
    box.className = 'section';
    const hint = m.table
      ? 'table: ' + (m.columns || []).join(' | ')
      : (m.min_words + '+ words');
    box.innerHTML =
      '<div class="section-head">' +
        '<span class="section-title">' + escapeHtml(m.title) + '</span>' +
        '<span class="section-key">' + escapeHtml(m.key) + '</span>' +
        '<span class="section-hint">' + escapeHtml(hint) + '</span>' +
      '</div>';
    const ta = document.createElement('textarea');
    ta.value = sections[m.key] || '';
    ta.dataset.key = m.key;
    ta.spellcheck = false;
    ta.oninput = () => { dirty = true; setStatus('unsaved changes'); };
    box.appendChild(ta);
    wrap.appendChild(box);
  }
  lastSnapshot = collectSections();
}

function collectSections() {
  const out = {};
  document.querySelectorAll('#sections textarea').forEach((ta) => {
    out[ta.dataset.key] = ta.value;
  });
  return JSON.stringify(out);
}

/* ── save ──────────────────────────────────────────────────── */

async function save() {
  if (!currentDoc) return;
  const sections = {};
  document.querySelectorAll('#sections textarea').forEach((ta) => {
    sections[ta.dataset.key] = ta.value;
  });
  const meta = Object.assign({}, currentDoc.metadata || {});
  meta.author = $('edit-author').value.trim();
  meta.date = $('edit-date').value.trim();

  setStatus('saving…');
  const res = await apiPost('/api/save', {
    stem: currentStem,
    sections: sections,
    title: $('edit-title').value.trim(),
    metadata: meta,
    format: $('format-select').value,
  });

  if (res.valid === false) {
    // The same validator the model hits.
    showBanner('<strong>Not saved — the document is not valid</strong>' +
      escapeHtml(res.error) +
      (res.hint ? '<br><br><code>' + escapeHtml(res.hint) + '</code>' : ''), 'error');
    setStatus('validation failed', 'err');
    return;
  }
  if (res.error) {
    showBanner('<strong>Save failed</strong>' + escapeHtml(res.error), 'error');
    setStatus('save failed', 'err');
    return;
  }

  dirty = false;
  currentDoc.sections = sections;
  currentDoc.title = res.title || currentDoc.title;
  currentDoc.metadata = meta;
  $('doc-title').textContent = currentDoc.title;
  clearBanner();
  setStatus('saved', 'ok');
  await refreshDocs();
  // Refresh the preview so the next look shows the saved render.
  $('preview-frame').src = '/doc/' + encodeURIComponent(currentStem) + '?t=' + Date.now();
}

/* ── polling ───────────────────────────────────────────────── */

function stemSet(list) {
  return new Set(list.map((d) => d.stem));
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const data = await apiGet('/api/documents');
      const next = data.documents || [];

      if (knownStems === null) {
        knownStems = stemSet(next);         // first poll: nothing is "new"
        docs = next;
        renderList();
        return;
      }

      const nowStems = stemSet(next);
      // A document the AI just created. list_documents is newest-first, so the
      // first stem that is not in the old set is the newest arrival.
      const arrivals = next.filter((d) => !knownStems.has(d.stem));
      knownStems = nowStems;

      const changed = JSON.stringify(next.map((d) => [d.stem, d.mtime])) !==
                      JSON.stringify(docs.map((d) => [d.stem, d.mtime]));
      if (!changed && arrivals.length === 0) return;

      docs = next;
      renderList();

      if (arrivals.length && !dirty) {
        // Focus the newest document so the user sees it appear in the pane.
        // Land in preview, not the editor — a document that just arrived
        // should be shown, not opened for editing.
        mode = 'preview';
        await selectDoc(arrivals[0].stem);
        return;
      }

      // No new document: reload the current one if the AI re-rendered it.
      if (currentStem) {
        const cur = docs.find((d) => d.stem === currentStem);
        if (cur && currentDoc && cur.mtime !== currentDoc.mtime && !dirty) {
          currentDoc = await apiGet('/api/document/' + encodeURIComponent(currentStem));
          if (mode === 'preview') {
            $('preview-frame').src = '/doc/' + encodeURIComponent(currentStem) + '?t=' + Date.now();
          } else {
            renderEditor();
          }
        }
      } else if (docs.length) {
        await selectDoc(docs[0].stem);
      }
    } catch (e) { /* transient */ }
  }, POLL_MS);
}

/* ── wiring ────────────────────────────────────────────────── */

$('btn-refresh').onclick = () => { refreshDocs(); setStatus(''); };
$('btn-preview').onclick = () => { mode = 'preview'; applyMode(); };
$('btn-edit').onclick = () => {
  if (!currentDoc || !currentDoc.editable) return;
  mode = 'edit';
  applyMode();
};
$('btn-save').onclick = save;

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    if (mode === 'edit') save();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

refreshDocs().then(startPolling);
