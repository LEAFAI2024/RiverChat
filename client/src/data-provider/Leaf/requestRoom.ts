import type { QueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { LeafRoomRequest } from 'librechat-data-provider';
import { leafCache } from './cache';
import type { CachedLeafContext } from './cache';
import { currentContext } from './context';

/** Tab-local selection intent, not authorization. The server validates first binding. */
export function getLeafRequestRoom(
  queryClient: Pick<QueryClient, 'getQueryData'>,
  user: { id: string; provider?: string } | null | undefined,
): LeafRoomRequest | undefined {
  if (user?.provider !== 'leaf' || !leafCache.isUnlocked(user.id)) return undefined;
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
  return { type: room.type, groupIds: [...room.groupIds] };
}
