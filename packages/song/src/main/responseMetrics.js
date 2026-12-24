// Per-model-call generated-token counters and output timing. Never use input
// tokens, loading time, or tool execution time as generation throughput.
function generatedCount(value) {
  const u = value?.last_token_usage || value?.info?.last_token_usage || value?.usage || value;
  const native = value?.usageMetadata || value?.usage_metadata;
  const cohere = value?.tokens || value?.usage?.tokens || value?.meta?.tokens;
  const bedrock = value?.['amazon-bedrock-invocationMetrics'] || value?.invocationMetrics;
  const candidate = u?.completion_tokens ?? u?.output_tokens ?? u?.outputTokens ?? u?.completionTokens ??
    value?.eval_count ?? value?.x_groq?.usage?.completion_tokens ?? cohere?.output_tokens ??
    bedrock?.outputTokenCount ?? (native?.candidatesTokenCount == null ? undefined :
      Number(native.candidatesTokenCount) + Number(native.thoughtsTokenCount || 0));
  return candidate != null && Number.isFinite(Number(candidate)) && Number(candidate) >= 0
    ? Number(candidate) : null;
}

class GenerationClock {
  constructor(now = Date.now) { this.now = now; this.last = null; this.duration = 0; this.events = 0; }
  output() {
    const at = this.now();
    if (this.last != null) this.duration += Math.max(0, at - this.last);
    this.last = at; this.events++;
  }
  pause() { this.last = null; }
  metrics(usage, content = '', reasoning = '', timing = {}) {
    const actual = generatedCount(usage);
    const generatedTokens = actual ?? Math.max(content.length + reasoning.length ? 1 : 0, Math.floor((content.length + reasoning.length) / 4));
    const providerMs = Number(timing.eval_duration) / 1e6 || Number(timing.timings?.predicted_ms) || Number(timing.codexGenerationMs) || 0;
    const generationDuration = providerMs > 0 ? providerMs : this.duration;
    return {
      generatedTokens, tokenUsageEstimated: actual == null,
      generationDuration, throughputSource: providerMs > 0 ? 'provider-timing' : 'stream-output-window',
      tps: generationDuration > 0 ? generatedTokens / (generationDuration / 1000) : null
    };
  }
}
module.exports = { generatedCount, GenerationClock };
