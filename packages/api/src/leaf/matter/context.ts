import type { Request } from 'express';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import type { LeafLoginBridge } from '../login/bridge';
import { FoundationError } from '../foundation/types';
import { LEAF_SESSION_COOKIE } from '../login/http';

export type MatterScope =
  | { type: 'personal'; id: string }
  | { type: 'community'; id: string; sourceInstance: string };
export interface MatterContext {
  owner: AuthContext;
  scope: MatterScope;
}
export interface MatterContextDependencies {
  bridge: Pick<LeafLoginBridge, 'context'>;
  foundation: Pick<LeafFoundation, 'readWorkspaceContext' | 'verifyUserGroupAccess'>;
  getNativeUserId(request: Request): string;
  /** Stable identifier configured by the host for the LEAF source instance. */
  sourceInstance: string;
}
const hasControlCharacters = (value: string): boolean => {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
type MatterContextResolver = (
  req: Request,
  mode: 'personal' | 'project',
  expectedProject?: string,
) => Promise<MatterContext>;

/** Derives identity and the active Project from the existing authenticated RiverChat session. */
export function createMatterContextResolver(
  deps: MatterContextDependencies,
): MatterContextResolver {
  if (
    !deps.sourceInstance ||
    deps.sourceInstance !== deps.sourceInstance.trim() ||
    deps.sourceInstance.length > 256 ||
    hasControlCharacters(deps.sourceInstance)
  )
    throw new FoundationError('MATTER_SOURCE_INSTANCE_REQUIRED');
  return async (
    req: Request,
    mode: 'personal' | 'project',
    expectedProject?: string,
  ): Promise<MatterContext> => {
    const nativeId = deps.getNativeUserId(req);
    const sessionId: unknown = req.cookies?.[LEAF_SESSION_COOKIE];
    if (!nativeId || typeof sessionId !== 'string' || !sessionId)
      throw new FoundationError('SESSION_INVALID');
    const owner = await deps.bridge.context(nativeId, sessionId);
    if (
      owner.riverUserId !== nativeId ||
      owner.sessionId !== sessionId ||
      !owner.tenantId ||
      !owner.leafUserId
    )
      throw new FoundationError('SESSION_INVALID');
    let scope: MatterScope;
    let selectedProject: string | undefined;
    if (mode === 'personal') {
      if (expectedProject !== undefined) throw new FoundationError('MATTER_SCOPE_INVALID');
      scope = { type: 'personal', id: owner.riverUserId };
    } else if (mode === 'project') {
      const workspace = await deps.foundation.readWorkspaceContext(owner);
      const room = workspace.room;
      if (!room || room.type !== 'single' || room.groupIds.length !== 1 || room.state !== 'READY')
        throw new FoundationError('MATTER_PROJECT_CONTEXT_UNAVAILABLE');
      selectedProject = room.groupIds[0];
      if (!expectedProject || expectedProject !== selectedProject)
        throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
      const allowed = await deps.foundation.verifyUserGroupAccess(
        { tenantId: owner.tenantId, userId: owner.riverUserId, leafUserId: owner.leafUserId },
        selectedProject,
        { moduleCode: 'MODULE__PMS', capability: 'read' },
      );
      if (!allowed) throw new FoundationError('MATTER_PROJECT_ACCESS_DENIED');
      scope = { type: 'community', id: selectedProject, sourceInstance: deps.sourceInstance };
    } else {
      throw new FoundationError('MATTER_SCOPE_INVALID');
    }
    const current = await deps.bridge.context(nativeId, sessionId);
    if (
      deps.getNativeUserId(req) !== nativeId ||
      req.cookies?.[LEAF_SESSION_COOKIE] !== sessionId ||
      current.riverUserId !== owner.riverUserId ||
      current.tenantId !== owner.tenantId ||
      current.leafUserId !== owner.leafUserId ||
      current.sessionId !== owner.sessionId
    )
      throw new FoundationError('SESSION_INVALID');
    if (selectedProject !== undefined) {
      const room = (await deps.foundation.readWorkspaceContext(current)).room;
      if (
        !room ||
        room.type !== 'single' ||
        room.groupIds.length !== 1 ||
        room.groupIds[0] !== selectedProject ||
        room.state !== 'READY'
      )
        throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
    }
    return { owner: Object.freeze({ ...current }), scope: Object.freeze(scope) };
  };
}
