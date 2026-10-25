/** Parse a source envelope, escaping only the exact historical clipping marker.
 * Clipped row text is not reconstructed. Callers must validate reference identities.
 */
export function parseWorkReferenceResult(output: string): object | undefined {
  try {
    const parsed: object | null = JSON.parse(output);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : undefined;
  } catch {
    const markers = [
      ...output.matchAll(/\n+… \[truncated: ([1-9]\d*) chars exceeded ([1-9]\d*) limit\] …\n+/g),
    ];
    if (markers.length !== 1) return undefined;
    const [marker] = markers;
    const originalLength = Number(marker[1]);
    const limit = Number(marker[2]);
    if (!Number.isSafeInteger(originalLength) || originalLength <= limit || limit !== output.length)
      return undefined;
    try {
      const escaped = JSON.stringify(marker[0]).slice(1, -1);
      const parsed: object | null = JSON.parse(output.replace(marker[0], escaped));
      if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) return undefined;
      const data = parsed.data;
      if (!data || typeof data !== 'object' || !('selectableReferences' in data)) return undefined;
      const references = data.selectableReferences;
      if (!Array.isArray(references) || JSON.stringify(references).includes(escaped))
        return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  }
}
