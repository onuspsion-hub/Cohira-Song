/**
 * @file Configuration window initialization module.
 * @description Orchestrates tab setup and background initialization.
 */

// ============================================================
// Initialization
// ============================================================

document.addEventListener('DOMContentLoaded', init);

async function init() {
  // Shared hover tooltips (data-tip). Delegated, so it covers elements that
  // are created later by JS.
  if (typeof setupTooltips === 'function') setupTooltips();

  // Initialize theme
  await initTheme();
  
  // Setup tabs FIRST (so user can switch even if data loading fails)
  setupTabs();

  // Theme controls need to be usable immediately; slower config tabs initialize
  // in the background and should not delay theme mode selection or saving.
  try {
    await initThemeTab();
    console.log('[Config] Theme tab initialized');
  } catch (err) {
    console.error('[Config] Theme tab init failed:', err);
  }

  // Setup close button
  document.getElementById('btn-close').addEventListener('click', () => {
    window.close();
  });
  
  // Listen for init message from main process
  window.songApi.onConfigInit(async (data) => {
    console.log('[Config] Init received:', data);
    if (data.activeTab) {
      switchTab(data.activeTab);
    }
    if (data.activeWorkspaceId) {
      currentWorkspaceId = data.activeWorkspaceId;
      // Wait for data to load before selecting workspace
      await selectWorkspaceWhenReady(currentWorkspaceId);
    }
    if (data.review && typeof applyModelReview === 'function') {
      await applyModelReview(data.review);
    }
  });

  if (window.songApi?.onConfigReviewModel) {
    window.songApi.onConfigReviewModel(async (payload) => {
      if (typeof switchTab === 'function') switchTab('models');
      if (payload?.workspaceId && payload.workspaceId !== currentWorkspaceId) {
        currentWorkspaceId = payload.workspaceId;
        await selectWorkspaceWhenReady(payload.workspaceId);
      }
      if (typeof applyModelReview === 'function') {
        await applyModelReview(payload);
      }
    });
  }
  
  // Request initial data from main
  window.songApi.requestConfigInit();
  
  // Initialize tabs in background (don't block)
  initTabsInBackground();
  
  // Fallback: Try loading workspaces directly after a short delay
  // in case the IPC init doesn't trigger properly
  setTimeout(() => {
    console.log('[Config] Fallback: Checking if workspaces loaded...');
    if (workspaces.length === 0) {
      console.log('[Config] Fallback: Workspaces empty, trying direct load...');
      loadWorkspaces();
    }
  }, 500);
}

async function initTabsInBackground() {
  console.log('[Config] Starting background tab initialization...');
  
  // Initialize each tab without blocking the UI
  try {
    await initModelsTab();
    console.log('[Config] Models tab initialized');
  } catch (err) {
    console.error('[Config] Models tab init failed:', err);
  }
  
  try {
    await initExternalToolsTab();
    console.log('[Config] External tools tab initialized');
  } catch (err) {
    console.error('[Config] External tools tab init failed:', err);
  }
  
  try {
    await initEmbeddersTab();
    console.log('[Config] Embedders tab initialized');
  } catch (err) {
    console.error('[Config] Embedders tab init failed:', err);
  }
  
  try {
    await initThemeTab();
    console.log('[Config] Theme tab initialized');
  } catch (err) {
    console.error('[Config] Theme tab init failed:', err);
  }
  
  try {
    await initInternalToolsTab();
    console.log('[Config] Internal tools tab initialized');
  } catch (err) {
    console.error('[Config] Internal tools tab init failed:', err);
  }
  
  try {
    await initLibraryTab();
    console.log('[Config] Library tab initialized');
  } catch (err) {
    console.error('[Config] Library tab init failed:', err);
  }
  
  try {
    await initSessionsTab();
    console.log('[Config] Sessions tab initialized');
  } catch (err) {
    console.error('[Config] Sessions tab init failed:', err);
  }

  try {
    await initMcpTab();
    console.log('[Config] MCP tab initialized');
  } catch (err) {
    console.error('[Config] MCP tab init failed:', err);
  }

  try {
    await initJsonRpcTab();
    console.log('[Config] JSON-RPC tab initialized');
  } catch (err) {
    console.error('[Config] JSON-RPC tab init failed:', err);
  }

  console.log('[Config] All tabs initialized');
}

// ============================================================
// Tab Management
// ============================================================

function setupTabs() {
  document.querySelectorAll('.config-tab').forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
}

function switchTab(tabId) {
  currentTab = tabId;
  
  // Update tab buttons
  document.querySelectorAll('.config-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === tabId);
  });
  
  // Update panels
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabId}`);
  });
}
