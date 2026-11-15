import type { Request } from 'express';
import type { LeafLoginBridge } from '../login/bridge';
import type { PrivateEmailActor } from './private';
import { createVerifiedLeafIntegrationContextResolver } from '../login/integrationPrincipal';
import { FoundationError } from '../foundation/types';

export type { LeafRequestPrincipal as LeafEmailPrincipal } from '../login/integrationPrincipal';
export { createVerifiedLeafIntegrationContextResolver as createLeafPrivateEmailContextResolver };

export function createLeafPrivateEmailActorResolver(bridge: Pick<LeafLoginBridge, 'context'>) {
  const resolveContext = createVerifiedLeafIntegrationContextResolver(bridge);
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
