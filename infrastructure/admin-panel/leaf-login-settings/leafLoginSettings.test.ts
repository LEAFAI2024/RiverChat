import { describe, expect, test } from 'bun:test';
import { H3Event, useSession } from 'h3-v2';
import { createLoginSettingsHandler, loginSettingsHandler, type LoginSettingsDependencies } from './leafLoginSettings';

function setup(overrides: Partial<LoginSettingsDependencies> = {}) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const state = { cleared: false, updated: false };
  const handler = createLoginSettingsHandler({
    session: async () => ({
      data: { token: 'verified-by-backend', user: { id: 'admin' }, lastActivity: 1000 },
      clear: async () => { state.cleared = true; },
      update: async () => { state.updated = true; },
    }),
    idleTimeout: () => 30000,
    api: async (path, init) => {
      calls.push({ path, init });
      return Response.json({ maxDevices: 3 });
    },
    readPage: async () => '<!doctype html><html><body>Login settings</body></html>',
    now: () => 2000,
    ...overrides,
  });
  return { handler, calls, state };
}

function request(path = '/login-settings/policy', method = 'GET', body?: unknown, origin = 'http://localhost:3050') {
  return new Request(`http://localhost:3050${path}`, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('dedicated login settings route', () => {
  test('reads the current backend policy and never invents a default', async () => {
    const { handler, calls, state } = setup();
    const response = await handler(request());
    expect(await response.json()).toEqual({ maxDevices: 3 });
    expect(calls[0]?.path).toBe('/api/admin/leaf-login-policy');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(state.updated).toBe(true);
  });

  test('forwards a valid policy mutation with the existing admin session', async () => {
    const { handler, calls } = setup();
    expect((await handler(request(undefined, 'PUT', { maxDevices: 3 }))).status).toBe(200);
    expect(calls[0]?.init?.body).toBe('{"maxDevices":3}');
  });

  test.each([0, 21, 1.5, '3', null])('rejects an invalid device limit %p', async (maxDevices) => {
    const { handler, calls } = setup();
    expect((await handler(request(undefined, 'PUT', { maxDevices }))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test('rejects cross-origin writes and unrecognized properties', async () => {
    const { handler, calls } = setup();
    expect((await handler(request(undefined, 'PUT', { maxDevices: 3 }, 'https://attacker.invalid'))).status).toBe(403);
    expect((await handler(request(undefined, 'PUT', { maxDevices: 3, tenantId: 'other' }))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test('requires a non-idle admin session', async () => {
    const { handler, calls, state } = setup({ now: () => 40000 });
    expect((await handler(request())).status).toBe(401);
    expect(state.cleared).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test('renders a page only after backend authorization succeeds', async () => {
    const denied = setup({ api: async () => new Response(null, { status: 403 }) });
    expect((await denied.handler(request('/login-settings'))).status).toBe(403);
    const allowed = setup();
    const response = await allowed.handler(request('/login-settings'));
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('Login settings');
  });

  test('propagates backend failures without claiming success', async () => {
    const rejected = setup({ api: async () => new Response(null, { status: 503 }) });
    expect((await rejected.handler(request())).status).toBe(503);
    const malformed = setup({ api: async () => Response.json({}) });
    expect((await malformed.handler(request())).status).toBe(502);
    const failed = setup({ api: async () => { throw new Error('transport'); } });
    expect((await failed.handler(request())).status).toBe(502);
  });

  test.each(['a'.repeat(64), '43892a3d-dd84-4d40-97f4-346f9e25a688'])('supports exact-account device reads for %s and projects only public fields', async (id) => {
    const { handler } = setup({ api: async () => Response.json({ sessions: [{
      id, createdAt: null, lastAttemptAt: '2026-11-21T00:00:00Z', expiresAt: '2026-11-22T00:00:00Z',
      protectedToken: 'never-returned',
    }] }) });
    const response = await handler(request('/login-settings/sessions?riverUserId=account-1'));
    const body = await response.json();
    expect(body.sessions[0].id).toBe(id);
    expect(body.sessions[0]).not.toHaveProperty('protectedToken');
  });

  test('searches existing users by name or email and projects only selection fields', async () => {
    const { handler, calls } = setup({ api: async (path, init) => {
      calls.push({ path, init });
      return Response.json({ users: [{ id: 'account-1', name: 'Account One', email: 'account@example.invalid', role: 'ADMIN' }] });
    } });
    const response = await handler(request('/login-settings/users?q=account%40example.invalid'));
    expect(calls[0]?.path).toBe('/api/admin/users/search?q=account%40example.invalid');
    expect(await response.json()).toEqual({ users: [{ id: 'account-1', name: 'Account One', email: 'account@example.invalid' }] });
    expect((await handler(request('/login-settings/users?q='))).status).toBe(400);
  });

  test('rejects session reads without an account and unexpected methods', async () => {
    const { handler, calls } = setup();
    expect((await handler(request('/login-settings/sessions'))).status).toBe(400);
    expect((await handler(request('/login-settings', 'PUT', { maxDevices: 3 }))).status).toBe(405);
    expect((await handler(request('/login-settings/sessions/not-a-session', 'DELETE', { riverUserId: 'account' }))).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test.each(['a'.repeat(64), '43892a3d-dd84-4d40-97f4-346f9e25a688'])('revokes exact session %s only after backend acceptance', async (id) => {
    const { handler, calls } = setup({ api: async (path, init) => {
      calls.push({ path, init });
      return new Response(null, { status: 204 });
    } });
    const response = await handler(request(`/login-settings/sessions/${id}`, 'DELETE', { riverUserId: 'account' }));
    expect(response.status).toBe(204);
    expect(calls[0]?.path).toBe(`/api/admin/leaf-login-sessions/${id}`);
    expect(calls[0]?.init?.body).toBe('{"riverUserId":"account"}');
  });
});

test('real request context reads the existing sealed Admin cookie and preserves refreshed session cookies', async () => {
  const secret = 'isolated-admin-session-test-secret-over-thirty-two-characters';
  const originalSecret = process.env.SESSION_SECRET;
  const originalUrl = process.env.API_SERVER_URL;
  const backend = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: (req) => req.headers.get('authorization') === 'Bearer isolated-admin-bearer'
      ? Response.json({ maxDevices: 3 }) : new Response(null, { status: 401 }),
  });
  process.env.SESSION_SECRET = secret;
  process.env.API_SERVER_URL = `http://127.0.0.1:${backend.port}`;
  try {
    const event = new H3Event(new Request('http://localhost:3050/login-settings'));
    const session = await useSession(event, { name: 'admin-session', password: secret });
    await session.update({ token: 'isolated-admin-bearer', user: { id: 'admin' }, lastActivity: Date.now() });
    const cookie = event.res.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
    const response = await loginSettingsHandler(new Request('http://localhost:3050/login-settings/policy', {
      headers: { Cookie: cookie },
    }), {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ maxDevices: 3 });
    expect(response.headers.getSetCookie().some((value) => value.startsWith('admin-session='))).toBe(true);
  } finally {
    backend.stop(true);
    if (originalSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSecret;
    if (originalUrl === undefined) delete process.env.API_SERVER_URL;
    else process.env.API_SERVER_URL = originalUrl;
  }
});
