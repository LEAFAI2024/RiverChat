import { Router } from 'express';
import type { createRcAccountStore } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { LeafFoundation } from '../foundation/service';
import type { LeafLoginBridge } from '../login/bridge';
import { FoundationError, validateContext } from '../foundation/types';
import { createRcSelectionRouter } from './selection';
import { createRcPersonalRouter } from './personal';
import { createRcAutoProvisioner } from './auto';
import { verifyRcProjects } from './projects';

interface RcRuntimeDependencies {
  ready: Promise<void>;
  publicOrigin: string;
  requireAuth: RequestHandler;
  isLeafUser(request: Request): boolean;
  getNativeUserId(request: Request): string;
  getSessionId(request: Request): string | undefined;
  bridge: Pick<LeafLoginBridge, 'context'>;
  foundation: Pick<LeafFoundation, 'verifyUserGroupAccess' | 'listGroups' | 'getSavedRoom'>;
  store: Pick<
    ReturnType<typeof createRcAccountStore>,
    | 'getById'
    | 'listForHolder'
    | 'ensureForHolderProjects'
    | 'getSelectionPreference'
    | 'setSelectionPreference'
  >;
}

/** Mount behind the host's existing LEAF feature gate. */
export function createRcRuntimeRouter(deps: RcRuntimeDependencies): Router {
  const router = Router();
  router.use((request, response, next) => {
    if (request.method !== 'GET' && request.get('origin') !== deps.publicOrigin)
      return void response.status(403).json({ ok: false, error: 'FORBIDDEN' });
    next();
  });
  const context = async (request: Request) => {
    await deps.ready;
    if (!deps.isLeafUser(request)) throw new FoundationError('SESSION_INVALID');
    const sessionId = deps.getSessionId(request);
    if (typeof sessionId !== 'string') throw new FoundationError('SESSION_INVALID');
    return deps.bridge.context(deps.getNativeUserId(request), sessionId);
  };
  router.use(
    createRcPersonalRouter({
      requireAuth: deps.requireAuth,
      context,
      list: (tenantId, userId) => deps.store.listForHolder(tenantId, userId),
      getById: (tenantId, id) => deps.store.getById(tenantId, id),
      getSelection: (tenantId, userId) => deps.store.getSelectionPreference(tenantId, userId),
      setSelection: (tenantId, userId, rcId, version) =>
        deps.store.setSelectionPreference(tenantId, userId, rcId, version),
      verifyProjects: (actor, projectIds) => verifyRcProjects(deps.foundation, actor, projectIds),
      eligibleProject: async (actor, projectId) => {
        const groups = await deps.foundation.listGroups(actor);
        const matches = groups.filter((group) => group.groupId === projectId);
        return (
          matches.length === 1 &&
          !!matches[0].snapshot &&
          ['FRESH', 'CACHED'].includes(matches[0].state)
        );
      },
      autoProvision: createRcAutoProvisioner({
        readRoom: (actor) => deps.foundation.getSavedRoom(actor),
        verifyProject: async (actor, projectId) => {
          const permitted = await verifyRcProjects(deps.foundation, actor, [projectId]);
          return permitted.length === 1 && permitted[0] === projectId;
        },
        provision: (actor, projectIds) =>
          deps.store.ensureForHolderProjects(
            actor.tenantId,
            actor.riverUserId,
            actor.leafUserId,
            actor.sessionId,
            projectIds,
            projectIds[0],
          ),
      }),
      provision: (actor, projectIds) =>
        deps.store.ensureForHolderProjects(
          actor.tenantId,
          actor.riverUserId,
          actor.leafUserId,
          actor.sessionId,
          projectIds,
        ),
    }),
  );
  router.use(
    createRcSelectionRouter({
      requireAuth: deps.requireAuth,
      context,
      getById: (tenantId, id) => deps.store.getById(tenantId, id),
      canAccessProject: async (actor, projectId) => {
        validateContext(actor);
        try {
          return await deps.foundation.verifyUserGroupAccess(
            { tenantId: actor.tenantId, userId: actor.riverUserId, leafUserId: actor.leafUserId },
            projectId,
          );
        } catch (error) {
          if (error instanceof FoundationError && error.code === 'ACCESS_NO_GROUP_ACCESS')
            return false;
          throw error;
        }
      },
    }),
  );
  return router;
}
