/** Initialization must not pre-reserve the headroom that the SDK owns. */
export function initializeContextLimit(
  baseContextTokens: number,
  maxContextTokens?: number,
): number {
  return maxContextTokens != null && maxContextTokens > 0
    ? maxContextTokens
    : Math.max(1024, Math.round(baseContextTokens));
}

/** The SDK reserves summarization headroom; the host only bounds the model window. */
export function computeEffectiveMaxContextTokens(
  reserveRatio: number | undefined,
  baseContextTokens: number | undefined,
  maxContextTokens: number | undefined,
): number | undefined {
  if (reserveRatio == null || reserveRatio <= 0 || reserveRatio >= 1 || baseContextTokens == null) {
    return maxContextTokens;
  }
  return Math.min(maxContextTokens ?? baseContextTokens, baseContextTokens);
}
