import { z } from 'zod';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import { agentReceiveSourceSchema } from './agentReceiveSourceSchema';

const messageIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((v) => v.trim() === v);

function isPrivateHost(hostname: string): boolean {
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
}

/** Host must supply a workload-authorized, message-scoped token. Non-200 and malformed results
 * throw; absence and service failure are not authorization. Only supports the Hub non-room route. */
export function createAgentReceiveSourceClient(input: {
  baseUrl: string;
  timeoutMs: number;
  issueToken: (messageId: string) => Promise<string>;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
}) {
  const base = new URL(input.baseUrl);
  if (
    !(base.protocol === 'https:' || (base.protocol === 'http:' && isPrivateHost(base.hostname))) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 30000
  )
    throw new Error('INVALID_AGENT_RECEIVE_SOURCE_CLIENT_CONFIG');
  return async (messageId: string): Promise<AgentReceiveSource> => {
    if (!messageIdSchema.safeParse(messageId).success || messageId === '.' || messageId === '..')
      throw new Error('INVALID_AGENT_RECEIVE_SOURCE_SUBJECT');
    const signal = AbortSignal.timeout(input.timeoutMs);
    const timedOut = new Promise<never>((_, reject) =>
      signal.addEventListener(
        'abort',
        () => reject(new Error('AGENT_RECEIVE_SOURCE_UNAVAILABLE')),
        {
          once: true,
        },
      ),
    );
    const token = await Promise.race([input.issueToken(messageId), timedOut]);
    if (
      typeof token !== 'string' ||
      !token ||
      token.length > 16384 ||
      token.trim() !== token ||
      /[\r\n]/.test(token)
    )
      throw new Error('AGENT_RECEIVE_SOURCE_UNAVAILABLE');
    const response = await Promise.race([
      input.fetch(
        new URL(
          `/internal/v2/messages/${encodeURIComponent(messageId)}/agent-receive-source`,
          base,
        ),
        {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          redirect: 'error',
          signal,
        },
      ),
      timedOut,
    ]);
    if (response.status !== 200 || !response.body)
      throw new Error('AGENT_RECEIVE_SOURCE_UNAVAILABLE');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await Promise.race([reader.read(), timedOut]);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 32768) {
        void reader.cancel().catch(() => undefined);
        throw new Error('AGENT_RECEIVE_SOURCE_UNAVAILABLE');
      }
      chunks.push(part.value);
    }
    const result = agentReceiveSourceSchema.safeParse(
      JSON.parse(Buffer.concat(chunks, size).toString('utf8')),
    );
    if (!result.success || result.data.messageId !== messageId)
      throw new Error('AGENT_RECEIVE_SOURCE_UNAVAILABLE');
    return result.data;
  };
}
