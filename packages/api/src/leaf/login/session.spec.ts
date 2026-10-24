import type { TenantContext } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { LeafTenantContextStorage } from './session';
import type { AuthContext } from '../foundation/types';
import type { NativeLeafUser } from './provision';
import { createLeafNativeSessionIssuer, createSystemScopedNativeUserLookup } from './session';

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
