import type { AuthContext } from '../foundation/types';

interface Room {
  type: 'single' | 'all-group';
  groupIds: string[];
  state: string;
}

interface Dependencies {
  readRoom(actor: AuthContext): Promise<Room | null>;
  verifyProject(actor: AuthContext, projectId: string): Promise<boolean>;
  provision(actor: AuthContext, projectIds: string[]): Promise<void>;
}

export type AutoProvisionResult =
  | { ok: true; status: 'ready'; projectId: string }
  | { ok: false; error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' | 'RC_SELECTION_CHANGED' };

/** Provision only the verified single site explicitly selected in the current workspace. */
export function createRcAutoProvisioner(deps: Dependencies) {
  return async (actor: AuthContext, expectedProjectId: string): Promise<AutoProvisionResult> => {
    const room = await deps.readRoom(actor);
    if (!room || room.type !== 'single') return { ok: false, error: 'RC_SELECTION_CHANGED' };
    if (room.groupIds.length !== 1 || !room.groupIds[0] || room.state !== 'READY')
      return { ok: false, error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' };
    const projectId = room.groupIds[0];
    if (projectId !== expectedProjectId) return { ok: false, error: 'RC_SELECTION_CHANGED' };
    if (!(await deps.verifyProject(actor, projectId)))
      return { ok: false, error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' };
    await deps.provision(actor, [projectId]);
    return { ok: true, status: 'ready', projectId };
  };
}
