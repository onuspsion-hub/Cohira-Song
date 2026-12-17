/**
 * Chat module — history, prompt building, token management.
 */

export {
  appendMessage,
  trimHistory,
  formatHistory,
  groupIntoTurns,
  type Turn,
} from './history.js';

export {
  buildPrompt,
  buildSimplePrompt,
  formatToolsAsText,
  estimateTokens,
  fitToBudget,
} from './prompt.js';
