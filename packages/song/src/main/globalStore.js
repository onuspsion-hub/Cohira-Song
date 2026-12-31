/**
 * @file Global store.
 * @description Centralized global state management.
 * All global.* state is encapsulated here. External code accesses
 * state exclusively through getter/setter methods on the singleton.
 */

class GlobalStore {
  constructor() {
    // ── Services Domain ───────────────────────────────────────
    this._services = {};              // Service registry { toolId: data }
    this._toolProcesses = {};        // Child processes { toolId: proc }

    // ── Active Tool Domain ────────────────────────────────────
    this._activeTool = null;         // Current active tool object

    // ── Workspace Domain ──────────────────────────────────────
    this._currentWorkspaceId = null; // Current workspace ID

    // ── Manifest Cache Domain ─────────────────────────────────
    this._manifestCache = {};        // Cached manifests { toolId: manifest }

    // ── Window Domain ─────────────────────────────────────────
    this._mainWindow = null;         // Main Electron window
    this._embeddedNativeWindows = {}; // Embedded windows { toolId: entry }
    this._detachedWindows = {};      // Detached windows { toolId: entry }

    // ── View Portal Domain ────────────────────────────────────
    this._browserViewRegistry = {};  // Browser views { toolId: entry }
    this._detachedViews = {};        // Detached views { toolId: entry }
    this._toolUrls = {};             // Tool URLs { toolId: url }

    // ── Bounds Domain ─────────────────────────────────────────
    this._lastToolPanelBounds = {};   // Absolute bounds { toolId: bounds }
    this._lastToolPanelRelBounds = {}; // Relative bounds { toolId: bounds }

    // ── Event Callbacks ───────────────────────────────────────
    this._onToolDiscovered = null;   // Callback function

    // ── Chat-Only Mode ───────────────────────────────────────
    this._chatOnlyMode = false;      // When true, suppress all bridge window positioning

    // ── Port Management ───────────────────────────────────────
    this._BASE_PORT = 7331;           // Starting port for tool assignment
    this._MAX_PORT = 7431;            // Maximum port range (100 ports)
    this._RESERVED_PORTS = new Set([7330, 7333, 7334]); // Reserved for internal use
  }

  // ════════════════════════════════════════════════════════════
  //  SERVICES DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get a service entry by toolId */
  getService(toolId) {
    return this._services[toolId] || null;
  }

  /** Get entire services registry as a shallow copy */
  getAllServices() {
    return { ...this._services };
  }

  /** Upsert a service entry */
  setService(toolId, data) {
    this._services[toolId] = data;
  }

  /** Remove a service entry */
  removeService(toolId) {
    delete this._services[toolId];
  }

  /** Set the status field of a service entry */
  setServiceStatus(toolId, status) {
    if (this._services[toolId]) {
      this._services[toolId].status = status;
    }
  }

  /** Check if a service exists */
  hasService(toolId) {
    return toolId in this._services;
  }

  // ════════════════════════════════════════════════════════════
  //  PROCESS DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get a child process by toolId */
  getProcess(toolId) {
    return this._toolProcesses[toolId] || null;
  }

  /** Set a running child process */
  setProcess(toolId, proc) {
    this._toolProcesses[toolId] = proc;
  }

  /** Remove a child process entry */
  removeProcess(toolId) {
    delete this._toolProcesses[toolId];
  }

  /** Kill and remove all tracked processes */
  killAllProcesses() {
    const toolIds = Object.keys(this._toolProcesses);
    for (const toolId of toolIds) {
      const proc = this._toolProcesses[toolId];
      if (proc && !proc.killed) {
        try { proc.kill(); } catch (_) {}
      }
    }
    this._toolProcesses = {};
  }

  /** Get all process toolIds (for iteration during shutdown) */
  getAllProcessKeys() {
    return Object.keys(this._toolProcesses);
  }

  // ════════════════════════════════════════════════════════════
  //  ACTIVE TOOL DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get current active tool object */
  getActiveTool() {
    return this._activeTool;
  }

  /** Set active tool (pass null to clear) */
  setActiveTool(tool) {
    this._activeTool = tool;
  }

  /** Check if a given toolId is currently active */
  isActiveTool(toolId) {
    return this._activeTool && this._activeTool.toolId === toolId;
  }

  // ════════════════════════════════════════════════════════════
  //  WORKSPACE DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get current workspace ID */
  getCurrentWorkspaceId() {
    return this._currentWorkspaceId;
  }

  /** Set current workspace ID */
  setCurrentWorkspaceId(workspaceId) {
    this._currentWorkspaceId = workspaceId;
  }

  /** Clear current workspace ID */
  clearCurrentWorkspaceId() {
    this._currentWorkspaceId = null;
  }

  /** Check if a given workspace ID is the current workspace */
  isCurrentWorkspace(workspaceId) {
    return this._currentWorkspaceId === workspaceId;
  }

  // ════════════════════════════════════════════════════════════
  //  MANIFEST CACHE DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get cached manifest for a toolId */
  getCachedManifest(toolId) {
    return this._manifestCache[toolId] || null;
  }

  /** Store a manifest in cache */
  setCachedManifest(toolId, manifest) {
    this._manifestCache[toolId] = manifest;
  }

  /** Remove a manifest from cache */
  invalidateManifest(toolId) {
    delete this._manifestCache[toolId];
  }

  /** Get all cached toolIds */
  getCacheKeys() {
    return Object.keys(this._manifestCache);
  }

  /** Clear the entire manifest cache */
  clearManifestCache() {
    this._manifestCache = {};
  }

  // ════════════════════════════════════════════════════════════
  //  WINDOW DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get the main Electron window */
  getMainWindow() {
    return this._mainWindow;
  }

  /** Set the main Electron window */
  setMainWindow(win) {
    this._mainWindow = win;
  }

  /** Get an embedded native window entry */
  getEmbeddedWindow(toolId) {
    return this._embeddedNativeWindows[toolId] || null;
  }

  /** Set an embedded native window entry */
  setEmbeddedWindow(toolId, entry) {
    this._embeddedNativeWindows[toolId] = entry;
  }

  /** Remove an embedded native window entry */
  removeEmbeddedWindow(toolId) {
    delete this._embeddedNativeWindows[toolId];
  }

  /** Get all embedded window toolIds (for iteration during shutdown) */
  getAllEmbeddedWindowKeys() {
    return Object.keys(this._embeddedNativeWindows);
  }

  /** Get a detached window entry */
  getDetachedWindow(toolId) {
    return this._detachedWindows[toolId] || null;
  }

  /** Set a detached window entry */
  setDetachedWindow(toolId, entry) {
    this._detachedWindows[toolId] = entry;
  }

  /** Remove a detached window entry */
  removeDetachedWindow(toolId) {
    delete this._detachedWindows[toolId];
  }

  /** Get list of all detached window toolIds */
  getAllDetachedWindows() {
    return Object.keys(this._detachedWindows);
  }

  /** Close all windows (embedded + detached), clearing entries */
  closeAllWindows() {
    // Close embedded windows
    const embeddedIds = Object.keys(this._embeddedNativeWindows);
    for (const id of embeddedIds) {
      const entry = this._embeddedNativeWindows[id];
      if (entry && entry.window && !entry.window.isDestroyed()) {
        try { entry.window.close(); } catch (_) {}
      }
    }
    this._embeddedNativeWindows = {};

    // Close detached windows
    const detachedIds = Object.keys(this._detachedWindows);
    for (const id of detachedIds) {
      const entry = this._detachedWindows[id];
      if (entry && entry.window && !entry.window.isDestroyed()) {
        try { entry.window.close(); } catch (_) {}
      }
    }
    this._detachedWindows = {};
  }
/** Get list of detached window keys */
  getAllDetachedWindowKeys() {
    return Object.keys(this._detachedWindows);
  }

  // ════════════════════════════════════════════════════════════
  //  VIEW PORTAL DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get a browser view entry */
  getBrowserView(toolId) {
    return this._browserViewRegistry[toolId] || null;
  }

  /** Set a browser view entry */
  setBrowserView(toolId, entry) {
    this._browserViewRegistry[toolId] = entry;
  }

  /** Remove a browser view entry */
  removeBrowserView(toolId) {
    delete this._browserViewRegistry[toolId];
  }

  /** Get a detached view entry */
  getDetachedView(toolId) {
    return this._detachedViews[toolId] || null;
  }

  /** Set a detached view entry */
  setDetachedView(toolId, entry) {
    this._detachedViews[toolId] = entry;
  }

  /** Get list of browser view keys */
  getAllBrowserViewKeys() {
    return Object.keys(this._browserViewRegistry);
  }

  /** Get list of detached view keys */
  getAllDetachedViewKeys() {
    return Object.keys(this._detachedViews);
  }

  /** Remove a detached view entry */
  removeDetachedView(toolId) {
    delete this._detachedViews[toolId];
  }

  /** Get a tool URL */
  getToolUrl(toolId) {
    return this._toolUrls[toolId] || null;
  }

  /** Set a tool URL */
  setToolUrl(toolId, url) {
    this._toolUrls[toolId] = url;
  }

  /** Get all tool URLs */
  getAllToolUrls() {
    return { ...this._toolUrls };
  }

  /** Reset all view-related state (browser views, detached views, URLs) */
  resetViews() {
    this._browserViewRegistry = {};
    this._detachedViews = {};
    this._toolUrls = {};
  }

  // ════════════════════════════════════════════════════════════
  //  BOUNDS DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Get last absolute panel bounds */
  getLastPanelBounds(toolId) {
    return this._lastToolPanelBounds[toolId] || null;
  }

  /** Set last absolute panel bounds */
  setLastPanelBounds(toolId, bounds) {
    this._lastToolPanelBounds[toolId] = bounds;
  }

  /** Get last relative panel bounds */
  getLastRelBounds(toolId) {
    return this._lastToolPanelRelBounds[toolId] || null;
  }

  /** Set last relative panel bounds */
  setLastRelBounds(toolId, bounds) {
    this._lastToolPanelRelBounds[toolId] = bounds;
  }

  // ════════════════════════════════════════════════════════════
  //  EVENT CALLBACKS
  // ════════════════════════════════════════════════════════════

  /** Get the onToolDiscovered callback */
  getOnToolDiscovered() {
    return this._onToolDiscovered;
  }

  /** Set the onToolDiscovered callback */
  setOnToolDiscovered(cb) {
    this._onToolDiscovered = cb;
  }

  // ════════════════════════════════════════════════════════════
  //  CHAT-ONLY MODE DOMAIN
  // ════════════════════════════════════════════════════════════

  /** Check if chat-only sidebar mode is active */
  isChatOnlyMode() {
    return this._chatOnlyMode;
  }

  /** Set chat-only sidebar mode */
  setChatOnlyMode(enabled) {
    this._chatOnlyMode = !!enabled;
  }

  // ════════════════════════════════════════════════════════════
  //  LIFECYCLE
  // ════════════════════════════════════════════════════════════

  /** Full state reset — clears everything to initial values */
  reset() {
    this.killAllProcesses();
    this.closeAllWindows();
    this.resetViews();

    this._services = {};
    this._activeTool = null;
    this._currentWorkspaceId = null;
    this._manifestCache = {};
    this._mainWindow = null;
    this._lastToolPanelBounds = {};
    this._lastToolPanelRelBounds = {};
    this._onToolDiscovered = null;
  }

  /** Serialize state for persistence (excludes non-serializable like procs/windows) */
  serialize() {
    return {
      services: this._services,
      currentWorkspaceId: this._currentWorkspaceId,
      manifestCache: this._manifestCache,
      toolUrls: this._toolUrls,
      lastToolPanelBounds: this._lastToolPanelBounds,
      lastToolPanelRelBounds: this._lastToolPanelRelBounds,
    };
  }

  /** Restore state from serialized data */
  deserialize(data) {
    if (data.services) this._services = data.services;
    if (data.currentWorkspaceId) this._currentWorkspaceId = data.currentWorkspaceId;
    if (data.manifestCache) this._manifestCache = data.manifestCache;
    if (data.toolUrls) this._toolUrls = data.toolUrls;
    if (data.lastToolPanelBounds) this._lastToolPanelBounds = data.lastToolPanelBounds;
    if (data.lastToolPanelRelBounds) this._lastToolPanelRelBounds = data.lastToolPanelRelBounds;
  }

  // ════════════════════════════════════════════════════════════
  //  PORT MANAGEMENT
  // ════════════════════════════════════════════════════════════

  /** The base (lowest) port in the tool assignment range. */
  getBasePort() {
    return this._BASE_PORT;
  }

  /** The highest port in the tool assignment range. */
  getMaxPort() {
    return this._MAX_PORT;
  }

  /** Get the next available port for a tool */
  getNextAvailablePort() {
    const usedPorts = new Set();
    
    // Collect all currently assigned ports from services
    Object.values(this._services).forEach(svc => {
      if (svc.port) usedPorts.add(svc.port);
    });
    

    
    // Find next available port starting from BASE_PORT
    for (let port = this._BASE_PORT; port <= this._MAX_PORT; port++) {
      if (!usedPorts.has(port) && !this._RESERVED_PORTS.has(port)) {
        return port;
      }
    }
    
    throw new Error(`No available ports in range ${this._BASE_PORT}-${this._MAX_PORT}`);
  }

  /** Get or assign port for a tool */
  getOrAssignPort(toolId) {
    const svc = this.getService(toolId);
    if (svc && svc.port) {
      return svc.port; // Return existing assigned port
    }
    
    // Assign new port
    const port = this.getNextAvailablePort();
    if (svc) {
      svc.port = port;
    }
    return port;
  }

  /** Release port when tool is removed */
  releasePort(toolId) {
    const svc = this.getService(toolId);
    if (svc) {
      delete svc.port;
    }
  }

  /** Get all used ports */
  getUsedPorts() {
    const usedPorts = new Set();
    Object.values(this._services).forEach(svc => {
      if (svc.port) usedPorts.add(svc.port);
    });
    return Array.from(usedPorts).sort((a, b) => a - b);
  }
}

// ── Singleton Export ──────────────────────────────────────────
const store = new GlobalStore();
module.exports = store;
