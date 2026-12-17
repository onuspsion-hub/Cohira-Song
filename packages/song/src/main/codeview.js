/**
 * @file CodeView — Full-featured AI code editor workspace (native).
 * @description Pure JavaScript implementation — no Python, no TCP bridge.
 * Named workspace slots for multiple files with in-memory tracking.
 */

// ============================================================
// Features:
//   - Named workspace slots for multiple files
//   - Line-based read/write operations
//   - Full file write preserving all whitespace (write_file)
//   - Precise search-and-replace edits (apply_edit)
//   - Context-aware navigation (get_context)
//   - Search and replace with regex support
//   - Diff preview before saving
//   - Atomic save operations
//   - Thread-safe operations
//
// Preferred Operations:
//   - write_file: For writing new files or complete rewrites (preserves all whitespace)
//   - apply_edit: For surgical edits (requires unique match for safety)
//   - get_context: For viewing context before editing

const fs = require('fs');
const path = require('path');
const { createTwoFilesPatch } = require('diff');
const { logger } = require('./logger');
const eventBus = require('./eventBus');

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.csv', '.tsv', '.log', '.json', '.yaml', '.yml', '.toml', '.xml', '.cfg', '.ini', '.conf',
  '.py', '.js', '.ts', '.jsx', '.tsx', '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.sh', '.bash', '.zsh', '.fish', '.rb', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.hpp',
  '.cs', '.swift', '.kt', '.scala', '.r', '.lua', '.sql', '.graphql', '.proto',
  '.dockerfile', '.cmake', '.gradle',
  '.properties', '.plist', '.bat', '.cmd', '.ps1', '.vbs', '.ahk'
]);
const SUPPORTED_TEXT_FILENAMES = new Set([
  '.env', '.gitignore', '.editorconfig', 'dockerfile', 'makefile', 'cmakelists.txt', 'license'
]);

function isSupportedTextFile(filePath) {
  const fileName = path.basename(filePath).toLowerCase();
  return SUPPORTED_TEXT_EXTENSIONS.has(path.extname(fileName)) ||
    SUPPORTED_TEXT_FILENAMES.has(fileName) ||
    fileName.startsWith('.env.');
}

// Emit a 'codeview-changed' event whenever a workspace is opened, closed, or
// mutated. The orchestrator listens and pushes to the CodeView viewer tool.
function _emitChange() {
  try {
    eventBus.emit('codeview-changed');
  } catch (_) { /* eventBus may not be ready in some test contexts */ }
}

// ============================================================
// CodeView — In-memory workspace for a single file
// ============================================================

class CodeView {
  constructor(filePath) {
    this._path = filePath;
    this._lines = [];
    this._originalLines = [];
    this._modified = false;

    if (filePath) {
      this._loadFromDisk(filePath);
    }
  }

  _loadFromDisk(filePath) {
    const content = fs.readFileSync(filePath, 'utf8');

    // Split preserving line endings (JS equivalent of Python's splitlines(keepends=True))
    this._lines = this._splitlines(content);
    // Normalize: ensure each line ends with newline except possibly last
    this._lines = this._normalizeLines(this._lines, content);

    this._originalLines = this._lines.slice();
    this._modified = false;
  }

  /**
   * JS equivalent of Python's str.splitlines(keepends=True)
   * Splits on \r\n, \r, \n while keeping the line endings.
   */
  _splitlines(content) {
    const lines = [];
    let i = 0;
    while (i < content.length) {
      let lineEnd = content.length;
      for (let j = i; j < content.length; j++) {
        const ch = content[j];
        if (ch === '\r') {
          if (j + 1 < content.length && content[j + 1] === '\n') {
            lineEnd = j + 2; // \r\n
          } else {
            lineEnd = j + 1; // \r
          }
          break;
        } else if (ch === '\n') {
          lineEnd = j + 1; // \n
          break;
        }
      }
      lines.push(content.substring(i, lineEnd));
      i = lineEnd;
    }
    // If content is empty, return empty array
    if (lines.length === 0 && content.length === 0) {
      return [];
    }
    return lines;
  }

  _normalizeLines(lines, original) {
    const result = [];
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (!line.endsWith('\n')) {
        // Add newline unless it is the last line and original did not have trailing newline
        if (i < lines.length - 1) {
          result.push(line + '\n');
        } else if (original.endsWith('\n')) {
          result.push(line + '\n');
        } else {
          result.push(line);
        }
      } else {
        result.push(line);
      }
    }
    return result;
  }

  getLine(lineNum) {
    if (lineNum >= 0 && lineNum < this._lines.length) {
      return this._lines[lineNum];
    }
    return '';
  }

  getLines(start, end) {
    if (end === undefined || end === null) {
      end = this._lines.length;
    }
    return this._lines.slice(start, end);
  }

  _linesFromInsertedContent(content) {
    const text = String(content ?? '');
    if (text.length === 0) return ['\n'];
    return this._normalizeLines(this._splitlines(text), text);
  }

  setLine(lineNum, content) {
    if (lineNum < 0) return false;
    while (this._lines.length <= lineNum) {
      this._lines.push('');
    }
    // Ensure line ends with newline unless it is the last line
    if (lineNum < this._lines.length - 1 && !content.endsWith('\n')) {
      content = content + '\n';
    }
    this._lines[lineNum] = content;
    this._modified = true;
    return true;
  }

  insertAfter(lineNum, content) {
    if (lineNum < 0) return false;
    const newLines = this._linesFromInsertedContent(content);
    if (newLines.length === 0) return false;
    let insertAt = lineNum + 1;
    if (this._lines.length === 0) {
      insertAt = 0;
    } else if (lineNum === this._lines.length) {
      // Tolerate callers that use lineCount as "append after the last line".
      insertAt = this._lines.length;
    } else if (lineNum >= this._lines.length) {
      return false;
    }
    this._lines.splice(insertAt, 0, ...newLines);
    this._modified = true;
    return true;
  }

  insertBefore(lineNum, content) {
    if (lineNum < 0 || lineNum > this._lines.length) return false;
    const newLines = this._linesFromInsertedContent(content);
    if (newLines.length === 0) return false;
    this._lines.splice(lineNum, 0, ...newLines);
    this._modified = true;
    return true;
  }

  deleteLine(lineNum) {
    if (lineNum >= 0 && lineNum < this._lines.length) {
      this._lines.splice(lineNum, 1);
      this._modified = true;
      return true;
    }
    return false;
  }

  deleteLines(start, end) {
    if (start < 0 || end > this._lines.length || start >= end) return false;
    this._lines.splice(start, end - start);
    this._modified = true;
    return true;
  }

  find(pattern, { regex = false, caseSensitive = true } = {}) {
    const results = [];
    const flags = caseSensitive ? undefined : 'i';

    for (let i = 0; i < this._lines.length; i++) {
      let match;
      if (regex) {
        try {
          const re = new RegExp(pattern, flags);
          match = re.exec(this._lines[i]);
        } catch (e) {
          return [{ error: `Invalid regex: ${e.message}` }];
        }
      } else {
        const searchLine = caseSensitive ? this._lines[i] : this._lines[i].toLowerCase();
        const searchPattern = caseSensitive ? pattern : pattern.toLowerCase();
        const idx = searchLine.indexOf(searchPattern);
        if (idx >= 0) {
          match = { group: this._lines[i].substring(idx, idx + pattern.length) };
        }
      }

      if (match) {
        results.push({
          line: i,
          content: this._lines[i].replace(/\n$/, ''),
          match: match.group
        });
      }
    }

    return results;
  }

  replace(oldStr, newStr, { regex = false, caseSensitive = true, limit = null } = {}) {
    let count = 0;
    const flags = caseSensitive ? undefined : 'gi';

    if (regex) {
      try {
        const re = new RegExp(oldStr, flags);
        for (let i = 0; i < this._lines.length; i++) {
          if (limit !== null && count >= limit) break;
          let newLine, n;
          if (caseSensitive) {
            const re2 = new RegExp(oldStr, 'g');
            newLine = this._lines[i].replace(re2, newStr);
            n = (this._lines[i].match(re2) || []).length;
          } else {
            newLine = this._lines[i].replace(re, newStr);
            n = (this._lines[i].match(re) || []).length;
          }
          if (n > 0) {
            this._lines[i] = newLine;
            count += n;
          }
        }
      } catch (e) {
        return { error: `Invalid regex: ${e.message}` };
      }
    } else {
      for (let i = 0; i < this._lines.length; i++) {
        if (limit !== null && count >= limit) break;
        if (caseSensitive) {
          const escaped = oldStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(escaped, 'g');
          const newLine = this._lines[i].replace(re, newStr);
          if (newLine !== this._lines[i]) {
            const n = this._lines[i].split(oldStr).length - 1;
            this._lines[i] = newLine;
            count += n;
          }
        } else {
          const lowerLine = this._lines[i].toLowerCase();
          const lowerOld = oldStr.toLowerCase();
          const idx = lowerLine.indexOf(lowerOld);
          if (idx >= 0) {
            this._lines[i] = this._lines[i].substring(0, idx) + newStr + this._lines[i].substring(idx + oldStr.length);
            count += 1;
          }
        }
      }
    }

    if (count > 0) this._modified = true;
    return count;
  }

  getContent() {
    return this._lines.join('');
  }

  async diff() {
    const original = this._originalLines.join('');
    const current = this._lines.join('');
    if (original === current) return '';
    const name = this._path || 'file';
    return createTwoFilesPatch(`${name} (original)`, `${name} (modified)`, original, current);
  }

  save(savePath) {
    const targetPath = savePath || this._path;
    if (!targetPath) return false;

    const absPath = path.resolve(targetPath);
    const tempPath = absPath + '.tmp';

    try {
      // Ensure parent directory exists
      fs.mkdirSync(path.dirname(absPath), { recursive: true });

      // Write atomically: temp file then rename
      fs.writeFileSync(tempPath, this.getContent(), 'utf8');
      fs.renameSync(tempPath, absPath);

      this._originalLines = this._lines.slice();
      this._modified = false;
      return true;
    } catch (e) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
      return false;
    }
  }

  reset() {
    this._lines = this._originalLines.slice();
    this._modified = false;
  }

  isModified() {
    return this._modified;
  }

  lineCount() {
    return this._lines.length;
  }

  writeContent(content) {
    // Write complete file content, replacing entire workspace.
    // Preserves all whitespace including leading/trailing spaces.
    if (content.endsWith('\n')) {
      // Ends with newline - split and add newlines back
      const rawLines = content.split('\n');
      // Last element will be empty string after trailing newline
      this._lines = [];
      for (let i = 0; i < rawLines.length - 1; i++) {
        this._lines.push(rawLines[i] + '\n');
      }
      // If there's content after the last newline, it's the final line without newline
      if (rawLines[rawLines.length - 1] !== '') {
        this._lines.push(rawLines[rawLines.length - 1]);
      }
    } else {
      // Doesn't end with newline
      const rawLines = content.split('\n');
      this._lines = [];
      for (let i = 0; i < rawLines.length - 1; i++) {
        this._lines.push(rawLines[i] + '\n');
      }
      if (rawLines[rawLines.length - 1] !== '') {
        this._lines.push(rawLines[rawLines.length - 1]);
      }
    }

    this._modified = true;
  }

  applyEdit(oldString, newString) {
    const content = this.getContent();

    if (!content.includes(oldString)) {
      return { success: false, error: 'old_string not found in file' };
    }

    // Count occurrences - must be unique for safety
    let count = 0;
    let idx = 0;
    while (true) {
      const found = content.indexOf(oldString, idx);
      if (found === -1) break;
      count++;
      idx = found + 1;
    }

    if (count > 1) {
      return { success: false, error: `old_string appears ${count} times. Must be unique for precise edit.` };
    }

    // Apply replacement
    const newContent = content.replace(oldString, newString);
    this.writeContent(newContent);

    return { success: true, replacements: 1 };
  }

  getContext(lineNum, { radius = 5 } = {}) {
    const totalLines = this.lineCount();

    if (lineNum < 0 || lineNum >= totalLines) {
      return { success: false, error: `Line ${lineNum} out of range (0-${totalLines - 1})` };
    }

    const start = Math.max(0, lineNum - radius);
    const end = Math.min(totalLines, lineNum + radius + 1);

    const lines = this.getLines(start, end);

    // Format with line numbers for context
    const contextLines = [];
    for (let i = 0; i < lines.length; i++) {
      const actualLineNum = start + i;
      const prefix = actualLineNum === lineNum ? '>>> ' : '    ';
      contextLines.push(`${prefix}${String(actualLineNum).padStart(4)}: ${lines[i].replace(/\n$/, '')}`);
    }

    return {
      success: true,
      targetLine: lineNum,
      startLine: start,
      endLine: end - 1,
      context: contextLines.join('\n'),
      lines: lines
    };
  }
}

// ============================================================
// WorkspaceManager — Manages multiple named workspace slots
// ============================================================

class WorkspaceManager {
  constructor() {
    this._workspaces = {};
  }

  open(name, filePath) {
    if (!filePath) {
      return { success: false, error: 'Path required' };
    }

    // If the given path matches an already-loaded workspace name (e.g. a
    // tooldoc like "tool-blender-blender_operator_index.md"), return that
    // workspace instead of creating a new empty file. The model often passes
    // the workspace name as a path, which would otherwise create a 0-byte file.
    if (this._workspaces[filePath]) {
      const ws = this._workspaces[filePath];
      return {
        success: true,
        name: filePath,
        path: ws._path,
        lineCount: ws.lineCount()
      };
    }

    const absPath = path.resolve(filePath);

    // Create file if it doesn't exist
    if (!fs.existsSync(absPath)) {
      try {
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, '', 'utf8');
      } catch (e) {
        return { success: false, error: `Cannot create file: ${e.message}` };
      }
    }

    try {
      this._workspaces[name] = new CodeView(absPath);
      const lineCount = this._workspaces[name].lineCount();
      logger.info({ name, path: absPath, lineCount }, '[CodeView] Opened workspace');
      _emitChange();
      return {
        success: true,
        name,
        path: absPath,
        lineCount
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  close(name, { saveFirst = false } = {}) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }

    if (saveFirst) {
      this._workspaces[name].save();
    }

    delete this._workspaces[name];
    _emitChange();
    return { success: true };
  }

  /**
   * Create an in-memory workspace from a content string (no file on disk).
   * Used to stash large tool results so the model can read them via cv_* tools
   * without the content consuming the conversation context.
   */
  openInMemory(name, content) {
    if (!name) return { success: false, error: 'Name required' };
    const ws = new CodeView(null);
    ws.writeContent(String(content ?? ''));
    this._workspaces[name] = ws;
    const lineCount = ws.lineCount();
    logger.info({ name, lineCount }, '[CodeView] Opened in-memory workspace');
    _emitChange();
    return { success: true, name, lineCount };
  }

  discard(name) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }

    delete this._workspaces[name];
    _emitChange();
    return { success: true };
  }

  getLine(name, lineNum) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    return {
      success: true,
      line: lineNum,
      content: this._workspaces[name].getLine(lineNum)
    };
  }

  getLines(name, start, end) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    return { success: true, lines: this._workspaces[name].getLines(start, end) };
  }

  setLine(name, lineNum, content) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const ok = this._workspaces[name].setLine(lineNum, content);
    if (ok) _emitChange();
    return ok
      ? { success: true, lineCount: this._workspaces[name].lineCount() }
      : { success: false, error: `Invalid lineNum ${lineNum}; expected 0 or greater` };
  }

  insertAfter(name, lineNum, content) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const ws = this._workspaces[name];
    const ok = ws.insertAfter(Number(lineNum), content);
    if (ok) _emitChange();
    return ok
      ? { success: true, lineCount: ws.lineCount() }
      : { success: false, error: `Invalid lineNum ${lineNum}; expected 0-${Math.max(ws.lineCount() - 1, 0)} or ${ws.lineCount()} to append`, lineCount: ws.lineCount() };
  }

  insertBefore(name, lineNum, content) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const ws = this._workspaces[name];
    const ok = ws.insertBefore(Number(lineNum), content);
    if (ok) _emitChange();
    return ok
      ? { success: true, lineCount: ws.lineCount() }
      : { success: false, error: `Invalid lineNum ${lineNum}; expected 0-${ws.lineCount()} for insert_before`, lineCount: ws.lineCount() };
  }

  deleteLine(name, lineNum) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const ok = this._workspaces[name].deleteLine(lineNum);
    if (ok) _emitChange();
    return { success: ok };
  }

  find(name, pattern, { regex = false, caseSensitive = true } = {}) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const results = this._workspaces[name].find(pattern, { regex, caseSensitive });
    // Check for error in results
    if (results.length > 0 && results[0].error) {
      return { success: false, error: results[0].error };
    }
    return { success: true, results, count: results.length };
  }

  replace(name, oldStr, newStr, { regex = false, caseSensitive = true, limit = null } = {}) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const result = this._workspaces[name].replace(oldStr, newStr, { regex, caseSensitive, limit });
    if (typeof result === 'object' && result.error) {
      return { success: false, error: result.error };
    }
    return { success: true, replacements: result };
  }

  getContent(name) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    return { success: true, content: this._workspaces[name].getContent() };
  }

  getDiff(name) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    return this._workspaces[name].diff().then(diffText => ({
      success: true,
      diff: diffText,
      hasChanges: !!diffText.trim()
    }));
  }

  writeFile(name, content) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    this._workspaces[name].writeContent(content);
    _emitChange();
    return { success: true, linesWritten: this._workspaces[name].lineCount() };
  }

  applyEdit(name, oldString, newString) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const result = this._workspaces[name].applyEdit(oldString, newString);
    if (result && result.success) _emitChange();
    return result;
  }

  getContext(name, lineNum, { radius = 5 } = {}) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    return this._workspaces[name].getContext(lineNum, { radius });
  }

  save(name, savePath) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    const success = this._workspaces[name].save(savePath);
    if (success) _emitChange();
    return { success, path: savePath || this._workspaces[name]._path };
  }

  reset(name) {
    if (!this._workspaces[name]) {
      return { success: false, error: `Workspace '${name}' not found` };
    }
    this._workspaces[name].reset();
    _emitChange();
    return { success: true };
  }

  info(name) {
    if (name) {
      if (!this._workspaces[name]) {
        return { success: false, error: `Workspace '${name}' not found` };
      }
      const ws = this._workspaces[name];
      return {
        success: true,
        name,
        path: ws._path,
        lineCount: ws.lineCount(),
        modified: ws.isModified()
      };
    } else {
      return {
        success: true,
        workspaces: Object.entries(this._workspaces).map(([n, ws]) => ({
          name: n,
          path: ws._path,
          lineCount: ws.lineCount(),
          modified: ws.isModified()
        }))
      };
    }
  }

  list() {
    return {
      success: true,
      workspaces: Object.keys(this._workspaces)
    };
  }
}

// ============================================================
// Global workspace manager instance
// ============================================================

const _workspace = new WorkspaceManager();

// ============================================================
// Public API — Module-level functions
// ============================================================

function cv_open(name, filePath) {
  return _workspace.open(name, filePath);
}

function cv_open_in_memory(name, content) {
  return _workspace.openInMemory(name, content);
}

function cv_close(name, opts) {
  return _workspace.close(name, opts);
}

function cv_discard(name) {
  return _workspace.discard(name);
}

function cv_list_workspaces() {
  return _workspace.list();
}

function cv_get_line(name, lineNum) {
  return _workspace.getLine(name, lineNum);
}

function cv_get_lines(name, start, end) {
  return _workspace.getLines(name, start, end);
}

function cv_set_line(name, lineNum, content) {
  return _workspace.setLine(name, lineNum, content);
}

function cv_insert_after(name, lineNum, content) {
  return _workspace.insertAfter(name, lineNum, content);
}

function cv_insert_before(name, lineNum, content) {
  return _workspace.insertBefore(name, lineNum, content);
}

function cv_delete_line(name, lineNum) {
  return _workspace.deleteLine(name, lineNum);
}

function cv_find(name, pattern, opts) {
  return _workspace.find(name, pattern, opts);
}

function cv_replace(name, oldStr, newStr, opts) {
  return _workspace.replace(name, oldStr, newStr, opts);
}

function cv_get_content(name) {
  return _workspace.getContent(name);
}

function cv_get_diff(name) {
  return _workspace.getDiff(name);
}

function cv_write_file(name, content) {
  return _workspace.writeFile(name, content);
}

function cv_apply_edit(name, oldString, newString) {
  return _workspace.applyEdit(name, oldString, newString);
}

function cv_get_context(name, lineNum, opts) {
  return _workspace.getContext(name, lineNum, opts);
}

function cv_save(name, savePath) {
  return _workspace.save(name, savePath);
}

function cv_reset(name) {
  return _workspace.reset(name);
}

function cv_info(name) {
  return _workspace.info(name);
}

// ============================================================
// Exports
// ============================================================

module.exports = {
  CodeView,
  WorkspaceManager,
  isSupportedTextFile,
  getSupportedTextExtensions: () => [...SUPPORTED_TEXT_EXTENSIONS],
  // Public API
  cv_open,
  cv_open_in_memory,
  cv_close,
  cv_discard,
  cv_list_workspaces,
  cv_get_line,
  cv_get_lines,
  cv_set_line,
  cv_insert_after,
  cv_insert_before,
  cv_delete_line,
  cv_find,
  cv_replace,
  cv_get_content,
  cv_get_diff,
  cv_write_file,
  cv_apply_edit,
  cv_get_context,
  cv_save,
  cv_reset,
  cv_info,
};
