/**
 * @file usageStore.js
 * @description Local SQLite store for model token usage and local usage limits.
 */

const fs = require('fs');
const path = require('path');
const sqlite3 = require('@vscode/sqlite3').verbose();
const { logger } = require('./logger');

let db = null;
let dbPath = null;

function init(filePath) {
  dbPath = filePath;
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new sqlite3.Database(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  ensureSchema();
  logger.info({ dbPath }, '[UsageStore] initialized');
}

function requireDb() {
  if (!db) {
    throw new Error('Usage store has not been initialized');
  }
  return db;
}

function run(sql, params = []) {
  const handle = requireDb();
  return new Promise((resolve, reject) => {
    handle.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function all(sql, params = []) {
  const handle = requireDb();
  return new Promise((resolve, reject) => {
    handle.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

function get(sql, params = []) {
  const handle = requireDb();
  return new Promise((resolve, reject) => {
    handle.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
}

function ensureSchema() {
  const handle = requireDb();
  handle.serialize(() => {
    handle.run(`
      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        workspace_id TEXT,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        request_id TEXT,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        total_tokens INTEGER DEFAULT 0,
        cached_tokens INTEGER DEFAULT 0,
        reasoning_tokens INTEGER DEFAULT 0,
        estimated INTEGER DEFAULT 1,
        cloud INTEGER DEFAULT 0,
        cost_usd REAL DEFAULT 0,
        status TEXT DEFAULT 'success',
        error TEXT DEFAULT '',
        metadata_json TEXT DEFAULT '{}'
      )
    `);

    handle.run('CREATE INDEX IF NOT EXISTS idx_usage_events_timestamp ON usage_events(timestamp)');
    handle.run('CREATE INDEX IF NOT EXISTS idx_usage_events_user ON usage_events(user_id)');
    handle.run('CREATE INDEX IF NOT EXISTS idx_usage_events_provider_model ON usage_events(provider_id, model)');

    handle.run(`
      CREATE TABLE IF NOT EXISTS usage_limits (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        name TEXT NOT NULL,
        scope_type TEXT NOT NULL DEFAULT 'user',
        scope_id TEXT NOT NULL DEFAULT '*',
        provider_id TEXT DEFAULT '*',
        model TEXT DEFAULT '*',
        period TEXT NOT NULL DEFAULT 'monthly',
        token_limit INTEGER DEFAULT 0,
        cost_limit REAL DEFAULT 0,
        enabled INTEGER DEFAULT 1,
        enforce INTEGER DEFAULT 0
      )
    `);

    handle.run(`
      CREATE TABLE IF NOT EXISTS model_pricing (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        input_price_per_1m REAL DEFAULT 0,
        output_price_per_1m REAL DEFAULT 0,
        currency TEXT DEFAULT 'USD',
        effective_at INTEGER NOT NULL
      )
    `);
  });
}

async function insertUsageEvent(event) {
  await run(`
    INSERT INTO usage_events (
      id, timestamp, user_id, workspace_id, provider_id, model, request_id,
      input_tokens, output_tokens, total_tokens, cached_tokens, reasoning_tokens,
      estimated, cloud, cost_usd, status, error, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    event.id,
    event.timestamp,
    event.userId,
    event.workspaceId || null,
    event.providerId,
    event.model,
    event.requestId || null,
    event.inputTokens || 0,
    event.outputTokens || 0,
    event.totalTokens || 0,
    event.cachedTokens || 0,
    event.reasoningTokens || 0,
    event.estimated ? 1 : 0,
    event.cloud ? 1 : 0,
    event.costUsd || 0,
    event.status || 'success',
    event.error || '',
    JSON.stringify(event.metadata || {})
  ]);
}

function whereForFilters(filters = {}) {
  const clauses = [];
  const params = [];

  if (filters.from) {
    clauses.push('timestamp >= ?');
    params.push(Number(filters.from));
  }
  if (filters.to) {
    clauses.push('timestamp <= ?');
    params.push(Number(filters.to));
  }
  if (filters.userId) {
    clauses.push('user_id = ?');
    params.push(filters.userId);
  }
  if (filters.providerId) {
    clauses.push('provider_id = ?');
    params.push(filters.providerId);
  }
  if (filters.model) {
    clauses.push('model = ?');
    params.push(filters.model);
  }
  if (filters.workspaceId) {
    clauses.push('workspace_id = ?');
    params.push(filters.workspaceId);
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params
  };
}

async function getUsageSummary(filters = {}) {
  const { where, params } = whereForFilters(filters);
  const row = await get(`
    SELECT
      COUNT(*) AS event_count,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END), 0) AS uncached_input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM((CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END) + output_tokens), 0) AS metered_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(cost_usd), 0) AS cost_usd,
      COALESCE(SUM(CASE WHEN estimated = 1 THEN total_tokens ELSE 0 END), 0) AS estimated_tokens,
      COALESCE(SUM(CASE WHEN cloud = 1 THEN total_tokens ELSE 0 END), 0) AS cloud_tokens,
      COALESCE(SUM(CASE WHEN cloud = 0 THEN total_tokens ELSE 0 END), 0) AS local_tokens,
      COALESCE(SUM(CASE WHEN cloud = 1 THEN (CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END) + output_tokens ELSE 0 END), 0) AS cloud_metered_tokens,
      COALESCE(SUM(CASE WHEN cloud = 0 THEN (CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END) + output_tokens ELSE 0 END), 0) AS local_metered_tokens
    FROM usage_events
    ${where}
  `, params);
  return normalizeSummaryRow(row);
}

async function getUsageBreakdown(filters = {}, groupBy = 'provider_id') {
  const allowed = new Set(['provider_id', 'model', 'workspace_id', 'user_id', 'cloud']);
  const column = allowed.has(groupBy) ? groupBy : 'provider_id';
  const { where, params } = whereForFilters(filters);
  const rows = await all(`
    SELECT
      COALESCE(CAST(${column} AS TEXT), 'unknown') AS key,
      COUNT(*) AS event_count,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END), 0) AS uncached_input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM((CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END) + output_tokens), 0) AS metered_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(cost_usd), 0) AS cost_usd
    FROM usage_events
    ${where}
    GROUP BY ${column}
    ORDER BY metered_tokens DESC
    LIMIT 50
  `, params);
  return rows.map(normalizeSummaryRowWithKey);
}

async function getUsageDaily(filters = {}) {
  const { where, params } = whereForFilters(filters);
  const rows = await all(`
    SELECT
      strftime('%Y-%m-%d', timestamp / 1000, 'unixepoch', 'localtime') AS day,
      COUNT(*) AS event_count,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END), 0) AS uncached_input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM((CASE WHEN input_tokens > cached_tokens THEN input_tokens - cached_tokens ELSE 0 END) + output_tokens), 0) AS metered_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(cost_usd), 0) AS cost_usd
    FROM usage_events
    ${where}
    GROUP BY day
    ORDER BY day ASC
  `, params);
  return rows.map(row => ({ ...normalizeSummaryRow(row), day: row.day }));
}

async function getRecentUsageEvents(filters = {}, limit = 100) {
  const { where, params } = whereForFilters(filters);
  const rows = await all(`
    SELECT *
    FROM usage_events
    ${where}
    ORDER BY timestamp DESC
    LIMIT ?
  `, [...params, Number(limit) || 100]);
  return rows.map(row => ({
    id: row.id,
    timestamp: row.timestamp,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    providerId: row.provider_id,
    model: row.model,
    requestId: row.request_id,
    inputTokens: row.input_tokens,
    uncachedInputTokens: Math.max(0, Number(row.input_tokens || 0) - Number(row.cached_tokens || 0)),
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    meteredTokens: Math.max(0, Number(row.input_tokens || 0) - Number(row.cached_tokens || 0)) + Number(row.output_tokens || 0),
    cachedTokens: row.cached_tokens,
    reasoningTokens: row.reasoning_tokens,
    estimated: row.estimated === 1,
    cloud: row.cloud === 1,
    costUsd: row.cost_usd,
    status: row.status,
    error: row.error,
    metadata: parseJson(row.metadata_json)
  }));
}

async function listLimits() {
  const rows = await all('SELECT * FROM usage_limits ORDER BY updated_at DESC');
  return rows.map(mapLimitRow);
}

async function saveLimit(limit) {
  const now = Date.now();
  const existing = limit.id ? await get('SELECT id, created_at FROM usage_limits WHERE id = ?', [limit.id]) : null;
  const id = limit.id || `limit-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const row = {
    id,
    name: limit.name || 'Usage Limit',
    scopeType: limit.scopeType || 'user',
    scopeId: limit.scopeId || '*',
    providerId: limit.providerId || '*',
    model: limit.model || '*',
    period: limit.period || 'monthly',
    tokenLimit: Number(limit.tokenLimit || 0),
    costLimit: Number(limit.costLimit || 0),
    enabled: limit.enabled !== false,
    enforce: limit.enforce === true
  };

  if (existing) {
    await run(`
      UPDATE usage_limits
      SET updated_at = ?, name = ?, scope_type = ?, scope_id = ?, provider_id = ?,
          model = ?, period = ?, token_limit = ?, cost_limit = ?, enabled = ?, enforce = ?
      WHERE id = ?
    `, [
      now, row.name, row.scopeType, row.scopeId, row.providerId, row.model, row.period,
      row.tokenLimit, row.costLimit, row.enabled ? 1 : 0, row.enforce ? 1 : 0, id
    ]);
  } else {
    await run(`
      INSERT INTO usage_limits (
        id, created_at, updated_at, name, scope_type, scope_id, provider_id,
        model, period, token_limit, cost_limit, enabled, enforce
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id, now, now, row.name, row.scopeType, row.scopeId, row.providerId, row.model, row.period,
      row.tokenLimit, row.costLimit, row.enabled ? 1 : 0, row.enforce ? 1 : 0
    ]);
  }

  return { ...row, id, createdAt: existing?.created_at || now, updatedAt: now };
}

async function deleteLimit(id) {
  await run('DELETE FROM usage_limits WHERE id = ?', [id]);
  return { success: true };
}

async function getPricing(providerId, model) {
  return await get(`
    SELECT *
    FROM model_pricing
    WHERE provider_id = ? AND (model = ? OR model = '*')
    ORDER BY CASE WHEN model = ? THEN 0 ELSE 1 END, effective_at DESC
    LIMIT 1
  `, [providerId, model, model]);
}

function normalizeSummaryRow(row = {}) {
  return {
    eventCount: Number(row.event_count || 0),
    inputTokens: Number(row.input_tokens || 0),
    uncachedInputTokens: Number(row.uncached_input_tokens || 0),
    outputTokens: Number(row.output_tokens || 0),
    totalTokens: Number(row.total_tokens || 0),
    meteredTokens: Number(row.metered_tokens || 0),
    cachedTokens: Number(row.cached_tokens || 0),
    reasoningTokens: Number(row.reasoning_tokens || 0),
    costUsd: Number(row.cost_usd || 0),
    estimatedTokens: Number(row.estimated_tokens || 0),
    cloudTokens: Number(row.cloud_tokens || 0),
    localTokens: Number(row.local_tokens || 0),
    cloudMeteredTokens: Number(row.cloud_metered_tokens || 0),
    localMeteredTokens: Number(row.local_metered_tokens || 0)
  };
}

function normalizeSummaryRowWithKey(row) {
  return {
    key: row.key,
    ...normalizeSummaryRow(row)
  };
}

function mapLimitRow(row) {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    name: row.name,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    providerId: row.provider_id,
    model: row.model,
    period: row.period,
    tokenLimit: row.token_limit,
    costLimit: row.cost_limit,
    enabled: row.enabled === 1,
    enforce: row.enforce === 1
  };
}

function parseJson(value) {
  try {
    return value ? JSON.parse(value) : {};
  } catch (_) {
    return {};
  }
}

module.exports = {
  init,
  insertUsageEvent,
  getUsageSummary,
  getUsageBreakdown,
  getUsageDaily,
  getRecentUsageEvents,
  listLimits,
  saveLimit,
  deleteLimit,
  getPricing,
  _private: {
    whereForFilters,
    normalizeSummaryRow
  }
};
