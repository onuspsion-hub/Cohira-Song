/**
 * @file logRedaction.js
 * @description Helpers for logging provider/tool metadata without leaking prompts or secrets.
 */

const SECRET_KEYS = new Set([
  'apiKey',
  'api_key',
  'authorization',
  'Authorization',
  'token',
  'access_token',
  'bearer',
  'password',
  'secret'
]);

function redactValue(key, value) {
  if (SECRET_KEYS.has(String(key))) return '[REDACTED]';
  if (typeof value === 'string' && /^Bearer\s+/i.test(value)) return 'Bearer [REDACTED]';
  return value;
}

function shortText(value, maxLength = 200) {
  const text = String(value || '');
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function summarizeMessages(messages = []) {
  if (!Array.isArray(messages)) return { count: 0, roles: [] };
  return {
    count: messages.length,
    roles: messages.map(message => message?.role || 'unknown'),
    approximateChars: messages.reduce((sum, message) => {
      const content = message?.content;
      return sum + (typeof content === 'string' ? content.length : JSON.stringify(content || '').length);
    }, 0)
  };
}

function summarizeTools(tools = []) {
  if (!Array.isArray(tools)) return { count: 0, names: [] };
  return {
    count: tools.length,
    names: tools.map(tool => tool?.function?.name || tool?.name || 'unknown')
  };
}

function summarizeRequestBody(body = {}, bodyString = '') {
  return {
    messageSummary: summarizeMessages(body.messages),
    toolSummary: summarizeTools(body.tools),
    bodyBytes: Buffer.byteLength(bodyString || JSON.stringify(body || {})),
    hasTools: Array.isArray(body.tools) && body.tools.length > 0,
    stream: body.stream === true,
    temperature: body.temperature,
    maxTokens: body.max_tokens
  };
}

function redactObject(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => redactObject(item));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (SECRET_KEYS.has(String(key))) return [key, '[REDACTED]'];
    return [key, redactObject(redactValue(key, item))];
  }));
}

module.exports = {
  redactObject,
  redactValue,
  shortText,
  summarizeMessages,
  summarizeRequestBody,
  summarizeTools
};
