/**
 * @file Configuration window shared state module.
 * @description Central state variables used across all configuration tabs.
 */

// ============================================================
// State
// ============================================================

let currentTab = 'models';
let currentWorkspaceId = null;
let currentProvider = null;
let currentToolId = null;
let workspaces = [];
let providers = [];
let externalTools = [];
let internalTools = [];
let enabledInternalTools = [];
let themeVars = {};
let themeMode = 'dark';

// Promise resolvers for data loading synchronization
let resolveWorkspacesLoaded = null;
let resolveProvidersLoaded = null;
const workspacesLoadedPromise = new Promise(r => resolveWorkspacesLoaded = r);
const providersLoadedPromise = new Promise(r => resolveProvidersLoaded = r);
