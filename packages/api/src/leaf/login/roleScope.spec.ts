import { PermissionTypes } from 'librechat-data-provider';
import { tenantStorage, getTenantId } from '@librechat/data-schemas';
import type { IRole } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import { createLeafScopedRoleReader, createVerifiedLeafRoleScopeResolver } from './roleScope';
import { nativePrincipalGuard, resolveNativeRequestTenantId } from '../../middleware/tenant';
import { createLeafFeatureAuthorizer } from '../features/permissions';
import { FoundationError } from '../foundation/types';
import { prepareLeafRequestSession } from './session';

const sessionId = 'a'.repeat(64);
const context: AuthContext = {
  tenantId: 'leaf-tenant',
  riverUserId: 'user-a',
  leafUserId: 'leaf-a',
  sessionId,
};

type TestRequest = Request & {
  tenantId?: string;
  user: {
    id: string;
    _id: { toString(): string };
    provider: string;
    idOnTheSource: string | null;
    tenantId?: string;
  };
};

function request(options: { tenantId?: string; cookie?: unknown } = {}): TestRequest {
  return {
    user: {
      id: 'user-a',
      _id: { toString: () => 'user-a' },
      provider: 'leaf',
      idOnTheSource: 'leaf-a',
      ...(options.tenantId ? { tenantId: options.tenantId } : {}),
    },
    headers: {},
    cookies: { leaf_bridge: options.cookie === undefined ? sessionId : options.cookie },
  } as unknown as TestRequest;
}

function queuedRequest(): TestRequest {
  const req = request();
  delete req.cookies.leaf_bridge;
  Object.assign(req, {
    _isAgentTrigger: true,
    body: {
      conversationId: 'conversation',
      agent_id: 'agent',
      clientRequestId: 'client',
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

describe('verified LEAF role scope', () => {
  it('authorizes a Social background role read with its exact session and clears it afterward', async () => {
    const req = request();
    delete req.cookies.leaf_bridge;
    const resolveContext = jest.fn(async () => context);
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext,
    });
    const getRoleByName = jest.fn(async () => ({ name: 'USER' }) as IRole);
    const read = createLeafScopedRoleReader({
      resolveScope: resolve,
      getRoleByName,
      tenantStorage,
    });
    await expect(
      resolve.withSocialSession(req, 'user-a', sessionId, () => read(req, 'USER')),
    ).resolves.toEqual({ name: 'USER' });
    expect(resolveContext).toHaveBeenCalledTimes(2);
    await expect(read(req, 'USER')).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  it('rejects a Social session for another owner or a present browser cookie', async () => {
    const req = request();
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const operation = jest.fn();
    await expect(resolve.withSocialSession(req, 'user-a', sessionId, operation)).rejects.toThrow(
      'LEAF_ROLE_SCOPE_SESSION_INVALID',
    );
    delete req.cookies.leaf_bridge;
    await expect(resolve.withSocialSession(req, 'user-b', sessionId, operation)).rejects.toThrow(
      'LEAF_ROLE_SCOPE_SESSION_INVALID',
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects revoked Social sessions before role access and after the operation', async () => {
    const req = request();
    delete req.cookies.leaf_bridge;
    const resolveContext = jest.fn(async () => context);
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext,
    });
    const operation = jest.fn(async () => true);
    resolveContext.mockRejectedValueOnce(new FoundationError('SESSION_INVALID'));
    await expect(resolve.withSocialSession(req, 'user-a', sessionId, operation)).rejects.toThrow(
      'LEAF_ROLE_SCOPE_SESSION_INVALID',
    );
    expect(operation).not.toHaveBeenCalled();
    resolveContext
      .mockResolvedValueOnce(context)
      .mockRejectedValueOnce(new FoundationError('SESSION_INVALID'));
    await expect(resolve.withSocialSession(req, 'user-a', sessionId, operation)).rejects.toThrow(
      'SESSION_INVALID',
    );
    await expect(resolve(req)).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
  });

  it.each(['source', 'role'] as const)(
    'rejects a %s change during a Social role operation',
    async (field) => {
      const req = request();
      delete req.cookies.leaf_bridge;
      Object.assign(req.user, { role: 'USER' });
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: async () => context,
      });
      await expect(
        resolve.withSocialSession(req, 'user-a', sessionId, async () => {
          if (field === 'source') req.user.idOnTheSource = 'other';
          else Object.assign(req.user, { role: 'ADMIN' });
        }),
      ).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
    },
  );
  it('scopes only the LEAF role lookup and leaves local users on their original scope', async () => {
    const scope = jest.fn(async () => 'leaf-tenant');
    const seen: Array<string | undefined> = [];
    const getRoleByName = jest.fn(async () => {
      seen.push(getTenantId());
      return null;
    });
    const read = createLeafScopedRoleReader({ resolveScope: scope, getRoleByName, tenantStorage });
    const leaf = request();
    const local = request();
    local.user.provider = 'local';
    await tenantStorage.run({ tenantId: 'original' }, async () => {
      await read(leaf, 'USER');
      expect(getTenantId()).toBe('original');
      await read(local, 'USER');
      expect(getTenantId()).toBe('original');
    });
    expect(seen).toEqual(['leaf-tenant', 'original']);
    expect(scope).toHaveBeenCalledTimes(2);
  });

  it('does not read a role if LEAF session scope verification fails', async () => {
    const getRoleByName = jest.fn(async () => null);
    const read = createLeafScopedRoleReader({
      resolveScope: async () => {
        throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
      },
      getRoleByName,
      tenantStorage,
    });
    await expect(read(request(), 'USER')).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
    expect(getRoleByName).not.toHaveBeenCalled();
  });
  it('uses the verified session for a legacy user without changing request or ALS tenant', async () => {
    const req = request();
    const bridge = jest.fn(async () => context);
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: bridge,
    });
    await tenantStorage.run({ tenantId: 'original' }, async () => {
      expect(await resolve(req)).toBe('leaf-tenant');
      expect(getTenantId()).toBe('original');
      expect(req.tenantId).toBeUndefined();
    });
    expect(bridge).toHaveBeenCalledWith('user-a', sessionId);
  });

  it('coalesces concurrent checks on one request but verifies again on a new request', async () => {
    const bridge = jest.fn(async () => context);
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: bridge,
    });
    const req = request();
    expect(await Promise.all([resolve(req), resolve(req)])).toEqual(['leaf-tenant', 'leaf-tenant']);
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(await resolve(request())).toBe('leaf-tenant');
    expect(bridge).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'untrusted provider',
      (req: TestRequest) => {
        req.user!.provider = 'local';
      },
    ],
    [
      'missing source identity',
      (req: TestRequest) => {
        req.user!.idOnTheSource = null;
      },
    ],
    [
      'wrong native tenant',
      (req: TestRequest) => {
        req.user!.tenantId = 'foreign';
      },
    ],
    [
      'wrong native id',
      (req: TestRequest) => {
        req.user!.id = 'user-b';
      },
    ],
    [
      'malformed cookie',
      (req: TestRequest) => {
        req.cookies.leaf_bridge = 'invalid';
      },
    ],
    [
      'missing cookie',
      (req: TestRequest) => {
        delete req.cookies.leaf_bridge;
      },
    ],
  ])('rejects %s before resolving a session', async (name, mutate) => {
    const req = request();
    mutate(req);
    const bridge = jest.fn(async () => context);
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: bridge,
    });
    await expect(resolve(req)).rejects.toThrow(
      name.includes('cookie')
        ? 'LEAF_ROLE_SCOPE_SESSION_INVALID'
        : 'LEAF_ROLE_SCOPE_IDENTITY_INVALID',
    );
    expect(bridge).not.toHaveBeenCalled();
  });

  it.each(['tenantId', 'riverUserId', 'leafUserId', 'sessionId'] as const)(
    'rejects a session with mismatched %s',
    async (field) => {
      const bridge = jest.fn(async () => ({ ...context, [field]: 'wrong' }));
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: bridge,
      });
      await expect(resolve(request())).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_INVALID');
    },
  );

  it.each(['SESSION_INVALID', 'AUTH_REAUTH_REQUIRED'])(
    'does not cache a %s bridge session failure',
    async (code) => {
      const bridge = jest
        .fn()
        .mockRejectedValueOnce(new FoundationError(code))
        .mockResolvedValueOnce(context);
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: bridge,
      });
      const req = request();
      await expect(resolve(req)).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
      await expect(resolve(req)).resolves.toBe('leaf-tenant');
      expect(bridge).toHaveBeenCalledTimes(2);
    },
  );

  it('does not cache an unavailable bridge session', async () => {
    const unavailable = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => {
        throw new Error('private provider detail');
      },
    });
    await expect(unavailable(request())).rejects.toThrow('LEAF_ROLE_SCOPE_UNAVAILABLE');
  });

  it('fails if identity or cookie changes during session verification', async () => {
    let finish!: (value: AuthContext) => void;
    const bridge = jest.fn(
      () =>
        new Promise<AuthContext>((resolve) => {
          finish = resolve;
        }),
    );
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: bridge,
    });
    const req = request();
    const pending = resolve(req);
    req.user!.idOnTheSource = 'leaf-b';
    finish(context);
    await expect(pending).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
  });

  it('accepts only the existing proven queued-turn session binding without adding a cookie', async () => {
    const req = request();
    delete req.cookies.leaf_bridge;
    Object.assign(req, {
      _isAgentTrigger: true,
      body: {
        conversationId: 'conversation',
        agent_id: 'agent',
        clientRequestId: 'client',
        agentContinuationAdmission: { source: 'agent-queued-turn', sourceId: 'queued' },
      },
    });
    await prepareLeafRequestSession(req as Request, async () => sessionId, {
      capturePrincipal: () => nativePrincipalGuard(req),
      readNativeTenant: () => resolveNativeRequestTenantId(req),
    });
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    expect(await resolve(req)).toBe('leaf-tenant');
    expect(req.cookies.leaf_bridge).toBeUndefined();
  });

  it.each([
    { cookie: 'invalid', expectedCode: 'LEAF_ROLE_SCOPE_SESSION_INVALID' },
    { cookie: 'b'.repeat(64), expectedCode: 'LEAF_ROLE_LOOKUP_UNAVAILABLE' },
  ])(
    'revalidates a changed cookie for a cached feature role: $cookie',
    async ({ cookie, expectedCode }) => {
      const req = request();
      Object.assign(req.user, { role: 'USER' });
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: async () => context,
      });
      const getRoleByName = jest.fn(
        async () =>
          ({
            name: 'USER',
            permissions: {
              LEAF_TODOS: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
            },
          }) as unknown as IRole,
      );
      const read = createLeafScopedRoleReader({
        resolveScope: resolve,
        getRoleByName,
        tenantStorage,
      });
      const authorize = createLeafFeatureAuthorizer(req, { getRoleForRequest: read });
      await expect(authorize(PermissionTypes.LEAF_TODOS, 'READ')).resolves.toBeUndefined();
      req.cookies.leaf_bridge = cookie;
      await expect(authorize(PermissionTypes.LEAF_TODOS, 'READ')).rejects.toMatchObject({
        code: expectedCode,
      });
      expect(getRoleByName).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a changed LEAF source identity after a feature check', async () => {
    const req = request();
    Object.assign(req.user, { role: 'USER' });
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const getRoleByName = jest.fn(
      async () =>
        ({
          name: 'USER',
          permissions: {
            LEAF_TODOS: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
          },
        }) as unknown as IRole,
    );
    const read = createLeafScopedRoleReader({
      resolveScope: resolve,
      getRoleByName,
      tenantStorage,
    });
    const authorize = createLeafFeatureAuthorizer(req, { getRoleForRequest: read });
    await authorize(PermissionTypes.LEAF_TODOS, 'READ');
    req.user.idOnTheSource = 'other';
    await expect(authorize(PermissionTypes.LEAF_TODOS, 'READ')).rejects.toMatchObject({
      code: 'LEAF_ROLE_LOOKUP_UNAVAILABLE',
    });
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a feature role after queued scope ends', async () => {
    const req = queuedRequest();
    Object.assign(req.user, { role: 'USER' });
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const getRoleByName = jest.fn(
      async () =>
        ({
          name: 'USER',
          permissions: {
            LEAF_TODOS: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
          },
        }) as unknown as IRole,
    );
    const read = createLeafScopedRoleReader({
      resolveScope: resolve,
      getRoleByName,
      tenantStorage,
    });
    const authorize = createLeafFeatureAuthorizer(req, { getRoleForRequest: read });
    await resolve.withQueuedSession(req, sessionId, () =>
      authorize(PermissionTypes.LEAF_TODOS, 'READ'),
    );
    await expect(authorize(PermissionTypes.LEAF_TODOS, 'READ')).rejects.toMatchObject({
      code: 'LEAF_ROLE_SCOPE_SESSION_INVALID',
    });
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  });

  it.each(['cookie', 'source', 'role'] as const)(
    'rejects a %s change while the role database read is in flight',
    async (change) => {
      const req = request();
      Object.assign(req.user, { role: 'ADMIN' });
      let finish!: (role: IRole | null) => void;
      let started!: () => void;
      const startedRead = new Promise<void>((resolve) => {
        started = resolve;
      });
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: async () => context,
      });
      const read = createLeafScopedRoleReader({
        resolveScope: resolve,
        tenantStorage,
        getRoleByName: () =>
          new Promise<IRole | null>((done) => {
            finish = done;
            started();
          }),
      });
      const pending = read(req, 'USER');
      await startedRead;
      if (change === 'cookie') req.cookies.leaf_bridge = 'b'.repeat(64);
      else if (change === 'source') req.user.idOnTheSource = 'other';
      else Object.assign(req.user, { role: 'USER' });
      finish({ name: 'USER' } as IRole);
      await expect(pending).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
    },
  );

  it('rejects if the verified scope changes during a role read', async () => {
    const req = request();
    const resolveScope = jest
      .fn()
      .mockResolvedValueOnce('leaf-tenant')
      .mockResolvedValueOnce('other-tenant');
    const read = createLeafScopedRoleReader({
      resolveScope,
      tenantStorage,
      getRoleByName: async () => ({ name: 'USER' }) as IRole,
    });
    await expect(read(req, 'USER')).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
  });

  it('rejects a role read that finishes after its queued session scope ends', async () => {
    const req = queuedRequest();
    let finish!: (role: IRole | null) => void;
    let started!: () => void;
    const startedRead = new Promise<void>((resolve) => {
      started = resolve;
    });
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const read = createLeafScopedRoleReader({
      resolveScope: resolve,
      tenantStorage,
      getRoleByName: () =>
        new Promise<IRole | null>((done) => {
          finish = done;
          started();
        }),
    });
    let pending!: Promise<IRole | null>;
    await resolve.withQueuedSession(req, sessionId, async () => {
      pending = read(req, 'USER');
      await startedRead;
    });
    finish({ name: 'USER' } as IRole);
    await expect(pending).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
  });

  it('rejects invalid tenant configuration', () => {
    expect(() =>
      createVerifiedLeafRoleScopeResolver({
        tenantId: '__SYSTEM__',
        resolveContext: async () => context,
      }),
    ).toThrow('LEAF_ROLE_SCOPE_CONFIG_INVALID');
  });

  it.each(['invalid', sessionId, {}])(
    'does not stage over a present browser cookie',
    async (cookie) => {
      const req = queuedRequest();
      req.cookies.leaf_bridge = cookie;
      const bridge = jest.fn(async () => context);
      const resolve = createVerifiedLeafRoleScopeResolver({
        tenantId: 'leaf-tenant',
        resolveContext: bridge,
      });
      await expect(
        resolve.withQueuedSession(req, sessionId, async () => undefined),
      ).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
      expect(bridge).not.toHaveBeenCalled();
    },
  );

  it('rejects proof or cookie changes and leaves no staged role scope', async () => {
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const req = queuedRequest();
    await expect(
      resolve.withQueuedSession(req, sessionId, async () => {
        expect(await resolve(req)).toBe('leaf-tenant');
        req.body.agentContinuationAdmission.claimId = 'other-claim';
      }),
    ).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
    await expect(resolve(req)).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
    const another = queuedRequest();
    await expect(
      resolve.withQueuedSession(another, sessionId, async () => {
        another.cookies.leaf_bridge = 'other-cookie';
      }),
    ).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
  });

  it('rejects reentry on the same request and clears staged scope on failure', async () => {
    const resolve = createVerifiedLeafRoleScopeResolver({
      tenantId: 'leaf-tenant',
      resolveContext: async () => context,
    });
    const req = queuedRequest();
    await expect(
      resolve.withQueuedSession(req, sessionId, async () =>
        resolve.withQueuedSession(req, sessionId, async () => undefined),
      ),
    ).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
    await expect(resolve(req)).rejects.toThrow('LEAF_ROLE_SCOPE_SESSION_INVALID');
  });
});
