/**
 * CodeView viewer — vertical bar + tabs, read-only.
 *
 * Fetches the workspace list + file content from Song's orchestrator (proxied
 * through this tool's /api/* endpoints) and live-refreshes via WebSocket push.
 */

const $ = (id) => document.getElementById(id);
const els = {
  barList: $('bar-list'),
  tabs: $('tabs'),
  content: $('content'),
};

let state = {
  workspaces: [],   // [{name, path, lineCount, modified}]
  openTabs: [],     // names of open tabs
  activeTab: null,  // name of the active tab
  contentCache: {}, // name -> content string
};

// ── data ────────────────────────────────────────────────────────────────────
async function fetchWorkspaces() {
  const res = await fetch('/api/workspaces');
  const data = await res.json();
  if (data && data.workspaces) {
    state.workspaces = data.workspaces;
  } else {
    state.workspaces = [];
  }
  renderBar();
}

async function fetchContent(name) {
  const res = await fetch('/api/content?name=' + encodeURIComponent(name));
  const data = await res.json();
  if (data && data.content !== undefined) {
    state.contentCache[name] = data.content;
  } else {
    state.contentCache[name] = data.error || '(unavailable)';
  }
  if (state.activeTab === name) renderContent();
}

// ── rendering ───────────────────────────────────────────────────────────────
function renderBar() {
  els.barList.innerHTML = '';
  if (!state.workspaces.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No open files';
    els.barList.appendChild(li);
    return;
  }
  for (const ws of state.workspaces) {
    const li = document.createElement('li');
    if (ws.name === state.activeTab) li.classList.add('active');
    if (ws.modified) li.classList.add('modified');
    const dot = document.createElement('span');
    dot.className = 'dot';
    li.appendChild(dot);
    li.appendChild(document.createTextNode(ws.name));
    li.title = ws.path || ws.name;
    li.onclick = () => openTab(ws.name);
    els.barList.appendChild(li);
  }
}

function renderTabs() {
  els.tabs.innerHTML = '';
  for (const name of state.openTabs) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (name === state.activeTab ? ' active' : '');
    tab.appendChild(document.createTextNode(name));
    const close = document.createElement('span');
    close.className = 'close';
    close.textContent = '×';
    close.onclick = (e) => { e.stopPropagation(); closeTab(name); };
    tab.appendChild(close);
    tab.onclick = () => activateTab(name);
    els.tabs.appendChild(tab);
  }
}

function renderContent() {
  if (!state.activeTab) {
    els.content.textContent = 'Select a file to view it.';
    return;
  }
  els.content.textContent = state.contentCache[state.activeTab] ?? 'Loading…';
}

// ── tab management ──────────────────────────────────────────────────────────
function openTab(name) {
  if (!state.openTabs.includes(name)) {
    state.openTabs.push(name);
  }
  activateTab(name);
}

function activateTab(name) {
  state.activeTab = name;
  renderBar();
  renderTabs();
  if (state.contentCache[name] === undefined) {
    fetchContent(name);
  } else {
    renderContent();
  }
}

function closeTab(name) {
  state.openTabs = state.openTabs.filter((n) => n !== name);
  if (state.activeTab === name) {
    state.activeTab = state.openTabs.length ? state.openTabs[state.openTabs.length - 1] : null;
    if (state.activeTab) {
      if (state.contentCache[state.activeTab] === undefined) fetchContent(state.activeTab);
      else renderContent();
    } else {
      renderContent();
    }
  }
  renderBar();
  renderTabs();
}

// ── live refresh ───────────────────────────────────────────────────────────
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (msg.type === 'codeview-changed') {
      await refresh();
    }
  };
  ws.onclose = () => setTimeout(connectWs, 2000);
}

async function refresh() {
  await fetchWorkspaces();
  // Refresh content of any open tab whose workspace still exists.
  const names = new Set(state.workspaces.map((w) => w.name));
  for (const name of state.openTabs) {
    if (names.has(name)) {
      await fetchContent(name);
    }
  }
  // Drop tabs for workspaces that no longer exist.
  state.openTabs = state.openTabs.filter((n) => names.has(n));
  if (state.activeTab && !names.has(state.activeTab)) {
    state.activeTab = state.openTabs.length ? state.openTabs[state.openTabs.length - 1] : null;
  }
  renderBar();
  renderTabs();
  renderContent();
}

// ── boot ────────────────────────────────────────────────────────────────────
async function boot() {
  connectWs();
  await fetchWorkspaces();
  renderTabs();
  renderContent();
}

boot();
