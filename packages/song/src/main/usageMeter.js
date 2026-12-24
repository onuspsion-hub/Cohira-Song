/**
 * @file usageMeter.js
 * @description Local token usage metering.
 */

const os = require('os');
const crypto = require('crypto');
const usageStore = require('./usageStore');
const { logger } = require('./logger');

const CLOUD_PROVIDER_IDS = new Set(['openai', 'anthropic', 'openrouter', 'codex']);
const LOCAL_PROVIDER_IDS = new Set(['ollama', 'lmstudio', 'localai', 'vllm', 'cohira-local']);

function currentUserId() {
  try {
    return `local:${os.userInfo().username || 'unknown'}`;
  } catch (_) {
    return 'local:unknown';
  }
}

function isLocalEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'string') return false;
  try {
    const host = new URL(endpoint).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch (_) {
    return false;
  }
}

function isCloudProvider(providerOrId) {
  const provider = typeof providerOrId === 'object' && providerOrId !== null ? providerOrId : { id: providerOrId };
  const providerId = provider.id;

  if (CLOUD_PROVIDER_IDS.has(providerId)) return true;
  if (LOCAL_PROVIDER_IDS.has(providerId) || provider.managedLocalInference) return false;
  if (provider.type === 'cloud' || provider.requiresApiKey === true) return true;
  if (provider.type === 'local') return false;
  if (isLocalEndpoint(provider.endpoint)) return false;

  return typeof provider.endpoint === 'string' && /^https?:\/\//i.test(provider.endpoint);
}

function countTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '');
  if (!text) return 0;

  try {
    const { get_encoding } = require('tiktoken');
    const enc = get_encoding('cl100k_base');
    const count = enc.encode(text).length;
    enc.free();
    return count;
  } catch (_) {
    return Math.ceil(text.length / 4);
  }
}

function normalizeUsage(rawUsage = {}) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return null;
  }

  const usageSource =
    rawUsage.last_token_usage ||
    rawUsage.info?.last_token_usage ||
    rawUsage.usage?.last_token_usage ||
    rawUsage.tokens || rawUsage.usage?.tokens || rawUsage.meta?.tokens || rawUsage.x_groq?.usage ||
    rawUsage.usage || rawUsage['amazon-bedrock-invocationMetrics'] || rawUsage;
  const gemini = rawUsage.usageMetadata || rawUsage.usage_metadata || {};

  const inputTokens = Number(
    usageSource.input_tokens ??
    usageSource.prompt_tokens ??
    usageSource.promptTokens ??
    usageSource.inputTokens ??
    usageSource.prompt_eval_count ??
    usageSource.inputTokenCount ?? gemini.promptTokenCount ??
    usageSource.usage?.input_tokens ??
    0
  );
  const outputTokens = Number(
    usageSource.output_tokens ??
    usageSource.completion_tokens ??
    usageSource.completionTokens ??
    usageSource.outputTokens ??
    usageSource.eval_count ??
    usageSource.outputTokenCount ??
    (gemini.candidatesTokenCount == null ? undefined : Number(gemini.candidatesTokenCount) + Number(gemini.thoughtsTokenCount || 0)) ??
    usageSource.usage?.output_tokens ??
    0
  );
  const totalTokens = Number(
    usageSource.total_tokens ??
    usageSource.totalTokens ??
    usageSource.tokens ??
    (inputTokens + outputTokens)
  );

  const cachedTokens = Number(
    usageSource.prompt_tokens_details?.cached_tokens ??
    usageSource.input_tokens_details?.cache_read_input_tokens ??
    usageSource.cached_input_tokens ??
    usageSource.cached_tokens ??
    usageSource.cachedTokens ?? gemini.cachedContentTokenCount ??
    0
  );
  const reasoningTokens = Number(
    usageSource.completion_tokens_details?.reasoning_tokens ??
    usageSource.output_tokens_details?.reasoning_tokens ??
    usageSource.reasoning_output_tokens ??
    usageSource.reasoning_tokens ??
    usageSource.reasoningTokens ??
    0
  );

  if (inputTokens <= 0 && outputTokens <= 0 && totalTokens <= 0) {
    return null;
  }

  return {
    inputTokens: Math.max(0, inputTokens),
    outputTokens: Math.max(0, outputTokens),
    totalTokens: Math.max(0, totalTokens || inputTokens + outputTokens),
    cachedTokens: Math.max(0, cachedTokens),
    reasoningTokens: Math.max(0, reasoningTokens),
    estimated: false
  };
}

function estimateUsage(input, output) {
  const inputTokens = countTokens(input);
  const outputTokens = countTokens(output);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: 0,
    reasoningTokens: 0,
    estimated: true
  };
}

function looksCumulativeCodexUsage(input, normalized) {
  if (!normalized) return false;
  const estimatedInput = Math.max(1, countTokens(input));
  return normalized.inputTokens > 200000 || normalized.inputTokens > estimatedInput * 20;
}

function createSample({ providerId, input, output, usage, usageScope }) {
  const normalized = normalizeUsage(usage);
  if (providerId === 'codex' && usageScope !== 'turn' && looksCumulativeCodexUsage(input, normalized)) {
    const estimated = estimateUsage(input, output);
    return {
      ...estimated,
      source: 'song-estimate',
      ignoredProviderUsage: {
        inputTokens: normalized.inputTokens,
        outputTokens: normalized.outputTokens,
        totalTokens: normalized.totalTokens
      },
      ignoredProviderUsageReason: 'codex-usage-appears-cumulative'
    };
  }
  if (normalized) return { ...normalized, source: 'provider' };
  return { ...estimateUsage(input, output), source: 'song-estimate' };
}

function aggregateSamples(samples = []) {
  const valid = samples.filter(Boolean);
  if (!valid.length) {
    return { ...estimateUsage('', ''), source: 'song-estimate', sampleCount: 0 };
  }

  if (valid.every(item => item.estimated === true)) {
    const last = valid[valid.length - 1];
    const outputTokens = valid.reduce((sum, item) => sum + Number(item.outputTokens || 0), 0);
    return {
      inputTokens: Number(last.inputTokens || 0),
      outputTokens,
      totalTokens: Number(last.inputTokens || 0) + outputTokens,
      cachedTokens: 0,
      reasoningTokens: valid.reduce((sum, item) => sum + Number(item.reasoningTokens || 0), 0),
      estimated: true,
      source: 'song-estimate',
      sampleCount: valid.length,
      aggregation: 'last-input-plus-summed-output'
    };
  }

  const aggregated = valid.reduce((acc, item) => ({
    inputTokens: acc.inputTokens + Number(item.inputTokens || 0),
    outputTokens: acc.outputTokens + Number(item.outputTokens || 0),
    totalTokens: acc.totalTokens + Number(item.totalTokens || 0),
    cachedTokens: acc.cachedTokens + Number(item.cachedTokens || 0),
    reasoningTokens: acc.reasoningTokens + Number(item.reasoningTokens || 0),
    estimated: acc.estimated || item.estimated === true
  }), {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    estimated: false
  });
  return {
    ...aggregated,
    source: valid.every(item => item.source === 'provider') ? 'provider' : 'mixed',
    sampleCount: valid.length,
    ignoredProviderUsage: valid.map(item => item.ignoredProviderUsage).filter(Boolean),
    ignoredProviderUsageReason: valid.find(item => item.ignoredProviderUsageReason)?.ignoredProviderUsageReason || ''
  };
}

async function estimateCost(providerId, model, usage) {
  const pricing = await usageStore.getPricing(providerId, model).catch(() => null);
  if (!pricing) return 0;
  return ((usage.inputTokens || 0) / 1_000_000) * Number(pricing.input_price_per_1m || 0) +
    ((usage.outputTokens || 0) / 1_000_000) * Number(pricing.output_price_per_1m || 0);
}

async function recordUsage(event) {
  try {
    const usage = {
      inputTokens: Number(event.inputTokens || 0),
      outputTokens: Number(event.outputTokens || 0),
      totalTokens: Number(event.totalTokens || 0),
      cachedTokens: Number(event.cachedTokens || 0),
      reasoningTokens: Number(event.reasoningTokens || 0),
      estimated: event.estimated !== false
    };

    if (!usage.totalTokens) {
      usage.totalTokens = usage.inputTokens + usage.outputTokens;
    }

    const costUsd = event.costUsd ?? await estimateCost(event.providerId, event.model, usage);
    const usageEvent = {
      id: event.id || crypto.randomUUID(),
      timestamp: event.timestamp || Date.now(),
      userId: event.userId || currentUserId(),
      workspaceId: event.workspaceId || null,
      providerId: event.providerId || 'unknown',
      model: event.model || 'unknown',
      requestId: event.requestId || crypto.randomUUID(),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      cachedTokens: usage.cachedTokens,
      reasoningTokens: usage.reasoningTokens,
      estimated: usage.estimated,
      cloud: event.cloud ?? isCloudProvider(event.providerId),
      costUsd,
      status: event.status || 'success',
      error: event.error || '',
      metadata: event.metadata || {}
    };

    await usageStore.insertUsageEvent(usageEvent);
  } catch (err) {
    logger.warn({ err: err.message, providerId: event?.providerId, model: event?.model }, '[UsageMeter] failed to record usage');
  }
}

function periodWindow(period) {
  const now = new Date();
  const end = now.getTime();
  const startDate = new Date(now);

  if (period === 'daily') {
    startDate.setHours(0, 0, 0, 0);
  } else if (period === 'weekly') {
    const day = startDate.getDay();
    const diff = day === 0 ? 6 : day - 1;
    startDate.setDate(startDate.getDate() - diff);
    startDate.setHours(0, 0, 0, 0);
  } else {
    startDate.setDate(1);
    startDate.setHours(0, 0, 0, 0);
  }

  return { from: startDate.getTime(), to: end };
}

function filtersFromRequest(filters = {}) {
  const range = filters.period ? periodWindow(filters.period) : {};
  return {
    ...range,
    ...filters
  };
}

async function getDashboard(filters = {}) {
  const normalized = filtersFromRequest(filters);
  const [summary, byProvider, byModel, byUser, daily, events, limits] = await Promise.all([
    usageStore.getUsageSummary(normalized),
    usageStore.getUsageBreakdown(normalized, 'provider_id'),
    usageStore.getUsageBreakdown(normalized, 'model'),
    usageStore.getUsageBreakdown(normalized, 'user_id'),
    usageStore.getUsageDaily(normalized),
    usageStore.getRecentUsageEvents(normalized, 100),
    usageStore.listLimits()
  ]);

  const limitStatus = await Promise.all(limits.map(async limit => {
    const limitRange = periodWindow(limit.period);
    const limitFilters = {
      from: limitRange.from,
      to: limitRange.to
    };

    if (limit.scopeType === 'user' && limit.scopeId !== '*') limitFilters.userId = limit.scopeId;
    if (limit.providerId && limit.providerId !== '*') limitFilters.providerId = limit.providerId;
    if (limit.model && limit.model !== '*') limitFilters.model = limit.model;

      const used = await usageStore.getUsageSummary(limitFilters);
      return {
        ...limit,
        usedTokens: used.meteredTokens,
        rawUsedTokens: used.totalTokens,
        usedCostUsd: used.costUsd,
        tokenPercent: limit.tokenLimit > 0 ? Math.min(999, (used.meteredTokens / limit.tokenLimit) * 100) : 0,
        costPercent: limit.costLimit > 0 ? Math.min(999, (used.costUsd / limit.costLimit) * 100) : 0,
        exceeded: (limit.tokenLimit > 0 && used.meteredTokens > limit.tokenLimit) ||
          (limit.costLimit > 0 && used.costUsd > limit.costLimit)
      };
  }));

  return {
    currentUserId: currentUserId(),
    filters: normalized,
    summary,
    byProvider,
    byModel,
    byUser,
    daily,
    events,
    limits: limitStatus
  };
}

module.exports = {
  currentUserId,
  isCloudProvider,
  countTokens,
  normalizeUsage,
  estimateUsage,
  createSample,
  aggregateSamples,
  recordUsage,
  getDashboard,
  periodWindow
};
