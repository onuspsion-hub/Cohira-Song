/**
 * @file Tool execution dispatcher.
 * @description Routes tool calls to individual tool handlers (shell, read_file, write_file, etc.).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { logger } = require('../logger');
const { waitForAbort } = require('../cancellation');
const { runManagedCommand } = require('../processLifecycle');
const workspaces = require('../workspaces');
const codeview = require('../codeview');
const mcpManager = require('../mcpManager');
const jsonRpcManager = require('../jsonRpcManager');
const { toolWebSearch, toolWebResearch, toolWebQuery } = require('./webQueryTool');
const { toolInstallSongtool, toolUpdateSongtool, toolActivateTool } = require('./toolInstallTool');
const {
  toolCvOpen,
  toolCvClose,
  toolCvDiscard,
  toolCvListWorkspaces,
  toolCvGetLine,
  toolCvGetLines,
  toolCvSetLine,
  toolCvInsertAfter,
  toolCvInsertBefore,
  toolCvDeleteLine,
  toolCvFind,
  toolCvReplace,
  toolCvGetContent,
  toolCvGetDiff,
  toolCvWriteFile,
  toolCvApplyEdit,
  toolCvGetContext,
  toolCvSave,
  toolCvReset,
  toolCvInfo
} = require('./codeviewTools');

async function executeTool(name, args, toolContext) {
  try {
    toolContext?.signal?.throwIfAborted();
    // Handle MCP-prefixed tool calls
    if (name.startsWith('mcp_')) {
      return await waitForAbort(executeMcpTool(name, args, toolContext), toolContext?.signal);
    }

    // Handle JSON-RPC-prefixed tool calls
    if (name.startsWith('jsonrpc_')) {
      return await waitForAbort(executeJsonRpcTool(name, args, toolContext), toolContext?.signal);
    }

    switch (name) {
      case 'shell':     return await toolShell(args, toolContext);
      case 'read_file': return await toolReadFile(args, toolContext);
      case 'image_open':
        if (!toolContext?.openImage) throw new Error('Image viewing is unavailable in this context.');
        return await toolContext.openImage(args.path);
      case 'write_file':return await toolWriteFile(args, toolContext);
      case 'list_dir':  return await toolListDir(args, toolContext);
      case 'grep':                  return await toolGrep(args, toolContext);
      case 'web_search':            return await toolWebSearch(args, toolContext);
      case 'web_research':          return await toolWebResearch(args, toolContext);
      case 'web_query':             return await toolWebQuery(args, toolContext);
      case 'current_time':          return toolCurrentTime();
      case 'turn_index':            return toolTurnIndex(args, toolContext);
      case 'turn_lookup':           return await toolTurnLookup(args, toolContext);
      case 'install_songtool':      return await toolInstallSongtool(args);
      case 'update_songtool':       return await toolUpdateSongtool(args);
      case 'activate_tool':         return await toolActivateTool(args);
      // CodeView tools
      case 'cv_open':               return toolCvOpen(args);
      case 'cv_close':              return toolCvClose(args);
      case 'cv_discard':            return toolCvDiscard(args);
      case 'cv_list_workspaces':    return toolCvListWorkspaces(args);
      case 'cv_get_line':           return toolCvGetLine(args);
      case 'cv_get_lines':          return toolCvGetLines(args);
      case 'cv_set_line':           return toolCvSetLine(args);
      case 'cv_insert_after':       return toolCvInsertAfter(args);
      case 'cv_insert_before':      return toolCvInsertBefore(args);
      case 'cv_delete_line':        return toolCvDeleteLine(args);
      case 'cv_find':               return toolCvFind(args);
      case 'cv_replace':            return toolCvReplace(args);
      case 'cv_get_content':        return toolCvGetContent(args);
      case 'cv_get_diff':           return toolCvGetDiff(args);
      case 'cv_write_file':         return toolCvWriteFile(args);
      case 'cv_apply_edit':         return toolCvApplyEdit(args);
      case 'cv_get_context':        return toolCvGetContext(args);
      case 'cv_save':               return toolCvSave(args);
      case 'cv_reset':              return toolCvReset(args);
      case 'cv_info':               return toolCvInfo(args);
      default:                      return `Error: Unknown tool "${name}"`;
    }
   } catch (err) {
     toolContext?.signal?.throwIfAborted();
     if (err.name === 'AbortError') throw err;
     logger.error({ err: err.message, tool: name }, '[ToolExecutor] Execution error');
     return `Error executing tool '${name}': ${err.message || String(err)}`;
   }
}

function toolCurrentTime() {
  const now = new Date();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  const localTime = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full',
    timeStyle: 'long',
    timeZone
  }).format(now);
  return [
    'Current local system time:',
    `Time zone: ${timeZone}`,
    `Local time: ${localTime}`,
    `ISO timestamp: ${now.toISOString()}`
  ].join('\n');
}

/**
 * Execute an MCP tool by parsing the prefixed name.
 * Format: mcp_{serverId}_{toolName}
 */
async function executeMcpTool(prefixedName, args, toolContext) {
  const prefix = 'mcp_';
  const rest = prefixedName.slice(prefix.length);
  const firstUnderscore = rest.indexOf('_');
  if (firstUnderscore === -1) {
    return `Error: Invalid MCP tool name "${prefixedName}"`;
  }

  const serverId = rest.slice(0, firstUnderscore);
  const toolName = rest.slice(firstUnderscore + 1);

  if (!serverId || !toolName) {
    return `Error: Invalid MCP tool name "${prefixedName}"`;
  }

  logger.info({ serverId, toolName, args }, '[ToolExecutor] Executing MCP tool');

  const result = await mcpManager.executeTool(serverId, toolName, args, { signal: toolContext?.signal });
  if (!result.success) {
    return `Error: MCP tool "${toolName}" on server "${serverId}" failed: ${result.error}`;
  }
  return result.result;
}

/**
 * Execute a JSON-RPC tool by parsing the prefixed name.
 * Format: jsonrpc_{endpointId}__{methodName}
 */
async function executeJsonRpcTool(prefixedName, args, toolContext) {
  const prefix = 'jsonrpc_';
  const rest = prefixedName.slice(prefix.length);
  const sepIdx = rest.indexOf('__');
  if (sepIdx === -1) {
    return `Error: Invalid JSON-RPC tool name "${prefixedName}"`;
  }

  const endpointId = rest.slice(0, sepIdx);
  const methodName = rest.slice(sepIdx + 2);

  if (!endpointId || !methodName) {
    return `Error: Invalid JSON-RPC tool name "${prefixedName}"`;
  }

  logger.info({ endpointId, methodName, args }, '[ToolExecutor] Executing JSON-RPC tool');

  const result = await jsonRpcManager.executeTool(endpointId, methodName, args, { signal: toolContext?.signal });
  if (!result.success) {
    return `Error: JSON-RPC tool "${methodName}" on endpoint "${endpointId}" failed: ${result.error}`;
  }
  return result.result;
}

function resolveToolPath(target, toolContext) {
  const baseDir = toolContext?.workingDir || os.homedir();
  if (!baseDir) throw new Error('No workspace or home directory is available');
  return path.resolve(baseDir, target || '.');
}

function toolShell({ command, cwd }, toolContext) {
   if (!command || typeof command !== 'string') {
     return Promise.resolve('Error: "command" argument is required and must be a string');
   }
   return new Promise((resolve, reject) => {
     const opts = { timeout: 30000, maxBuffer: 1024 * 1024, signal: toolContext?.signal, shell: true };
    opts.cwd = resolveToolPath(cwd, toolContext);
    runManagedCommand(command, [], opts).then(({ error: err, stdout, stderr }) => {
      const out = [];
      if (stdout) {
        out.push(stdout.trimEnd());
      }
      if (stderr) {
        out.push(`[stderr]\n${stderr.trimEnd()}`);
      }
      if (err && !stdout && !stderr) out.push(`Exit code ${err.code}: ${err.message}`);
      resolve(out.join('\n') || '(no output)');
    }, reject);
  });
}

async function toolReadFile({ path: filePath }, toolContext) {
  if (!filePath) return 'Error: "path" is required';
  const abs = resolveToolPath(filePath, toolContext);

  // Warn if file is tracked by an open CodeView workspace
  const wsInfo = codeview.cv_info();
  if (wsInfo && wsInfo.success && wsInfo.workspaces) {
    const tracked = wsInfo.workspaces.find(ws => ws.path && path.resolve(ws.path) === abs);
    if (tracked) {
      return `Warning: This file is open in CodeView workspace "${tracked.name}". Use cv_get_content("${tracked.name}") or cv_get_lines("${tracked.name}", ...) instead of read_file to see the workspace state (which may differ from disk).`;
    }
  }

  const content = fs.readFileSync(abs, 'utf8');
  return content;
}

async function toolWriteFile({ path: filePath, content }, toolContext) {
  if (!filePath) return 'Error: "path" is required';
  if (content === undefined) return 'Error: "content" is required';
  const abs = resolveToolPath(filePath, toolContext);

  // Block writes to files tracked by open CodeView workspaces
  const wsInfo = codeview.cv_info();
  if (wsInfo && wsInfo.success && wsInfo.workspaces) {
    const tracked = wsInfo.workspaces.find(ws => ws.path && path.resolve(ws.path) === abs);
    if (tracked) {
      return `Error: This file is open in CodeView workspace "${tracked.name}". Use cv_write_file("${tracked.name}", content) instead of write_file to keep the workspace in sync.`;
    }
  }

  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return `Written ${content.length} chars to ${abs}`;
}

async function toolListDir({ path: dirPath = '.' }, toolContext) {
  if (!dirPath) return 'Error: "path" is required';
  const abs = resolveToolPath(dirPath, toolContext);
  const entries = fs.readdirSync(abs, { withFileTypes: true });
  const lines = entries.map(e => (e.isDirectory() ? `${e.name}/` : e.name));
  let result = lines.join('\n') || '(empty)';
  return result;
}

function toolGrep({ pattern, path: searchPath = '.', recursive = true }, toolContext) {
  if (!pattern || typeof pattern !== 'string') {
    return Promise.resolve('Error: "pattern" argument is required and must be a string');
  }
  const target = resolveToolPath(searchPath, toolContext);

  return new Promise((resolve, reject) => {
    const args = [
      '-n',
      '-E',
      '-I',
      '--exclude-dir=.git',
      '--exclude-dir=node_modules',
      '--exclude-dir=__pycache__',
      '--exclude-dir=.venv',
      '--exclude-dir=venv',
      '--exclude-dir=dist',
      '--exclude-dir=build'
    ];
    if (recursive) args.push('-r');
    args.push('--', pattern, target);

    runManagedCommand('grep', args, { maxBuffer: 512 * 1024, timeout: 15000, signal: toolContext?.signal }).then(({ error: err, stdout, stderr }) => {
      // grep exits with code 1 when no lines match (normal, not an error);
      // code >= 2 or killed/maxBuffer signals an actual failure.
      if (err && err.code !== 1) {
        const parts = [];
        if (stdout) parts.push(stdout.trimEnd());
        if (stderr) parts.push(`[stderr]\n${stderr.trimEnd()}`);
        if (err.killed) {
          parts.push('Error: grep timed out after 15s (narrow the path or pattern)');
        } else if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          parts.push('Error: grep output exceeded 512KB buffer (narrow the path or pattern)');
        } else {
          parts.push(`Error (exit ${err.code}): ${err.message}`);
        }
        return resolve(parts.join('\n'));
      }
      if (stderr) {
        return resolve(`[stderr]\n${stderr.trimEnd()}`);
      }
      if (!stdout) {
        return resolve('(no matches)');
      }
      resolve(stdout.trimEnd());
    }, reject);
  });
}
function toolTurnIndex({ line_start, limit, query } = {}, toolContext) {
  const workspaceId = toolContext?.workspaceId;
  if (!workspaceId) return 'Error: No active workspace context.';
  const history = workspaces.getChatHistory(workspaceId, null, 0, { includeHidden: true });
  if (!history.length) return 'Archive is empty.';
  const startValue = Number(line_start);
  const limitValue = Number(limit);
  const start = Number.isFinite(startValue) ? Math.max(0, Math.floor(startValue)) : 0;
  const pageSize = Number.isFinite(limitValue) && limitValue > 0 ? Math.max(1, Math.min(50, Math.floor(limitValue))) : 20;
  if (start >= history.length) return `Archive only has ${history.length} lines. Start line ${start} is out of range.`;
  const end = Math.min(history.length, start + pageSize);
  const filter = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const { summarizeArchiveMessage } = require('../conversationSummarizer');
  const entries = history.slice(start, end).map((message, index) => ({ message, line: start + index }))
    .filter(({ message }) => !filter || JSON.stringify(message).toLowerCase().includes(filter))
    .map(({ message, line }) => `[Line ${line}] ${summarizeArchiveMessage(message)}`);
  return [`Archive lines ${start}-${end - 1} of ${history.length}.`, ...entries,
    entries.length ? '' : 'No messages matched this page.',
    end < history.length ? `Next page: turn_index(line_start=${end}).` : 'End of archive.',
    'Use turn_lookup with the line numbers for full content.'
  ].filter(Boolean).join('\n');
}

async function toolTurnLookup({ line_start, line_end, query, char_offset, char_limit }, toolContext) {
  const workspaceId = toolContext?.workspaceId;
  if (!workspaceId) {
    return 'Error: No active workspace context.';
  }

  const start = Math.max(0, Number(line_start) || 0);
  const end   = Math.max(start, Number(line_end ?? line_start) || start);
  const offset = Math.max(0, Math.floor(Number(char_offset) || 0));
  const limit = Math.min(4000, Math.max(1, Math.floor(Number(char_limit) || 512)));

  // Read the raw archive (append-only coordinate space). Summary line numbers
  // reference indices into this raw archive, so we must NOT filter hidden tool
  // messages here — filtering would shift the line numbers.
  const fullHistory = workspaces.getChatHistory(workspaceId, null, 0, { includeHidden: true });
  if (!fullHistory || !fullHistory.length) {
    return 'Archive is empty.';
  }

  if (start >= fullHistory.length) {
    return `Archive only has ${fullHistory.length} lines. Start line ${start} is out of range.`;
  }

  const slice = fullHistory.slice(start, end + 1).map((message, index) => ({ message, line: start + index }));
  let results = slice;
  if (query && typeof query === 'string' && query.trim()) {
    const q = query.toLowerCase();
    results = slice.filter(({ message }) =>
      String(message.content).toLowerCase().includes(q) ||
      String(message.role).toLowerCase().includes(q)
    );
  }

  if (results.length === 0) {
    return `No messages matched ${query ? 'query "' + query + '"' : 'line range'} for lines ${start}-${end}.`;
  }

  return results
    .map(({ message: m, line: lineNum }) => {
      const roleTag = m.role === 'system' ? '[System]' : m.role === 'user' ? '[User]' : m.role === 'assistant' ? '[Assistant]' : '[Tool]';
      const content = String(m.content);
      const pageStart = Math.min(offset, content.length);
      const snippet = content.slice(pageStart, pageStart + limit);
      const range = offset > 0 || content.length > limit
        ? ` [chars ${pageStart}-${Math.min(pageStart + limit, content.length)} of ${content.length}]`
        : '';
      return `[Line ${lineNum}] ${roleTag} ${snippet}${range}`;
    })
    .join('\n');
}

// ============================================================
// CodeView Tool Handlers
// ============================================================

module.exports = { executeTool };
