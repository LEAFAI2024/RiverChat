import { Pool } from 'pg';
import type { LeafDraft } from 'librechat-data-provider';
import type { AuthContext, SqlValue } from '../foundation/types';
import { LeafFoundation, hash, payloadHash } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafDraftStore } from './drafts';

const owner: AuthContext = {
  tenantId: 'synthetic-tenant',
  riverUserId: 'synthetic-user',
  leafUserId: '51',
  sessionId: 'synthetic-session',
};
const now = new Date('2026-10-08T00:00:00Z');
const draft: LeafDraft = {
  id: 'a0000000-0000-4000-8000-000000000001',
  room: { type: 'single', groupIds: ['1'] },
  text: 'Synthetic draft, not production data',
  updatedAt: now.toISOString(),
};
let mockState = 'ready';
let mockSession = 'active';
let mockDrafts: LeafDraft[] = [];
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
  if (sql.includes('FROM leaf_foundation.drafts')) {
    return { rows: mockDrafts.map((payload) => ({ payload })), rowCount: null };
  }
  return { rows: [], rowCount: null };
});
const mockConnect = jest.fn(async () => ({ query: mockQuery, release: mockRelease }));

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ query: mockQuery, connect: mockConnect })),
}));

describe('draft GET real classes with synthetic SQL, not real PostgreSQL', () => {
  let foundation: LeafFoundation;
  let store: LeafDraftStore;
  const remote = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockState = 'ready';
    mockSession = 'active';
    mockDrafts = [draft];
    const pool = new Pool();
    foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: remote },
      now: () => now,
    });
    store = new LeafDraftStore(pool, foundation);
  });

  it.each(['ready', 'cached', 'stale', 'revoked', 'invalid', 'sync', 'missing'])(
    'preserves %s visibility without locked groups, writes or remote permission calls',
    async (state) => {
      mockState = state;
      const read = jest.spyOn(foundation, 'listGroupsForHistory');
      const write = jest.spyOn(foundation, 'listGroups');
      await expect(store.list(owner)).resolves.toEqual(
        ['ready', 'cached'].includes(state) ? [draft] : [],
      );
      expect(read).toHaveBeenCalledWith(owner);
      expect(write).not.toHaveBeenCalled();
      const auth = mockQuery.mock.calls.find(([sql]) => sql.includes('SELECT i.leaf_user_id'));
      expect(auth?.[0]).toContain('s.revoked_at IS NULL');
      expect(auth?.[0]).toContain('s.expires_at>$5');
      expect(auth?.[1]).toEqual([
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
        mockQuery.mock.calls.find(([sql]) => sql.includes('FROM leaf_foundation.drafts'))?.[1],
      ).toEqual([owner.tenantId, owner.riverUserId]);
      const statements = mockQuery.mock.calls.map(([sql]) => sql);
      expect(statements).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      expect(statements).toContain('COMMIT');
      expect(statements.some((sql) => /pg_advisory|INSERT|UPDATE|DELETE/.test(sql))).toBe(false);
      expect(remote).not.toHaveBeenCalled();
      expect(mockRelease).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['expired', 'revoked', 'missing'])(
    'rejects %s session before reading drafts',
    async (state) => {
      mockSession = state;
      await expect(store.list(owner)).rejects.toThrow('SESSION_INVALID');
      const auth = mockQuery.mock.calls.find(([sql]) => sql.includes('SELECT i.leaf_user_id'));
      expect(auth?.[0]).toContain('s.revoked_at IS NULL');
      expect(auth?.[0]).toContain('s.expires_at>$5');
      expect(
        mockQuery.mock.calls.some(([sql]) => sql.includes('FROM leaf_foundation.drafts')),
      ).toBe(false);
      expect(mockQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockRelease).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps exact schema validation instead of returning malformed stored drafts', async () => {
    mockDrafts = [{ ...draft, text: '' }];
    await expect(store.list(owner)).rejects.toMatchObject({ name: 'ZodError' });
  });

  it('requires every room group to be visible, not just one group', async () => {
    mockDrafts = [
      draft,
      { ...draft, room: { type: 'single', groupIds: ['outside'] } },
      { ...draft, room: { type: 'all-group', groupIds: ['1', 'outside'] } },
    ];
    await expect(store.list(owner)).resolves.toEqual([draft]);
  });

  it('does not invent a draft when the account has none', async () => {
    mockDrafts = [];
    await expect(store.list(owner)).resolves.toEqual([]);
  });

  it('keeps save on the locking groups path and blocks writing while that lock is unavailable', async () => {
    const write = jest.spyOn(foundation, 'listGroups');
    await expect(store.save(owner, draft)).rejects.toThrow('READ_WAITED_ON_REFRESH');
    expect(write).toHaveBeenCalledWith(owner);
    expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });
});
