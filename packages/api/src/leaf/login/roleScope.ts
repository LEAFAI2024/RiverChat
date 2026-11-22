import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { IRole, TenantContext } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { ServerRequest } from '~/types/http';
import { nativePrincipalGuard } from '../../middleware/tenant';
import { FoundationError } from '../foundation/types';
import { getLeafRequestSessionId } from './session';
import { LEAF_SESSION_COOKIE } from './http';

export interface LeafRoleScopeDependencies {
  tenantId: string;
  resolveContext: (userId: string, sessionId: string) => Promise<AuthContext>;
}

export interface LeafScopedRoleReaderDependencies {
  resolveScope: (req: Request) => Promise<string>;
  getRoleByName: (name: string, fields?: string | string[]) => Promise<IRole | null>;
  tenantStorage: {
    getStore?: () => TenantContext | undefined;
    run<T>(context: TenantContext, operation: () => Promise<T>): Promise<T>;
  };
}

/** Restrict only the role lookup; unrelated native and ACL reads retain their request scope. */
export function createLeafScopedRoleReader(
  deps: LeafScopedRoleReaderDependencies,
): (req: Request, name: string, fields?: string | string[]) => Promise<IRole | null> {
  return async (req: Request, name: string, fields?: string | string[]): Promise<IRole | null> => {
    const user = (req as ServerRequest).user;
    if (!user) throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_INVALID');
    if (user.provider !== 'leaf') return await deps.getRoleByName(name, fields);
    const unchanged = nativePrincipalGuard(req);
    const principalRole = user.role;
    const cookie = req.cookies?.[LEAF_SESSION_COOKIE];
    const tenantId = await deps.resolveScope(req);
    const role = await deps.tenantStorage.run(
      { ...deps.tenantStorage.getStore?.(), tenantId },
      async () =>
        fields === undefined
          ? await deps.getRoleByName(name)
          : await deps.getRoleByName(name, fields),
    );
    const verifiedTenantId = await deps.resolveScope(req);
    if (
      !unchanged() ||
      (req as ServerRequest).user?.role !== principalRole ||
      req.cookies?.[LEAF_SESSION_COOKIE] !== cookie ||
      verifiedTenantId !== tenantId
    ) {
      throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
    }
    return role;
  };
}

type Binding = {
  sessionId: string;
  principalUnchanged: () => boolean;
  scope: Promise<string>;
};

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

/** Resolve only a role tenant, without changing request or native-data tenant context. */
export function createVerifiedLeafRoleScopeResolver(deps: LeafRoleScopeDependencies): {
  (req: Request): Promise<string>;
  withQueuedSession<T>(req: Request, sessionId: string, operation: () => Promise<T>): Promise<T>;
  withSocialSession<T>(
    req: Request,
    userId: string,
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T>;
} {
  if (!validId(deps.tenantId) || deps.tenantId === SYSTEM_TENANT_ID) {
    throw new FoundationError('LEAF_ROLE_SCOPE_CONFIG_INVALID');
  }
  const { tenantId, resolveContext } = deps;
  const bindings = new WeakMap<Request, Binding>();
  const queued = new WeakMap<Request, { sessionId: string; unchanged: () => boolean }>();
  const requestSession = (req: Request): string | undefined => {
    const current = getLeafRequestSessionId(req);
    if (current !== undefined || req.cookies?.[LEAF_SESSION_COOKIE] !== undefined) return current;
    const staged = queued.get(req);
    return staged?.unchanged() ? staged.sessionId : undefined;
  };
  const resolve = async (req: Request): Promise<string> => {
    const user = (req as ServerRequest).user;
    const userId = user?.id ?? user?._id?.toString();
    const sourceId = user?.idOnTheSource;
    const sessionId = requestSession(req);
    if (
      !user ||
      user.provider !== 'leaf' ||
      !validId(userId) ||
      !validId(sourceId) ||
      (user.id && user._id && user.id !== user._id.toString()) ||
      (Object.prototype.hasOwnProperty.call(user, 'tenantId') && user.tenantId !== tenantId)
    ) {
      throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_INVALID');
    }
    if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId)) {
      throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
    }
    const existing = bindings.get(req);
    if (existing) {
      if (!existing.principalUnchanged() || existing.sessionId !== sessionId) {
        throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      }
      const scope = await existing.scope;
      if (!existing.principalUnchanged() || requestSession(req) !== sessionId) {
        throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      }
      return scope;
    }
    const principalUnchanged = nativePrincipalGuard(req);
    const scope = (async () => {
      let context: AuthContext;
      try {
        context = await resolveContext(userId, sessionId);
      } catch (error) {
        if (
          error instanceof FoundationError &&
          (error.code === 'SESSION_INVALID' || error.code === 'AUTH_REAUTH_REQUIRED')
        ) {
          throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
        }
        throw new FoundationError('LEAF_ROLE_SCOPE_UNAVAILABLE');
      }
      if (!principalUnchanged() || requestSession(req) !== sessionId) {
        throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      }
      if (
        context.tenantId !== tenantId ||
        context.riverUserId !== userId ||
        context.leafUserId !== sourceId ||
        context.sessionId !== sessionId
      ) {
        throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_INVALID');
      }
      return context.tenantId;
    })();
    const binding = { sessionId, principalUnchanged, scope };
    bindings.set(req, binding);
    try {
      return await scope;
    } catch (error) {
      if (bindings.get(req) === binding) bindings.delete(req);
      throw error;
    }
  };
  /** Only call after the workspace's durable admission and original-session proof have succeeded. */
  const withQueuedSession = async <T>(
    req: Request,
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const body = req.body;
    const admission = body?.agentContinuationAdmission;
    if (
      !('_isAgentTrigger' in req) ||
      req._isAgentTrigger !== true ||
      admission?.source !== 'agent-queued-turn' ||
      req.cookies?.[LEAF_SESSION_COOKIE] !== undefined ||
      !/^[a-f0-9]{64}$/.test(sessionId) ||
      queued.has(req)
    )
      throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
    const principalUnchanged = nativePrincipalGuard(req);
    const admissionSnapshot = JSON.stringify(admission);
    const { conversationId, agent_id: agentId, clientRequestId } = body;
    const unchanged = () =>
      principalUnchanged() &&
      req.body === body &&
      '_isAgentTrigger' in req &&
      req._isAgentTrigger === true &&
      body.conversationId === conversationId &&
      body.agent_id === agentId &&
      body.clientRequestId === clientRequestId &&
      body.agentContinuationAdmission === admission &&
      JSON.stringify(admission) === admissionSnapshot &&
      req.cookies?.[LEAF_SESSION_COOKIE] === undefined;
    queued.set(req, { sessionId, unchanged });
    try {
      await resolve(req);
      const result = await operation();
      if (!unchanged()) throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      return result;
    } finally {
      queued.delete(req);
      bindings.delete(req);
    }
  };
  /** The caller must obtain sessionId from a server-owned, verified delivery binding. */
  const withSocialSession = async <T>(
    req: Request,
    userId: string,
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const user = (req as ServerRequest).user;
    if (
      !validId(userId) ||
      user?.id !== userId ||
      req.cookies?.[LEAF_SESSION_COOKIE] !== undefined ||
      getLeafRequestSessionId(req) !== undefined ||
      !/^[a-f0-9]{64}$/.test(sessionId) ||
      queued.has(req)
    )
      throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
    const principalUnchanged = nativePrincipalGuard(req);
    const principalRole = user.role;
    const unchanged = () =>
      principalUnchanged() &&
      user.role === principalRole &&
      req.cookies?.[LEAF_SESSION_COOKIE] === undefined;
    queued.set(req, { sessionId, unchanged });
    try {
      await resolve(req);
      const result = await operation();
      if (!unchanged()) throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      const context = await resolveContext(userId, sessionId);
      if (
        !unchanged() ||
        context.tenantId !== tenantId ||
        context.riverUserId !== userId ||
        context.leafUserId !== user.idOnTheSource ||
        context.sessionId !== sessionId
      )
        throw new FoundationError('LEAF_ROLE_SCOPE_IDENTITY_CHANGED');
      return result;
    } finally {
      queued.delete(req);
      bindings.delete(req);
    }
  };
  return Object.assign(resolve, { withQueuedSession, withSocialSession });
}
