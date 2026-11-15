import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from './bridge';
import { FoundationError } from '../foundation/types';
import { getLeafRequestSessionId } from './session';

export type LeafRequestPrincipal = {
  _id?: { toString(): string };
  provider?: string;
  tenantId?: string;
  idOnTheSource?: string;
};

/** Resolves business identity from the authenticated native user and the live LEAF session.
 * The bridge constrains the session to its configured business tenant. The returned
 * context is for service authorization and must never become a native data scope. */
export function createVerifiedLeafIntegrationContextResolver(
  bridge: Pick<LeafLoginBridge, 'context'>,
) {
  const validId = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.trim() === value;
  const readPrincipal = (request: Request) => {
    const user: LeafRequestPrincipal | undefined = request.user;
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
  return async (request: Request): Promise<AuthContext> => {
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
