/** Return only an ID supplied by our own user or role read endpoint. */
export function accessReadRequestId(errors: unknown[]): string | undefined {
  for (const error of errors) {
    if (!error || typeof error !== 'object') continue;
    const candidate = error as { config?: { url?: unknown }; response?: { headers?: Record<string, unknown> } };
    const url = candidate.config?.url;
    if (typeof url !== 'string' || !/\/api\/(?:user|roles\/[^/?#]+)(?:[?#]|$)/.test(url)) continue;
    const id = candidate.response?.headers?.['x-request-id'];
    if (typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) return id;
  }
  return undefined;
}
