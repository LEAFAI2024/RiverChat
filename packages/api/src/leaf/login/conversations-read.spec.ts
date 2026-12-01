import { Pool } from 'pg';
import { createHash } from 'node:crypto';
import type { NativeDataScope } from '@librechat/data-schemas';
import type { AuthContext, SqlValue } from '../foundation/types';
import { LeafFoundation, hash, payloadHash } from '../foundation/service';
import { LeafConversationStore, requireAgentBindingNativeScope } from './conversations';
import { accessFixture } from '../foundation/fixtures';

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
let mockMasterAgentId: string | null = null;
let mockNativeScope: NativeDataScope = { kind: 'tenant', tenantId: 'synthetic-tenant' };
const mockMasterChats = new Map<string, string>();
const mockAgentChats = new Map<string, string>();
const mockRelease = jest.fn();
const mockQuery = jest.fn(async (sql: string, _values?: SqlValue[]) => {
  if (sql.includes('UNION SELECT conversation_id FROM leaf_foundation.personal_agent_chats')) {
    const agents = [...mockAgentChats.entries()]
      .filter(([key]) => {
        const parts = JSON.parse(key) as string[];
        return (
          parts[0] === _values?.[0] && parts[1] === _values?.[1] && /^[0-9a-f]{64}$/.test(parts[3])
        );
      })
      .map(([, conversation_id]) => ({ conversation_id }));
    return { rows: agents, rowCount: null };
  }
  if (sql.includes('leaf_foundation.personal_agent_chats')) {
    if (sql.includes('SELECT 1 FROM')) {
      const exists = mockAgentChats.has(JSON.stringify(_values?.slice(0, 4)));
      return { rows: exists ? [{ present: 1 }] : [], rowCount: null };
    }
    if (sql.includes('SELECT agent_id,scope_key')) {
      const match = [...mockAgentChats.entries()].find(([key, value]) => {
        const parts = JSON.parse(key) as string[];
        return parts[0] === _values?.[0] && parts[1] === _values?.[1] && value === _values?.[2];
      });
      if (!match) return { rows: [], rowCount: null };
      const parts = JSON.parse(match[0]) as string[];
      return { rows: [{ agent_id: parts[2], scope_key: parts[3] }], rowCount: null };
    }
    const key = JSON.stringify(_values?.slice(0, 4));
    if (sql.includes('INSERT INTO') && !mockAgentChats.has(key)) {
      mockAgentChats.set(key, String(_values?.[4]));
    }
    const conversation = mockAgentChats.get(key);
    return { rows: conversation ? [{ conversation_id: conversation }] : [], rowCount: null };
  }
  if (sql.includes('leaf_foundation.personal_master_chats')) {
    if (sql.includes('SELECT conversation_id') && !sql.includes('scope_key=$3')) {
      return {
        rows: [...mockMasterChats.values()].map((conversation_id) => ({ conversation_id })),
        rowCount: null,
      };
    }
    const key = JSON.stringify(_values?.slice(0, 3));
    if (sql.includes('INSERT INTO') && !mockMasterChats.has(key)) {
      mockMasterChats.set(key, String(_values?.[3]));
    }
    const conversation = mockMasterChats.get(key);
    return {
      rows: conversation
        ? [
            {
              conversation_id: conversation,
              ...(sql.includes('s.agent_id') ? { agent_id: mockMasterAgentId } : {}),
            },
          ]
        : [],
      rowCount: null,
    };
  }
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
    if (sql.includes('SELECT conversation_id,definition')) {
      return {
        rows: [
          { conversation_id: id, definition: { type: 'single', groupIds: ['1'] } },
          { conversation_id: 'other', definition: { type: 'single', groupIds: ['2'] } },
        ],
        rowCount: null,
      };
    }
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

it('requires the verified owner and DB-bound scope for HTTP and background execution', () => {
  const current = {
    tenantId: owner.tenantId,
    userId: owner.riverUserId,
    nativeDataScope: { kind: 'absent' as const },
  };
  expect(requireAgentBindingNativeScope(owner, current)).toEqual({ kind: 'absent' });
  expect(() => requireAgentBindingNativeScope(owner)).toThrow('NATIVE_SCOPE_UNREGISTERED');
  expect(() => requireAgentBindingNativeScope(owner, { ...current, tenantId: 'other' })).toThrow(
    'NATIVE_SCOPE_UNREGISTERED',
  );
  expect(() => requireAgentBindingNativeScope(owner, { ...current, userId: 'other' })).toThrow(
    'NATIVE_SCOPE_UNREGISTERED',
  );
  expect(() =>
    requireAgentBindingNativeScope(owner, { tenantId: owner.tenantId, userId: owner.riverUserId }),
  ).toThrow('NATIVE_SCOPE_UNREGISTERED');
});

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ query: mockQuery, connect: mockConnect })),
}));

describe('conversation GET authenticating committed Group read', () => {
  let foundation: LeafFoundation;
  let store: LeafConversationStore;

  test('special agent bindings are scoped by agent, user and group and cannot be replaced', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    expect(await store.claimAgentConversation(owner, 'staff', id, scope, async () => {})).toBe(id);
    expect(await store.agentConversation(owner, 'staff', scope)).toBe(id);
    expect(await store.resolveAgentBinding(owner, id, scope)).toBe('staff');
    await expect(
      store.resolveAgentBinding(owner, id, { type: 'single', groupIds: ['2'] }),
    ).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
    expect(await store.agentConversation(owner, 'operations', scope)).toBeNull();
    expect(
      await store.agentConversation({ ...owner, riverUserId: 'other' }, 'staff', scope),
    ).toBeNull();
    expect(
      await store.claimAgentConversation(
        owner,
        'staff',
        'a0000000-0000-4000-8000-000000000002',
        scope,
        async () => {},
      ),
    ).toBe(id);
    await expect(
      store.claimAgentConversation(
        owner,
        'staff',
        id,
        { type: 'single', groupIds: ['2'] },
        async () => {},
      ),
    ).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
    mockState = 'revoked';
    await expect(store.agentConversation(owner, 'staff', scope)).rejects.toThrow(
      'CONVERSATION_SCOPE_NOT_USABLE',
    );
  });

  test('reopens the original fixed binding without changing its conversation ID', async () => {
    const room = { type: 'single', groupIds: ['1'] };
    const originalKey = createHash('sha256').update(JSON.stringify(room)).digest('hex');
    mockAgentChats.set(
      JSON.stringify([owner.tenantId, owner.riverUserId, 'staff', originalKey]),
      id,
    );
    expect(await store.agentConversation(owner, 'staff', room)).toBe(id);
    expect(
      await store.claimAgentConversation(
        owner,
        'staff',
        'a0000000-0000-4000-8000-000000000099',
        room,
        async () => {},
      ),
    ).toBe(id);
    expect(await store.agentConversation(owner, 'staff', room)).toBe(id);
    expect(await store.fixedConversationIds(owner)).toEqual([id]);
    expect(await store.resolveAgentBinding(owner, id, room)).toBe('staff');
  });

  test('does not create another binding when only a v2 binding exists', async () => {
    const room = { type: 'single', groupIds: ['1'] };
    const key = createHash('sha256').update(JSON.stringify(room)).digest('hex');
    mockAgentChats.set(
      JSON.stringify([
        owner.tenantId,
        owner.riverUserId,
        'staff',
        `v2:${createHash('sha256')
          .update(JSON.stringify(['tenant', 'synthetic-tenant']))
          .digest('hex')}:${key}`,
      ]),
      id,
    );
    expect(await store.agentConversation(owner, 'staff', room)).toBeNull();
    expect(await store.pendingAgentConversation(owner, 'staff', room)).toBe(id);
  });

  test('does not initialize a fixed binding without a DB-bound native scope', async () => {
    const noScope = new LeafConversationStore(new Pool(), foundation);
    await expect(
      noScope.agentConversation(owner, 'staff', { type: 'single', groupIds: ['1'] }),
    ).rejects.toThrow('NATIVE_SCOPE_UNREGISTERED');
    expect(mockAgentChats.size).toBe(0);
  });
  const remote = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockState = 'ready';
    mockSession = 'active';
    mockBinding = true;
    mockMasterAgentId = null;
    mockNativeScope = { kind: 'tenant', tenantId: 'synthetic-tenant' };
    mockMasterChats.clear();
    mockAgentChats.clear();
    const pool = new Pool();
    foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: remote },
      now: () => now,
    });
    jest
      .spyOn(foundation, 'lockConversationScopeForWrite')
      .mockImplementation(async (_c, _owner, _groups, authorize) => authorize());
    store = new LeafConversationStore(pool, foundation, () => mockNativeScope);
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

  it('filters history by a usable Group and rejects an unavailable Group', async () => {
    await expect(store.readableIds(owner, ['1'])).resolves.toEqual([id]);
    await expect(store.readableIds(owner, ['2'])).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
    await expect(store.readableIds(owner, [])).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
  });

  it('lists fixed Master bindings only within the requesting user and tenant', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    await store.claimMasterConversation(owner, id, scope);
    await expect(store.masterConversationIds(owner)).resolves.toEqual([id]);
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('WHERE tenant_id=$1 AND river_user_id=$2'),
      [owner.tenantId, owner.riverUserId],
    );
  });

  it('retains the first Master conversation for each user and Group', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    expect(await store.masterConversation(owner, scope)).toBeNull();
    expect(await store.claimMasterConversation(owner, id)).toBe(id);
    expect(await store.masterConversation(owner, scope)).toBe(id);
    expect(
      await store.masterConversation({ ...owner, riverUserId: 'another-user' }, scope),
    ).toBeNull();
    expect(await store.claimMasterConversation(owner, 'a0000000-0000-4000-8000-000000000002')).toBe(
      id,
    );
  });

  it('identifies only the authenticated user and admitted scope fixed Master', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    await store.claimMasterConversation(owner, id, scope);
    await expect(store.resolveMasterBinding(owner, id, scope)).resolves.toEqual({
      isMaster: true,
      agentId: null,
    });
    await expect(
      store.resolveMasterBinding(owner, 'a0000000-0000-4000-8000-000000000002', scope),
    ).resolves.toEqual({ isMaster: false, agentId: null });
    await expect(
      store.resolveMasterBinding({ ...owner, riverUserId: 'another-user' }, id, scope),
    ).resolves.toEqual({ isMaster: false, agentId: null });
    await expect(
      store.resolveMasterBinding(owner, id, { type: 'single', groupIds: ['2'] }),
    ).resolves.toEqual({ isMaster: false, agentId: null });
  });

  it('resolves the same-scope canonical recipient without changing a Staff chat identity', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    await store.claimMasterConversation(owner, id, scope);
    mockMasterAgentId = 'agent_master';
    const staffConversation = 'a0000000-0000-4000-8000-000000000002';
    mockQuery.mockClear();
    await expect(store.resolveMasterContext(owner, staffConversation, scope)).resolves.toEqual({
      isMaster: false,
      agentId: null,
      recipientAgentId: 'agent_master',
    });
    expect(mockQuery).toHaveBeenCalledTimes(1);
    await expect(store.resolveMasterBinding(owner, staffConversation, scope)).resolves.toEqual({
      isMaster: false,
      agentId: null,
    });
    await expect(store.resolveMasterContext(owner, id, scope)).resolves.toEqual({
      isMaster: true,
      agentId: 'agent_master',
      recipientAgentId: 'agent_master',
    });
    await expect(
      store.resolveMasterContext(
        { ...owner, riverUserId: 'other-owner' },
        staffConversation,
        scope,
      ),
    ).resolves.toEqual({ isMaster: false, agentId: null, recipientAgentId: null });
    await expect(
      store.resolveMasterContext(owner, staffConversation, { type: 'single', groupIds: ['2'] }),
    ).resolves.toEqual({ isMaster: false, agentId: null, recipientAgentId: null });
  });

  it('does not treat a failed Master binding lookup as an ordinary conversation', async () => {
    mockQuery.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      store.resolveMasterBinding(owner, id, { type: 'single', groupIds: ['1'] }),
    ).rejects.toThrow('database unavailable');
  });

  it('loads the configured Agent only with the matching fixed Master binding', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    await store.claimMasterConversation(owner, id, scope);
    mockMasterAgentId = 'agent_master';
    await expect(store.resolveMasterBinding(owner, id, scope)).resolves.toEqual({
      isMaster: true,
      agentId: 'agent_master',
    });
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('s.tenant_id=c.tenant_id'),
      expect.arrayContaining([owner.tenantId, owner.riverUserId]),
    );
  });

  it('refuses to reopen a Master conversation after Group access is revoked', async () => {
    const scope = { type: 'single', groupIds: ['1'] };
    await store.claimMasterConversation(owner, id);
    mockState = 'revoked';
    await expect(store.masterConversation(owner, scope)).rejects.toThrow(
      'CONVERSATION_SCOPE_NOT_USABLE',
    );
  });

  it('cannot bind a conversation to a different selected Group', async () => {
    await expect(
      store.claimMasterConversation(owner, id, { type: 'single', groupIds: ['2'] }),
    ).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
    expect(mockMasterChats.size).toBe(0);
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
