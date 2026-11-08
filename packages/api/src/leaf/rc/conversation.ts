import type { RcConversationBinding } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { ActiveRcDependencies, ActiveRcResult } from './active';
import type { AuthContext } from '../foundation/types';
import { createActiveRcResolver, createActiveRcVerifier } from './active';

interface Dependencies extends ActiveRcDependencies {
  findBinding(tenantId: string, conversationId: string): Promise<RcConversationBinding | null>;
}

type Result = { ok: true; binding: RcConversationBinding } | Extract<ActiveRcResult, { ok: false }>;

/** Existing server bindings, rather than a tab's current selection, determine chat ownership. */
export function rcAdmission(isNew: boolean, hasBinding: boolean, hasSelection: boolean) {
  if (!isNew) return hasBinding ? 'verify' : 'ordinary';
  if (hasBinding) return 'conflict';
  return hasSelection ? 'create' : 'ordinary';
}

/** RC authorization belongs to the current actor; native writes remain with their stored owner. */
export function isRcNativeStorageOwner(
  storageOwnerId: string | null,
  nativeUserId: string,
): boolean {
  return (
    typeof storageOwnerId === 'string' &&
    storageOwnerId.length > 0 &&
    storageOwnerId === nativeUserId
  );
}

/** A new RC chat must use the single Group verified for that RC assignment. */
export function matchesRcProjectScope(room: unknown, projectId: string): boolean {
  if (typeof room !== 'object' || room === null) return false;
  const candidate = room as { type?: unknown; groupIds?: unknown };
  return (
    candidate.type === 'single' &&
    Array.isArray(candidate.groupIds) &&
    candidate.groupIds.length === 1 &&
    candidate.groupIds[0] === projectId
  );
}

const sameActor = (a: AuthContext, b: AuthContext): boolean =>
  a.tenantId === b.tenantId &&
  a.riverUserId === b.riverUserId &&
  a.leafUserId === b.leafUserId &&
  a.sessionId === b.sessionId;

/** RC selection is a candidate; an authorized conversation also needs trusted provenance. */
export function createRcConversationVerifier(deps: Dependencies) {
  const resolve = createActiveRcResolver(deps);
  const verifyCandidate = createActiveRcVerifier(deps);
  return async (request: Request, conversationId: string): Promise<Result> => {
    const before = Object.freeze({ ...(await deps.context(request)) });
    const binding = await deps.findBinding(before.tenantId, conversationId);
    if (!binding) return { ok: false, error: 'FORBIDDEN' };
    const bodySelection = request.body?.leafRoom?.rcSelection;
    const hasCandidate =
      request.get('X-LEAF-RC-ID') !== undefined ||
      request.get('X-LEAF-RC-VERSION') !== undefined ||
      bodySelection !== undefined;
    const selection = hasCandidate
      ? await resolve(request)
      : await (async () => {
          const assigned = await deps.getById(before.tenantId, binding.rcId);
          if (!assigned) return { ok: false as const, error: 'FORBIDDEN' as const };
          return verifyCandidate(request, binding.rcId, String(assigned.version));
        })();
    if (!selection.ok) return selection;
    const latest = hasCandidate
      ? await resolve(request)
      : await verifyCandidate(request, binding.rcId, String(selection.value.version));
    if (!latest.ok) return latest;
    const after = Object.freeze({ ...(await deps.context(request)) });
    const currentBinding = await deps.findBinding(after.tenantId, conversationId);
    if (!sameActor(before, after)) return { ok: false, error: 'UNAUTHENTICATED' };
    if (
      latest.value.id !== selection.value.id ||
      latest.value.projectId !== selection.value.projectId ||
      latest.value.version !== selection.value.version
    ) {
      return { ok: false, error: 'RC_ASSIGNMENT_CHANGED' };
    }
    if (
      !currentBinding ||
      currentBinding.tenantId !== after.tenantId ||
      currentBinding.conversationId !== conversationId ||
      typeof currentBinding.sourceUserId !== 'string' ||
      currentBinding.sourceUserId.length === 0 ||
      currentBinding.sourceUserId.trim() !== currentBinding.sourceUserId ||
      typeof currentBinding.storageOwnerId !== 'string' ||
      currentBinding.storageOwnerId.length === 0 ||
      currentBinding.storageOwnerId.trim() !== currentBinding.storageOwnerId ||
      currentBinding.rcId !== selection.value.id ||
      currentBinding.projectId !== selection.value.projectId ||
      currentBinding.creationToken !== binding.creationToken
    ) {
      return { ok: false, error: 'FORBIDDEN' };
    }
    return { ok: true, binding: currentBinding };
  };
}
