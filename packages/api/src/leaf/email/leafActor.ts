import type { Request } from 'express';
import type { LeafLoginBridge } from '../login/bridge';
import type { PrivateEmailActor } from './private';
import { getLeafRequestSessionId } from '../login/session';
import { FoundationError } from '../foundation/types';

export type LeafEmailPrincipal = {
  _id?: { toString(): string };
  provider?: string;
  tenantId?: string;
  idOnTheSource?: string;
};

/** Resolves human identity from the authenticated native user and the live LEAF session. */
export function createLeafPrivateEmailContextResolver(bridge: Pick<LeafLoginBridge, 'context'>) {
  const validId = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.trim() === value;
  const readPrincipal = (request: Request) => {
    const user: LeafEmailPrincipal | undefined = request.user;
    const id = user?._id?.toString();
    if (
      !validId(id) ||
      user?.provider !== 'leaf' ||
      (user.tenantId !== undefined && !validId(user.tenantId)) ||
      !validId(user.idOnTheSource)
    ) {
      throw new FoundationError('SESSION_INVALID');
    }
    return { userId: id, tenantId: user.tenantId, leafUserId: user.idOnTheSource };
  };
  return async (request: Request) => {
    const principal = readPrincipal(request);
    const sessionId = getLeafRequestSessionId(request);
    if (!sessionId || !/^[a-f0-9]{64}$/.test(sessionId))
      throw new FoundationError('SESSION_INVALID');
    const verified = await bridge.context(principal.userId, sessionId);
    const current = readPrincipal(request);
    if (
      getLeafRequestSessionId(request) !== sessionId ||
      current.userId !== principal.userId ||
      current.tenantId !== principal.tenantId ||
      current.leafUserId !== principal.leafUserId ||
      verified.riverUserId !== principal.userId ||
      !validId(verified.tenantId) ||
      (principal.tenantId !== undefined && verified.tenantId !== principal.tenantId) ||
      verified.leafUserId !== principal.leafUserId ||
      verified.sessionId !== sessionId
    ) {
      throw new FoundationError('SESSION_INVALID');
    }
    return verified;
  };
}

export function createLeafPrivateEmailActorResolver(bridge: Pick<LeafLoginBridge, 'context'>) {
  const resolveContext = createLeafPrivateEmailContextResolver(bridge);
  return async (request: Request): Promise<PrivateEmailActor> => {
    const context = await resolveContext(request);
    return {
      userId: context.riverUserId,
      tenantId: context.tenantId,
      sessionId: context.sessionId,
      surface: 'human',
      projectId: null,
    };
  };
}

/** Check the stored LEAF session again before and after an operation. */
export function createLeafPrivateEmailSessionCheck(bridge: Pick<LeafLoginBridge, 'context'>) {
  return async (actor: PrivateEmailActor): Promise<boolean> => {
    try {
      const current = await bridge.context(actor.userId, actor.sessionId);
      return (
        current.riverUserId === actor.userId &&
        current.tenantId === actor.tenantId &&
        current.sessionId === actor.sessionId
      );
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID') return false;
      throw error;
    }
  };
}
