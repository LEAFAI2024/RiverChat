import http from 'node:http';
import type { TencentMemoryConfig } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import { createMemoryNamespace, createMemorySession } from './scope';
import { createTencentMemoryClient } from './client';

const namespace = createMemoryNamespace(
  { userId: 'user-one', tenantId: 'tenant-one' },
  'generation-one',
);
let server: http.Server;
let config: TencentMemoryConfig & { endpoint: string; apiKey: string; serviceId: string };
let respond: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;
let readyHealth: boolean;

beforeEach(async () => {
  readyHealth = true;
  server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.end(
        JSON.stringify(
          readyHealth
            ? {
                status: 'ok',
                stores: { vectorStore: true },
                riverchat: {
                  captureContract: 'riverchat-v1',
                  backend: 'sqlite',
                  conversationMirror: false,
                },
              }
            : { status: 'ok', stores: { vectorStore: true } },
        ),
      );
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => respond(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  config = {
    enabled: true,
    endpoint: `http://127.0.0.1:${address.port}`,
    apiKey: 'synthetic-gateway-key',
    serviceId: 'test-deployment',
    backend: 'sqlite',
    allowInsecureHttp: false,
    timeoutMs: 500,
    maxResults: 5,
    contextTokenLimit: 2000,
    maxCallsPerTurn: 2,
    maxResponseBytes: 4096,
    maxCaptureChars: 8192,
    sourceValidationLimit: 1000,
    captureBatchSize: 3,
    captureLeaseMs: 30000,
    captureMaxAttempts: 5,
    captureRetryMs: 30000,
  };
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

function client() {
  return createTencentMemoryClient({ config, namespace, fetch });
}

it('captures a completed turn with backend-owned scope, stable session and idempotency key', async () => {
  respond = (req, res, raw) => {
    expect(req.url).toBe('/v3/conversation/add');
    expect(req.headers.authorization).toBe('Bearer synthetic-gateway-key');
    const body = JSON.parse(raw);
    expect(body).toMatchObject({
      team_id: namespace.teamId,
      agent_id: namespace.agentId,
      user_id: namespace.memoryUserId,
      session_id: createMemorySession(namespace, 'conversation-one'),
      idempotency_key: 'response-one',
    });
    res.end(
      JSON.stringify({
        code: 0,
        data: { accepted_ids: ['message-one', 'message-two'], total_count: 2 },
      }),
    );
  };
  await expect(
    client().capture({
      conversationId: 'conversation-one',
      idempotencyKey: 'response-one',
      messages: [
        { role: 'user', content: 'I prefer Bangkok.', timestamp: '2026-10-23T00:00:00.000Z' },
        { role: 'assistant', content: 'Understood.', timestamp: '2026-10-23T00:00:01.000Z' },
      ],
    }),
  ).resolves.toEqual({ acceptedIds: ['message-one', 'message-two'] });
});

it('aborts a capture request when its source lease is lost', async () => {
  const controller = new AbortController();
  const request = Object.assign(
    jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (String(_input).endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            stores: { vectorStore: true },
            riverchat: {
              captureContract: 'riverchat-v1',
              backend: 'sqlite',
              conversationMirror: false,
            },
          }),
          { status: 200 },
        );
      }
      expect(init?.signal?.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    }),
    { preconnect: jest.fn() },
  );
  controller.abort(new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST'));
  const memory = createTencentMemoryClient({
    config,
    namespace,
    fetch: request as typeof fetch,
  });

  await expect(
    memory.capture({
      conversationId: 'conversation-one',
      idempotencyKey: 'response-one',
      messages: [{ role: 'user', content: 'synthetic', timestamp: new Date().toISOString() }],
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: 'MEMORY_TIMEOUT' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('aborts an already in-flight HTTP capture when its source lock signal is lost', async () => {
  let captureStarted!: () => void;
  let responseClosed!: () => void;
  const started = new Promise<void>((resolve) => {
    captureStarted = resolve;
  });
  const closed = new Promise<void>((resolve) => {
    responseClosed = resolve;
  });
  respond = (req, res) => {
    expect(req.url).toBe('/v3/conversation/add');
    res.once('close', responseClosed);
    captureStarted();
  };
  const controller = new AbortController();
  const pending = client().capture({
    conversationId: 'conversation-one',
    idempotencyKey: 'response-one',
    messages: [{ role: 'user', content: 'synthetic', timestamp: new Date().toISOString() }],
    signal: controller.signal,
  });

  await started;
  controller.abort(new Error('PRIVATE_EMAIL_MEMORY_LOCK_LOST'));
  await expect(pending).rejects.toMatchObject({ code: 'MEMORY_TIMEOUT' });
  await expect(closed).resolves.toBeUndefined();
});

it('rejects a partial acceptance instead of reporting a saved turn', async () => {
  respond = (_req, res) =>
    res.end(JSON.stringify({ code: 0, data: { accepted_ids: [], total_count: 0 } }));
  await expect(
    client().capture({
      conversationId: 'conversation-one',
      idempotencyKey: 'response-one',
      messages: [
        { role: 'user', content: 'Remember this.', timestamp: '2026-10-23T00:00:00.000Z' },
      ],
    }),
  ).rejects.toMatchObject({ code: 'MEMORY_CAPTURE_INCOMPLETE' });
});

it('does not send user content to an unpatched gateway', async () => {
  readyHealth = false;
  const calls = jest.fn();
  respond = calls;
  await expect(
    client().capture({
      conversationId: 'conversation-one',
      idempotencyKey: 'response-one',
      messages: [
        { role: 'user', content: 'private content', timestamp: '2026-10-23T00:00:00.000Z' },
      ],
    }),
  ).rejects.toMatchObject({ code: 'MEMORY_SERVICE_NOT_READY' });
  expect(calls).not.toHaveBeenCalled();
});

it('rechecks readiness after a recoverable health failure on the same client', async () => {
  const memoryClient = client();
  readyHealth = false;
  await expect(memoryClient.ready()).rejects.toMatchObject({ code: 'MEMORY_SERVICE_NOT_READY' });
  readyHealth = true;
  respond = (_req, res) => res.end(JSON.stringify({ code: 0, data: { items: [] } }));
  await expect(memoryClient.search('Bangkok')).resolves.toEqual([]);
});

it('enforces the upstream query length boundary', async () => {
  respond = (_req, res) => res.end(JSON.stringify({ code: 0, data: { items: [] } }));
  await expect(client().search('a'.repeat(2048))).resolves.toEqual([]);
  await expect(client().search('a'.repeat(2049))).rejects.toMatchObject({
    code: 'MEMORY_QUERY_TOO_LONG',
  });
});

it('represents a deleted scenario as absence', async () => {
  respond = (_req, res) => res.end(JSON.stringify({ code: 0, data: { content: null } }));
  await expect(client().readScenario('travel.md')).resolves.toBeNull();
});

it('rejects a core profile from another owner namespace', async () => {
  respond = (_req, res) =>
    res.end(
      JSON.stringify({
        code: 0,
        data: {
          content: 'private',
          version: 1,
          updated_at: '2026-10-23T00:00:00.000Z',
          team_id: namespace.teamId,
          agent_id: 'another-owner',
        },
      }),
    );
  await expect(client().readCore()).rejects.toMatchObject({ code: 'MEMORY_SCOPE_MISMATCH' });
});

it('rejects another user returned by the service', async () => {
  respond = (_req, res) =>
    res.end(
      JSON.stringify({
        code: 0,
        data: {
          items: [
            {
              id: 'other-memory',
              version: 1,
              content: 'private',
              team_id: namespace.teamId,
              agent_id: namespace.agentId,
              user_id: 'another-user',
            },
          ],
        },
      }),
    );
  await expect(client().search('Bangkok')).rejects.toMatchObject({ code: 'MEMORY_SCOPE_MISMATCH' });
});

it('does not disclose upstream failure text', async () => {
  respond = (_req, res) =>
    res.end(JSON.stringify({ code: 500, message: 'private-token-and-query' }));
  await expect(client().search('Bangkok')).rejects.toMatchObject({
    message: 'MEMORY_SERVICE_REJECTED',
  });
});

it('aborts an oversized response before parsing it', async () => {
  respond = (_req, res) => res.end('a'.repeat(4097));
  await expect(client().search('Bangkok')).rejects.toMatchObject({
    code: 'MEMORY_RESPONSE_TOO_LARGE',
  });
});

it('bounds a stalled response', async () => {
  config.timeoutMs = 100;
  respond = () => {};
  await expect(client().search('Bangkok')).rejects.toMatchObject({ code: 'MEMORY_TIMEOUT' });
});

it('does not follow redirects carrying gateway credentials', async () => {
  respond = (_req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' });
    res.end();
  };
  await expect(client().search('Bangkok')).rejects.toMatchObject({
    code: 'MEMORY_SERVICE_UNAVAILABLE',
  });
});

it('isolates reused conversation IDs and shared agent templates by user and tenant', () => {
  const secondUser = createMemoryNamespace(
    { userId: 'user-two', tenantId: 'tenant-one' },
    'generation-one',
  );
  const secondTenant = createMemoryNamespace(
    { userId: 'user-one', tenantId: 'tenant-two' },
    'generation-one',
  );
  const forgotten = createMemoryNamespace(
    { userId: 'user-one', tenantId: 'tenant-one' },
    'generation-two',
  );
  expect(
    new Set([namespace.agentId, secondUser.agentId, secondTenant.agentId, forgotten.agentId]).size,
  ).toBe(4);
  expect(createMemorySession(namespace, 'same-conversation')).not.toBe(
    createMemorySession(secondUser, 'same-conversation'),
  );
});

it.each(['', ' ', 'default', 'global', '__legacy__'])('rejects unbound owner %p', (userId) => {
  expect(() => createMemoryNamespace({ userId, tenantId: 'tenant-one' }, 'generation-one')).toThrow(
    'MEMORY_SCOPE_REQUIRED',
  );
});
