import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { LeafConversationStore } from './conversations';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from './bridge';
import type { LeafDraftStore } from './drafts';
import type { LeafHttpOptions } from './http';
import { createLeafFeatureRouteGate } from '../features/permissions';
import { FoundationError } from '../foundation/types';
import { createLeafRouter } from './http';

describe('LEAF login separates authenticated admission from Access Right updates', () => {
  let server: Server;
  let baseUrl: string;
  const refresh = jest.fn();
  const reportFailure = jest.fn();
  const unavailableFeatureReadiness = Promise.reject(
    new FoundationError('FEATURE_STORE_UNAVAILABLE'),
  );
  void unavailableFeatureReadiness.catch(() => undefined);
  const verifiedContext = {
    tenantId: 'synthetic-tenant',
    riverUserId: 'synthetic-user',
    leafUserId: 'synthetic-leaf-user',
    sessionId: 'a'.repeat(64),
  };
  const login = jest.fn().mockResolvedValue({
    verifiedContext,
    riverUserId: 'synthetic-user',
    sessionId: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 60_000),
  });
  const context = jest.fn().mockResolvedValue({
    tenantId: 'synthetic-tenant',
    riverUserId: 'synthetic-user',
    leafUserId: 'synthetic-leaf-user',
    sessionId: 'a'.repeat(64),
  });

  const createApp = (
    loginReady: Promise<void> | undefined,
    report: (code: string) => void,
    issueNativeSession: LeafHttpOptions['issueNativeSession'] = async (_req, res) => {
      res.json({ authenticated: true });
    },
    logout: jest.Mock = jest.fn(async () => {}),
    syncFilexIdentity?: LeafHttpOptions['syncFilexIdentity'],
  ) => {
    const app = express();
    app.use(express.json());
    app.use(createLeafFeatureRouteGate((_req, _res, next) => next(), {} as never));
    app.use(
      createLeafRouter({
        bridge: { login, context, refresh, logout } as unknown as LeafLoginBridge,
        foundation: {} as LeafFoundation,
        drafts: {} as LeafDraftStore,
        conversations: {} as LeafConversationStore,
        ready: unavailableFeatureReadiness,
        loginReady: loginReady as Promise<void>,
        publicOrigin: 'http://127.0.0.1',
        secureCookies: false,
        loginLimiter: (_req, _res, next) => next(),
        checkBan: (_req, _res, next) => next(),
        requireAuth: (_req, _res, next) => next(),
        getNativeUserId: () => 'synthetic-user',
        issueNativeSession,
        syncFilexIdentity,
        reportFailure: report,
      }),
    );
    return app;
  };

  beforeAll(async () => {
    server = createServer(createApp(Promise.resolve(), reportFailure));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it('passes only the bridge-verified context as the server-only fourth issuer argument', async () => {
    const issuer = jest.fn<
      ReturnType<LeafHttpOptions['issueNativeSession']>,
      Parameters<LeafHttpOptions['issueNativeSession']>
    >(async (_req, res) => {
      res.json({ authenticated: true });
    });
    const report = jest.fn();
    const local = createServer(createApp(Promise.resolve(), report, issuer));
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(
        `http://127.0.0.1:${(local.address() as AddressInfo).port}/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
          body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
        },
      );
      expect(response.status).toBe(200);
      expect(issuer.mock.calls[0][3]).toBe(verifiedContext);
      expect(context).not.toHaveBeenCalled();
      const spoofed = await fetch(
        `http://127.0.0.1:${(local.address() as AddressInfo).port}/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
          body: JSON.stringify({
            email: 'synthetic@example.invalid',
            password: 'test-only',
            verifiedContext: { ...verifiedContext, tenantId: 'client-chosen-tenant' },
          }),
        },
      );
      expect(spoofed.status).toBe(400);
      expect(issuer).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith('INVALID_LOGIN_CREDENTIALS');
    } finally {
      await new Promise<void>((resolve, reject) =>
        local.close((error) => (error ? reject(error) : resolve())),
      );
      login.mockClear();
    }
  });

  it('allows login when non-login feature initialization is unavailable', async () => {
    const response = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
      body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authenticated: true });
    expect(response.headers.get('set-cookie')).toContain('leaf_bridge=');
    expect(refresh).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('fails closed instead of using feature readiness when login readiness is missing', async () => {
    const failingServer = createServer(createApp(undefined, reportFailure));
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const failingBaseUrl = `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}`;
    const loginCalls = login.mock.calls.length;

    try {
      const response = await fetch(`${failingBaseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
        body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        success: false,
        error_code: 'LEAF_LOGIN_BOOTSTRAP_FAILED',
        write_allowed: false,
      });
      expect(login).toHaveBeenCalledTimes(loginCalls);
      expect(reportFailure).toHaveBeenCalledWith('LEAF_LOGIN_BOOTSTRAP_FAILED');
    } finally {
      await new Promise<void>((resolve, reject) =>
        failingServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('reports an unavailable identity store as a real login failure', async () => {
    login.mockRejectedValueOnce(new FoundationError('IDENTITY_STORE_TIMEOUT'));
    const response = await fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
      body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      error_code: 'IDENTITY_STORE_TIMEOUT',
      write_allowed: false,
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith('IDENTITY_STORE_TIMEOUT');
  });

  it('returns service unavailable when login prerequisites fail, even if reporting throws', async () => {
    const loginReadinessFailure = Promise.reject(
      new FoundationError('LEAF_LOGIN_BOOTSTRAP_FAILED'),
    );
    void loginReadinessFailure.catch(() => undefined);
    const failingReporter = jest.fn(() => {
      throw new Error('telemetry unavailable');
    });
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {
      throw new Error('diagnostic sink unavailable');
    });
    const failingServer = createServer(createApp(loginReadinessFailure, failingReporter));
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const failingBaseUrl = `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}`;

    try {
      const response = await fetch(`${failingBaseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
        body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        success: false,
        error_code: 'LEAF_LOGIN_BOOTSTRAP_FAILED',
        write_allowed: false,
      });
      expect(login).toHaveBeenCalledTimes(2);
      expect(failingReporter).toHaveBeenCalledWith('LEAF_LOGIN_BOOTSTRAP_FAILED');
      expect(errorLog).toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
      await new Promise<void>((resolve, reject) =>
        failingServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('preserves a native login failure when reporting fails after bridge compensation', async () => {
    const failingReporter = jest.fn(() => {
      throw new Error('telemetry unavailable');
    });
    const logout = jest.fn(async () => {});
    const syncFilexIdentity = jest.fn<
      ReturnType<NonNullable<LeafHttpOptions['syncFilexIdentity']>>,
      Parameters<NonNullable<LeafHttpOptions['syncFilexIdentity']>>
    >();
    const issueNativeSession: LeafHttpOptions['issueNativeSession'] = async (_req, res) => {
      res.status(500).json({ error: 'NATIVE_TEST_FAILURE' });
    };
    const failingServer = createServer(
      createApp(Promise.resolve(), failingReporter, issueNativeSession, logout, syncFilexIdentity),
    );
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const failingBaseUrl = `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}`;

    try {
      const response = await fetch(`${failingBaseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
        body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'NATIVE_TEST_FAILURE' });
      expect(response.headers.get('set-cookie')).toContain('leaf_bridge=;');
      expect(logout).toHaveBeenCalledTimes(1);
      expect(failingReporter).toHaveBeenCalledWith('NATIVE_LOGIN_FAILED');
      expect(syncFilexIdentity).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) =>
        failingServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('clears the bridge cookie before attempting failed-session compensation', async () => {
    const logout = jest.fn(async () => {
      throw new Error('bridge database unavailable');
    });
    const issueNativeSession: LeafHttpOptions['issueNativeSession'] = async () => {
      throw new Error('native session issuance failed');
    };
    const failingServer = createServer(
      createApp(Promise.resolve(), reportFailure, issueNativeSession, logout),
    );
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const failingBaseUrl = `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}`;

    try {
      const response = await fetch(`${failingBaseUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
        body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
      });
      expect(response.status).toBe(500);
      expect(response.headers.get('set-cookie')).toContain('leaf_bridge=;');
      expect(logout).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        failingServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('starts FileX identity sync after successful login without waiting for it', async () => {
    const report = jest.fn();
    let rejectSync: ((error: Error) => void) | undefined;
    const pendingSync = new Promise<void>((_resolve, reject) => {
      rejectSync = reject;
    });
    const syncFilexIdentity = jest.fn<
      ReturnType<NonNullable<LeafHttpOptions['syncFilexIdentity']>>,
      Parameters<NonNullable<LeafHttpOptions['syncFilexIdentity']>>
    >((_req, _context) => pendingSync);
    const local = createServer(
      createApp(Promise.resolve(), report, undefined, undefined, syncFilexIdentity),
    );
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(
        `http://127.0.0.1:${(local.address() as AddressInfo).port}/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1' },
          body: JSON.stringify({ email: 'synthetic@example.invalid', password: 'test-only' }),
        },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ authenticated: true });
      expect(syncFilexIdentity).toHaveBeenCalledTimes(1);
      expect(syncFilexIdentity.mock.calls[0][0].cookies).toEqual({ leaf_bridge: 'a'.repeat(64) });
      expect(syncFilexIdentity.mock.calls[0][1]).toBe(verifiedContext);

      rejectSync?.(new Error('private FileX endpoint details'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(report).toHaveBeenCalledWith('FILEX_IDENTITY_SYNC_FAILED');
      expect(response.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) =>
        local.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
