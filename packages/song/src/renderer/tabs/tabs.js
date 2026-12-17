/**
 * @file Renderer tabbed-sessions module.
 * @description Browser-style workspace tabs. Each tab is an "open" workspace
 * (a subset of the full workspace list), persisted in main-process uiState.
 * Per-tab provider/model/active-tool are restored by the shared switchWorkspace.
 */

// ====== TAB STATE ======
let openTabIds = [];
let activeTabId = null;
let knownWorkspaces = []; // { id, name } for rendering labels

const tabStripEl = document.getElementById('tab-strip');
const tabsContainerEl = document.getElementById('tab-strip-tabs');
const newTabBtn  = document.getElementById('new-tab-btn');

/**
 * Persist current open/active tab state to the main process.
 */
async function persistTabState() {
  if (!window.songApi?.setTabState) return;
  try {
    await window.songApi.setTabState({ openTabIds, activeTabId });
  } catch (err) {
    console.warn('[Tabs] Failed to persist tab state:', err);
  }
}

/**
 * Ensure a workspace is open as a tab (add to openTabIds if missing).
 * @param {string} workspaceId
 */
function ensureTabOpen(workspaceId) {
  if (!workspaceId) return;
  if (!openTabIds.includes(workspaceId)) {
    openTabIds.push(workspaceId);
  }
}

/**
 * Render the tab strip from openTabIds + knownWorkspaces.
 */
function renderTabs() {
  if (!tabsContainerEl) return;

  tabsContainerEl.innerHTML = '';

  openTabIds.forEach(workspaceId => {
    const ws = knownWorkspaces.find(w => w.id === workspaceId) || { id: workspaceId, name: workspaceId };
    const tab = document.createElement('div');
    tab.className = 'session-tab' + (workspaceId === activeTabId ? ' active' : '');
    tab.dataset.workspaceId = workspaceId;
    tab.title = `${ws.name} — click to switch, × to close`;
    tab.draggable = true;
    tab.addEventListener('dragstart', handleTabDragStart);
    tab.addEventListener('dragover', handleTabDragOver);
    tab.addEventListener('drop', handleTabDrop);
    tab.addEventListener('dragend', handleTabDragEnd);

    // Working spinner (hidden unless this tab is mid-load).
    const spinner = document.createElement('span');
    spinner.className = 'session-tab-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    spinner.style.display = 'none';

    const label = document.createElement('span');
    label.className = 'session-tab-label';
    label.textContent = ws.name || workspaceId;

    const close = document.createElement('button');
    close.className = 'session-tab-close';
    close.textContent = '×';
    close.title = 'Close tab';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(workspaceId);
    });

    tab.appendChild(spinner);
    tab.appendChild(label);
    tab.appendChild(close);
    tab.addEventListener('click', () => activateTab(workspaceId));
    tabsContainerEl.appendChild(tab);
  });

  // Re-apply any in-flight working/busy state so spinners are correct.
  const allIds = new Set([...busyTabIds]);
  if (workingTabId) allIds.add(workingTabId);
  allIds.forEach(id => {
    const tab = tabsContainerEl.querySelector(`.session-tab[data-workspace-id="${id}"]`);
    const spinner = tab && tab.querySelector('.session-tab-spinner');
    if (spinner) spinner.style.display = 'inline-block';
  });
}

/**
 * Currently-loading tab (from a switch in progress), for the spinner.
 * @type {string|null}
 */
let workingTabId = null;

/**
 * Workspaces with an in-flight model turn (background-tab busy). Driven by
 * main-process 'workspace:busy-changed' events via updateTabBusy().
 * @type {Set<string>}
 */
const busyTabIds = new Set();

/**
 * Whether a tab's spinner should be visible (switch-in-progress OR busy turn).
 * @param {string} workspaceId
 */
function _spinnerVisible(workspaceId) {
  return workingTabId === workspaceId || busyTabIds.has(workspaceId);
}

// ====== DRAG-TO-REORDER ======
let dragSourceId = null;

function handleTabDragStart(e) {
  const tab = e.currentTarget;
  dragSourceId = tab.dataset.workspaceId;
  e.dataTransfer.effectAllowed = 'move';
  // Required for Firefox; the value is unused but must be set.
  try { e.dataTransfer.setData('text/plain', dragSourceId); } catch (_) { /* ignore */ }
  tab.classList.add('dragging');
}

function handleTabDragOver(e) {
  // Allow drop only when dragging one of our own tabs.
  if (!dragSourceId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const target = e.currentTarget;
  const targetId = target.dataset.workspaceId;
  if (targetId === dragSourceId) return;

  const rect = target.getBoundingClientRect();
  const before = (e.clientX - rect.left) < (rect.width / 2);
  target.classList.remove('drag-over-before', 'drag-over-after');
  target.classList.add(before ? 'drag-over-before' : 'drag-over-after');
}

function handleTabDrop(e) {
  e.preventDefault();
  const target = e.currentTarget;
  const targetId = target.dataset.workspaceId;
  if (!dragSourceId || targetId === dragSourceId) return;

  const rect = target.getBoundingClientRect();
  const before = (e.clientX - rect.left) < (rect.width / 2);

  const fromIndex = openTabIds.indexOf(dragSourceId);
  if (fromIndex === -1) return;
  openTabIds.splice(fromIndex, 1);

  let toIndex = openTabIds.indexOf(targetId);
  if (toIndex === -1) toIndex = openTabIds.length;
  if (!before) toIndex += 1;

  openTabIds.splice(toIndex, 0, dragSourceId);

  renderTabs();
  persistTabState();
}

function handleTabDragEnd(e) {
  e.currentTarget.classList.remove('dragging');
  document.querySelectorAll('.session-tab').forEach(t => {
    t.classList.remove('drag-over-before', 'drag-over-after');
  });
  dragSourceId = null;
}

/**
 * Set or clear the "working" spinner on a tab (switch in progress).
 * @param {string|null} workspaceId - Tab to mark working, or null to clear.
 * @param {boolean} isWorking
 */
function setTabWorking(workspaceId, isWorking) {
  workingTabId = isWorking ? workspaceId : null;
  if (!tabsContainerEl) return;
  const tabs = tabsContainerEl.querySelectorAll('.session-tab');
  tabs.forEach(tab => {
    const spinner = tab.querySelector('.session-tab-spinner');
    if (!spinner) return;
    spinner.style.display = _spinnerVisible(tab.dataset.workspaceId) ? 'inline-block' : 'none';
  });
}

/**
 * Update a tab's persistent busy badge (in-flight turn), independent of tab
 * switching. Called from the renderer IPC busy-changed handler.
 * @param {string} workspaceId
 * @param {boolean} isBusy
 */
function updateTabBusy(workspaceId, isBusy) {
  if (!workspaceId) return;
  if (isBusy) busyTabIds.add(workspaceId);
  else busyTabIds.delete(workspaceId);

  if (!tabsContainerEl) return;
  const tabs = tabsContainerEl.querySelectorAll('.session-tab');
  tabs.forEach(tab => {
    const spinner = tab.querySelector('.session-tab-spinner');
    if (!spinner) return;
    spinner.style.display = _spinnerVisible(tab.dataset.workspaceId) ? 'inline-block' : 'none';
  });
}

/**
 * Activate a tab (switch the shared workspace, update active id, persist).
 * @param {string} workspaceId
 */
async function activateTab(workspaceId) {
  if (!workspaceId) return;
  activeTabId = workspaceId;
  ensureTabOpen(workspaceId);
  renderTabs();
  const ws = knownWorkspaces.find(w => w.id === workspaceId);
  setTabWorking(workspaceId, true);
  try {
    await switchWorkspace(workspaceId, { statusMessage: ws ? `Tab: ${ws.name}` : undefined });
  } finally {
    setTabWorking(null, false);
  }
  await persistTabState();
}

/**
 * Close a tab WITHOUT deleting the workspace (open-tabs subset semantics).
 * Switches to the nearest remaining tab; never leaves zero tabs.
 * @param {string} workspaceId
 */
async function closeTab(workspaceId) {
  const idx = openTabIds.indexOf(workspaceId);
  if (idx === -1) return;

  openTabIds.splice(idx, 1);

  // Refuse to close the last open tab (always keep one).
  if (openTabIds.length === 0) {
    openTabIds = [workspaceId];
    renderTabs();
    return;
  }

  if (activeTabId === workspaceId) {
    const nextId = openTabIds[idx] || openTabIds[idx - 1] || openTabIds[openTabIds.length - 1];
    activeTabId = nextId;
    renderTabs();
    const ws = knownWorkspaces.find(w => w.id === nextId);
    setTabWorking(nextId, true);
    try {
      await switchWorkspace(nextId, { statusMessage: ws ? `Tab: ${ws.name}` : undefined });
    } finally {
      setTabWorking(null, false);
    }
  } else {
    renderTabs();
  }
  await persistTabState();
}

/**
 * Create a brand-new workspace and open it as a tab.
 * @param {string} name - Workspace name.
 */
async function createNewWorkspaceTab(name) {
  if (!window.songApi?.createWorkspace) return;
  try {
    const trimmed = (name || '').trim() || `Project ${openTabIds.length + 1}`;
    const workspaceId = await window.songApi.createWorkspace(trimmed, {});
    if (!workspaceId) return;
    // Refresh known workspaces, then activate.
    knownWorkspaces = (await window.songApi.getWorkspaces()) || [];
    await activateTab(workspaceId);
  } catch (err) {
    console.warn('[Tabs] Failed to create workspace:', err);
  }
}

// ====== NEW WORKSPACE MODAL ======
let newWorkspaceModalEl = null;
let newWorkspaceNameEl = null;

function ensureNewWorkspaceModal() {
  if (newWorkspaceModalEl) return;
  newWorkspaceModalEl = document.getElementById('new-workspace-modal');
  newWorkspaceNameEl = document.getElementById('new-workspace-name');
  const cancelBtn = document.getElementById('new-workspace-cancel');
  const createBtn = document.getElementById('new-workspace-create');

  if (cancelBtn) cancelBtn.addEventListener('click', hideNewWorkspaceModal);
  if (createBtn) createBtn.addEventListener('click', submitNewWorkspaceModal);
  if (newWorkspaceNameEl) {
    newWorkspaceNameEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitNewWorkspaceModal();
      else if (e.key === 'Escape') hideNewWorkspaceModal();
    });
  }
  if (newWorkspaceModalEl) {
    // Click on the dark backdrop (not the card) cancels.
    newWorkspaceModalEl.addEventListener('click', (e) => {
      if (e.target === newWorkspaceModalEl) hideNewWorkspaceModal();
    });
  }
}

function showNewWorkspaceModal() {
  ensureNewWorkspaceModal();
  if (!newWorkspaceModalEl || !newWorkspaceNameEl) return;
  newWorkspaceNameEl.value = '';
  newWorkspaceNameEl.placeholder = `Project ${openTabIds.length + 1}`;
  newWorkspaceModalEl.style.display = 'flex';
  setTimeout(() => newWorkspaceNameEl && newWorkspaceNameEl.focus(), 0);
}

function hideNewWorkspaceModal() {
  if (newWorkspaceModalEl) newWorkspaceModalEl.style.display = 'none';
}

async function submitNewWorkspaceModal() {
  const name = newWorkspaceNameEl ? newWorkspaceNameEl.value : '';
  hideNewWorkspaceModal();
  await createNewWorkspaceTab(name);
}

/**
 * Open an existing (not-yet-open) workspace as a tab.
 */
async function openExistingWorkspaceTab(workspaceId) {
  if (!workspaceId) return;
  // Ensure knownWorkspaces is fresh.
  try {
    knownWorkspaces = (await window.songApi.getWorkspaces()) || [];
  } catch (err) {
    console.warn('[Tabs] Failed to refresh workspaces:', err);
  }
  await activateTab(workspaceId);
}

// ====== ADD-TAB MENU (New workspace / Open workspace) ======
let addTabMenuEl = null;
let addTabMenuOpen = false;

/**
 * Build the "+" dropdown menu listing available actions.
 */
function ensureAddTabMenu() {
  if (addTabMenuEl) return addTabMenuEl;

  addTabMenuEl = document.createElement('div');
  addTabMenuEl.className = 'tab-add-menu';
  addTabMenuEl.style.display = 'none';

  // "New workspace" action
  const newItem = document.createElement('button');
  newItem.className = 'tab-add-menu-item';
  newItem.type = 'button';
  newItem.textContent = 'New workspace';
  newItem.addEventListener('click', () => {
    hideAddTabMenu();
    showNewWorkspaceModal();
  });
  addTabMenuEl.appendChild(newItem);

  // "Open workspace…" action (sub-list of existing workspaces)
  const openItem = document.createElement('button');
  openItem.className = 'tab-add-menu-item';
  openItem.type = 'button';
  openItem.textContent = 'Open workspace…';
  openItem.addEventListener('click', () => {
    renderOpenWorkspaceOptions();
  });
  addTabMenuEl.appendChild(openItem);

  // Container for the open-workspace options (populated on demand).
  const optionsEl = document.createElement('div');
  optionsEl.className = 'tab-add-menu-options';
  optionsEl.style.display = 'none';
  addTabMenuEl.appendChild(optionsEl);
  addTabMenuEl._optionsEl = optionsEl;

  // Reposition + attach near the "+" button.
  document.body.appendChild(addTabMenuEl);
  return addTabMenuEl;
}

/**
 * Populate the open-workspace sub-menu with existing workspaces not yet open.
 */
async function renderOpenWorkspaceOptions() {
  const menu = ensureAddTabMenu();
  const optionsEl = menu._optionsEl;
  optionsEl.innerHTML = '';

  try {
    knownWorkspaces = (await window.songApi.getWorkspaces()) || [];
  } catch (err) {
    console.warn('[Tabs] Failed to list workspaces:', err);
  }

  const closed = knownWorkspaces.filter(w => !openTabIds.includes(w.id));

  if (closed.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tab-add-menu-empty';
    empty.textContent = 'No other workspaces.';
    optionsEl.appendChild(empty);
  } else {
    closed.forEach(ws => {
      const item = document.createElement('button');
      item.className = 'tab-add-menu-option';
      item.type = 'button';
      item.textContent = ws.name || ws.id;
      item.title = ws.id;
      item.addEventListener('click', () => {
        hideAddTabMenu();
        openExistingWorkspaceTab(ws.id);
      });
      optionsEl.appendChild(item);
    });
  }

  optionsEl.style.display = 'block';
}

/**
 * Position + show the add-tab menu relative to the "+" button.
 * Right-aligns the menu to the button and clamps it inside the viewport so it
 * is never pushed off-screen when the button sits at the far right edge.
 */
function showAddTabMenu() {
  const menu = ensureAddTabMenu();
  const rect = newTabBtn.getBoundingClientRect();
  menu.style.visibility = 'hidden';
  menu.style.display = 'block';
  // Collapse the open-workspace sub-list each time we reopen.
  if (menu._optionsEl) menu._optionsEl.style.display = 'none';

  // Measure after display:block so we get a real width.
  const menuWidth = menu.offsetWidth;
  const MARGIN = 8;

  // Right-align the menu's right edge to the button's right edge…
  let left = rect.right - menuWidth;
  // …then clamp to keep it fully on-screen.
  const maxLeft = window.innerWidth - menuWidth - MARGIN;
  if (left > maxLeft) left = maxLeft;
  if (left < MARGIN) left = MARGIN;

  menu.style.top = `${rect.bottom + 4}px`;
  menu.style.left = `${left}px`;
  menu.style.visibility = 'visible';
  addTabMenuOpen = true;
}

function hideAddTabMenu() {
  if (addTabMenuEl) {
    addTabMenuEl.style.display = 'none';
    if (addTabMenuEl._optionsEl) addTabMenuEl._optionsEl.style.display = 'none';
  }
  addTabMenuOpen = false;
}

function toggleAddTabMenu() {
  if (addTabMenuOpen) {
    hideAddTabMenu();
  } else {
    showAddTabMenu();
  }
}

/**
 * Close the menu when clicking anywhere outside of it.
 */
function setupAddTabMenuDismiss() {
  document.addEventListener('click', (e) => {
    if (!addTabMenuOpen) return;
    if (addTabMenuEl && addTabMenuEl.contains(e.target)) return;
    if (newTabBtn && newTabBtn.contains(e.target)) return;
    hideAddTabMenu();
  });
}

/**
 * Create a new workspace and open it as a tab. (kept for external callers)
 */
async function newTab() {
  toggleAddTabMenu();
}

/**
 * Initialize the tab strip from persisted state + existing workspaces.
 */
async function initTabs() {
  if (!window.songApi?.getWorkspaces) return;

  try {
    knownWorkspaces = (await window.songApi.getWorkspaces()) || [];
  } catch (err) {
    console.warn('[Tabs] Failed to load workspaces:', err);
    knownWorkspaces = [];
  }

  // Load persisted open/active tabs.
  let saved = {};
  try {
    if (window.songApi.getTabState) saved = (await window.songApi.getTabState()) || {};
  } catch (err) {
    console.warn('[Tabs] Failed to load tab state:', err);
  }

  openTabIds = Array.isArray(saved.openTabIds) && saved.openTabIds.length
    ? saved.openTabIds.filter(id => knownWorkspaces.some(w => w.id === id))
    : (knownWorkspaces.length ? [knownWorkspaces[0].id] : []);

  // Active tab: prefer persisted; fall back to a valid open tab.
  const persistedActive = saved.activeTabId || currentWorkspaceId;
  activeTabId = (persistedActive && openTabIds.includes(persistedActive))
    ? persistedActive
    : (openTabIds[0] || null);

  // Open the active workspace's tab and switch to it.
  if (activeTabId) {
    ensureTabOpen(activeTabId);
    renderTabs();
    // loadWorkspaces() (init.js) may already have switched to the same
    // workspace; skip the redundant re-switch to avoid a double history load.
    if (activeTabId !== currentWorkspaceId) {
      const ws = knownWorkspaces.find(w => w.id === activeTabId);
      await switchWorkspace(activeTabId, { statusMessage: ws ? `Tab: ${ws.name}` : undefined });
    }
  } else {
    renderTabs();
  }

  await persistTabState();
}

function setupTabEvents() {
  if (newTabBtn) newTabBtn.addEventListener('click', newTab);
  setupAddTabMenuDismiss();
  setupTabKeyboardNav();
}

// ====== CTRL+TAB CYCLING ======
async function cycleTab(direction) {
  if (!openTabIds.length) return;
  if (openTabIds.length === 1) return; // nothing to cycle
  const cur = openTabIds.indexOf(activeTabId);
  const next = (cur + direction + openTabIds.length) % openTabIds.length;
  await activateTab(openTabIds[next]);
}

function setupTabKeyboardNav() {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key !== 'Tab') return;
    e.preventDefault();
    cycleTab(e.shiftKey ? -1 : 1);
  });
}

// Expose for init.js
window.initTabs = initTabs;
window.setupTabEvents = setupTabEvents;
window.renderTabs = renderTabs;
window.updateTabBusy = updateTabBusy;
window.openTabIds = () => openTabIds;
window.tabActiveTabId = () => activeTabId;
