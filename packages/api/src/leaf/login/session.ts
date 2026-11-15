import type { TenantContext } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { NativeLeafUser } from './provision';
import type { LeafHttpOptions } from './http';
import { getAdmittedSocialContinuationClaim, getSocialContinuationClaim } from '../../crypto/jwt';
import { FoundationError } from '../foundation/types';
import { LEAF_SESSION_COOKIE } from './http';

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

const sessions = new WeakMap<Request, { sessionId: string; unchanged: () => boolean }>();

/** Browser credentials take precedence, including invalid cookies which must fail normal validation. */
export function getLeafRequestSessionId(req: Request): string | undefined {
  const cookie: unknown = req.cookies?.[LEAF_SESSION_COOKIE];
  if (cookie !== undefined) return typeof cookie === 'string' ? cookie : undefined;
  const binding = sessions.get(req);
  if (!binding) return undefined;
  if (binding.unchanged()) return binding.sessionId;
  sessions.delete(req);
  return undefined;
}

/** The resolver must prove a stored workspace admission and validate its original bridge session. */
export async function prepareLeafRequestSession(
  req: Request,
  resolve: () => Promise<string | undefined>,
  authority: {
    capturePrincipal: () => () => boolean;
    readNativeTenant: () => string | undefined;
  },
): Promise<string | undefined> {
  const triggerRequest = req as Request & { _isAgentTrigger?: boolean };
  const admittedSocial = getAdmittedSocialContinuationClaim(triggerRequest);
  const social = getSocialContinuationClaim(triggerRequest);
  if (admittedSocial && !social) throw new FoundationError('SESSION_INVALID');
  if (
    (admittedSocial || social) &&
    (req.cookies?.[LEAF_SESSION_COOKIE] !== undefined || sessions.has(req))
  ) {
    throw new FoundationError('SESSION_INVALID');
  }
  if (req.cookies?.[LEAF_SESSION_COOKIE] !== undefined || sessions.has(req)) {
    return getLeafRequestSessionId(req);
  }
  const user = req.user as { id?: string } | undefined;
  const isSocial =
    social != null &&
    (!admittedSocial ||
      (admittedSocial.userId === social.userId &&
        admittedSocial.agentId === social.agentId &&
        admittedSocial.deliveryKey === social.deliveryKey &&
        admittedSocial.claimToken === social.claimToken)) &&
    social.userId === user?.id &&
    social.agentId === req.body?.agent_id &&
    social.deliveryKey === req.body?.clientRequestId;
  if (
    !('_isAgentTrigger' in req) ||
    req._isAgentTrigger !== true ||
    (!isSocial && req.body?.agentContinuationAdmission?.source !== 'agent-queued-turn')
  ) {
    return undefined;
  }
  const principalUnchanged = authority.capturePrincipal();
  const tenantId = authority.readNativeTenant();
  const body = req.body;
  const conversationId: unknown = body?.conversationId;
  const agentId: unknown = body?.agent_id;
  const clientRequestId: unknown = body?.clientRequestId;
  const admission: unknown = body?.agentContinuationAdmission;
  const admissionIdentity = JSON.stringify(admission);
  const authorization = req.headers?.authorization;
  const text = body?.text;
  const parent = body?.parentMessageId;
  const unchanged = () =>
    principalUnchanged() &&
    authority.readNativeTenant() === tenantId &&
    '_isAgentTrigger' in req &&
    req._isAgentTrigger === true &&
    req.body === body &&
    req.body?.conversationId === conversationId &&
    req.body?.agent_id === agentId &&
    req.body?.clientRequestId === clientRequestId &&
    getAdmittedSocialContinuationClaim(triggerRequest) === admittedSocial &&
    req.body?.agentContinuationAdmission === admission &&
    JSON.stringify(req.body?.agentContinuationAdmission) === admissionIdentity &&
    (!isSocial ||
      (req.headers?.authorization === authorization &&
        req.body?.text === text &&
        req.body?.parentMessageId === parent &&
        getSocialContinuationClaim(triggerRequest)?.claimToken === social.claimToken));
  const sessionId = await resolve();
  if (sessionId === undefined) return undefined;
  if (!unchanged() || !/^[a-f0-9]{64}$/.test(sessionId)) {
    throw new FoundationError('SESSION_INVALID');
  }
  sessions.set(req, { sessionId, unchanged });
  return getLeafRequestSessionId(req);
}

/** Bind an active session reference to a verified FileX Office source request only. */
export function bindOnlyOfficeFilexRequestSession(
  req: Request,
  sessionId: string,
  authority: {
    capturePrincipal: () => () => boolean;
    readNativeTenant: () => string | undefined;
    tenantId?: string;
  },
): string {
  if (
    req.cookies?.[LEAF_SESSION_COOKIE] !== undefined ||
    sessions.has(req) ||
    !/^[a-f0-9]{64}$/.test(sessionId)
  ) {
    throw new FoundationError('SESSION_INVALID');
  }
  const principalUnchanged = authority.capturePrincipal();
  const tenantId = authority.readNativeTenant();
  if (tenantId !== authority.tenantId) throw new FoundationError('SESSION_INVALID');
  const unchanged = () =>
    principalUnchanged() &&
    authority.readNativeTenant() === tenantId &&
    tenantId === authority.tenantId;
  sessions.set(req, { sessionId, unchanged });
  const bound = getLeafRequestSessionId(req);
  if (bound !== sessionId) throw new FoundationError('SESSION_INVALID');
  return bound;
}
