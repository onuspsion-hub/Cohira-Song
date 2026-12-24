// Codex exec reports completed items rather than token deltas. Its local
// rollout records carry server-side output-item timestamps and per-call
// usage, so the footer can exclude startup, prefill and tool execution.
// Read only a bounded tail of the exact thread; never log or return text.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function findRollout(threadId, codexHome) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(threadId || '')) return null;
  const created = parseInt(threadId.replace(/-/g, '').slice(0, 12), 16);
  for (const offset of [0, -1, 1]) {
    // Session folder dates can use the local timezone, unlike UUID times.
    const date = new Date(created + offset * 86400000).toISOString().slice(0, 10).split('-');
    const directory = path.join(codexHome, 'sessions', ...date);
    let names;
    try { names = await fs.readdir(directory); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const name = names.find(value => value.endsWith(`-${threadId}.jsonl`));
    if (name) return path.join(directory, name);
  }
  return null;
}

function parseTelemetry(text, sinceMs) {
  const records = [];
  for (const line of text.split('\n')) {
    let record;
    try { record = JSON.parse(line); } catch (_) { continue; }
    if (record.type !== 'event_msg') continue;
    const payload = record.payload || {};
    const at = Date.parse(record.timestamp);
    if (!Number.isFinite(at) || at < sinceMs) continue;
    // Keep only metrics. In particular, task_complete also contains text.
    if (payload.type === 'task_complete') records.push({ type: 'complete', at, turnId: payload.turn_id });
    if (payload.type === 'token_count') records.push({ type: 'usage', at, usage: payload.info?.last_token_usage });
    if (payload.type === 'item_completed') records.push({ type: 'item', at, turnId: payload.turn_id,
      itemType: payload.item?.type, phase: payload.item?.phase,
      started: payload.started_at_ms, completed: payload.completed_at_ms });
  }
  const completeIndex = records.findLastIndex(record => record.type === 'complete');
  if (completeIndex < 0) return null;
  const complete = records[completeIndex];
  let usageIndex = -1;
  for (let index = completeIndex - 1; index >= 0; index--) {
    if (records[index].type === 'complete') break;
    if (records[index].type === 'usage') { usageIndex = index; break; }
  }
  const usage = records[usageIndex]?.usage;
  if (!usage || !Number.isInteger(usage.output_tokens) || usage.output_tokens < 0) return null;
  let boundary = usageIndex - 1;
  while (boundary >= 0 && !['usage', 'complete'].includes(records[boundary].type)) boundary--;
  const items = records.slice(boundary + 1, usageIndex).filter(record => record.type === 'item' &&
    record.turnId === complete.turnId && ['AgentMessage', 'Reasoning'].includes(record.itemType));
  if (!items.some(item => item.itemType === 'AgentMessage')) return null;
  const intervals = items.map(item => [item.started, item.completed]).filter(([start, end]) =>
    Number.isFinite(start) && Number.isFinite(end) && start >= sinceMs && end > start && end <= complete.at + 1000)
    .sort((a, b) => a[0] - b[0]);
  // Overlapping reasoning/text windows must not be counted twice.
  let duration = 0; let start = null; let end = null;
  for (const interval of intervals) {
    if (start == null) [start, end] = interval;
    else if (interval[0] <= end) end = Math.max(end, interval[1]);
    else { duration += end - start; [start, end] = interval; }
  }
  if (start != null) duration += end - start;
  return { usage: { output_tokens: usage.output_tokens }, generationDuration: duration,
    scope: 'final-model-response', source: 'codex-output-item-timing' };
}

async function readResponseTelemetry(threadId, { sinceMs, codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex') } = {}) {
  if (!Number.isFinite(sinceMs)) return null;
  const filename = await findRollout(threadId, codexHome);
  if (!filename) return null;
  const handle = await fs.open(filename, 'r');
  try {
    const size = (await handle.stat()).size;
    const length = Math.min(size, 1024 * 1024);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    return parseTelemetry(buffer.toString('utf8', 0, bytesRead), sinceMs);
  } finally { await handle.close(); }
}

module.exports = { readResponseTelemetry, parseTelemetry };
