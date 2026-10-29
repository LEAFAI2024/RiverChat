import { webcrypto } from 'node:crypto';
import { QueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { CachedLeafContext } from './cache';
import { getLeafRequestRoom, leafRcSelectionQueryKey } from './requestRoom';
import { leafCache } from './cache';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
let mockSessionGeneration = 1;
jest.mock('./session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: mockSessionGeneration }),
  isLeafSessionCurrent: (session: { accountId: string; generation: number }) =>
    session.accountId === 'A' && session.generation === mockSessionGeneration,
}));
const user = { id: 'A', provider: 'leaf' };
function context(groupId = '1'): CachedLeafContext {
  return {
    accountId: 'A',
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    servedAt: new Date().toISOString(),
    groups: [
      {
        groupId,
        name: '',
        roles: ['ROLE_MANAGER'],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          capturedAt: new Date().toISOString(),
          version: 'AR-test',
          payloadHash: 'test',
          payload: '{}',
        },
      },
    ],
    room: {
      type: 'single',
      groupIds: [groupId],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    },
  };
}

describe('tab-local first-binding request selection', () => {
  let client: QueryClient;
  beforeEach(async () => {
    mockSessionGeneration = 1;
    client = new QueryClient();
    leafCache.lock();
    await leafCache.unlock(
      'A',
      Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    );
    client.setQueryData([QueryKeys.leafContext, 'A'], context());
  });
  afterEach(() => {
    leafCache.lock();
    client.clear();
  });
  test('same-account tabs send their own selection without refetching global preference', () => {
    const otherTab = new QueryClient();
    otherTab.setQueryData([QueryKeys.leafContext, 'A'], context('2'));
    const fetch = jest.spyOn(client, 'fetchQuery');
    expect(getLeafRequestRoom(client, user)).toEqual({ type: 'single', groupIds: ['1'] });
    expect(getLeafRequestRoom(otherTab, user)).toEqual({ type: 'single', groupIds: ['2'] });
    expect(fetch).not.toHaveBeenCalled();
    otherTab.clear();
  });
  test('confirmed selection is isolated to its tab QueryClient', () => {
    const otherTab = new QueryClient();
    otherTab.setQueryData([QueryKeys.leafContext, 'A'], context('2'));
    const selection = { id: 'rc-1', version: 7, accountId: 'A', sessionGeneration: 1 };
    client.setQueryData(leafRcSelectionQueryKey('A'), selection);
    expect(getLeafRequestRoom(client, user)).toEqual({
      type: 'single',
      groupIds: ['1'],
      rcSelection: { id: 'rc-1', version: 7 },
    });
    expect(getLeafRequestRoom(otherTab, user)).toEqual({ type: 'single', groupIds: ['2'] });
    otherTab.clear();
  });
  test('omits absent or stale tab selection and captures a detached payload hint', () => {
    expect(getLeafRequestRoom(client, user)).toEqual({ type: 'single', groupIds: ['1'] });
    client.setQueryData(leafRcSelectionQueryKey('A'), {
      id: 'rc-old',
      version: 2,
      accountId: 'A',
      sessionGeneration: 0,
    });
    expect(getLeafRequestRoom(client, user)).toEqual({ type: 'single', groupIds: ['1'] });
    client.setQueryData(leafRcSelectionQueryKey('A'), {
      id: 'rc-1',
      version: 7,
      accountId: 'A',
      sessionGeneration: 1,
    });
    const payload = { leafRoom: getLeafRequestRoom(client, user) };
    client.setQueryData(leafRcSelectionQueryKey('A'), {
      id: 'rc-2',
      version: 8,
      accountId: 'A',
      sessionGeneration: 1,
    });
    expect(payload.leafRoom).toEqual({
      type: 'single',
      groupIds: ['1'],
      rcSelection: { id: 'rc-1', version: 7 },
    });
  });
  test('returns detached selection so subsequent preference changes cannot drift request retries', () => {
    const value = context();
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    const request = getLeafRequestRoom(client, user);
    value.room?.groupIds.push('2');
    client.setQueryData([QueryKeys.leafContext, 'A'], context('3'));
    expect(request).toEqual({ type: 'single', groupIds: ['1'] });
  });
  test('non-LEAF, missing user, locked or different account sends no selection', () => {
    expect(getLeafRequestRoom(client, { ...user, provider: 'local' })).toBeUndefined();
    expect(getLeafRequestRoom(client, null)).toBeUndefined();
    expect(getLeafRequestRoom(client, { ...user, id: 'B' })).toBeUndefined();
    client.setQueryData([QueryKeys.leafContext, 'A'], { ...context(), accountId: 'B' });
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
    leafCache.lock();
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
  });
  test('missing context, absent room and explicit non-READY states never invent a room', () => {
    client.removeQueries([QueryKeys.leafContext, 'A']);
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
    client.setQueryData([QueryKeys.leafContext, 'A'], { ...context(), room: null });
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
    for (const state of ['STALE', 'REVOKED', 'SYNC_REQUIRED'] as const) {
      const value = context();
      if (value.room) value.room.state = state;
      client.setQueryData([QueryKeys.leafContext, 'A'], value);
      expect(getLeafRequestRoom(client, user)).toBeUndefined();
    }
  });
  test('All Group requires each membership and usable snapshot, not Login role codes', () => {
    const value = context();
    value.room = { ...value.room!, type: 'all-group', groupIds: ['1', '2'] };
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
    value.groups.push(context('2').groups[0]);
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    expect(getLeafRequestRoom(client, user)).toEqual({ type: 'all-group', groupIds: ['1', '2'] });
    value.groups[1].roles = [];
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    expect(getLeafRequestRoom(client, user)).toEqual({ type: 'all-group', groupIds: ['1', '2'] });
    value.groups[1].roles = ['ROLE_MANAGER'];
    value.groups[1].snapshot = undefined;
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
  });
  test('expired, duplicate, empty and multi-id single rooms send no selection', () => {
    const value = context();
    value.groups[0].snapshot!.capturedAt = new Date(Date.now() - 73 * 3600000).toISOString();
    client.setQueryData([QueryKeys.leafContext, 'A'], value);
    expect(getLeafRequestRoom(client, user)).toBeUndefined();
    for (const groupIds of [[], ['1', '1'], ['1', '2'], ['']]) {
      const invalid = context();
      invalid.room!.groupIds = groupIds;
      client.setQueryData([QueryKeys.leafContext, 'A'], invalid);
      expect(getLeafRequestRoom(client, user)).toBeUndefined();
    }
  });
});
