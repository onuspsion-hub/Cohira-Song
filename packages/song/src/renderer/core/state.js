/**
 * @file Renderer core state module.
 * @description Top-level state variables shared across all renderer modules.
 *
 * State variables:
 * - {string} currentSystemPrompt — The active workspace tool's system prompt.
 * - {string|null} activeToolId — ID of the active workspace's selected tool.
 * - {number|null} activeToolPort — Network port the active tool is listening on.
 * - {string|null} currentWorkspaceId — ID of the currently selected workspace.
 * - {string|null} workspaceReadyId — ID of the workspace whose UI state finished loading.
 * - {Array<Object>} messageHistory — In-memory history of chat messages.
 * - {boolean} isProcessing — Whether a chat request is currently in flight.
 * - {Object} workspaceSettings — Per-workspace UI settings (e.g. showReasoning).
 */

// ====== STATE ======
let currentSystemPrompt = '';
let activeToolId = null;
let activeToolPort = null;
let currentWorkspaceId = null;
let workspaceReadyId = null;
let workspaceRenderGeneration = 0;
const workspaceToolContexts = new Map();
let messageHistory = [];
let isProcessing = false;
let shellProviders = [];
let shellCurrentWorkspace = null;
let workspaceSettings = {
  showReasoning: true
};


// Make workspaceSettings globally accessible for appendMessage
window.workspaceSettings = workspaceSettings;
