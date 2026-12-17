/**
 * @file routeResolver.js
 * @description Legacy route metadata helpers. Song now exposes explicit provider choices only.
 */

const providers = require('./providers');
const usageMeter = require('./usageMeter');

const AUTO_PROVIDER_ID = 'cohira-auto';
const LOCAL_PROVIDER_IDS = new Set(['cohira-local', 'ollama', 'lmstudio', 'localai', 'vllm']);
const CLOUD_PROVIDER_IDS = new Set(['openai', 'anthropic', 'openrouter', 'codex']);

function isAutoProvider(providerId) {
  return providerId === AUTO_PROVIDER_ID;
}

function cloneWorkspace(workspace) {
  return {
    ...workspace,
    modelSlots: Array.isArray(workspace?.modelSlots) ? workspace.modelSlots.map(slot => ({ ...slot })) : []
  };
}

function normalizedSlots(workspace) {
  const slots = Array.isArray(workspace?.modelSlots) ? workspace.modelSlots.filter(Boolean) : [];
  if (slots.length) return slots;
  if (workspace?.provider && workspace.provider !== AUTO_PROVIDER_ID) {
    return [{ id: 'legacy-active', provider: workspace.provider, model: workspace.model || '' }];
  }
  return [];
}

function modelForSlot(workspace, slot) {
  if (!slot) return '';
  if (slot.provider === 'cohira-local') {
    return slot.model || workspace.localInferenceModel || '';
  }
  return slot.model || '';
}

function slotToProvider(workspace, slot) {
  if (!slot?.provider || slot.provider === AUTO_PROVIDER_ID) return null;
  const provider = providers.getProvider(slot.provider);
  if (!provider) return null;
  const model = modelForSlot(workspace, slot);
  return { slot, provider, model };
}

function firstRunnableSlot(workspace, predicate = () => true) {
  return normalizedSlots(workspace)
    .map(slot => slotToProvider(workspace, slot))
    .find(candidate => candidate && predicate(candidate));
}

function activeFallback(workspace) {
  const activeSlot = normalizedSlots(workspace).find(slot => slot.id === workspace.activeModelSlotId);
  return slotToProvider(workspace, activeSlot)
    || firstRunnableSlot(workspace)
    || { slot: null, provider: providers.getProvider('ollama'), model: '' };
}

function localCandidates(workspace) {
  return normalizedSlots(workspace)
    .map(slot => slotToProvider(workspace, slot))
    .filter(candidate => candidate && LOCAL_PROVIDER_IDS.has(candidate.provider.id));
}

function cloudCandidates(workspace) {
  return normalizedSlots(workspace)
    .map(slot => slotToProvider(workspace, slot))
    .filter(candidate => candidate && CLOUD_PROVIDER_IDS.has(candidate.provider.id));
}

function localInventory(workspace) {
  return localCandidates(workspace).map(({ slot, provider, model }) => ({
    providerId: provider.id,
    modelId: model || provider.models?.[0] || '',
    backend: provider.id,
    available: true,
    contextWindow: Number(workspace.numCtx || 0) || undefined,
    supportsTools: workspace.chatMode === 'agent' ? provider.id !== 'cohira-local' : true,
    hardwareProfile: slot.localInferenceBackend || provider.type || ''
  }));
}

function inferComplexity(prompt, workspace, options = {}) {
  const promptTokenEstimate = usageMeter.countTokens(prompt || '');
  if (workspace.chatMode === 'agent' || options.requiresTools) return 'high';
  if (promptTokenEstimate > 6000) return 'high';
  if (promptTokenEstimate <= 1000) return 'low';
  return 'medium';
}

function routeMetadata(routeDecision, extra = {}) {
  if (!routeDecision) return extra;
  return {
    ...extra,
    routeDecision: {
      decisionId: routeDecision.decisionId || '',
      requestId: routeDecision.requestId || '',
      selectedMode: routeDecision.selectedMode || '',
      selectedProviderId: routeDecision.selectedProviderId || '',
      selectedModelId: routeDecision.selectedModelId || '',
      selectedEndpointId: routeDecision.selectedEndpointId || '',
      reasonCode: routeDecision.reasonCode || '',
      auditRequired: false,
      promptCapture: routeDecision.promptCapture || 'metadata',
      responseCapture: routeDecision.responseCapture || 'metadata'
    },
    routeDecisionId: routeDecision.decisionId || '',
    executionMode: routeDecision.selectedMode || ''
  };
}

function chooseProviderForDecision(workspace, decision) {
  const mode = decision?.selectedMode;
  const selectedProviderId = decision?.selectedProviderId;
  const selectedModelId = decision?.selectedModelId || '';

  if (mode === 'local') {
    return localCandidates(workspace).find(candidate =>
      (!selectedProviderId || candidate.provider.id === selectedProviderId) &&
      (!selectedModelId || selectedModelId === '*' || !candidate.model || candidate.model === selectedModelId)
    ) || localCandidates(workspace)[0] || activeFallback(workspace);
  }

  if (mode === 'cloud-api') {
    return cloudCandidates(workspace).find(candidate =>
      !selectedProviderId ||
      candidate.provider.id === selectedProviderId ||
      selectedProviderId === 'openai-compatible'
    ) || cloudCandidates(workspace)[0] || activeFallback(workspace);
  }

  if (mode === 'private') {
    return firstRunnableSlot(workspace, candidate => !LOCAL_PROVIDER_IDS.has(candidate.provider.id))
      || activeFallback(workspace);
  }

  return activeFallback(workspace);
}

function chooseStandaloneAutoCandidate(workspace, prompt, options = {}) {
  const active = activeFallback(workspace);
  const complexity = inferComplexity(prompt, workspace, options);

  if (workspace.chatMode === 'agent' || options.requiresTools) {
    return firstRunnableSlot(workspace, candidate => candidate.provider.supportsToolCalls !== false)
      || active;
  }

  if (complexity === 'low') {
    return localCandidates(workspace)[0] || active;
  }

  return active
    || localCandidates(workspace)[0]
    || cloudCandidates(workspace)[0]
    || firstRunnableSlot(workspace)
    || { slot: null, provider: providers.getProvider('ollama'), model: '' };
}

function applyCandidate(workspace, candidate, routeDecision = null) {
  const nextWorkspace = cloneWorkspace(workspace);
  nextWorkspace.provider = candidate.provider.id;
  nextWorkspace.model = candidate.model || candidate.provider.models?.[0] || '';

  if (candidate.slot?.id) {
    nextWorkspace.activeModelSlotId = candidate.slot.id;
  }

  if (candidate.provider.id === 'cohira-local') {
    nextWorkspace.localInferenceModel = nextWorkspace.model || nextWorkspace.localInferenceModel || '';
    nextWorkspace.localInferenceBackend = candidate.slot?.localInferenceBackend || nextWorkspace.localInferenceBackend || '';
    nextWorkspace.localInferenceTokenizer = candidate.slot?.localInferenceTokenizer || nextWorkspace.localInferenceTokenizer || '';
    nextWorkspace.localInferenceChatTemplateArgs = candidate.slot?.localInferenceChatTemplateArgs || nextWorkspace.localInferenceChatTemplateArgs || '';
  }

  return {
    workspace: nextWorkspace,
    provider: candidate.provider,
    routeDecision
  };
}

async function resolveAutoRoute(workspace, prompt, options = {}) {
  if (!isAutoProvider(workspace?.provider)) {
    const provider = providers.getProvider(workspace.provider);
    return { workspace, provider, routeDecision: null };
  }

  return applyCandidate(workspace, activeFallback(workspace), null);
}

module.exports = {
  AUTO_PROVIDER_ID,
  isAutoProvider,
  localInventory,
  resolveAutoRoute,
  routeMetadata,
  _private: {
    chooseProviderForDecision,
    chooseStandaloneAutoCandidate,
    inferComplexity
  }
};
