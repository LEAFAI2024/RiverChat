import { QueryKeys } from 'librechat-data-provider';
import type { LeafRoomRequest } from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type { CachedLeafContext } from './cache';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { currentContext } from './context';
import { leafCache } from './cache';

export type LeafRcSelection = {
  id: string;
  version: number;
  accountId: string;
  sessionGeneration: number;
};

/** Stored in the tab's QueryClient only; never shared through persistent browser storage. */
export const leafRcSelectionQueryKey = (accountId: string) => ['leafRcSelection', accountId];

/** Tab-local selection intent, not authorization. The server validates first binding. */
export function getLeafRequestRoom(
  queryClient: Pick<QueryClient, 'getQueryData'>,
  user: { id: string; provider?: string } | null | undefined,
): LeafRoomRequest | undefined {
  if (user?.provider !== 'leaf' || !leafCache.isUnlocked(user.id)) return undefined;
  const session = captureLeafSession(user.id);
  if (!isLeafSessionCurrent(session)) return undefined;
  const context = queryClient.getQueryData<CachedLeafContext>([QueryKeys.leafContext, user.id]);
  if (!context || context.accountId !== user.id || context.room?.state !== 'READY')
    return undefined;
  const current = currentContext(context);
  const room = current.room;
  if (
    !room ||
    room.state !== 'READY' ||
    !['single', 'all-group'].includes(room.type) ||
    room.groupIds.length === 0 ||
    room.groupIds.some((id) => typeof id !== 'string' || id.length === 0) ||
    new Set(room.groupIds).size !== room.groupIds.length ||
    (room.type === 'single' && room.groupIds.length !== 1)
  )
    return undefined;
  const request: LeafRoomRequest = { type: room.type, groupIds: [...room.groupIds] };
  const selection = queryClient.getQueryData<LeafRcSelection>(leafRcSelectionQueryKey(user.id));
  if (
    selection &&
    selection.accountId === user.id &&
    selection.sessionGeneration === session.generation &&
    typeof selection.id === 'string' &&
    selection.id.length > 0 &&
    Number.isSafeInteger(selection.version) &&
    selection.version >= 0
  ) {
    request.rcSelection = { id: selection.id, version: selection.version };
  }
  return request;
}
