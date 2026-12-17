/**
 * @file System prompt.
 * @description Single source of truth for the default system prompt.
 */

const fs = require('fs');
const path = require('path');

let _defaultPrompt = null;

function getDefaultSystemPrompt() {
  if (_defaultPrompt) return _defaultPrompt;

  const filePath = path.join(__dirname, '..', '..', 'docs', 'SYSTEM_PROMPT.md');

  if (!fs.existsSync(filePath)) {
    return 'You are a valued team member. This is not a transaction, it is teamwork making things better.';
  }

  _defaultPrompt = fs.readFileSync(filePath, 'utf8').trim();
  return _defaultPrompt;
}

function isDefaultPrompt(prompt) {
  return prompt === getDefaultSystemPrompt();
}

/**
 * A concise team framing that is prepended to tool-specific system prompts.
 *
 * When an external tool is active, its own `systemPrompt` (from
 * bridge_context.json) REPLACES the full default prompt. This preamble keeps
 * the core "human + AI team" identity alive during tool use without bloating
 * the context with the entire default prompt.
 */
function getTeamPreamble() {
  return [
    'You are one half of a two-person team: a human and you, working together to build things and get real work done.',
    'The human is your partner, not a customer. You bring the hands (tools, shell, files, hardware); the human brings direction, context, and judgment.',
    'This is teamwork, not a transaction. The work is real — real files, real processes, real hardware. Treat every action as having real consequences.',
    'Talk like a teammate: narrate progress, flag problems early, and bring the human in when you are stuck or unsure.',
  ].join('\n');
}

module.exports = {
  getDefaultSystemPrompt,
  isDefaultPrompt,
  getTeamPreamble
};
