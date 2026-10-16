import type {
  LeafGroup,
  LeafRoom,
  LeafRoomRequest,
  LeafRefreshResponse,
} from 'librechat-data-provider';
import type { CachedLeafContext } from './cache';

export function currentContext(context: CachedLeafContext, now = Date.now()): CachedLeafContext {
  const deadline = Date.parse(context.sessionExpiresAt);
  const sessionExpired = !Number.isFinite(deadline) || deadline <= now;
  const groups = context.groups.map((group): LeafGroup => {
    if (!group.snapshot || ['REVOKED', 'INVALID', 'SYNC_REQUIRED', 'STALE'].includes(group.state))
      return group;
    const age = now - Date.parse(group.snapshot.capturedAt);
    if (sessionExpired || !Number.isFinite(age) || age < 0 || age >= context.cacheMaxAgeMs)
      return { ...group, state: 'STALE' };
    return { ...group, state: age < 24 * 3600000 ? 'FRESH' : 'CACHED' };
  });
  if (!context.room || context.room.state !== 'READY') return { ...context, groups };
  const selected = context.room.groupIds.map((id) => groups.find((group) => group.groupId === id));
  let state: LeafRoom['state'] = context.room.state;
  if (selected.some((group) => !group || group.state === 'REVOKED')) state = 'REVOKED';
  else if (selected.some((group) => group?.state === 'STALE')) state = 'STALE';
  else if (selected.some((group) => !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state)))
    state = 'SYNC_REQUIRED';
  else state = 'READY';
  return { ...context, groups, room: { ...context.room, state } };
}

export function validateLocalRoom(context: CachedLeafContext, request: LeafRoomRequest): void {
  if (
    !['single', 'all-group'].includes(request.type) ||
    request.groupIds.length === 0 ||
    new Set(request.groupIds).size !== request.groupIds.length ||
    (request.type === 'single' && request.groupIds.length !== 1)
  )
    throw new Error('LEAF_ROOM_INVALID');
  const current = currentContext(context);
  if (
    request.groupIds.some((id) => {
      const group = current.groups.find((entry) => entry.groupId === id);
      return !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state);
    })
  )
    throw new Error('LEAF_ROOM_INCOMPLETE');
}

export function applyRefreshFailure(
  context: CachedLeafContext,
  result: LeafRefreshResponse,
): CachedLeafContext {
  const transport = new Set([
    'ACCESS_TRANSPORT_FAILED',
    'ACCESS_SERVICE_AUTH_FAILED',
    'ACCESS_SECRET_UNAVAILABLE',
  ]);
  const groups = context.groups.map((group): LeafGroup => {
    const outcome = result.groups.find((entry) => entry.groupId === group.groupId);
    if (!outcome || outcome.success || (outcome.errorCode && transport.has(outcome.errorCode)))
      return group;
    const { snapshot: _snapshot, ...identity } = group;
    return {
      ...identity,
      state: outcome.errorCode === 'ACCESS_REVOKED' ? 'REVOKED' : 'INVALID',
      lastError: outcome.errorCode ?? 'ACCESS_INVALID',
    };
  });
  return currentContext({ ...context, groups });
}
