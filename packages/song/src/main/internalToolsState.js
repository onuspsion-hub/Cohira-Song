/**
 * Internal Tools State Management
 * Manages which internal tools (shellTools) are enabled/disabled
 * to reduce context load on lower-end models
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { logger } = require('./logger');

// ============================================================
// Tool Definitions
// ============================================================

/**
 * All available internal tools with metadata
 * These match the TOOL_DEFINITIONS in shellTools.js
 */
const ALL_INTERNAL_TOOLS = [
  // File Operations
  {
    name: 'read_file',
    category: 'File Operations',
    description: 'Read the text content of a file',
    important: true
  },
  {
    name: 'write_file',
    category: 'File Operations',
    description: 'Write (or overwrite) a file with given text content',
    important: true
  },
  {
    name: 'image_open',
    category: 'File Operations',
    description: 'Open a workspace image for viewing and model inspection',
    important: true
  },
  {
    name: 'list_dir',
    category: 'File Operations',
    description: 'List files and directories at a given path',
    important: true
  },
  
  // Search
  {
    name: 'grep',
    category: 'Search',
    description: 'Search for a pattern in files with regex support',
    important: true
  },
  {
    name: 'web_search',
    category: 'Search',
    description: 'Search the public web for current information',
    important: true
  },
  {
    name: 'web_research',
    category: 'Search',
    description: 'Search the web and fetch useful result pages for source-grounded answers',
    important: true
  },
  {
    name: 'web_query',
    category: 'Search',
    description: 'Fetch and parse text from http(s) URLs',
    important: true
  },
  {
    name: 'current_time',
    category: 'System',
    description: 'Return the current local date, time, timezone, and ISO timestamp',
    important: true
  },
  
  // Shell
  {
    name: 'shell',
    category: 'Shell',
    description: 'Run a shell command and return stdout + stderr',
    important: true
  },
  
  // JSON-RPC Tools (dynamically discovered from endpoints)
  {
    name: 'jsonrpc_discover',
    category: 'JSON-RPC Tools',
    description: 'Discover methods available on a JSON-RPC endpoint',
    important: false
  },
  {
    name: 'jsonrpc_execute',
    category: 'JSON-RPC Tools',
    description: 'Execute a method on a JSON-RPC endpoint',
    important: false
  },
  
  // Conversation
  {
    name: 'turn_index',
    category: 'Conversation',
    description: 'Browse paginated summaries of archived conversation messages',
    important: false
  },
  {
    name: 'turn_lookup',
    category: 'Conversation',
    description: 'Retrieve raw messages from conversation archive by line number',
    important: false
  },
  
  // Tool Management
  {
    name: 'install_songtool',
    category: 'Tool Management',
    description: 'Install a packaged .songtool tool from a local path or URL and auto-activate it',
    important: true
  },
  {
    name: 'activate_tool',
    category: 'Tool Management',
    description: 'Activate an installed tool and display its UI (launches it if needed)',
    important: true
  },
  {
    name: 'update_songtool',
    category: 'Tool Management',
    description: 'Update an installed tool in place from a local directory or package',
    important: true
  },
  
  // CodeView Editor
  {
    name: 'cv_open',
    category: 'CodeView Editor',
    description: 'Open a file into a named CodeView workspace slot',
    important: false
  },
  {
    name: 'cv_close',
    category: 'CodeView Editor',
    description: 'Close a CodeView workspace slot',
    important: false
  },
  {
    name: 'cv_discard',
    category: 'CodeView Editor',
    description: 'Close a CodeView slot, discarding unsaved changes',
    important: false
  },
  {
    name: 'cv_list_workspaces',
    category: 'CodeView Editor',
    description: 'List all open CodeView workspace slots',
    important: false
  },
  {
    name: 'cv_get_line',
    category: 'CodeView Editor',
    description: 'Get a single line from a CodeView workspace',
    important: false
  },
  {
    name: 'cv_get_lines',
    category: 'CodeView Editor',
    description: 'Get a range of lines from a CodeView workspace',
    important: false
  },
  {
    name: 'cv_set_line',
    category: 'CodeView Editor',
    description: 'Replace a line in a CodeView workspace',
    important: false
  },
  {
    name: 'cv_insert_after',
    category: 'CodeView Editor',
    description: 'Insert a new line after a given line number',
    important: false
  },
  {
    name: 'cv_insert_before',
    category: 'CodeView Editor',
    description: 'Insert a new line before a given line number',
    important: false
  },
  {
    name: 'cv_delete_line',
    category: 'CodeView Editor',
    description: 'Delete a line from a CodeView workspace',
    important: false
  },
  {
    name: 'cv_find',
    category: 'CodeView Editor',
    description: 'Search for a pattern in a CodeView workspace',
    important: false
  },
  {
    name: 'cv_replace',
    category: 'CodeView Editor',
    description: 'Replace text in a CodeView workspace',
    important: false
  },
  {
    name: 'cv_get_content',
    category: 'CodeView Editor',
    description: 'Get the full content of a CodeView workspace',
    important: false
  },
  {
    name: 'cv_get_diff',
    category: 'CodeView Editor',
    description: 'Get a unified diff of changes in a CodeView workspace',
    important: false
  },
  {
    name: 'cv_write_file',
    category: 'CodeView Editor',
    description: 'Write complete file content to a CodeView workspace',
    important: false
  },
  {
    name: 'cv_apply_edit',
    category: 'CodeView Editor',
    description: 'Precise surgical edit (requires unique match)',
    important: false
  },
  {
    name: 'cv_get_context',
    category: 'CodeView Editor',
    description: 'Get context around a line in a CodeView workspace',
    important: false
  },
  {
    name: 'cv_save',
    category: 'CodeView Editor',
    description: 'Save a CodeView workspace to disk (atomic write)',
    important: false
  },
  {
    name: 'cv_reset',
    category: 'CodeView Editor',
    description: 'Reset a CodeView workspace to its original content',
    important: false
  },
  {
    name: 'cv_info',
    category: 'CodeView Editor',
    description: 'Get info about a CodeView workspace (or all)',
    important: false
  }
];

// Default: all tools enabled
const DEFAULT_ENABLED_TOOLS = ALL_INTERNAL_TOOLS.map(t => t.name);
const CURRENT_TOOL_SET_VERSION = 4;

// ============================================================
// State
// ============================================================

let enabledTools = [...DEFAULT_ENABLED_TOOLS];
let storagePath = null;

// ============================================================
// Storage
// ============================================================

/**
 * Initialize storage path
 */
function initStorage() {
  if (!storagePath) {
    const userDataPath = app.getPath('userData');
    storagePath = path.join(userDataPath, 'internal-tools.json');
  }
}

/**
 * Load enabled tools from storage
 */
function loadEnabledTools() {
  initStorage();
  
  try {
    if (fs.existsSync(storagePath)) {
      const data = fs.readFileSync(storagePath, 'utf8');
      const parsed = JSON.parse(data);
      
      if (Array.isArray(parsed.enabledTools)) {
        // Validate that all loaded tools exist in ALL_INTERNAL_TOOLS
        enabledTools = parsed.enabledTools.filter(name => 
          ALL_INTERNAL_TOOLS.some(t => t.name === name)
        );

        const newlyAddedTools = ['image_open', 'current_time', 'web_research', 'cv_apply_edit', 'cv_get_context', 'cv_save', 'cv_reset', 'cv_info', 'turn_index'];
        const hadAllLegacyToolsEnabled = ALL_INTERNAL_TOOLS
          .filter(tool => !newlyAddedTools.includes(tool.name))
          .every(tool => enabledTools.includes(tool.name));
        const missingNewTools = newlyAddedTools.filter(name => name !== 'turn_index' && !enabledTools.includes(name));
        if (hadAllLegacyToolsEnabled && missingNewTools.length) {
          enabledTools.push(...missingNewTools);
          saveEnabledTools();
          logger.info(`Enabled new internal tools for existing all-tools configuration: ${missingNewTools.join(', ')}`);
        }
        if ((Number(parsed.version) || 0) < 4 && enabledTools.includes('turn_lookup') && !enabledTools.includes('turn_index')) {
          enabledTools.push('turn_index');
          saveEnabledTools();
        }
        
        logger.info(`Loaded ${enabledTools.length} enabled internal tools`);
      }
    } else {
      // First run - use defaults
      enabledTools = [...DEFAULT_ENABLED_TOOLS];
      saveEnabledTools();
      logger.info('Created default internal tools configuration');
    }
  } catch (error) {
    logger.error('Failed to load internal tools state:', error);
    enabledTools = [...DEFAULT_ENABLED_TOOLS];
  }
  
  return enabledTools;
}

/**
 * Save enabled tools to storage
 */
function saveEnabledTools() {
  initStorage();
  
  try {
    const data = JSON.stringify({ version: CURRENT_TOOL_SET_VERSION, enabledTools }, null, 2);
    fs.writeFileSync(storagePath, data, 'utf8');
    logger.info(`Saved ${enabledTools.length} enabled internal tools`);
    return true;
  } catch (error) {
    logger.error('Failed to save internal tools state:', error);
    return false;
  }
}

// ============================================================
// Tool Management
// ============================================================

/**
 * Get all available internal tools with their metadata
 * @returns {Array} Array of tool objects
 */
function getAllTools() {
  return [...ALL_INTERNAL_TOOLS];
}

/**
 * Get list of enabled tool names
 * @returns {Array} Array of enabled tool names
 */
function getEnabledTools() {
  return [...enabledTools];
}

/**
 * Check if a specific tool is enabled
 * @param {string} toolName - Tool name to check
 * @returns {boolean} True if enabled
 */
function isToolEnabled(toolName) {
  return enabledTools.includes(toolName);
}

/**
 * Set enabled tools list
 * @param {Array} toolNames - Array of tool names to enable
 */
function setEnabledTools(toolNames) {
  // Validate that all tools exist
  const validTools = toolNames.filter(name => 
    ALL_INTERNAL_TOOLS.some(t => t.name === name)
  );
  
  enabledTools = validTools;
  saveEnabledTools();
  
  // Broadcast update to all windows
  broadcastUpdate();
  
  return enabledTools;
}

/**
 * Enable a specific tool
 * @param {string} toolName - Tool name to enable
 */
function enableTool(toolName) {
  if (!isToolEnabled(toolName) && ALL_INTERNAL_TOOLS.some(t => t.name === toolName)) {
    enabledTools.push(toolName);
    saveEnabledTools();
    broadcastUpdate();
  }
  return enabledTools;
}

/**
 * Disable a specific tool
 * @param {string} toolName - Tool name to disable
 */
function disableTool(toolName) {
  const index = enabledTools.indexOf(toolName);
  if (index > -1) {
    enabledTools.splice(index, 1);
    saveEnabledTools();
    broadcastUpdate();
  }
  return enabledTools;
}

/**
 * Enable all tools
 */
function enableAllTools() {
  enabledTools = [...DEFAULT_ENABLED_TOOLS];
  saveEnabledTools();
  broadcastUpdate();
  return enabledTools;
}

/**
 * Disable all tools (use with caution!)
 */
function disableAllTools() {
  enabledTools = [];
  saveEnabledTools();
  broadcastUpdate();
  return enabledTools;
}

/**
 * Get tools by category
 * @param {string} category - Category name
 * @returns {Array} Tools in that category
 */
function getToolsByCategory(category) {
  return ALL_INTERNAL_TOOLS.filter(t => t.category === category);
}

/**
 * Get all categories
 * @returns {Array} Array of category names
 */
function getCategories() {
  const categories = new Set(ALL_INTERNAL_TOOLS.map(t => t.category));
  return [...categories];
}

// ============================================================
// Broadcasting
// ============================================================

let mainWindow = null;

/**
 * Set the main window for broadcasting
 * @param {BrowserWindow} window - Main window instance
 */
function setMainWindow(window) {
  mainWindow = window;
}

/**
 * Broadcast update to all windows
 */
function broadcastUpdate() {
  const { BrowserWindow } = require('electron');
  const windows = BrowserWindow.getAllWindows();
  
  windows.forEach(win => {
    win.webContents.send('internal-tools:updated', enabledTools);
  });
}

// ============================================================
// IPC Handlers
// ============================================================

/**
 * Register IPC handlers for internal tools
 * @param {IpcMain} ipcMain - Electron IPC main instance
 */
function registerIpcHandlers(ipcMain) {
  // Get all available tools
  ipcMain.handle('internal-tools:get-all', () => {
    return getAllTools();
  });
  
  // Get enabled tools
  ipcMain.handle('internal-tools:get-enabled', () => {
    return getEnabledTools();
  });
  
  // Set enabled tools
  ipcMain.handle('internal-tools:set-enabled', (event, toolNames) => {
    return setEnabledTools(toolNames);
  });
  
  // Enable specific tool
  ipcMain.handle('internal-tools:enable', (event, toolName) => {
    return enableTool(toolName);
  });
  
  // Disable specific tool
  ipcMain.handle('internal-tools:disable', (event, toolName) => {
    return disableTool(toolName);
  });
  
  // Enable all
  ipcMain.handle('internal-tools:enable-all', () => {
    return enableAllTools();
  });
  
  // Disable all
  ipcMain.handle('internal-tools:disable-all', () => {
    return disableAllTools();
  });
  
  // Get categories
  ipcMain.handle('internal-tools:get-categories', () => {
    return getCategories();
  });
  
  // Get tools by category
  ipcMain.handle('internal-tools:get-by-category', (event, category) => {
    return getToolsByCategory(category);
  });
}

// ============================================================
// Initialization
// ============================================================

/**
 * Initialize internal tools state
 */
function initialize() {
  loadEnabledTools();
  logger.info('Internal tools state initialized');
}

// ============================================================
// Exports
// ============================================================

module.exports = {
  // Initialization
  initialize,
  setMainWindow,
  
  // Storage
  loadEnabledTools,
  saveEnabledTools,
  
  // Queries
  getAllTools,
  getEnabledTools,
  isToolEnabled,
  getCategories,
  getToolsByCategory,
  
  // Modifications
  setEnabledTools,
  enableTool,
  disableTool,
  enableAllTools,
  disableAllTools,
  
  // IPC
  registerIpcHandlers,
  
  // Broadcasting
  broadcastUpdate,
  
  // Constants
  ALL_INTERNAL_TOOLS,
  DEFAULT_ENABLED_TOOLS
};
