import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { AccessPayload } from './permissions';
import { FoundationError, requireId } from './types';
import { parseAccess } from './permissions';

export interface AccessClient {
  getUserAccess(userId: string, groupId: string): Promise<AccessPayload>;
}

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
  result: z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    })
    .optional(),
});

export class AccessRightClient implements AccessClient {
  private readonly endpoint?: URL;
  constructor(
    private readonly options: {
      getSecret: () => string | Promise<string>;
      endpoint?: string;
      fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
      timeoutMs?: number;
      reportTransportFailure?: (diagnostic: {
        requestId: string;
        kind: 'network' | 'timeout' | 'http';
        status?: number;
      }) => void;
    },
  ) {
    let endpoint: URL | undefined;
    try {
      if (options.endpoint) {
        const candidate = new URL(options.endpoint);
        const isLoopbackHttp =
          candidate.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(candidate.hostname.toLowerCase());
        const isConfiguredAccessHttp =
          candidate.protocol === 'http:' &&
          candidate.hostname === '18.140.20.20' &&
          candidate.port === '';
        if (
          (candidate.protocol === 'https:' || isLoopbackHttp || isConfiguredAccessHttp) &&
          !candidate.username &&
          !candidate.password &&
          !candidate.hash &&
          !candidate.search &&
          candidate.pathname === '/api/mcp'
        ) {
          endpoint = candidate;
        }
      }
    } catch {
      // Keep the client constructible so a broken optional Access Right
      // integration cannot prevent the independent login service from starting.
    }
    this.endpoint = endpoint;
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 30000)
    ) {
      throw new FoundationError('INVALID_TIMEOUT');
    }
  }

  private reportTransportFailure(diagnostic: {
    requestId: string;
    kind: 'network' | 'timeout' | 'http';
    status?: number;
  }): void {
    try {
      this.options.reportTransportFailure?.(diagnostic);
    } catch {
      process.emitWarning('Access transport diagnostic reporter failed', {
        code: 'ACCESS_DIAGNOSTIC_REPORTER_FAILED',
      });
    }
  }

  async getUserAccess(userId: string, groupId: string): Promise<AccessPayload> {
    requireId(userId);
    requireId(groupId);
    if (!this.endpoint) {
      throw new FoundationError('INVALID_ACCESS_ENDPOINT');
    }
    const secret = await this.options.getSecret();
    if (!secret || secret.trim() !== secret || /[\r\n]/.test(secret)) {
      throw new FoundationError('ACCESS_SECRET_UNAVAILABLE');
    }
    const requestId = randomUUID();
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? 15000);
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
          'x-api-key': secret,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: requestId,
          method: 'tools/call',
          params: { name: 'get_user_access', arguments: { user_id: userId, group_id: groupId } },
        }),
      });
    } catch {
      this.reportTransportFailure({ requestId, kind: signal.aborted ? 'timeout' : 'network' });
      throw new FoundationError('ACCESS_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      this.reportTransportFailure({ requestId, kind: 'http', status: response.status });
      throw new FoundationError(
        response.status === 401 || response.status === 403
          ? 'ACCESS_SERVICE_AUTH_FAILED'
          : 'ACCESS_TRANSPORT_FAILED',
      );
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new FoundationError('INVALID_ACCESS_ENVELOPE');
    }
    const result = envelope.safeParse(data);
    if (
      !result.success ||
      result.data.id !== requestId ||
      result.data.error ||
      !result.data.result ||
      result.data.result.isError ||
      result.data.result.content.length !== 1
    ) {
      throw new FoundationError('INVALID_ACCESS_ENVELOPE');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(result.data.result.content[0].text);
    } catch {
      throw new FoundationError('INVALID_ACCESS_RESPONSE');
    }
    return parseAccess(payload, userId, groupId);
  }
}
