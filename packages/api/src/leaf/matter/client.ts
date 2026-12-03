import type { MatterContext } from './context';

export interface MatterClientOptions {
  serviceUrl: string;
  serviceKey: string;
  captureKey?: string;
  timeoutMs: number;
  fetch: typeof fetch;
}
export type MatterClientCall =
  | { method: 'GET'; context: MatterContext; matterId?: string; cursor?: string; searchBy?: 'number' | 'name' | 'importance'; search?: string; sortBy?: 'date' | 'number' | 'importance' | 'name' }
  | { method: 'PATCH'; context: MatterContext; matterId: string; body: unknown }
  | { method: 'POST'; context: MatterContext; idempotencyKey: string; body: unknown }
  | { method: 'CAPTURE'; context: MatterContext; body: unknown }
  | { method: 'CANDIDATES'; context: MatterContext; cursor?: string };
export type MatterClient = (call: MatterClientCall) => Promise<{ status: number; body: unknown }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The host supplies verified session context; this client must never be called with browser identity fields. */
export function createMatterClient(options: MatterClientOptions): MatterClient {
  let base: URL;
  try {
    base = new URL(options.serviceUrl);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
    if (
      (!local && base.protocol !== 'https:') ||
      (local && !['http:', 'https:'].includes(base.protocol)) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== '/' ||
      options.serviceKey.length < 32 ||
      options.serviceKey.length > 2048 ||
      /\s/u.test(options.serviceKey) ||
      !Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > 120000 ||
      typeof options.fetch !== 'function'
    )
      throw new Error('invalid');
  } catch {
    throw new Error('MATTER_SERVICE_CONFIG_INVALID');
  }

  return async (call: MatterClientCall): Promise<{ status: number; body: unknown }> => {
    const { owner, scope } = call.context;
    if (!owner || !scope) throw new Error('MATTER_CONTEXT_INVALID');
    if (
      call.method === 'GET' &&
      ((call.matterId && !uuid.test(call.matterId)) ||
        (call.cursor && (call.cursor.length > 2048 || /[\x00-\x1f\x7f]/u.test(call.cursor))) ||
        (call.matterId && (call.cursor || call.search || call.searchBy || call.sortBy)))
    )
      throw new Error('MATTER_INPUT_INVALID');
    if (call.method === 'PATCH' && !uuid.test(call.matterId))
      throw new Error('MATTER_INPUT_INVALID');
    if (call.method === 'CANDIDATES' && call.cursor &&
        (call.cursor.length > 2048 || /[\x00-\x1f\x7f]/u.test(call.cursor)))
      throw new Error('MATTER_INPUT_INVALID');
    if (call.method === 'POST' && !/^[\x21-\x2b\x2d-\x7e]{1,256}$/u.test(call.idempotencyKey))
      throw new Error('MATTER_INPUT_INVALID');
    if (
      (call.method === 'CAPTURE' || call.method === 'CANDIDATES') &&
      (!options.captureKey ||
        options.captureKey.length < 32 ||
        options.captureKey.length > 2048 ||
        /\s/u.test(options.captureKey) ||
        options.captureKey === options.serviceKey)
    )
      throw new Error('MATTER_CAPTURE_CONFIG_INVALID');
    const url = new URL(
      call.method === 'CAPTURE' || call.method === 'CANDIDATES'
        ? `/v1/captures/chat${call.method === 'CANDIDATES' ? '/candidates' : ''}`
        : `/v1/matters${(call.method === 'GET' || call.method === 'PATCH') && call.matterId ? `/${call.matterId}` : ''}`,
      base,
    );
    if (call.method === 'GET' && call.cursor) url.searchParams.set('cursor', call.cursor);
    if (call.method === 'CANDIDATES' && call.cursor) url.searchParams.set('cursor', call.cursor);
    if (call.method === 'GET' && call.sortBy) url.searchParams.set('sortBy', call.sortBy);
    if (call.method === 'GET' && call.search) {
      if (!call.searchBy || call.search.length > 128 || /[\x00-\x1f\x7f]/u.test(call.search)) throw new Error('MATTER_INPUT_INVALID');
      url.searchParams.set('searchBy', call.searchBy);
      url.searchParams.set('search', call.search);
    }
    const context = Buffer.from(
      JSON.stringify({
        actor: { tenantId: owner.tenantId, userId: owner.riverUserId, sessionId: owner.sessionId },
        scope,
      }),
      'utf8',
    ).toString('base64url');
    if (context.length > 8192) throw new Error('MATTER_CONTEXT_INVALID');
    let response: Response;
    let method: RequestInit['method'] = 'GET';
    if (call.method === 'POST' || call.method === 'CAPTURE') method = 'POST';
    else if (call.method === 'PATCH') method = 'PATCH';
    try {
      response = await options.fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${options.serviceKey}`,
          'x-matter-context': context,
          ...(call.method === 'POST'
            ? { 'content-type': 'application/json', 'idempotency-key': call.idempotencyKey }
            : {}),
          ...(call.method === 'PATCH' ? { 'content-type': 'application/json' } : {}),
          ...(call.method === 'CAPTURE'
            ? { 'content-type': 'application/json', 'x-matter-capture-key': options.captureKey! }
            : {}),
          ...(call.method === 'CANDIDATES' ? { 'x-matter-capture-key': options.captureKey! } : {}),
        },
        ...(call.method === 'POST' || call.method === 'CAPTURE' || call.method === 'PATCH'
          ? { body: JSON.stringify(call.body) }
          : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const declared = response.headers.get('content-length');
      if (declared && (!/^\d+$/u.test(declared) || Number(declared) > 1048576))
        throw new Error('invalid');
      if (!response.body) throw new Error('invalid');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 1048576) {
          await reader.cancel();
          throw new Error('invalid');
        }
        chunks.push(part.value);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return { status: response.status, body };
    } catch {
      throw new Error('MATTER_SERVICE_UNAVAILABLE');
    }
  };
}
