import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { ActiveRcDependencies } from './active';
import { FoundationError } from '../foundation/types';
import { createActiveRcResolver } from './active';

interface Dependencies extends ActiveRcDependencies {
  listStorageBindingsForActor(
    actor: AuthContext,
    rcId: string,
    version: number,
  ): Promise<{ conversationId: string; storageOwnerId: string }[] | null>;
  listInaccessibleIds(actor: AuthContext, nativeUserId: string): Promise<string[]>;
  getNativeUserId(request: Request): string;
}

/** Produces a restriction for an RC-only route; the caller must enforce it on each read. */
export function createRcHistoryRestriction(deps: Dependencies) {
  return async (
    request: Request,
    historyActor: AuthContext,
  ): Promise<{
    ids: string[];
    scopeKey: string;
    mode: 'include' | 'exclude';
    storageBindings?: { conversationId: string; storageOwnerId: string }[];
  }> => {
    const context = async (req: Request) => {
      const current = await deps.context(req);
      if (
        current.tenantId !== historyActor.tenantId ||
        current.riverUserId !== historyActor.riverUserId ||
        current.leafUserId !== historyActor.leafUserId ||
        current.sessionId !== historyActor.sessionId
      )
        throw new FoundationError('SESSION_INVALID');
      return current;
    };
    const current = await context(request);
    const rcId = request.get('X-LEAF-RC-ID');
    const rawVersion = request.get('X-LEAF-RC-VERSION');
    if (rcId === undefined && rawVersion === undefined) {
      const ids = await deps.listInaccessibleIds(current, deps.getNativeUserId(request));
      return { ids, mode: 'exclude', scopeKey: 'unselected' };
    }
    if (rcId === undefined || rawVersion === undefined)
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const resolve = createActiveRcResolver({ ...deps, context });
    const selected = await resolve(request);
    if (!selected.ok) throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const storageBindings = await deps.listStorageBindingsForActor(
      current,
      selected.value.id,
      selected.value.version,
    );
    if (storageBindings === null) throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const ids = storageBindings.map(({ conversationId }) => conversationId);
    return {
      ids,
      mode: 'include',
      scopeKey: JSON.stringify([
        selected.value.id,
        selected.value.projectId,
        selected.value.version,
        storageBindings,
      ]),
      storageBindings,
    };
  };
}
