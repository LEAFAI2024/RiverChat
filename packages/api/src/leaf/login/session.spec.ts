import { Pool } from 'pg';
import express from 'express';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { TenantContext } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { LeafTenantContextStorage } from './session';
import type { AuthContext } from '../foundation/types';
import type { NativeLeafUser } from './provision';
import {
  createLeafNativeSessionIssuer,
  createRequestNativeSession,
  createSystemScopedNativeUserLookup,
} from './session';
import { getLeafRequestSessionId, prepareLeafRequestSession as prepareSession } from './session';
import { nativePrincipalGuard, resolveNativeRequestTenantId } from '../../middleware/tenant';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';
import { generateSocialContinuationToken } from '../../crypto/jwt';
import { LeafFoundation, hash } from '../foundation/service';
import { LEAF_SESSION_COOKIE } from './http';
import { LeafLoginBridge } from './bridge';
import { LeafLoginClient } from './client';

const tenantId = 'verified-tenant';
const verifiedContext: AuthContext = {
  tenantId,
  riverUserId: 'river-user-1',
  leafUserId: 'verified-leaf-user-1',
  sessionId: 'verified-session',
};
const riverUserId = 'river-user-1';
const user: NativeLeafUser = {
  _id: { toString: () => riverUserId },
  provider: 'leaf',
  idOnTheSource: 'verified-leaf-user-1',
  tenantId,
};

describe('LEAF native session issue context', () => {
  it('looks up the bound user in system scope', async () => {
    const findNativeUser = jest.fn(async () => user);
    const systemCalls = jest.fn();
    const runAsSystem = async <T>(operation: () => Promise<T>): Promise<T> => {
      systemCalls();
      return await operation();
    };
    const lookup = createSystemScopedNativeUserLookup(findNativeUser, runAsSystem);

    await expect(lookup(riverUserId)).resolves.toBe(user);

    expect(systemCalls).toHaveBeenCalledTimes(1);
    expect(findNativeUser).toHaveBeenCalledWith(riverUserId);
  });

  it('loads the verified tenant user and issues the native session inside tenant context', async () => {
    const contexts: TenantContext[] = [];
    const tenantStorage: LeafTenantContextStorage = {
      run: async <T>(context: TenantContext, operation: () => Promise<T>) => {
        contexts.push(context);
        return await operation();
      },
    };
    const request = Object.create(null) as Request;
    const response = Object.create(null) as Response;
    const issueNativeSession = jest.fn(async () => undefined);
    const findNativeUser = jest.fn(async () => user);
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage,
      findNativeUser,
      issueNativeSession,
    });

    await issue(request, response, riverUserId, verifiedContext);

    expect((request as Request & { user?: NativeLeafUser }).user).toBe(user);
    expect(contexts).toEqual([{ tenantId, userId: riverUserId }]);
    expect(findNativeUser).toHaveBeenCalledWith(riverUserId);
    expect(issueNativeSession).toHaveBeenCalledWith(
      request,
      response,
      riverUserId,
      verifiedContext,
    );
  });

  it('stores the verified LEAF binding only during issuance and reuses the matching native session', async () => {
    const request = Object.create(null) as Request;
    request.cookies = { refreshToken: 'existing-native-refresh-token' };
    const context = { ...verifiedContext, sessionId: 'verified-leaf-session' };
    const expectedHash = createHash('sha256').update(context.sessionId, 'utf8').digest('hex');
    const existingSession = { leafSessionHash: expectedHash } as never;
    const findSession = jest.fn(async () => existingSession);
    const createSession = jest.fn(async () => ({ session: {}, refreshToken: 'new-token' }));
    const issueNativeSession = jest.fn(async (req: Request) => {
      await expect(
        createRequestNativeSession({
          request: req,
          userId: riverUserId,
          expiresIn: 1000,
          createSession,
          findSession,
        }),
      ).resolves.toEqual({
        session: existingSession,
        refreshToken: 'existing-native-refresh-token',
      });
    });
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage: { run: async (_scope, operation) => operation() },
      findNativeUser: async () => user,
      issueNativeSession,
    });

    await issue(request, Object.create(null) as Response, riverUserId, context);

    expect(findSession).toHaveBeenCalledWith({
      userId: riverUserId,
      refreshToken: 'existing-native-refresh-token',
    });
    expect(createSession).not.toHaveBeenCalled();
    await expect(
      createRequestNativeSession({
        request,
        userId: riverUserId,
        expiresIn: 1000,
        createSession,
      }),
    ).resolves.toEqual({ session: {}, refreshToken: 'new-token' });
    expect(createSession).toHaveBeenCalledWith(riverUserId, { expiresIn: 1000 });
  });

  it('replaces a legacy unbound native session with a newly bound session after verified login', async () => {
    const request = Object.create(null) as Request;
    request.cookies = { refreshToken: 'unbound-native-refresh-token' };
    const findSession = jest.fn(async () => ({ leafSessionHash: undefined }) as never);
    const createSession = jest.fn(async () => ({ session: {}, refreshToken: 'new-token' }));
    const issueNativeSession = async (req: Request) => {
      await expect(
        createRequestNativeSession({
          request: req,
          userId: riverUserId,
          expiresIn: 1000,
          createSession,
          findSession,
        }),
      ).resolves.toEqual({ session: {}, refreshToken: 'new-token' });
    };
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage: { run: async (_scope, operation) => operation() },
      findNativeUser: async () => user,
      issueNativeSession,
    });
    const context = { ...verifiedContext, sessionId: 'verified-leaf-session' };
    const expectedHash = createHash('sha256').update(context.sessionId, 'utf8').digest('hex');

    await issue(request, Object.create(null) as Response, riverUserId, context);

    expect(createSession).toHaveBeenCalledWith(riverUserId, {
      expiresIn: 1000,
      leafSessionHash: expectedHash,
    });
  });

  it.each(['missing', 'stale'])(
    'fails closed when the %s refresh cookie cannot identify the session already bound to LEAF',
    async (cookieState) => {
      const request = Object.create(null) as Request;
      if (cookieState === 'stale') {
        request.cookies = { refreshToken: 'stale-native-refresh-token' };
      }
      const context = { ...verifiedContext, sessionId: 'verified-leaf-session' };
      const expectedHash = createHash('sha256').update(context.sessionId, 'utf8').digest('hex');
      const findSession = jest.fn(async () => ({ leafSessionHash: 'c'.repeat(64) }) as never);
      const conflict = Object.assign(new Error('LEAF session is already bound'), {
        code: 'LEAF_SESSION_BINDING_CONFLICT',
      });
      const createSession = jest.fn(async () => {
        throw conflict;
      });
      const issue = createLeafNativeSessionIssuer({
        tenantId,
        tenantStorage: { run: async (_scope, operation) => operation() },
        findNativeUser: async () => user,
        issueNativeSession: async (req) => {
          await expect(
            createRequestNativeSession({
              request: req,
              userId: riverUserId,
              expiresIn: 1000,
              createSession,
              findSession,
            }),
          ).rejects.toMatchObject({ code: 'LEAF_SESSION_BINDING_CONFLICT' });
        },
      });

      await issue(request, Object.create(null) as Response, riverUserId, context);

      expect(createSession).toHaveBeenCalledWith(riverUserId, {
        expiresIn: 1000,
        leafSessionHash: expectedHash,
      });
      if (cookieState === 'missing') {
        expect(findSession).not.toHaveBeenCalled();
      } else {
        expect(findSession).toHaveBeenCalledWith({
          userId: riverUserId,
          refreshToken: 'stale-native-refresh-token',
        });
      }
    },
  );

  it('does not add a binding when the request-scoped native user differs', async () => {
    const request = Object.create(null) as Request;
    const createSession = jest.fn(async () => ({ session: {}, refreshToken: 'new-token' }));
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage: { run: async (_scope, operation) => operation() },
      findNativeUser: async () => user,
      issueNativeSession: async (req) => {
        await expect(
          createRequestNativeSession({
            request: req,
            userId: 'other-river-user',
            expiresIn: 1000,
            createSession,
          }),
        ).rejects.toMatchObject({ code: 'NATIVE_SESSION_BINDING_USER_MISMATCH' });
      },
    });

    await issue(request, Object.create(null) as Response, riverUserId, verifiedContext);
    expect(createSession).not.toHaveBeenCalled();
  });

  it('does not issue a session when the exact user is missing', async () => {
    const issueNativeSession = jest.fn(async () => undefined);
    const tenantStorage: LeafTenantContextStorage = {
      run: async (_context, operation) => await operation(),
    };
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage,
      findNativeUser: async () => null,
      issueNativeSession,
    });

    await expect(
      issue(
        Object.create(null) as Request,
        Object.create(null) as Response,
        riverUserId,
        verifiedContext,
      ),
    ).rejects.toMatchObject({ code: 'NATIVE_USER_NOT_FOUND' });
    expect(issueNativeSession).not.toHaveBeenCalled();
  });

  it('refuses a user record without its database identity', async () => {
    const issueNativeSession = jest.fn(async () => undefined);
    const tenantStorage: LeafTenantContextStorage = {
      run: async (_context, operation) => await operation(),
    };
    const userWithoutId = { ...user, _id: undefined } as unknown as NativeLeafUser;
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage,
      findNativeUser: async () => userWithoutId,
      issueNativeSession,
    });

    await expect(
      issue(
        Object.create(null) as Request,
        Object.create(null) as Response,
        riverUserId,
        verifiedContext,
      ),
    ).rejects.toMatchObject({ code: 'NATIVE_IDENTITY_CONFLICT' });
    expect(issueNativeSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a different account ID',
      { ...user, _id: { toString: () => 'another-user' } },
      'NATIVE_IDENTITY_CONFLICT',
    ],
    ['a non-LEAF provider', { ...user, provider: 'local' }, 'NATIVE_IDENTITY_CONFLICT'],
    [
      'a changed LEAF subject',
      { ...user, idOnTheSource: 'changed-subject' },
      'NATIVE_IDENTITY_CONFLICT',
    ],
    [
      'an explicit null namespace',
      { ...user, tenantId: null } as unknown as NativeLeafUser,
      'NATIVE_TENANT_CONFLICT',
    ],
    ['an explicit undefined namespace', { ...user, tenantId: undefined }, 'NATIVE_TENANT_CONFLICT'],
    ['an empty namespace', { ...user, tenantId: '' }, 'NATIVE_TENANT_CONFLICT'],
    ['a different tenant', { ...user, tenantId: 'another-tenant' }, 'NATIVE_TENANT_CONFLICT'],
  ])('refuses %s before issuing a native session', async (_label, nativeUser, code) => {
    const issueNativeSession = jest.fn(async () => undefined);
    const tenantStorage: LeafTenantContextStorage = {
      run: async (_context, operation) => await operation(),
    };
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage,
      findNativeUser: async () => nativeUser,
      issueNativeSession,
    });

    await expect(
      issue(
        Object.create(null) as Request,
        Object.create(null) as Response,
        riverUserId,
        verifiedContext,
      ),
    ).rejects.toMatchObject({ code });
    expect(issueNativeSession).not.toHaveBeenCalled();
  });
  it('keeps an absent native namespace absent across concurrent login issuance', async () => {
    const legacy = { ...user };
    delete legacy.tenantId;
    const contexts: TenantContext[] = [];
    const tenantStorage: LeafTenantContextStorage = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation();
      },
    };
    const issueNativeSession = jest.fn(async () => undefined);
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage,
      findNativeUser: async () => legacy,
      issueNativeSession,
    });
    await Promise.all(
      [1, 2].map(() =>
        issue(
          Object.create(null) as Request,
          Object.create(null) as Response,
          riverUserId,
          verifiedContext,
        ),
      ),
    );
    expect(contexts).toEqual([{ userId: riverUserId }, { userId: riverUserId }]);
    expect(legacy).not.toHaveProperty('tenantId');
    expect(issueNativeSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    undefined,
    { ...verifiedContext, tenantId: 'foreign-business' },
    { ...verifiedContext, riverUserId: 'another-user' },
    { ...verifiedContext, leafUserId: '' },
    { ...verifiedContext, sessionId: '' },
  ])('rejects missing or inconsistent server-verified context before lookup', async (context) => {
    const issueNativeSession = jest.fn(async () => undefined);
    const findNativeUser = jest.fn(async () => user);
    const issue = createLeafNativeSessionIssuer({
      tenantId,
      tenantStorage: { run: async (_scope, operation) => operation() },
      findNativeUser,
      issueNativeSession,
    });
    await expect(
      issue(
        Object.create(null) as Request,
        Object.create(null) as Response,
        riverUserId,
        context as AuthContext,
      ),
    ).rejects.toMatchObject({ code: 'NATIVE_CONTEXT_INVALID' });
    expect(findNativeUser).not.toHaveBeenCalled();
    expect(issueNativeSession).not.toHaveBeenCalled();
  });
});

function request(trigger = true): Request {
  const req: Request = Object.create(express.request);
  Object.assign(req, {
    _isAgentTrigger: trigger,
    user: { id: '507f191e810c19729de860ea', provider: 'leaf', role: 'USER' },
    cookies: {},
    body: {
      conversationId: randomUUID(),
      agent_id: 'agent-target',
      clientRequestId: 'admission',
      agentContinuationAdmission: {
        source: 'agent-queued-turn',
        sourceId: 'queued',
        claimId: 'claim',
        claimBy: 'worker',
      },
    },
  });
  return req;
}

function prepareLeafRequestSession(req: Request, resolve: () => Promise<string | undefined>) {
  return prepareSession(req, resolve, {
    capturePrincipal: () => nativePrincipalGuard(req),
    readNativeTenant: () => resolveNativeRequestTenantId(req),
  });
}

describe('request-only LEAF session binding', () => {
  const sessionId = 'a'.repeat(64);
  it('does not consult a resolver for an ordinary request or replace an existing browser cookie', async () => {
    let calls = 0;
    const resolve = async () => {
      calls++;
      return sessionId;
    };
    const ordinary = request(false);
    expect(await prepareLeafRequestSession(ordinary, resolve)).toBeUndefined();
    const browser = request();
    browser.cookies[LEAF_SESSION_COOKIE] = 'invalid-browser-session';
    expect(await prepareLeafRequestSession(browser, resolve)).toBe('invalid-browser-session');
    browser.cookies[LEAF_SESSION_COOKIE] = {};
    expect(await prepareLeafRequestSession(browser, resolve)).toBeUndefined();
    expect(calls).toBe(0);
  });

  it('keeps a proven session off cookies, body, serialized request data and other requests', async () => {
    const req = request();
    const before = JSON.stringify({ cookies: req.cookies, body: req.body, user: req.user });
    expect(await prepareLeafRequestSession(req, async () => sessionId)).toBe(sessionId);
    expect(getLeafRequestSessionId(req)).toBe(sessionId);
    expect(JSON.stringify({ cookies: req.cookies, body: req.body, user: req.user })).toBe(before);
    expect(getLeafRequestSessionId(request())).toBeUndefined();
    req.cookies[LEAF_SESSION_COOKIE] = 'b'.repeat(64);
    expect(getLeafRequestSessionId(req)).toBe('b'.repeat(64));
  });

  it.each(['principal', 'target', 'agent', 'admission', 'claim', 'trigger'])(
    'invalidates a binding after %s changes',
    async (change) => {
      const req = request();
      await prepareLeafRequestSession(req, async () => sessionId);
      if (change === 'principal') Object.assign(req.user!, { id: 'other-owner' });
      if (change === 'target') req.body.conversationId = randomUUID();
      if (change === 'agent') req.body.agent_id = 'other-agent';
      if (change === 'admission') req.body.clientRequestId = 'other-admission';
      if (change === 'claim') req.body.agentContinuationAdmission.claimId = 'other-claim';
      if (change === 'trigger') Object.assign(req, { _isAgentTrigger: false });
      expect(getLeafRequestSessionId(req)).toBeUndefined();
    },
  );

  it.each(['text', 'parent', 'token'])(
    'invalidates a Social continuation after %s changes during session resolution',
    async (change) => {
      const originalSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'social-session-test-secret';
      try {
        const req = request();
        req.body.text = 'the exact inbound text';
        req.body.parentMessageId = 'pinned-parent';
        req.headers['x-lc-agent-trigger'] = '1';
        req.headers.authorization = `Bearer ${generateSocialContinuationToken(
          '507f191e810c19729de860ea',
          {
            agentId: 'agent-target',
            deliveryKey: 'admission',
            claimToken: 'claim-token',
          },
        )}`;
        await expect(
          prepareLeafRequestSession(req, async () => {
            if (change === 'text') req.body.text = 'changed text';
            if (change === 'parent') req.body.parentMessageId = 'changed-parent';
            if (change === 'token') req.headers.authorization = 'Bearer changed';
            return sessionId;
          }),
        ).rejects.toThrow('SESSION_INVALID');
        expect(getLeafRequestSessionId(req)).toBeUndefined();
      } finally {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
      }
    },
  );

  it('does not bind after an identity change during asynchronous proof or a failed resolver', async () => {
    const req = request();
    const guard = nativePrincipalGuard(req);
    await expect(
      prepareLeafRequestSession(req, async () => {
        Object.assign(req.user!, { tenantId: 'changed' });
        return sessionId;
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(guard()).toBe(false);
    expect(getLeafRequestSessionId(req)).toBeUndefined();
    await expect(
      prepareLeafRequestSession(request(), async () => {
        throw new Error('proof store unavailable');
      }),
    ).rejects.toThrow('proof store unavailable');
    expect(await prepareLeafRequestSession(request(), async () => undefined)).toBeUndefined();
  });
});

const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = databaseURL ? describe : describe.skip;
integration('original bridge session reference in isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: databaseURL });
  const tenantId = `session-test-${randomUUID()}`;
  const encryptionKey = randomBytes(32);
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async () => {
        throw new Error('No external Access API is needed for session lookup');
      },
    },
  });
  const bridge = new LeafLoginBridge({
    pool,
    foundation,
    tenantId,
    encryptionKey,
    sessionTtlMs: 60000,
    loginClient: new LeafLoginClient({
      baseUrl: 'https://example.invalid/api/',
      getAppSecret: () => 'test-only',
    }),
    provisionUser: async () => {
      throw new Error('Session reference must not provision users');
    },
  });
  beforeAll(async () => {
    await bridge.bootstrap();
  });
  afterAll(async () => {
    await pool.end();
  });

  async function seed(owner?: { riverUserId: string; leafUserId: string }) {
    const riverUserId = owner?.riverUserId ?? randomBytes(12).toString('hex');
    const leafUserId = owner?.leafUserId ?? randomUUID();
    const sessionId = randomBytes(32).toString('hex');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify({ sessionId, leafToken: 'test-only-token' })),
      cipher.final(),
    ]);
    const protectedSession = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
      'base64',
    );
    const expiresAt = new Date(Date.now() + 60000);
    await foundation.bindSession(
      { tenantId, riverUserId, leafUserId, sessionId },
      {
        leafUserId,
        email: 'session@example.invalid',
        name: 'Session test',
        memberships: [],
      },
      expiresAt,
    );
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings(tenant_id,leaf_user_id,river_user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [tenantId, leafUserId, riverUserId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,expires_at,last_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())`,
      [tenantId, riverUserId, leafUserId, hash(sessionId), protectedSession, expiresAt],
    );
    return { riverUserId, leafUserId, sessionId, sessionHash: hash(sessionId) };
  }

  it('resolves the exact original reference and rejects another owner or unknown hash', async () => {
    const original = await seed();
    const another = await seed();
    expect(await bridge.resolveSessionReference(original.riverUserId, original.sessionHash)).toBe(
      original.sessionId,
    );
    await expect(
      bridge.resolveSessionReference(another.riverUserId, original.sessionHash),
    ).rejects.toThrow('SESSION_INVALID');
    await expect(
      bridge.resolveSessionReference(original.riverUserId, '0'.repeat(64)),
    ).rejects.toThrow('SESSION_INVALID');
    await expect(bridge.resolveSessionReference(original.riverUserId, 'raw-token')).rejects.toThrow(
      'SESSION_INVALID',
    );
  });

  it.each(['bridge-revoked', 'foundation-revoked', 'bridge-expired', 'foundation-expired'])(
    'rejects %s without borrowing another live login',
    async (state) => {
      const original = await seed();
      const newer = await seed(original);
      expect(await bridge.resolveSessionReference(newer.riverUserId, newer.sessionHash)).toBe(
        newer.sessionId,
      );
      const values = [tenantId, original.riverUserId, original.sessionHash];
      if (state === 'bridge-revoked')
        await pool.query(
          'UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3',
          values,
        );
      if (state === 'foundation-revoked')
        await pool.query(
          'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3',
          values,
        );
      if (state === 'bridge-expired')
        await pool.query(
          "UPDATE leaf_foundation.bridge_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3",
          values,
        );
      if (state === 'foundation-expired')
        await pool.query(
          "UPDATE leaf_foundation.sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3",
          values,
        );
      await expect(
        bridge.resolveSessionReference(original.riverUserId, original.sessionHash),
      ).rejects.toThrow('SESSION_INVALID');
    },
  );

  it('rejects authenticated ciphertext that decrypts to a different session and corrupt ciphertext', async () => {
    const original = await seed();
    const other = await seed();
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET protected_session=(
      SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$4 AND session_hash=$5)
      WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, original.riverUserId, original.sessionHash, other.riverUserId, other.sessionHash],
    );
    await expect(
      bridge.resolveSessionReference(original.riverUserId, original.sessionHash),
    ).rejects.toThrow('BRIDGE_SESSION_INTEGRITY_FAILED');
    await pool.query(
      "UPDATE leaf_foundation.bridge_sessions SET protected_session='damaged' WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3",
      [tenantId, original.riverUserId, original.sessionHash],
    );
    await expect(
      bridge.resolveSessionReference(original.riverUserId, original.sessionHash),
    ).rejects.toThrow('BRIDGE_SESSION_INTEGRITY_FAILED');
  });
});
