/**
 * @file Tool Notes store.
 * @description Per-tool + global notes the model writes to document pitfalls and
 * solutions. Stored as JSON under <userData>/tool-notes/ so they survive tool
 * updates. The model reads/writes them via the existing cv_* tools.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { logger } = require('./logger');

// ============================================================================
// PATHS
// ============================================================================

function notesDir() {
  return path.join(app.getPath('userData'), 'tool-notes');
}

function notesPath(toolId) {
  return path.join(notesDir(), `${toolId}.json`);
}

// ============================================================================
// TEMPLATE
// ============================================================================

function emptyNotes(toolId) {
  return {
    tool_id: toolId,
    notes: []
  };
}

// ============================================================================
// ENSURE / READ
// ============================================================================

/**
 * Ensure a notes file exists for a tool, creating an empty template if missing.
 * @param {string} toolId - Tool identifier (or 'global').
 * @returns {string} Absolute path to the notes file.
 */
function ensure(toolId) {
  const dir = notesDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    logger.warn({ err: err.message }, '[ToolNotes] Failed to create notes dir');
  }

  const file = notesPath(toolId);
  if (!fs.existsSync(file)) {
    try {
      fs.writeFileSync(file, JSON.stringify(emptyNotes(toolId), null, 2), 'utf8');
      logger.info({ toolId }, '[ToolNotes] Created empty notes file');
    } catch (err) {
      logger.warn({ toolId, err: err.message }, '[ToolNotes] Failed to create notes file');
    }
  }
  return file;
}

/**
 * Read a notes file, returning the parsed object (or an empty template).
 * @param {string} toolId
 * @returns {{tool_id: string, notes: Array}}
 */
function read(toolId) {
  const file = notesPath(toolId);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && Array.isArray(parsed.notes)) {
        return parsed;
      }
    }
  } catch (err) {
    logger.warn({ toolId, err: err.message }, '[ToolNotes] Failed to read notes file');
  }
  return emptyNotes(toolId);
}

/**
 * Count notes by status.
 * @param {string} toolId
 * @returns {{total: number, open: number, resolved: number, verified: number, superseded: number}}
 */
function summarize(toolId) {
  const data = read(toolId);
  const counts = { total: 0, open: 0, resolved: 0, verified: 0, superseded: 0 };
  for (const note of data.notes || []) {
    counts.total++;
    const status = note.status || 'open';
    if (counts[status] !== undefined) counts[status]++;
  }
  return counts;
}

module.exports = {
  ensure,
  read,
  summarize,
  notesDir,
  notesPath
};
