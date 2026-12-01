import { createHash } from 'node:crypto';
import type {
  CreateSessionOptions,
  ISession,
  SessionResult,
  SessionSearchParams,
  TenantContext,
} from '@librechat/data-schemas';
import type { Request } from 'express';
import type { NativeLeafUser } from './provision';
import type { LeafHttpOptions } from './http';
import { getSocialContinuationClaim } from '../../crypto/jwt';
import { FoundationError } from '../foundation/types';
import { LEAF_SESSION_COOKIE } from './http';

type SystemScopeRunner = <T>(operation: () => Promise<T>) => Promise<T>;

export interface LeafTenantContextStorage {
  run<T>(context: TenantContext, operation: () => Promise<T>): Promise<T>;
  getStore?(): TenantContext | undefined;
}

interface ActiveLeafNativeSessionBinding {
  userId: string;
  leafSessionHash: string;
}

const activeNativeSessionBindings = new WeakMap<Request, ActiveLeafNativeSessionBinding>();

/**
 * Issues a RiverChat session with the verified LEAF binding only while the trusted LEAF login
 * issuer is active. Ordinary login callers receive the unchanged unbound session behavior.
 */
export async function createRequestNativeSession(input: {
  request?: Request | null;
  userId: string;
  expiresIn: number;
  createSession: (userId: string, options?: CreateSessionOptions) => Promise<SessionResult>;
  findSession?: (params: SessionSearchParams) => Promise<ISession | null>;
}): Promise<SessionResult> {
  const binding = input.request ? activeNativeSessionBindings.get(input.request) : undefined;
  if (!binding) return await input.createSession(input.userId, { expiresIn: input.expiresIn });
  if (binding.userId !== input.userId) {
    throw new FoundationError('NATIVE_SESSION_BINDING_USER_MISMATCH');
  }

  const presentedRefreshToken: unknown = input.request?.cookies?.refreshToken;
  if (typeof presentedRefreshToken === 'string' && presentedRefreshToken && input.findSession) {
    const existing = await input.findSession({
      userId: input.userId,
      refreshToken: presentedRefreshToken,
    });
    if (existing?.leafSessionHash === binding.leafSessionHash) {
      return { session: existing, refreshToken: presentedRefreshToken };
    }
  }

  return await input.createSession(input.userId, {
    expiresIn: input.expiresIn,
    leafSessionHash: binding.leafSessionHash,
  });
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
    if (activeNativeSessionBindings.has(request)) {
      throw new FoundationError('NATIVE_SESSION_BINDING_CONTEXT_ACTIVE');
    }
    activeNativeSessionBindings.set(request, {
      userId: riverUserId,
      leafSessionHash: createHash('sha256').update(verifiedContext.sessionId, 'utf8').digest('hex'),
    });
    try {
      await options.tenantStorage.run(
        { ...(hasTenant ? { tenantId: user.tenantId } : {}), userId: riverUserId },
        async () =>
          await options.issueNativeSession(request, response, riverUserId, verifiedContext),
      );
    } finally {
      activeNativeSessionBindings.delete(request);
    }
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
  if (req.cookies?.[LEAF_SESSION_COOKIE] !== undefined || sessions.has(req)) {
    return getLeafRequestSessionId(req);
  }
  const readSocialContinuation = () =>
    getSocialContinuationClaim({
      headers: req.headers,
      _isAgentTrigger: '_isAgentTrigger' in req && req._isAgentTrigger === true,
    });
  const socialContinuation = readSocialContinuation();
  if (
    !('_isAgentTrigger' in req) ||
    req._isAgentTrigger !== true ||
    (req.body?.agentContinuationAdmission?.source !== 'agent-queued-turn' &&
      socialContinuation == null)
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
  const authorization = req.headers.authorization;
  const text: unknown = body?.text;
  const parentMessageId: unknown = body?.parentMessageId;
  const unchanged = () =>
    principalUnchanged() &&
    authority.readNativeTenant() === tenantId &&
    '_isAgentTrigger' in req &&
    req._isAgentTrigger === true &&
    req.body === body &&
    req.body?.conversationId === conversationId &&
    req.body?.agent_id === agentId &&
    req.body?.clientRequestId === clientRequestId &&
    req.body?.agentContinuationAdmission === admission &&
    JSON.stringify(req.body?.agentContinuationAdmission) === admissionIdentity &&
    (socialContinuation == null ||
      (req.headers.authorization === authorization &&
        req.body?.text === text &&
        req.body?.parentMessageId === parentMessageId &&
        (() => {
          const current = readSocialContinuation();
          return (
            current?.userId === socialContinuation.userId &&
            current.agentId === socialContinuation.agentId &&
            current.deliveryKey === socialContinuation.deliveryKey &&
            current.claimToken === socialContinuation.claimToken
          );
        })()));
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
