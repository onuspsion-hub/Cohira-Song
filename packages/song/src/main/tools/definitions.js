/**
 * @file Tool definitions and metadata.
 * @description Defines TOOL_DEFINITIONS array, truncateContent helper, and tool metadata.
 */

const { exec, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { codes, result, wrap } = require('../errorCodes');
const { logger } = require('../logger');
const globalStore = require('../globalStore');
const workspaces = require('../workspaces');
const codeview = require('../codeview');
const internalToolsState = require('../internalToolsState');
const mcpManager = require('../mcpManager');
const jsonRpcManager = require('../jsonRpcManager');

/**
 * Truncate content to prevent excessive output
 * @param {string} content - Content to truncate
 * @param {number} maxLength - Maximum length allowed
 * @returns {string} Truncated content with indicator
 */
function truncateContent(content, maxLength = 50000) {
  if (!content || typeof content !== 'string') return content || '';
  if (content.length <= maxLength) return content;
  
  // Truncate and add indicator
  return content.slice(0, maxLength) + `... [truncated - ${content.length} chars total]`;
}

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'shell',
      description: 'Run a shell command and return stdout + stderr. Defaults to the workspace working directory, or the user home if none is set. Relative cwd paths use that same base. Prefer non-interactive commands. Timeout 30s.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The shell command to execute.' },
          cwd:     { type: 'string', description: 'Working directory (optional).' }
        },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read the text content of a file. Returns the file contents as a string.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path, or path relative to the workspace working directory (user home if unset).' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'image_open',
      description: 'Open a local image in the workspace for viewing and, when vision is enabled, inspect it with the model. The image must be inside the workspace working directory.',
      strict: false,
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to a PNG, JPEG, GIF, or WebP image.' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write (or overwrite) a file with the given text content.\n\nIMPORTANT: If the file is currently open in a CodeView workspace (cv_open), use cv_write_file instead. Mixing shell file writes with CodeView causes the workspace and file to go out of sync.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          path:    { type: 'string', description: 'Absolute path, or path relative to the workspace working directory (user home if unset).' },
          content: { type: 'string', description: 'Text content to write.' }
        },
        required: ['path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and directories at a given path.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory to list, relative to the workspace working directory (user home if unset). Defaults to that directory.' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search for a pattern in files. Returns matching lines with filenames and line numbers.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          pattern:   { type: 'string',  description: 'Search pattern (regex supported).' },
          path:      { type: 'string',  description: 'File or directory to search, relative to the workspace working directory (user home if unset). Defaults to that directory.' },
          recursive: { type: 'boolean', description: 'Search subdirectories recursively.' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the public web in an isolated browser and return rendered result titles, URLs, and snippets. Prefer web_research for current facts, weather, news, prices, and other questions where the answer must be grounded in fetched source content.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search query to run.'
          },
          max_results: {
            type: 'integer',
            description: 'Maximum number of results to return. Defaults to 5; allowed range 1-10.'
          },
          timeout_ms: {
            type: 'integer',
            description: 'Search timeout in milliseconds. Defaults to 15000; maximum 30000.'
          }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_query',
      description: 'Open an http(s) URL in an isolated browser and return rendered, model-readable page text, title, description, status, and useful links. Use this for JavaScript-rendered sites, current web content, or inspection of a specific URL. Optional query terms return focused snippets from the page.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'The http:// or https:// URL to fetch.'
          },
          query: {
            type: 'string',
            description: 'Optional search terms used to return focused snippets from the fetched page.'
          },
          max_chars: {
            type: 'integer',
            description: 'Maximum page text characters to return. Defaults to 20000; allowed range 1000-50000.'
          },
          include_links: {
            type: 'boolean',
            description: 'Whether to include extracted links from the page. Defaults to true.'
          },
          timeout_ms: {
            type: 'integer',
            description: 'Request timeout in milliseconds. Defaults to 15000; maximum 30000.'
          }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_research',
      description: 'Search the public web in an isolated browser, render the most useful result pages, and return source-grounded current context with URLs. Prefer this for current facts, weather, news, prices, and general web lookup when the user did not provide a specific URL.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Research query to run.'
          },
          max_results: {
            type: 'integer',
            description: 'Maximum search results to inspect. Defaults to 5; allowed range 1-10.'
          },
          max_pages: {
            type: 'integer',
            description: 'Maximum result pages to fetch. Defaults to 2; allowed range 1-4.'
          },
          page_chars: {
            type: 'integer',
            description: 'Maximum characters to keep from each fetched page. Defaults to 8000; allowed range 2000-20000.'
          },
          timeout_ms: {
            type: 'integer',
            description: 'Per-navigation timeout in milliseconds. Defaults to 15000; maximum 30000.'
          }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'current_time',
      description: 'Return the current local system date, time, timezone, and ISO timestamp. Use this when the user asks for the current time, date, day, or local clock.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },

  {
    type: 'function',
    function: {
      name: 'turn_index',
      description: 'Browse concise summaries of conversation archive messages, including older or interrupted turns. Use the returned line numbers with turn_lookup for full content. Results are paginated by archive line.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          line_start: { type: 'integer', description: 'First archive line to inspect (0-based, default 0).' },
          limit: { type: 'integer', description: 'Number of archive lines to inspect (default 20, maximum 50).' },
          query: { type: 'string', description: 'Optional case-insensitive filter; pagination still advances through archive lines.' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'turn_lookup',
      description: 'Retrieve full messages from the conversation archive by line number. Use turn_index to find relevant lines, query to filter a range, and char_offset and char_limit to page through long messages. Character pages default to 512 characters and are limited to 4000.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          line_start: { type: 'integer', description: 'Inclusive start archive line (0-based).' },
          line_end:   { type: 'integer', description: 'Inclusive end archive line (defaults to line_start).' },
          query:      { type: 'string',  description: 'Optional filter string.' },
          char_offset: { type: 'integer', description: 'Starting character offset within each message (default 0).' },
          char_limit: { type: 'integer', description: 'Maximum characters per message (default 512, maximum 4000).' }
        },
        required: ['line_start']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'install_songtool',
      description: 'Install a packaged SONG tool (.songtool file) from a local path or a URL. After a successful install the tool is automatically activated so its UI appears in the tool window. Use this when the user asks to add, install, or set up a tool.\n\nParameters:\n  source : string - required. Either an absolute/relative path to a .songtool file, or an http(s):// URL to download one from.\n  launch : boolean - optional. If true, also launch the tool process after installing (defaults to false).\n\nReturns a summary with the installed toolId and assigned port.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'Local path to a .songtool file, or an http(s):// URL to download one from.' },
          launch: { type: 'boolean', description: 'If true, launch the tool process after installing. Defaults to false.' }
        },
        required: ['source']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'activate_tool',
      description: 'Activate an installed SONG tool and display its UI in the tool window. If the tool is not currently running, it is launched first. Works for any installed tool (webview or native). Use this when the user asks to open, show, switch to, or activate a tool.\n\nParameters:\n  tool_id : string - required. The tool identifier (e.g. "blender", "freecad", "go2tv").\n\nReturns the activation status and the tool\'s UI type.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          tool_id: { type: 'string', description: 'The tool identifier to activate (e.g. "blender", "freecad").' }
        },
        required: ['tool_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_songtool',
      description: 'Update an already-installed SONG tool in place from a local directory or .songtool package. Stops the running tool, copies the new files over the existing install, refreshes its manifest and JSON-RPC endpoint, and relaunches it. Use this when a tool\'s source has changed and the installed copy needs to be refreshed (install_songtool refuses to touch an already-installed tool).\n\nParameters:\n  source : string - required. Absolute/relative path to the tool\'s source directory or a .songtool package.\n  launch : boolean - optional. If true, relaunch the tool after updating (defaults to true).\n\nReturns a summary with the updated toolId and port.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'Local path to the tool source directory or a .songtool package.' },
          launch: { type: 'boolean', description: 'If true, relaunch the tool after updating. Defaults to true.' }
        },
        required: ['source']
      }
    }
  },
  // ============================================================
  // CodeView — Native code editor workspace tools
  // ============================================================
  {
    type: 'function',
    function: {
      name: 'cv_open',
      description: 'Open a file into a named CodeView workspace slot. Creates the file if it does not exist.\n\nUse this to begin editing a file. The name is a label you choose (e.g. "main", "config").\n\nReturns: success, name, path, lineCount.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name (your label for this file, e.g. "main", "config").' },
          path: { type: 'string', description: 'Absolute or relative path to the file to open.' }
        },
        required: ['name', 'path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_close',
      description: 'Close a CodeView workspace slot. Optionally save first.\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name to close.' },
          saveFirst: { type: 'boolean', description: 'If true, save the file before closing. Default: false.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_discard',
      description: 'Close a CodeView workspace slot, discarding any unsaved changes.\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name to discard.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_list_workspaces',
      description: 'List all open CodeView workspace slots.\n\nReturns: success, workspaces (array of names).',
      strict: false,
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_get_line',
      description: 'Get a single line from a CodeView workspace (0-based index).\n\nReturns: success, line, content.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number.' }
        },
        required: ['name', 'lineNum']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_get_lines',
      description: 'Get a range of lines from a CodeView workspace [start, end).\n\nReturns: success, lines (array of strings).',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          start: { type: 'integer', description: '0-based start line (inclusive).' },
          end: { type: 'integer', description: '0-based end line (exclusive). Omit for end of file.' }
        },
        required: ['name', 'start']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_set_line',
      description: 'Replace a line in a CodeView workspace (0-based index). Appends if out of range.\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number to replace.' },
          content: { type: 'string', description: 'New line content.' }
        },
        required: ['name', 'lineNum', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_insert_after',
      description: 'Insert new lines after the given line number in a CodeView workspace (0-based).\n\nThe content may contain multiple newline-separated lines; all of them will be inserted as separate lines.\n\nTo append at the end, use lineNum = lineCount - 1 or lineNum = lineCount.\n\nReturns: success and lineCount, or a descriptive error.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number to insert after.' },
          content: { type: 'string', description: 'Content to insert. Can be multiple lines separated by \\n.' }
        },
        required: ['name', 'lineNum', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_insert_before',
      description: 'Insert a new line before the given line number in a CodeView workspace (0-based).\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number to insert before.' },
          content: { type: 'string', description: 'Content of the new line.' }
        },
        required: ['name', 'lineNum', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_delete_line',
      description: 'Delete a line from a CodeView workspace (0-based index).\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number to delete.' }
        },
        required: ['name', 'lineNum']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_find',
      description: 'Search for a pattern in a CodeView workspace. Supports regex and case-insensitive search.\n\nReturns: success, results (array of {line, content, match}), count.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          pattern: { type: 'string', description: 'Search pattern (string or regex).' },
          regex: { type: 'boolean', description: 'If true, treat pattern as a regular expression. Default: false.' },
          caseSensitive: { type: 'boolean', description: 'If false, search case-insensitively. Default: true.' }
        },
        required: ['name', 'pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_replace',
      description: 'Replace text in a CodeView workspace. Supports regex and case-insensitive replacement.\n\nReturns: success, replacements (count).',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          oldStr: { type: 'string', description: 'Text to find (string or regex if regex=true).' },
          newStr: { type: 'string', description: 'Replacement text.' },
          regex: { type: 'boolean', description: 'If true, treat oldStr as a regular expression. Default: false.' },
          caseSensitive: { type: 'boolean', description: 'If false, replace case-insensitively. Default: true.' },
          limit: { type: 'integer', description: 'Maximum number of replacements. Omit for unlimited.' }
        },
        required: ['name', 'oldStr', 'newStr']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_get_content',
      description: 'Get the full content of a CodeView workspace as a string.\n\nReturns: success, content.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_get_diff',
      description: 'Get a unified diff of changes made in a CodeView workspace compared to the original file.\n\nReturns: success, diff, hasChanges.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_write_file',
      description: 'Write complete file content to a CodeView workspace, replacing EVERYTHING.\n\nCRITICAL: This REPLACES all existing workspace content. If you want to ADD content without losing what is already there, use cv_insert_after instead.\n\nIMPORTANT: This preserves ALL whitespace including leading/trailing spaces. Use this for full rewrites only.\n\nReturns: success, linesWritten.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          content: { type: 'string', description: 'Complete file content to write (all whitespace preserved).' }
        },
        required: ['name', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_apply_edit',
      description: 'Apply a precise surgical edit by replacing old_string with new_string in a CodeView workspace.\n\nSAFETY: old_string must appear exactly once in the file. If it appears more than once, the edit is rejected.\n\nUse this for targeted changes. For full rewrites, use cv_write_file instead.\n\nReturns: success, replacements OR error if old_string not found or not unique.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          oldString: { type: 'string', description: 'Exact text to find and replace (must be unique in the file).' },
          newString: { type: 'string', description: 'Replacement text.' }
        },
        required: ['name', 'oldString', 'newString']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_get_context',
      description: 'Get context around a specific line in a CodeView workspace, with surrounding lines and line numbers.\n\nThe target line is marked with ">>>" for easy identification.\n\nReturns: success, targetLine, startLine, endLine, context (formatted string), lines (array).',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          lineNum: { type: 'integer', description: '0-based line number to get context around.' },
          radius: { type: 'integer', description: 'Number of surrounding lines on each side. Default: 5.' }
        },
        required: ['name', 'lineNum']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_save',
      description: 'Save a CodeView workspace to disk (atomic write: temp file then rename).\n\nReturns: success, path.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' },
          savePath: { type: 'string', description: 'Optional: save to a different path than the original.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_reset',
      description: 'Reset a CodeView workspace to its original content, discarding all changes.\n\nReturns: success.',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cv_info',
      description: 'Get info about a CodeView workspace (or all workspaces if name is omitted).\n\nReturns: success, name, path, lineCount, modified (for single) OR workspaces (for all).',
      strict: false,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workspace slot name. Omit to get info on all workspaces.' }
        },
        required: []
      }
    }
  },
];

// ============================================================
// JSON-RPC TOOL DEFINITIONS (dynamic)
// ============================================================

/**
 * Generate OpenAI-compatible tool definitions from discovered JSON-RPC methods.
 * @returns {Array<Object>} JSON-RPC tool definitions
 */
function generateJsonRpcToolDefinitions() {
  try {
    const jsonRpcTools = jsonRpcManager.getAllTools();
    return jsonRpcTools.map(tool => ({
      type: 'function',
      function: {
        name: tool.songToolName,
        description: `[JSON-RPC: ${tool.endpointId}] ${tool.description || tool.methodName}`,
        strict: false,
        parameters: tool.schema || {
          type: 'object',
          properties: {},
          required: []
        }
      }
    }));
  } catch (err) {
    logger.warn({ err: err.message }, '[ToolDefinitions] Failed to generate JSON-RPC tool definitions');
    return [];
  }
}

// ============================================================
// MCP TOOL DEFINITIONS (dynamic)
// ============================================================

/**
 * Generate OpenAI-compatible tool definitions from discovered MCP tools.
 * @returns {Array<Object>} MCP tool definitions
 */
function generateMcpToolDefinitions() {
  try {
    const mcpTools = mcpManager.getAllTools();
    return mcpTools.map(tool => ({
      type: 'function',
      function: {
        name: tool.songToolName,
        description: `[MCP Server: ${tool.serverId}] ${tool.description || tool.name}`,
        strict: false,
        parameters: tool.inputSchema || {
          type: 'object',
          properties: {},
          required: []
        }
      }
    }));
  } catch (err) {
    logger.warn({ err: err.message }, '[ToolDefinitions] Failed to generate MCP tool definitions');
    return [];
  }
}

/**
 * Get all tool definitions including static, MCP, and JSON-RPC tools.
 * @returns {Array<Object>}
 */
function getAllToolDefinitions() {
  return [...TOOL_DEFINITIONS, ...generateMcpToolDefinitions(), ...generateJsonRpcToolDefinitions()];
}

// ============================================================
// TOOL EXECUTOR
// ============================================================

module.exports = {
  TOOL_DEFINITIONS,
  getAllToolDefinitions,
  truncateContent
};
