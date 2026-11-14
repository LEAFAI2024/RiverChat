import type { HubV2Recipient } from './v2';

/** Send a single v2 receipt. On ambiguous delivery the caller must recheck authority and issue
 * a fresh capability before retrying. The response is not evidence of Agent acceptance. */
export async function sendAgentReceipt(input: {
  baseUrl: string;
  messageId: string;
  recipient: HubV2Recipient;
  kind: 'connector_persisted' | 'agent_ack';
  capability: string;
  timeoutMs: number;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
}): Promise<void> {
  input = Object.freeze({ ...input, recipient: Object.freeze({ ...input.recipient }) });
  const present = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value;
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
  const r = input.recipient;
  const direct =
    r?.principalType === 'agent' &&
    r.ownerId === null &&
    r.projectId === null &&
    r.projectScope === 'unscoped' &&
    r.organizationId === null &&
    r.organizationScope === 'unscoped';
  if (
    !present(input.messageId) ||
    ['.', '..'].includes(input.messageId) ||
    typeof input.capability !== 'string' ||
    !input.capability ||
    input.capability.length > 16384 ||
    input.capability.trim() !== input.capability ||
    /[\r\n]/.test(input.capability) ||
    !r ||
    ![r.tenantId, r.address, r.principalId].every(present) ||
    (!direct && !present(r.ownerId)) ||
    r.principalType !== 'agent' ||
    !['connector_persisted', 'agent_ack'].includes(input.kind) ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 2_147_483_647
  )
    throw new Error('INVALID_HUB_RECEIPT_CONFIG');
  let base: URL;
  try {
    base = new URL(input.baseUrl);
  } catch {
    throw new Error('INVALID_HUB_RECEIPT_CONFIG');
  }
  if (
    !(base.protocol === 'https:' || (base.protocol === 'http:' && privateHost(base.hostname))) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  )
    throw new Error('INVALID_HUB_RECEIPT_CONFIG');
  const url = new URL(`/v2/messages/${encodeURIComponent(input.messageId)}/receipts`, base);
  let response: Response;
  try {
    response = await input.fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${input.capability}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: input.kind }),
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new Error('HUB_RECEIPT_UNCONFIRMED');
  }
  if (response.status !== 200) throw new Error('HUB_RECEIPT_UNCONFIRMED');
  let payload: unknown;
  try {
    if (!response.body) throw new Error('missing body');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let content = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 65536) {
          await reader.cancel();
          throw new Error('response too large');
        }
        content += decoder.decode(chunk.value, { stream: true });
      }
      content += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    payload = JSON.parse(content);
  } catch {
    throw new Error('HUB_RECEIPT_UNCONFIRMED');
  }
  if (!payload || typeof payload !== 'object' || !('receipt' in payload))
    throw new Error('HUB_RECEIPT_UNCONFIRMED');
  const value = payload.receipt;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('HUB_RECEIPT_UNCONFIRMED');
  const receipt = value as Record<string, unknown>;
  if (
    receipt.messageId !== input.messageId ||
    receipt.kind !== input.kind ||
    receipt.tenantId !== r.tenantId ||
    receipt.recipient !== r.address ||
    receipt.principalId !== r.principalId ||
    receipt.principalType !== r.principalType ||
    receipt.ownerId !== r.ownerId ||
    receipt.projectId !== r.projectId ||
    receipt.projectScope !== r.projectScope ||
    receipt.organizationId !== r.organizationId ||
    receipt.organizationScope !== r.organizationScope
  )
    throw new Error('HUB_RECEIPT_UNCONFIRMED');
}
