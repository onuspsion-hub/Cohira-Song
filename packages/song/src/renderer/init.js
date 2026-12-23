/**
 * @file Renderer initialization module.
 * @description Orchestrates setup of all renderer modules on page load.
 */

// ====== INITIALIZATION ======
/**
 * Initialize the renderer: restore sidebar preference, attach listeners,
 * set up auto-resize, load workspaces, and initialize theme.
 * @returns {void}
 */
function init() {
  // Restore sidebar side preference before first paint
  if (localStorage.getItem('sidebarSide') === 'right') {
    document.body.classList.add('sidebar-right');
  }
  // Shared hover tooltips (data-tip). Delegated, so it covers elements that
  // are created later by JS.
  if (typeof setupTooltips === 'function') setupTooltips();
  setupEventListeners();
  setupModelSelectors();
  setupIpcListeners();
  setupAutoResize();
  setupSidebarResize();
  setupToolPackageDrop();
  initializeShellModelSelectors().catch(err => console.warn('[Renderer] Provider selector init failed:', err));
  // Serialize: load workspaces first (sets currentWorkspaceId), then render
  // tabs on top of the persisted tab state.
  loadWorkspaces().then(() => {
    if (typeof window.setupTabEvents === 'function') window.setupTabEvents();
    if (typeof window.initTabs === 'function') {
      initTabs().catch(err => console.warn('[Renderer] Tab init failed:', err));
    }
  });
  initTheme();
  console.log('[Renderer] Chat UI initialized');

  // Restore keyboard focus to the chat input on initial load.
  if (chatInput) {
    chatInput.focus();
  }
}


// ====== START ======
init();
