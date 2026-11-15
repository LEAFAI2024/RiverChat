import type { HubProjectScope } from './v2';

export type HubSubmitRecipient = {
  tenantId: string;
  address: string;
  principalId: string;
  projectId: string | null;
  projectScope: HubProjectScope;
};

export type HubSubmitRequest = {
  projectId: string | null;
  senderProjectScope: HubProjectScope;
  recipient: HubSubmitRecipient;
  kind: string;
  replyToMessageId?: string;
  body: string;
  idempotencyKey: string;
};

export type HubSubmitResult =
  | { status: 'accepted'; messageId: string }
  | { status: 'unknown_delivery'; httpStatus?: number };

const text = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 1024 && v.trim() === v;
const MAX_HUB_MESSAGE_BYTES = 60 * 1024;
const MAX_HUB_REQUEST_BYTES = 64 * 1024;
const scoped = (scope: HubProjectScope, id: string | null) =>
  scope === 'project' ? text(id) : ['individual', 'unscoped'].includes(scope) && id === null;
const privateHost = (hostname: string) => {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    host === 'localhost' ||
    host === 'host.docker.internal' ||
    host === 'messenger-hub' ||
    host === 'leaf-hub' ||
    host === '::1' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
};

/** Validates and serializes the exact payload before acquiring a durable send claim. */
export function serializeHubV2Request(request: HubSubmitRequest): string {
  if (
    !request ||
    !request.recipient ||
    !scoped(request.senderProjectScope, request.projectId) ||
    !scoped(request.recipient.projectScope, request.recipient.projectId) ||
    ![
      request.recipient.tenantId,
      request.recipient.address,
      request.recipient.principalId,
      request.kind,
      request.idempotencyKey,
    ].every(text) ||
    (request.kind === 'reply'
      ? !text(request.replyToMessageId) || request.replyToMessageId.length > 128
      : request.replyToMessageId !== undefined) ||
    typeof request.body !== 'string' ||
    request.body.length === 0
  )
    throw new Error('INVALID_HUB_V2_SUBMIT');
  if (request.idempotencyKey.length > 255) throw new Error('HUB_V2_IDEMPOTENCY_KEY_TOO_LONG');
  if (Buffer.byteLength(request.body, 'utf8') > MAX_HUB_MESSAGE_BYTES)
    throw new Error('HUB_V2_BODY_TOO_LARGE');
  const recipient = request.recipient;
  const payload = JSON.stringify({
    projectId: request.projectId,
    senderProjectScope: request.senderProjectScope,
    recipient: {
      tenantId: recipient.tenantId,
      address: recipient.address,
      principalId: recipient.principalId,
      projectId: recipient.projectId,
      projectScope: recipient.projectScope,
    },
    kind: request.kind,
    ...(request.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: request.replyToMessageId }),
    body: request.body,
    idempotencyKey: request.idempotencyKey,
  });
  if (Buffer.byteLength(payload, 'utf8') > MAX_HUB_REQUEST_BYTES)
    throw new Error('HUB_V2_REQUEST_TOO_LARGE');
  return payload;
}

/**
 * Unmounted transport only. A trusted host supplies the authenticated sender token and an
 * independently authorized recipient; neither a model nor an OpenIM ID supplies authority.
 * Never automatically retry: an uncertain response may follow a successful durable write.
 */
export function createHubV2Submit(input: {
  baseUrl: string;
  timeoutMs: number;
  getSenderToken: () => Promise<string>;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
}) {
  const base = new URL(input.baseUrl);
  if (
    !(base.protocol === 'https:' || (base.protocol === 'http:' && privateHost(base.hostname))) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 2_147_483_647 ||
    typeof input.getSenderToken !== 'function' ||
    typeof input.fetch !== 'function'
  )
    throw new Error('INVALID_HUB_V2_CONFIG');
  const config = Object.freeze({ ...input });
  return async (request: HubSubmitRequest): Promise<HubSubmitResult> => {
    const payload = serializeHubV2Request(request);
    const recipient = Object.freeze({ ...request.recipient });
    const sentBody = request.body;
    const sentKind = request.kind;
    const replyToMessageId = request.replyToMessageId;
    const senderProjectId = request.projectId;
    const senderProjectScope = request.senderProjectScope;
    const tokenSignal = AbortSignal.timeout(config.timeoutMs);
    const waitForTokenTimeout = new Promise<never>((_, reject) =>
      tokenSignal.addEventListener('abort', () => reject(new Error('HUB_V2_TOKEN_UNAVAILABLE')), {
        once: true,
      }),
    );
    const token = await Promise.race([config.getSenderToken(), waitForTokenTimeout]);
    if (
      typeof token !== 'string' ||
      !token ||
      token.length > 16384 ||
      token.trim() !== token ||
      /[\r\n]/.test(token)
    )
      throw new Error('INVALID_HUB_V2_TOKEN');
    let response: Response;
    const signal = AbortSignal.timeout(config.timeoutMs);
    const waitForTimeout = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error('HUB_V2_TIMEOUT')), { once: true }),
    );
    try {
      response = await Promise.race([
        config.fetch(new URL('/v2/messages', base), {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: payload,
          redirect: 'error',
          signal,
        }),
        waitForTimeout,
      ]);
    } catch {
      return { status: 'unknown_delivery' };
    }
    if (response.status !== 201) return { status: 'unknown_delivery', httpStatus: response.status };
    try {
      if (!response.body) return { status: 'unknown_delivery', httpStatus: 201 };
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await Promise.race([reader.read(), waitForTimeout]);
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 128 * 1024) {
          void reader.cancel().catch(() => undefined);
          return { status: 'unknown_delivery', httpStatus: 201 };
        }
        chunks.push(chunk.value);
      }
      const payload: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        !('message' in payload)
      )
        return { status: 'unknown_delivery', httpStatus: 201 };
      const message = payload.message;
      if (
        !message ||
        typeof message !== 'object' ||
        Array.isArray(message) ||
        !('id' in message) ||
        !text(message.id) ||
        !('schemaVersion' in message) ||
        message.schemaVersion !== 2 ||
        !('recipient' in message) ||
        message.recipient !== recipient.address ||
        !('recipientTenantId' in message) ||
        message.recipientTenantId !== recipient.tenantId ||
        !('recipientPrincipalId' in message) ||
        message.recipientPrincipalId !== recipient.principalId ||
        !('recipientProjectId' in message) ||
        message.recipientProjectId !== recipient.projectId ||
        !('recipientProjectScope' in message) ||
        message.recipientProjectScope !== recipient.projectScope ||
        !('projectId' in message) ||
        message.projectId !== senderProjectId ||
        !('senderProjectScope' in message) ||
        message.senderProjectScope !== senderProjectScope ||
        !('kind' in message) ||
        message.kind !== sentKind ||
        !('body' in message) ||
        message.body !== sentBody ||
        (replyToMessageId !== undefined &&
          (!('replyToMessageId' in message) || message.replyToMessageId !== replyToMessageId))
      )
        return { status: 'unknown_delivery', httpStatus: 201 };
      return { status: 'accepted', messageId: message.id };
    } catch {
      return { status: 'unknown_delivery', httpStatus: 201 };
    }
  };
}
