export const tokenFields = {
  inputAudio: value => value.input_tokens_details?.audio_tokens,
  outputAudio: value => value.output_tokens_details?.audio_tokens,
  inputText: value => value.input_tokens_details?.text_tokens,
  outputText: value => value.output_tokens_details?.text_tokens,
  cached: value => value.input_tokens_details?.cached_tokens,
  total: value => value.total_tokens
};

export function tokens(usages) {
  return Object.fromEntries(Object.entries(tokenFields).map(([name, read]) => {
    const values = usages.map(value => value && read(value));
    return [name, values.length && values.every(Number.isFinite) ? values.reduce((sum, v) => sum + v, 0) : null];
  }));
}

export function cost(values, rates) {
  const fields = ["inputAudio", "outputAudio", "inputText", "outputText"];
  if (!rates || !fields.every(field => Number.isFinite(values[field]) && Number.isFinite(rates[field]) && rates[field] >= 0)) return null;
  return fields.reduce((sum, field) => sum + values[field] * rates[field], 0) / 1e6;
}

export function distribution(samples) {
  if (!samples.length) return {n: 0, mean: null, p50: null, p95: null, max: null};
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: sorted.length,
    mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
    p50: sorted[Math.ceil(sorted.length * .5) - 1],
    p95: sorted[Math.ceil(sorted.length * .95) - 1],
    max: sorted.at(-1)
  };
}

export async function network(pc) {
  const stats = await pc.getStats();
  const pair = [...stats.values()].find(item => item.type === "transport" && item.selectedCandidatePairId);
  const candidate = stats.get(pair?.selectedCandidatePairId);
  const inbound = [...stats.values()].find(item => item.type === "inbound-rtp" && item.kind === "audio");
  const outbound = [...stats.values()].find(item => item.type === "outbound-rtp" && item.kind === "audio");
  return {
    ice: pc.iceConnectionState,
    rttMs: candidate?.currentRoundTripTime == null ? null : candidate.currentRoundTripTime * 1000,
    jitterMs: inbound?.jitter == null ? null : inbound.jitter * 1000,
    packetsLost: inbound?.packetsLost ?? null,
    bytesReceived: inbound?.bytesReceived ?? null,
    bytesSent: outbound?.bytesSent ?? null
  };
}
