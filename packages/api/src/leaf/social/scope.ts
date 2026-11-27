import type { AuthContext } from '../foundation/types';
import { validateContext } from '../foundation/types';

type RoomScope =
  | { kind: 'standalone'; tenantId: string }
  | { kind: 'project'; tenantId: string; projectId: string };

export type SocialRoomScopeDenialReason =
  | 'request_user_invalid'
  | 'project_selector_invalid'
  | 'authenticated_identity_mismatch'
  | 'standalone_not_allowed'
  | 'project_mapping_missing'
  | 'live_project_access_denied'
  | 'project_directory_missing'
  | 'context_changed_during_check'
  | 'project_mapping_changed'
  | 'live_project_access_revoked'
  | 'context_changed_before_return'
  | 'group_scope_invalid';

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
    onDenied?: (reason: SocialRoomScopeDenialReason) => void,
  ): Promise<{
    scope: RoomScope;
    userId: string;
    sessionId: string;
  } | null> => {
    const userId = deps.getUserId(request);
    const deny = (reason: SocialRoomScopeDenialReason) => {
      onDenied?.(reason);
      return null;
    };
    if (!userId || userId.trim() !== userId) return deny('request_user_invalid');
    if (projectId !== undefined && (!projectId || projectId.trim() !== projectId))
      return deny('project_selector_invalid');
    const actor = await deps.context(request);
    validateContext(actor);
    if (actor.riverUserId !== userId) return deny('authenticated_identity_mismatch');
    if (projectId === undefined && !(await deps.canCreateStandalone?.(actor)))
      return deny('standalone_not_allowed');
    const groupId =
      projectId === undefined ? undefined : await deps.resolveProjectGroup?.(actor, projectId);
    if (projectId !== undefined && (!groupId || groupId.trim() !== groupId))
      return deny('project_mapping_missing');
    if (projectId !== undefined && groupId !== undefined && groupId !== null) {
      const [projects, allowed] = await Promise.all([
        deps.listProjects(actor.tenantId),
        deps.canAccessProject(actor, groupId),
      ]);
      if (!allowed) return deny('live_project_access_denied');
      if (!projects.some((project) => project.groupId === groupId))
        return deny('project_directory_missing');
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
      return deny('context_changed_during_check');
    if (projectId !== undefined && groupId !== undefined && groupId !== null) {
      const latestGroup = await deps.resolveProjectGroup?.(latest, projectId);
      if (latestGroup !== groupId) return deny('project_mapping_changed');
      if (!(await deps.canAccessProject(latest, groupId)))
        return deny('live_project_access_revoked');
    }
    if (projectId === undefined && !(await deps.canCreateStandalone?.(latest)))
      return deny('standalone_not_allowed');
    const finalActor = await deps.context(request);
    validateContext(finalActor);
    if (
      deps.getUserId(request) !== userId ||
      finalActor.riverUserId !== userId ||
      finalActor.tenantId !== actor.tenantId ||
      finalActor.leafUserId !== actor.leafUserId ||
      finalActor.sessionId !== actor.sessionId
    )
      return deny('context_changed_before_return');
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
  onDenied?: (reason: SocialRoomScopeDenialReason) => void,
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
    onDenied?: (reason: SocialRoomScopeDenialReason) => void,
  ): Promise<{
    scope: { kind: 'leaf_group'; tenantId: string; groupId: string };
    userId: string;
    sessionId: string;
  } | null> => {
    const result = await resolve(request, groupId, onDenied);
    if (!result || result.scope.kind !== 'project' || result.scope.projectId !== groupId) {
      if (result) onDenied?.('group_scope_invalid');
      return null;
    }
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
