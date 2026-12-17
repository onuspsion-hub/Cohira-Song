/**
 * @file Renderer core DOM module.
 * @description DOM element references and scroll helpers shared across the renderer.
 *
 * DOM refs:
 * - {HTMLElement|null} chatSidebar — Chat sidebar container.
 * - {HTMLElement|null} sidebarToggle — Button to toggle sidebar visibility.
 * - {HTMLElement|null} collapseChatBtn — Button to collapse the chat sidebar.
 * - {HTMLElement|null} statusIndicator — Status indicator dot.
 * - {HTMLElement|null} statusText — Status description text.
 * - {HTMLElement|null} systemPromptSection — System prompt collapsible section.
 * - {HTMLElement|null} systemPromptHeader — Header that toggles the prompt section.
 * - {HTMLElement|null} systemPromptContent — Content area for the system prompt.
 * - {HTMLElement|null} systemPromptToggle — Toggle arrow for the prompt section.
 * - {HTMLElement|null} messagesContainer — Scrollable messages list.
 * - {HTMLElement|null} chatInput — Chat textarea input.
 * - {HTMLElement|null} sendBtn — Send/stop button.
 * - {HTMLElement|null} uploadBtn — Open-document button.
 * - {HTMLElement|null} toolSelectorEl — Tool selector <select>.
 * - {HTMLElement|null} workspaceSelectorEl — Workspace selector <select>.
 * - {HTMLElement|null} shellProviderSelectorEl — Header provider selector <select>.
 * - {HTMLElement|null} shellModelSelectorEl — Header model selector <select>.
 * - {HTMLElement|null} toolConfigBtn — Header configuration button.
 * - {HTMLElement|null} clearHistoryBtn — Clear history button.
 * - {HTMLElement|null} defaultPlaceholder — Placeholder shown when no tool/webview is active.
 * - {HTMLElement|null} toolWebviewAnchor — Anchor element for tool webviews.
 * - {HTMLElement|null} nativeStatusCard — Native tool status card.
 * - {HTMLElement|null} nativeName — Native tool name display.
 * - {HTMLElement|null} nativeStatus — Native tool status text.
 * - {HTMLElement|null} nativeHint — Native tool hint text.
 * - {HTMLElement|null} nativeStopBtn — Native tool stop button.
 * - {HTMLElement|null} startStopBtn — Start/stop toggle button.
 * - {HTMLElement|null} sidebarResizeHandle — Sidebar resize handle.
 * - {HTMLElement|null} flipSideBtn — Flip sidebar side button.
 * - {HTMLElement|null} toolPanel — Tool panel container.
 * - {HTMLElement|null} saveSessionBtn — Save session button.
 * - {HTMLElement|null} loadSessionBtn — Load session button.
 */

// ====== DOM ELEMENTS ======
const chatSidebar = document.getElementById('chatSidebar');
const sidebarToggle = document.getElementById('sidebarToggle');
const collapseChatBtn = document.getElementById('collapseChatBtn');
const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const systemPromptSection = document.getElementById('systemPromptSection');
const systemPromptHeader = document.getElementById('systemPromptHeader');
const systemPromptContent = document.getElementById('systemPromptContent');
const systemPromptToggle = document.getElementById('systemPromptToggle');
const messagesContainer = document.getElementById('messagesContainer');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const uploadBtn = document.getElementById('uploadBtn');

// Tool selector
const toolSelectorEl = document.getElementById('tool-selector');
const workspaceSelectorEl = document.getElementById('workspace-selector');
const shellProviderSelectorEl = document.getElementById('shell-provider-selector');
const shellModelSelectorEl = document.getElementById('shell-model-selector');
const toolConfigBtn = document.getElementById('tool-config-btn');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');

const defaultPlaceholder = document.getElementById('defaultPlaceholder');
const toolWebviewAnchor  = document.getElementById('tool-webview-anchor');
const nativeStatusCard   = document.getElementById('nativeStatusCard');
const nativeName         = document.getElementById('nativeName');
const nativeStatus       = document.getElementById('nativeStatus');
const nativeHint         = document.getElementById('nativeHint');
const nativeStopBtn      = document.getElementById('nativeStopBtn');

// Start / Stop toggle button
const startStopBtn = document.getElementById('start-stop-btn');

// Sidebar resize handle
const sidebarResizeHandle = document.getElementById('sidebarResizeHandle');
const flipSideBtn         = document.getElementById('flipSideBtn');
const chatOnlyBtn         = document.getElementById('chatOnlyBtn');
const toolPanel           = document.getElementById('tool-panel');
const saveSessionBtn      = document.getElementById('saveSessionBtn');
const loadSessionBtn      = document.getElementById('loadSessionBtn');


// ====== SCROLL TO BOTTOM ======
// Track whether user is pinned to bottom; if so, keep following content
let _pinToBottom = true;
let _autoScrollUntil = 0;

function isMessagesAtBottom(threshold = 60) {
  return messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < threshold;
}

function setScrollToBottomButtonVisible(visible) {
  void visible;
}

function isAutoScrolling() {
  return Date.now() < _autoScrollUntil;
}

/**
 * Scroll the messages container to the bottom.
 * Respects the user's pin-to-bottom preference unless forced.
 * @param {boolean} [force=false] - Scroll even if the user is not pinned to bottom.
 * @returns {void}
 */
function scrollToBottom(force = false) {
  if (force || _pinToBottom) {
    _autoScrollUntil = Date.now() + 400;
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
    _pinToBottom = true;
    setScrollToBottomButtonVisible(false);
    requestAnimationFrame(() => {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      if (isMessagesAtBottom()) setScrollToBottomButtonVisible(false);
    });
  }
}
