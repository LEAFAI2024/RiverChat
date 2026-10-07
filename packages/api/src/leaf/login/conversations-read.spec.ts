import { Pool } from 'pg';
import type { AuthContext, SqlValue } from '../foundation/types';
import { LeafFoundation, hash, payloadHash } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafConversationStore } from './conversations';

const owner: AuthContext = {
  tenantId: 'synthetic-tenant',
  riverUserId: 'synthetic-user',
  leafUserId: '51',
  sessionId: 'synthetic-session',
};
const id = 'a0000000-0000-4000-8000-000000000001';
const now = new Date('2026-10-08T00:00:00Z');
let mockState = 'ready';
let mockSession = 'active';
let mockBinding = true;
const mockRelease = jest.fn();
const mockQuery = jest.fn(async (sql: string, _values?: SqlValue[]) => {
  if (sql.includes('pg_advisory_xact_lock')) throw new Error('READ_WAITED_ON_REFRESH');
  if (sql.includes('SELECT i.leaf_user_id')) {
    return {
      rows: mockSession === 'active' ? [{ leaf_user_id: owner.leafUserId }] : [],
      rowCount: null,
    };
  }
  if (sql.includes('FROM leaf_foundation.memberships')) {
    const payload = accessFixture(owner.leafUserId, '1');
    let age = 0;
    if (mockState === 'stale') age = 73;
    if (mockState === 'cached') age = 25;
    let status = 'ready';
    if (mockState === 'invalid') status = 'invalid';
    if (mockState === 'sync') status = 'pending';
    return {
      rows:
        mockState === 'missing'
          ? []
          : [
              {
                group_id: '1',
                name: 'One',
                roles: [],
                membership_revoked_at: mockState === 'revoked' ? now : null,
                payload,
                payload_hash: payloadHash(payload),
                version: 'synthetic-version',
                captured_at: new Date(now.getTime() - age * 3600000),
                status,
                last_error: null,
              },
            ],
      rowCount: null,
    };
  }
  if (sql.includes('FROM leaf_foundation.conversations')) {
    return {
      rows: mockBinding
        ? [{ definition: { type: 'single', groupIds: ['1'] }, created_at: now }]
        : [],
      rowCount: null,
    };
  }
  return { rows: [], rowCount: null };
});
const mockConnect = jest.fn(async () => ({ query: mockQuery, release: mockRelease }));

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ query: mockQuery, connect: mockConnect })),
}));

describe('conversation GET authenticating committed Group read', () => {
  let foundation: LeafFoundation;
  let store: LeafConversationStore;
  const remote = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockState = 'ready';
    mockSession = 'active';
    mockBinding = true;
    const pool = new Pool();
    foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: remote },
      now: () => now,
    });
    store = new LeafConversationStore(pool, foundation);
  });

  it.each([
    ['ready', 'READY'],
    ['cached', 'READY'],
    ['stale', 'STALE'],
    ['revoked', 'REVOKED'],
    ['missing', 'REVOKED'],
    ['invalid', 'SYNC_REQUIRED'],
    ['sync', 'SYNC_REQUIRED'],
  ])('keeps %s binding state %s without waiting for the refresh lock', async (source, state) => {
    mockState = source;
    const read = jest.spyOn(foundation, 'listGroupsForHistory');
    const write = jest.spyOn(foundation, 'listGroups');
    await expect(store.get(owner, id)).resolves.toEqual({
      type: 'single',
      groupIds: ['1'],
      state,
      updatedAt: now.toISOString(),
    });
    expect(read).toHaveBeenCalledWith(owner);
    expect(write).not.toHaveBeenCalled();
    const authentication = mockQuery.mock.calls.find(([sql]) =>
      sql.includes('SELECT i.leaf_user_id'),
    );
    expect(authentication?.[0]).toContain('s.revoked_at IS NULL');
    expect(authentication?.[0]).toContain('s.expires_at>$5');
    expect(authentication?.[1]).toEqual([
      owner.tenantId,
      owner.riverUserId,
      owner.leafUserId,
      hash(owner.sessionId),
      now,
    ]);
    expect(
      mockQuery.mock.calls.find(([sql]) => sql.includes('FROM leaf_foundation.memberships'))?.[1],
    ).toEqual([owner.tenantId, owner.riverUserId]);
    expect(
      mockQuery.mock.calls.find(([sql]) => sql.includes('FROM leaf_foundation.conversations'))?.[1],
    ).toEqual([owner.tenantId, owner.riverUserId, id]);
    const statements = mockQuery.mock.calls.map(([sql]) => sql);
    expect(statements).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(statements.some((sql) => /pg_advisory|INSERT|UPDATE|DELETE/.test(sql))).toBe(false);
    expect(remote).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it.each(['expired', 'revoked'])('rejects %s session before reading a binding', async (state) => {
    mockSession = state;
    await expect(store.get(owner, id)).rejects.toThrow('SESSION_INVALID');
    const authentication = mockQuery.mock.calls.find(([sql]) =>
      sql.includes('SELECT i.leaf_user_id'),
    );
    expect(authentication?.[0]).toContain('s.revoked_at IS NULL');
    expect(authentication?.[0]).toContain('s.expires_at>$5');
    expect(
      mockQuery.mock.calls.some(([sql]) => sql.includes('FROM leaf_foundation.conversations')),
    ).toBe(false);
    expect(mockQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it('does not invent a binding for an unbound conversation', async () => {
    mockBinding = false;
    await expect(store.get(owner, id)).resolves.toBeNull();
  });

  it('rejects invalid UUID before any query', async () => {
    await expect(store.get(owner, 'invalid')).rejects.toThrow('INVALID_CONVERSATION_ID');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('keeps the capture write guard on the locking Group path', async () => {
    mockBinding = false;
    const write = jest.spyOn(foundation, 'listGroups');
    await expect(
      store.capture(owner, id, true, { type: 'single', groupIds: ['1'] }),
    ).rejects.toThrow('READ_WAITED_ON_REFRESH');
    expect(write).toHaveBeenCalledWith(owner);
    expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });
});
