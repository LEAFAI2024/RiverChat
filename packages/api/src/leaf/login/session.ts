import type { TenantContext } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { NativeLeafUser } from './provision';
import type { LeafHttpOptions } from './http';
import { FoundationError } from '../foundation/types';

type SystemScopeRunner = <T>(operation: () => Promise<T>) => Promise<T>;

export interface LeafTenantContextStorage {
  run<T>(context: TenantContext, operation: () => Promise<T>): Promise<T>;
}

export function createSystemScopedNativeUserLookup(
  findNativeUser: (id: string) => Promise<NativeLeafUser | null>,
  runAsSystem: SystemScopeRunner,
): (id: string) => Promise<NativeLeafUser | null> {
  return (id) => runAsSystem(async () => await findNativeUser(id));
}

export interface LeafNativeSessionOptions {
  tenantId: string;
  tenantStorage: LeafTenantContextStorage;
  findNativeUser: (id: string) => Promise<NativeLeafUser | null>;
  issueNativeSession: LeafHttpOptions['issueNativeSession'];
}

export function createLeafNativeSessionIssuer(
  options: LeafNativeSessionOptions,
): LeafHttpOptions['issueNativeSession'] {
  return async (request, response, riverUserId, verifiedContext) => {
    if (
      !verifiedContext ||
      verifiedContext.tenantId !== options.tenantId ||
      verifiedContext.riverUserId !== riverUserId ||
      typeof verifiedContext.leafUserId !== 'string' ||
      !verifiedContext.leafUserId ||
      typeof verifiedContext.sessionId !== 'string' ||
      !verifiedContext.sessionId
    ) {
      throw new FoundationError('NATIVE_CONTEXT_INVALID');
    }
    const user = await options.findNativeUser(riverUserId);
    if (!user) throw new FoundationError('NATIVE_USER_NOT_FOUND');
    if (
      !user._id ||
      user._id.toString() !== riverUserId ||
      user.provider !== 'leaf' ||
      user.idOnTheSource !== verifiedContext.leafUserId
    ) {
      throw new FoundationError('NATIVE_IDENTITY_CONFLICT');
    }
    const hasTenant = Object.prototype.hasOwnProperty.call(user, 'tenantId');
    if (hasTenant && user.tenantId !== options.tenantId) {
      throw new FoundationError('NATIVE_TENANT_CONFLICT');
    }

    const requestWithUser = request as unknown as { user?: NativeLeafUser };
    requestWithUser.user = user;
    await options.tenantStorage.run(
      { ...(hasTenant ? { tenantId: user.tenantId } : {}), userId: riverUserId },
      async () => await options.issueNativeSession(request, response, riverUserId, verifiedContext),
    );
  };
}
