import type { CachedLeafContext } from './cache';
import { currentContext, validateLocalRoom, applyRefreshFailure } from './context';

const time = Date.parse('2026-09-28T00:00:00Z');
function context(): CachedLeafContext {
  return {
    accountId: 'A',
    groups: [
      {
        groupId: '1',
        name: 'KL',
        roles: ['ROLE_MANAGER'],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          version: 'AR-test',
          payloadHash: 'test',
          payload: '{}',
          capturedAt: new Date(time).toISOString(),
        },
      },
    ],
    room: {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date(time).toISOString(),
    },
    servedAt: new Date(time).toISOString(),
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(time + 7 * 86400000).toISOString(),
  };
}
describe('local context freshness', () => {
  test('session deadline overrides younger snapshots and absent deadline fails closed', () => {
    const value = context();
    value.sessionExpiresAt = new Date(time + 60000).toISOString();
    expect(currentContext(value, time + 59999).room?.state).toBe('READY');
    expect(currentContext(value, time + 60000).room?.state).toBe('STALE');
    value.sessionExpiresAt = '';
    expect(currentContext(value, time).room?.state).toBe('STALE');
  });
  test('server-known stale cannot be revived by a younger local clock', () => {
    const value = context();
    value.groups[0].state = 'STALE';
    expect(currentContext(value, time).room?.state).toBe('STALE');
  });
  test.each(['REVOKED', 'STALE', 'SYNC_REQUIRED'] as const)(
    'fresh local groups cannot promote a server %s room to READY',
    (state) => {
      const value = context();
      value.room = { ...value.room!, state };
      const result = currentContext(value, time);
      expect(result.groups[0].state).toBe('FRESH');
      expect(result.room?.state).toBe(state);
      expect(currentContext(result, time + 1).room?.state).toBe(state);
    },
  );
  test('Login codes are not required when a usable MCP snapshot exists', () => {
    const value = context();
    value.groups[0].roles = [];
    expect(currentContext(value, time).room?.state).toBe('READY');
    jest.spyOn(Date, 'now').mockReturnValue(time);
    try {
      expect(() => validateLocalRoom(value, { type: 'single', groupIds: ['1'] })).not.toThrow();
      value.groups[0].snapshot = undefined;
      expect(() => validateLocalRoom(value, { type: 'single', groupIds: ['1'] })).toThrow(
        'LEAF_ROOM_INCOMPLETE',
      );
    } finally {
      jest.restoreAllMocks();
    }
  });
  test('partial source failure removes denied cached allow while preserving transport-only cache timestamps', () => {
    const value = context();
    const result = {
      success: false,
      reason: 'manual',
      requestId: 'test',
      groups: [{ groupId: '1', success: false, errorCode: 'ACCESS_NO_GROUP_ACCESS' }],
    };
    expect(applyRefreshFailure(value, result).groups[0].snapshot).toBeUndefined();
    result.groups[0].errorCode = 'ACCESS_TRANSPORT_FAILED';
    expect(applyRefreshFailure(value, result).groups[0].snapshot).toEqual(value.groups[0].snapshot);
  });
  test('old cached data and room cannot remain READY forever', () => {
    expect(currentContext(context(), time + 24 * 3600000).groups[0].state).toBe('CACHED');
    expect(currentContext(context(), time + 72 * 3600000).room?.state).toBe('STALE');
  });
  test('revocation overrides cached timestamp and incomplete groups cannot expand room', () => {
    const value = context();
    value.groups[0].state = 'REVOKED';
    expect(currentContext(value, time).room?.state).toBe('REVOKED');
    expect(() => validateLocalRoom(value, { type: 'all-group', groupIds: ['1', '2'] })).toThrow(
      'LEAF_ROOM_INCOMPLETE',
    );
  });
});
