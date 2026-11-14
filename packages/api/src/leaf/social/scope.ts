import type { AuthContext } from '../foundation/types';
import { validateContext } from '../foundation/types';

type RoomScope =
  | { kind: 'standalone'; tenantId: string }
  | { kind: 'project'; tenantId: string; projectId: string };

/** Resolve a room scope from the authenticated session and authoritative project membership. */
export function createSocialRoomScopeResolver<Request>(deps: {
  context: (request: Request) => Promise<AuthContext>;
  getUserId: (request: Request) => string;
  listProjects: (tenantId: string) => Promise<Array<{ groupId: string }>>;
  canAccessProject: (actor: AuthContext, groupId: string) => Promise<boolean>;
  resolveProjectGroup?: (actor: AuthContext, projectId: string) => Promise<string | null>;
  canCreateStandalone?: (actor: AuthContext) => Promise<boolean>;
}) {
  return async (
    request: Request,
    projectId?: string,
  ): Promise<{
    scope: RoomScope;
    userId: string;
    sessionId: string;
  } | null> => {
    const userId = deps.getUserId(request);
    if (!userId || userId.trim() !== userId) return null;
    if (projectId !== undefined && (!projectId || projectId.trim() !== projectId)) return null;
    const actor = await deps.context(request);
    validateContext(actor);
    if (actor.riverUserId !== userId) return null;
    if (projectId === undefined && !(await deps.canCreateStandalone?.(actor))) return null;
    const groupId =
      projectId === undefined ? undefined : await deps.resolveProjectGroup?.(actor, projectId);
    if (projectId !== undefined && (!groupId || groupId.trim() !== groupId)) return null;
    if (projectId !== undefined && groupId !== undefined && groupId !== null) {
      const [projects, allowed] = await Promise.all([
        deps.listProjects(actor.tenantId),
        deps.canAccessProject(actor, groupId),
      ]);
      if (!allowed || !projects.some((project) => project.groupId === groupId)) return null;
    }
    const latest = await deps.context(request);
    validateContext(latest);
    if (
      deps.getUserId(request) !== userId ||
      latest.riverUserId !== userId ||
      latest.tenantId !== actor.tenantId ||
      latest.leafUserId !== actor.leafUserId ||
      latest.sessionId !== actor.sessionId
    )
      return null;
    if (projectId !== undefined && groupId !== undefined && groupId !== null) {
      const latestGroup = await deps.resolveProjectGroup?.(latest, projectId);
      if (latestGroup !== groupId || !(await deps.canAccessProject(latest, groupId))) return null;
    }
    if (projectId === undefined && !(await deps.canCreateStandalone?.(latest))) return null;
    const finalActor = await deps.context(request);
    validateContext(finalActor);
    if (
      deps.getUserId(request) !== userId ||
      finalActor.riverUserId !== userId ||
      finalActor.tenantId !== actor.tenantId ||
      finalActor.leafUserId !== actor.leafUserId ||
      finalActor.sessionId !== actor.sessionId
    )
      return null;
    return {
      scope:
        projectId === undefined
          ? { kind: 'standalone', tenantId: actor.tenantId }
          : { kind: 'project', tenantId: actor.tenantId, projectId },
      userId,
      sessionId: actor.sessionId,
    };
  };
}

/** A leaf_group selector is explicitly a LEAF group ID, never a chat folder ID. */
export function createSocialGroupScopeResolver<Request>(deps: {
  context: (request: Request) => Promise<AuthContext>;
  getUserId: (request: Request) => string;
  listProjects: (tenantId: string) => Promise<Array<{ groupId: string }>>;
  canAccessProject: (actor: AuthContext, groupId: string) => Promise<boolean>;
}): (
  request: Request,
  groupId: string,
) => Promise<{
  scope: { kind: 'leaf_group'; tenantId: string; groupId: string };
  userId: string;
  sessionId: string;
} | null> {
  const resolve = createSocialRoomScopeResolver<Request>({
    ...deps,
    resolveProjectGroup: async (_actor, groupId) => groupId,
  });
  return async (
    request: Request,
    groupId: string,
  ): Promise<{
    scope: { kind: 'leaf_group'; tenantId: string; groupId: string };
    userId: string;
    sessionId: string;
  } | null> => {
    const result = await resolve(request, groupId);
    if (!result || result.scope.kind !== 'project' || result.scope.projectId !== groupId)
      return null;
    return {
      ...result,
      scope: { kind: 'leaf_group' as const, tenantId: result.scope.tenantId, groupId },
    };
  };
}

/** Verify an existing LEAF conversation belongs to the selected community and user. */
export function createSocialSourceConversationCheck<Request>(deps: {
  resolveGroup: (
    request: Request,
    groupId: string,
  ) => Promise<{
    scope: { kind: 'leaf_group'; tenantId: string; groupId: string };
    userId: string;
    sessionId: string;
  } | null>;
  context: (request: Request) => Promise<AuthContext>;
  getConversation: (
    actor: AuthContext,
    conversationId: string,
  ) => Promise<{ state: string; type: string; groupIds: string[] } | null>;
}) {
  return async (
    request: Request,
    conversationId: string,
    scope: { kind: string; tenantId: string; groupId?: string },
  ): Promise<boolean> => {
    if (scope.kind !== 'leaf_group' || !scope.groupId) return false;
    const initial = await deps.resolveGroup(request, scope.groupId);
    if (
      !initial ||
      initial.scope.tenantId !== scope.tenantId ||
      initial.scope.groupId !== scope.groupId
    )
      return false;
    const actor = await deps.context(request);
    if (
      actor.tenantId !== scope.tenantId ||
      actor.riverUserId !== initial.userId ||
      actor.sessionId !== initial.sessionId
    )
      return false;
    const conversation = await deps.getConversation(actor, conversationId);
    if (
      !conversation ||
      conversation.state !== 'READY' ||
      conversation.type !== 'single' ||
      conversation.groupIds.length !== 1 ||
      conversation.groupIds[0] !== scope.groupId
    )
      return false;
    const latest = await deps.resolveGroup(request, scope.groupId);
    return (
      latest?.scope.tenantId === initial.scope.tenantId &&
      latest.scope.groupId === scope.groupId &&
      latest.userId === initial.userId &&
      latest.sessionId === initial.sessionId
    );
  };
}
