import express from 'express';
import { once } from 'node:events';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { configSchema } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { FilexActorRequest } from '../filex';
import { createFilexRealtimeHandlers } from './realtime';

// Real HTTP and WebSocket transports; only the external FileX service is simulated here.
async function fixture() {
  const headers: Record<string, string | string[] | undefined>[] = [];
  let providerTicketStatus = 200;
  let providerHandshakeStatus: number | undefined;
  const provider = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/auth/me') {
      res.end(JSON.stringify({ user: { email: 'test@example.com' }, realm: 'test-project' }));
    } else if (req.url === '/api/files/ws-ticket' && req.method === 'POST') {
      headers.push(req.headers);
      if (providerTicketStatus !== 200) {
        res.statusCode = providerTicketStatus;
        res.end('opaque-provider-secret');
        return;
      }
      res.end(
        JSON.stringify({
          ticket: 'external-service-test-ticket',
          ws_url: 'ws://untrusted.invalid/api/ws',
        }),
      );
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  const providerSockets = new WebSocketServer({
    server: provider,
    verifyClient: (_info, done) => {
      if (providerHandshakeStatus === undefined) done(true);
      else done(false, providerHandshakeStatus, 'opaque-provider-secret');
    },
  });
  let providerClient: WebSocket | undefined;
  providerSockets.on('connection', (client) => {
    providerClient = client;
    client.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'subscribe')
        client.send(JSON.stringify({ type: 'presence', path: message.path, users: [] }));
      if (message.type === 'ping') client.send(JSON.stringify({ type: 'pong' }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerPort = (provider.address() as AddressInfo).port;
  const config = Object.assign(
    configSchema.shape.filex.parse({
      allowedAddresses: [`127.0.0.1:${providerPort}`],
      resources: [
        {
          id: 'test',
          revision: 1,
          tenantId: 'test-tenant',
          groupId: '764',
          serverUrl: `http://127.0.0.1:${providerPort}`,
          realm: 'test-project',
          rootPath: 'Documents://project',
          displayName: 'Test project',
        },
      ],
    }),
    { realtimeRecheckMs: 1_000 },
  );
  let authorized = true;
  let tokenValid = true;
  let currentRole = 'USER';
  const logError = jest.fn();
  const realtime = createFilexRealtimeHandlers(
    {
      getConfig: async () => config,
      resolvePrincipal: async () => {
        if (!authorized) throw new Error('test session revoked');
        return { tenantId: 'test-tenant', riverUserId: 'test-user', email: 'test@example.com' };
      },
      authorizeFilexRole: async (req) => authorized && req.user?.role === 'USER',
      isFilexProjectEnabled: async () => authorized,
      isProjectMember: async () => authorized,
      logError,
    },
    async () =>
      tokenValid ? { _id: 'test-user', email: 'test@example.com', role: currentRole } : null,
  );
  const app = express();
  app.use((req, _res, next) => {
    (req as FilexActorRequest).user = { _id: 'test-user', email: 'test@example.com', role: 'USER' };
    next();
  });
  app.post(/^\/api\/filex\/native\/([1-9]\d*)\/api\/files\/ws-ticket$/, (req, res) => {
    void realtime.ticket(req, res);
  });
  const server = createServer(app);
  realtime.attach(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clients: WebSocket[] = [];
  const mint = async (group = '764') => {
    const response = await fetch(`${origin}/api/filex/native/${group}/api/files/ws-ticket`, {
      method: 'POST',
    });
    return {
      status: response.status,
      data: (await response.json()) as { ticket: string; ws_url: string; error_code?: string },
    };
  };
  const socket = (value: { ticket: string; ws_url: string }, originHeader = origin) => {
    const ws = new WebSocket(`${value.ws_url}?ticket=${value.ticket}`, { origin: originHeader });
    ws.on('error', () => undefined);
    clients.push(ws);
    return ws;
  };
  const dispose = async () => {
    realtime.close();
    for (const client of clients) client.terminate();
    for (const client of providerSockets.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => providerSockets.close(() => resolve()));
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  };
  return {
    mint,
    socket,
    dispose,
    config,
    headers,
    revoke: () => {
      authorized = false;
    },
    providerClient: () => providerClient,
    logError,
    rejectProviderTicket: (status: number) => {
      providerTicketStatus = status;
    },
    rejectProviderHandshake: (status: number) => {
      providerHandshakeStatus = status;
    },
    retireToken: () => {
      tokenValid = false;
    },
    changeRole: () => {
      currentRole = 'BLOCKED';
    },
    stop: realtime.close,
  };
}

let active: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  active = await fixture();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await active.dispose();
});

it('relays native presence and keeps upstream ticket, identity and routing server-owned', async () => {
  const result = await active.mint();
  expect(result.status).toBe(200);
  expect(result.data.ticket).not.toContain('external-service');
  expect(new URL(result.data.ws_url).pathname).toBe('/api/filex/native/764/api/ws');
  expect(new URL(result.data.ws_url).protocol).toBe('ws:');
  const client = active.socket(result.data);
  await once(client, 'open');
  const message = once(client, 'message');
  client.send(JSON.stringify({ type: 'subscribe', path: 'Documents://project' }));
  expect(JSON.parse((await message)[0].toString())).toEqual({
    type: 'presence',
    path: 'Documents://project',
    users: [],
  });
  expect(active.headers[0]).toMatchObject({
    'x-auth-user': 'test-user',
    'x-auth-email': 'test@example.com',
    'x-filex-root': 'Documents://project',
  });
});

it('preserves upstream ticket failure status and logs only safe realtime diagnostics', async () => {
  active.rejectProviderTicket(503);
  const result = await active.mint();
  const client = active.socket(result.data);
  const [, response] = await once(client, 'unexpected-response');

  expect(active.logError).toHaveBeenCalledWith(
    '[filex] Realtime provider ticket rejected',
    { type: 'FilexUpstreamResponse', status: 503 },
  );
  expect(active.logError).toHaveBeenCalledWith(
    '[filex] Realtime connection failed',
    { type: 'Error', status: 502, error_code: 'FILEX_REALTIME_UNAVAILABLE' },
  );
  expect(JSON.stringify(active.logError.mock.calls)).not.toContain('opaque-provider-secret');
  expect(response.statusCode).toBe(502);
});

it('records rejected provider WebSocket handshakes without forwarding response content', async () => {
  active.rejectProviderHandshake(503);
  const result = await active.mint();
  const client = active.socket(result.data);
  const [, response] = await once(client, 'unexpected-response');

  expect(active.logError).toHaveBeenCalledWith(
    '[filex] Realtime provider handshake rejected',
    { type: 'FilexUpstreamResponse', status: 503 },
  );
  expect(response.statusCode).toBe(502);
  const forwardedBody = await new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () => resolve(Buffer.concat(chunks)));
  });
  expect(forwardedBody).toHaveLength(0);
  expect(JSON.stringify(active.logError.mock.calls)).not.toContain('opaque-provider-secret');
});

it('consumes relay tickets once and rejects another Origin', async () => {
  const result = await active.mint();
  const bad = active.socket(result.data, 'http://another.invalid');
  expect((await once(bad, 'unexpected-response'))[1].statusCode).toBe(403);
  const replay = active.socket(result.data);
  expect((await once(replay, 'unexpected-response'))[1].statusCode).toBe(403);
});

it('rejects expired tickets and resource revision changes before upgrade', async () => {
  const result = await active.mint();
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_001);
  const expired = active.socket(result.data);
  expect((await once(expired, 'unexpected-response'))[1].statusCode).toBe(403);
  jest.restoreAllMocks();
  const another = await active.mint();
  active.config.resources[0].revision++;
  const changed = active.socket(another.data);
  expect((await once(changed, 'unexpected-response'))[1].statusCode).toBe(409);
});

it('closes both sides after current RiverChat admission is revoked', async () => {
  const result = await active.mint();
  const client = active.socket(result.data);
  await once(client, 'open');
  const closed = once(client, 'close');
  const upstreamClosed = once(active.providerClient()!, 'close');
  active.revoke();
  expect((await closed)[0]).toBe(1008);
  await upstreamClosed;
  expect((await active.mint()).status).toBe(503);
});

it.each(['Documents://elsewhere', 'brf://Other/project', 'Documents://project/%2e%2e/secret'])(
  'rejects subscription outside the configured root: %s',
  async (path) => {
    const result = await active.mint();
    const client = active.socket(result.data);
    await once(client, 'open');
    const closed = once(client, 'close');
    client.send(JSON.stringify({ type: 'subscribe', path }));
    expect((await closed)[0]).toBe(1008);
  },
);

it('closes instead of forwarding an upstream event outside the configured root', async () => {
  const result = await active.mint();
  const client = active.socket(result.data);
  await once(client, 'open');
  const closed = once(client, 'close');
  active
    .providerClient()!
    .send(JSON.stringify({ type: 'change', path: 'Other://secret', name: 'private' }));
  expect((await closed)[0]).toBe(1008);
});

it('translates native brf subscription paths to the actual FileX room and back', async () => {
  const result = await active.mint();
  const client = active.socket(result.data);
  await once(client, 'open');
  const presence = once(client, 'message');
  client.send(JSON.stringify({ type: 'subscribe', path: 'brf://Documents/project' }));
  expect(JSON.parse((await presence)[0].toString()).path).toBe('brf://Documents/project');
  const change = once(client, 'message');
  active
    .providerClient()!
    .send(JSON.stringify({ type: 'change', path: 'Documents://project', action: 'upload' }));
  expect(JSON.parse((await change)[0].toString())).toEqual({
    type: 'change',
    path: 'brf://Documents/project',
    action: 'upload',
  });
});

it.each(['retireToken', 'changeRole'] as const)(
  'rechecks native authentication and role assignment: %s',
  async (change) => {
    const result = await active.mint();
    const client = active.socket(result.data);
    await once(client, 'open');
    const closed = once(client, 'close');
    active[change]();
    expect((await closed)[0]).toBe(1008);
  },
);

it('closes an unknown upgrade and drains established sockets before HTTP shutdown', async () => {
  const result = await active.mint();
  const unknown = active.socket({
    ...result.data,
    ws_url: result.data.ws_url.replace('/api/ws', '/unknown'),
  });
  expect((await once(unknown, 'unexpected-response'))[1].statusCode).toBe(404);
  const client = active.socket(result.data);
  await once(client, 'open');
  const closed = once(client, 'close');
  active.stop();
  await closed;
  expect((await active.mint()).status).toBe(503);
});
