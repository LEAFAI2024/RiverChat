import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from './bridge';
import { FoundationError } from '../foundation/types';
import { getLeafRequestSessionId } from './session';

/** Verified business identity; this context must never replace native owner/storage scope. */
export function createVerifiedLeafIntegrationContextResolver(
  bridge: Pick<LeafLoginBridge, 'context'>,
): (request: Request) => Promise<AuthContext> {
  const validId = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.trim() === value;
  const readPrincipal = (request: Request) => {
    const user = request.user as
      | {
          _id?: { toString(): string };
          provider?: string;
          tenantId?: string;
          idOnTheSource?: string;
        }
      | undefined;
    const userId = user?._id?.toString();
    if (
      !validId(userId) ||
      user?.provider !== 'leaf' ||
      (user.tenantId !== undefined && !validId(user.tenantId)) ||
      !validId(user.idOnTheSource)
    ) {
      throw new FoundationError('SESSION_INVALID');
    }
    return { userId, tenantId: user.tenantId, leafUserId: user.idOnTheSource };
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
