import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';

interface Assignment {
  id: string;
  tenantId: string;
  projectId: string;
  holderId: string | null;
  version: number;
}

export interface ActiveRcDependencies {
  context(request: Request): Promise<AuthContext>;
  getById(tenantId: string, id: string): Promise<Assignment | null>;
  canAccessProject(actor: AuthContext, projectId: string): Promise<boolean>;
}

export type ActiveRcResult =
  | { ok: true; value: Readonly<{ id: string; projectId: string; version: number }> }
  | {
      ok: false;
      error: 'INVALID_SELECTION' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'RC_ASSIGNMENT_CHANGED';
    };

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const sameActor = (a: AuthContext, b: AuthContext): boolean =>
  a.tenantId === b.tenantId &&
  a.riverUserId === b.riverUserId &&
  a.leafUserId === b.leafUserId &&
  a.sessionId === b.sessionId;
const sameAssignment = (a: Assignment, b: Assignment): boolean =>
  a.id === b.id &&
  a.tenantId === b.tenantId &&
  a.projectId === b.projectId &&
  a.holderId === b.holderId &&
  a.version === b.version;

/**
 * Resolves per-tab selection for one request. This is not resource-level authorization:
 * the consuming handler must independently verify the resource's trusted RC/project binding.
 */
export function createActiveRcVerifier(deps: ActiveRcDependencies) {
  return async (request: Request, id: unknown, rawVersion: unknown): Promise<ActiveRcResult> => {
    if (!validId(id) || typeof rawVersion !== 'string' || !/^(0|[1-9]\d*)$/.test(rawVersion))
      return { ok: false, error: 'INVALID_SELECTION' };
    const version = Number(rawVersion);
    if (!Number.isSafeInteger(version)) return { ok: false, error: 'INVALID_SELECTION' };
    const actor = Object.freeze({ ...(await deps.context(request)) });
    if (![actor.tenantId, actor.riverUserId, actor.leafUserId, actor.sessionId].every(validId))
      return { ok: false, error: 'UNAUTHENTICATED' };
    const found = await deps.getById(actor.tenantId, id);
    const record = found && Object.freeze({ ...found });
    if (
      !record ||
      record.id !== id ||
      record.tenantId !== actor.tenantId ||
      record.holderId !== actor.riverUserId
    )
      return { ok: false, error: 'FORBIDDEN' };
    if (!validId(record.projectId) || !Number.isSafeInteger(record.version) || record.version < 0)
      throw new Error('INVALID_RC_ASSIGNMENT');
    if (record.version !== version) return { ok: false, error: 'RC_ASSIGNMENT_CHANGED' };
    if (!(await deps.canAccessProject(actor, record.projectId)))
      return { ok: false, error: 'FORBIDDEN' };
    const [currentFound, latestFound] = await Promise.all([
      deps.context(request),
      deps.getById(actor.tenantId, id),
    ]);
    const current = Object.freeze({ ...currentFound });
    const latest = latestFound && Object.freeze({ ...latestFound });
    if (!sameActor(actor, current)) return { ok: false, error: 'UNAUTHENTICATED' };
    if (!latest || !sameAssignment(record, latest))
      return { ok: false, error: 'RC_ASSIGNMENT_CHANGED' };
    if (!(await deps.canAccessProject(current, latest.projectId)))
      return { ok: false, error: 'FORBIDDEN' };
    return {
      ok: true,
      value: Object.freeze({ id, projectId: latest.projectId, version: latest.version }),
    };
  };
}

/** Request selection is a candidate only; it is never identity or resource authorization. */
export function createActiveRcResolver(deps: ActiveRcDependencies) {
  const verify = createActiveRcVerifier(deps);
  return (request: Request): Promise<ActiveRcResult> => {
    const headerId = request.get('X-LEAF-RC-ID');
    const headerVersion = request.get('X-LEAF-RC-VERSION');
    const bodySelection = request.body?.leafRoom?.rcSelection as
      | { id?: unknown; version?: unknown }
      | undefined;
    if (bodySelection === undefined) return verify(request, headerId, headerVersion);
    if (
      !bodySelection ||
      typeof bodySelection.id !== 'string' ||
      !Number.isSafeInteger(bodySelection.version) ||
      (headerId !== undefined && headerId !== bodySelection.id) ||
      (headerVersion !== undefined && headerVersion !== String(bodySelection.version))
    )
      return Promise.resolve({ ok: false, error: 'INVALID_SELECTION' });
    return verify(request, bodySelection.id, String(bodySelection.version));
  };
}
