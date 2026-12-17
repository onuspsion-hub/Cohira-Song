/**
 * @file Request context enrichment.
 * @description App-side clock context that does not depend on model tool-calling support.
 */

const internalToolsState = require('./internalToolsState');

const TIME_INTENT_PATTERN =
  /\b(?:current(?:\s+|[_-])time|what(?:'s| is)\s+the\s+time|time\s+is\s+it|local\s+clock|current(?:\s+|[_-])date|today'?s\s+date|what\s+day\s+is\s+it)\b/i;

function getLocalTimeContext(date = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  const formatted = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full',
    timeStyle: 'long',
    timeZone
  }).format(date);

  return [
    'Current local system time:',
    `- Time zone: ${timeZone}`,
    `- Local time: ${formatted}`,
    `- ISO timestamp: ${date.toISOString()}`
  ].join('\n');
}

function getLocalTimeAnswer(date = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  const formatted = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
    timeZone
  }).format(date);

  return `It is ${formatted} (${timeZone}).`;
}

function isInternalToolEnabled(name) {
  if (!internalToolsState || typeof internalToolsState.isToolEnabled !== 'function') {
    return true;
  }
  return internalToolsState.isToolEnabled(name);
}

function buildDirectInternalAnswer(query, messages = [], options = {}) {
  const text = String(query || '');
  if (TIME_INTENT_PATTERN.test(text) && isInternalToolEnabled('current_time')) {
    const now = options.now instanceof Date ? options.now : new Date();
    return {
      content: getLocalTimeAnswer(now),
      toolName: 'current_time',
      context: getLocalTimeContext(now)
    };
  }
  return null;
}

async function buildRequestContext(query, messages = [], options = {}) {
  const sections = [];
  const text = String(query || '');

  if (TIME_INTENT_PATTERN.test(text) && isInternalToolEnabled('current_time')) {
    sections.push(getLocalTimeContext());
  }

  if (!sections.length) return '';

  return [
    'Verified app-provided realtime context:',
    'Use this context directly when answering. Do not say you lack access to the clock when the answer is present here.',
    '',
    sections.join('\n\n')
  ].join('\n');
}

module.exports = {
  TIME_INTENT_PATTERN,
  getLocalTimeContext,
  getLocalTimeAnswer,
  buildDirectInternalAnswer,
  buildRequestContext
};
