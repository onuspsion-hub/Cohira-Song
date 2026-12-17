/**
 * @file CodeView tool handlers.
 * @description Wraps codeview operations into tool-callable functions with formatted results.
 */

const codeview = require('../codeview');

function formatResult(result) {
  // Convert the result object into a readable string
  if (result && result.error) {
    return `Error: ${result.error}`;
  }
  if (result && result.success !== undefined) {
    const parts = [];
    if (result.success) {
      parts.push('OK');
    } else {
      parts.push('FAILED');
    }
    // Add other useful fields
    if (result.name) parts.push(`name: ${result.name}`);
    if (result.path) parts.push(`path: ${result.path}`);
    if (result.lineCount !== undefined) parts.push(`lineCount: ${result.lineCount}`);
    if (result.line !== undefined) parts.push(`line: ${result.line}`);
    if (result.content !== undefined) parts.push(`content: ${result.content}`);
    if (result.lines) parts.push(`lines: ${JSON.stringify(result.lines)}`);
    if (result.results) parts.push(`results: ${JSON.stringify(result.results)}`);
    if (result.count !== undefined) parts.push(`count: ${result.count}`);
    if (result.replacements !== undefined) parts.push(`replacements: ${result.replacements}`);
    if (result.linesWritten !== undefined) parts.push(`linesWritten: ${result.linesWritten}`);
    if (result.diff !== undefined) parts.push(`diff:\n${result.diff}`);
    if (result.hasChanges !== undefined) parts.push(`hasChanges: ${result.hasChanges}`);
    if (result.context !== undefined) parts.push(`context:\n${result.context}`);
    if (result.targetLine !== undefined) parts.push(`targetLine: ${result.targetLine}`);
    if (result.startLine !== undefined) parts.push(`startLine: ${result.startLine}`);
    if (result.endLine !== undefined) parts.push(`endLine: ${result.endLine}`);
    if (result.modified !== undefined) parts.push(`modified: ${result.modified}`);
    if (result.workspaces) parts.push(`workspaces: ${JSON.stringify(result.workspaces)}`);
    return parts.join('\n');
  }
  return String(result);
}

function toolCvOpen({ name, path: filePath }) {
  if (!name) return 'Error: "name" is required (workspace slot label)';
  if (!filePath) return 'Error: "path" is required (file path to open)';
  return formatResult(codeview.cv_open(name, filePath));
}

function toolCvClose({ name, saveFirst }) {
  if (!name) return 'Error: "name" is required';
  return formatResult(codeview.cv_close(name, { saveFirst: saveFirst || false }));
}

function toolCvDiscard({ name }) {
  if (!name) return 'Error: "name" is required';
  return formatResult(codeview.cv_discard(name));
}

function toolCvListWorkspaces() {
  return formatResult(codeview.cv_list_workspaces());
}

function toolCvGetLine({ name, lineNum }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  return formatResult(codeview.cv_get_line(name, lineNum));
}

function toolCvGetLines({ name, start, end }) {
  if (!name) return 'Error: "name" is required';
  if (start === undefined || start === null) return 'Error: "start" is required';
  return formatResult(codeview.cv_get_lines(name, start, end));
}

function toolCvSetLine({ name, lineNum, content }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  if (content === undefined) return 'Error: "content" is required';
  return formatResult(codeview.cv_set_line(name, lineNum, content));
}

function toolCvInsertAfter({ name, lineNum, content }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  if (content === undefined) return 'Error: "content" is required';
  return formatResult(codeview.cv_insert_after(name, lineNum, content));
}

function toolCvInsertBefore({ name, lineNum, content }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  if (content === undefined) return 'Error: "content" is required';
  return formatResult(codeview.cv_insert_before(name, lineNum, content));
}

function toolCvDeleteLine({ name, lineNum }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  return formatResult(codeview.cv_delete_line(name, lineNum));
}

function toolCvFind({ name, pattern, regex, caseSensitive }) {
  if (!name) return 'Error: "name" is required';
  if (!pattern) return 'Error: "pattern" is required';
  return formatResult(codeview.cv_find(name, pattern, {
    regex: regex || false,
    caseSensitive: caseSensitive !== false
  }));
}

function toolCvReplace({ name, oldStr, newStr, regex, caseSensitive, limit }) {
  if (!name) return 'Error: "name" is required';
  if (!oldStr) return 'Error: "oldStr" is required';
  if (newStr === undefined) return 'Error: "newStr" is required';
  return formatResult(codeview.cv_replace(name, oldStr, newStr, {
    regex: regex || false,
    caseSensitive: caseSensitive !== false,
    limit: limit !== undefined ? limit : null
  }));
}

function toolCvGetContent({ name }) {
  if (!name) return 'Error: "name" is required';
  const result = codeview.cv_get_content(name);
  if (result && result.error) return `Error: ${result.error}`;
  if (result && result.content !== undefined) {
    return result.content;
  }
  return formatResult(result);
}

async function toolCvGetDiff({ name }) {
  if (!name) return 'Error: "name" is required';
  const result = await codeview.cv_get_diff(name);
  if (result && result.error) return `Error: ${result.error}`;
  return formatResult(result);
}

function toolCvWriteFile({ name, content }) {
  if (!name) return 'Error: "name" is required';
  if (content === undefined) return 'Error: "content" is required';
  return formatResult(codeview.cv_write_file(name, content));
}

function toolCvApplyEdit({ name, oldString, newString }) {
  if (!name) return 'Error: "name" is required';
  if (!oldString) return 'Error: "oldString" is required';
  if (newString === undefined) return 'Error: "newString" is required';
  return formatResult(codeview.cv_apply_edit(name, oldString, newString));
}

function toolCvGetContext({ name, lineNum, radius }) {
  if (!name) return 'Error: "name" is required';
  if (lineNum === undefined || lineNum === null) return 'Error: "lineNum" is required';
  return formatResult(codeview.cv_get_context(name, lineNum, {
    radius: radius || 5
  }));
}

function toolCvSave({ name, savePath }) {
  if (!name) return 'Error: "name" is required';
  return formatResult(codeview.cv_save(name, savePath));
}

function toolCvReset({ name }) {
  if (!name) return 'Error: "name" is required';
  return formatResult(codeview.cv_reset(name));
}

function toolCvInfo({ name }) {
  return formatResult(codeview.cv_info(name));
}

// ============================================================
// Uses a text-based Think/Action/Observation pattern.
// IMPORTANT FORMAT REQUIREMENTS:
//   Thought: <your reasoning>
//   Action: <tool_name>
//   Input: <JSON object with arguments>
//
// After each action, an Observation with the tool result will be provided.
// When done, output:
//   Final Answer: <your response>
//
// NOTE: Action and Input can be on the same line or separate lines.
//
// EXAMPLES OF CORRECT FORMAT:
//
// Example 1 - Multi-line:
//   Thought: I need to check if port 7332 is open.
//   Action: shell
//   Input: {"command": "nc -zv localhost 7332"}
//
// Example 2 - Single line:
//   Thought: List the current directory.
//   Action: list_dir Input: {"path": "."}
//
// AVAILABLE TOOLS:
// - shell(command, cwd?)          Run a shell command → Input: {"command": "ls -la"}
// - read_file(path)               Read a file → Input: {"path": "/file.txt"}
// - write_file(path, content)     Write a file → Input: {"path": "/file.txt", "content": "text"}
// - list_dir(path?)               List directory → Input: {"path": "."}
// - grep(pattern, path?, recursive?) Search files → Input: {"pattern": "error", "path": ".", "recursive": true}
//
// CRITICAL RULES:
// JSON-RPC tools: call jsonrpc_discover(endpoint_id) first, then jsonrpc_execute(endpoint_id, method, args).
// Never guess endpoint_ids, method names, or arguments.

// - Input MUST be valid JSON with double quotes
// - Keys and string values MUST be wrapped in double quotes
// - Example: {"command": "ls"} ✓   {command: "ls"} ✗
// - Do NOT fabricate Observation results

module.exports = {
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
};
