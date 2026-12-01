import { Pool } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthContext, MembershipVerifiedIdentity } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafConversationStore } from './conversations';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('conversation-bound Group scope in real PostgreSQL', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (user, group) => accessFixture(user, group) },
  });
  const store = new LeafConversationStore(pool, foundation);
  let owner: AuthContext;
  const identity: MembershipVerifiedIdentity = {
    leafUserId: '51',
    email: 'convo@example.org',
    name: '',
    memberships: [
      { groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] },
      { groupId: '2', name: 'Two', roles: ['ROLE_COMMUNITY_MANAGER'] },
    ],
  };
  const expires = new Date(Date.now() + 86400000);
  beforeAll(async () => {
    await foundation.bootstrap();
    await store.bootstrap();
  });
  beforeEach(async () => {
    owner = {
      tenantId: `convo-test-${randomUUID()}`,
      riverUserId: 'native-a',
      leafUserId: '51',
      sessionId: randomUUID(),
    };
    await foundation.bindSession(owner, identity, expires);
    await foundation.refresh(owner, 'login', { requestId: randomUUID() });
  });
  afterAll(async () => {
    await pool.end();
  });
  it('keeps an old conversation on its original Group after another browser switches the preference', async () => {
    const id = randomUUID();
    await foundation.selectRoom(owner, { type: 'single', groupIds: ['1'] });
    expect(
      (await store.capture(owner, id, true, { type: 'single', groupIds: ['1'] })).groupIds,
    ).toEqual(['1']);
    await foundation.selectRoom(owner, { type: 'all-group', groupIds: ['1', '2'] });
    expect((await store.capture(owner, id, false)).groupIds).toEqual(['1']);
    const other = randomUUID();
    expect(
      (await store.capture(owner, other, true, { type: 'all-group', groupIds: ['1', '2'] }))
        .groupIds,
    ).toEqual(['1', '2']);
  });
  it('binds the requesting tab selection, not another tab last-selected preference', async () => {
    await foundation.selectRoom(owner, { type: 'single', groupIds: ['2'] });
    expect(
      (await store.capture(owner, randomUUID(), true, { type: 'single', groupIds: ['1'] }))
        .groupIds,
    ).toEqual(['1']);
    await expect(store.capture(owner, randomUUID(), true)).rejects.toThrow(
      'ROOM_SELECTION_REQUIRED',
    );
    await expect(
      store.capture(owner, randomUUID(), true, { type: 'single', groupIds: ['outside'] }),
    ).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
  });
  it('does not silently assign the current room to an existing unbound conversation', async () => {
    const id = randomUUID();
    expect(await store.get(owner, id)).toBeNull();
    await expect(store.capture(owner, id, false)).rejects.toThrow('CONVERSATION_SCOPE_REQUIRED');
  });
  it('cannot expose another native account conversation binding', async () => {
    const id = randomUUID();
    await store.capture(owner, id, true, { type: 'single', groupIds: ['1'] });
    const other = { ...owner, riverUserId: 'native-b', leafUserId: '52', sessionId: randomUUID() };
    await foundation.bindSession(other, { ...identity, leafUserId: '52' }, expires);
    expect(await store.get(other, id)).toBeNull();
  });
  it('keeps one Master conversation per user and Group under concurrent claims', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const scope = { type: 'single' as const, groupIds: ['1'] };
    await store.capture(owner, first, true, scope);
    await store.capture(owner, second, true, scope);
    const claims = await Promise.all([
      store.claimMasterConversation(owner, first),
      store.claimMasterConversation(owner, second),
    ]);
    expect(claims[0]).toBe(claims[1]);
    expect([first, second]).toContain(claims[0]);
    expect(await store.masterConversation(owner, scope)).toBe(claims[0]);
  });
  it('reopens the original fixed Agent ID and preserves a coexisting v2 binding', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const scope = { type: 'single' as const, groupIds: ['1'] };
    const scoped = new LeafConversationStore(pool, foundation, () => ({
      kind: 'tenant',
      tenantId: owner.tenantId,
    }));
    await store.capture(owner, first, true, scope);
    await store.capture(owner, second, true, scope);
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    await pool.query(
      `INSERT INTO leaf_foundation.personal_agent_chats (tenant_id,river_user_id,agent_id,scope_key,conversation_id) VALUES ($1,$2,$3,$4,$5),($1,$2,$3,$6,$7)`,
      [
        owner.tenantId,
        owner.riverUserId,
        'staff',
        key,
        first,
        `v2:${createHash('sha256')
          .update(JSON.stringify(['tenant', owner.tenantId]))
          .digest('hex')}:${key}`,
        second,
      ],
    );
    expect(await scoped.agentConversation(owner, 'staff', scope)).toBe(first);
    expect(await scoped.resolveAgentBinding(owner, first, scope)).toBe('staff');
    await expect(scoped.resolveAgentBinding(owner, second, scope)).rejects.toThrow(
      'CONVERSATION_SCOPE_NOT_USABLE',
    );
    expect(await scoped.claimAgentConversation(owner, 'staff', second, scope, async () => {})).toBe(
      first,
    );
    const rows = await pool.query(
      'SELECT conversation_id FROM leaf_foundation.personal_agent_chats WHERE tenant_id=$1 AND river_user_id=$2',
      [owner.tenantId, owner.riverUserId],
    );
    expect(rows.rows).toHaveLength(2);
  });
  it('does not replace or recreate a fixed Agent when only v2 exists', async () => {
    const id = randomUUID();
    const scope = { type: 'single' as const, groupIds: ['1'] };
    const scoped = new LeafConversationStore(pool, foundation, () => ({
      kind: 'tenant',
      tenantId: owner.tenantId,
    }));
    await store.capture(owner, id, true, scope);
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    await pool.query(
      'INSERT INTO leaf_foundation.personal_agent_chats (tenant_id,river_user_id,agent_id,scope_key,conversation_id) VALUES ($1,$2,$3,$4,$5)',
      [
        owner.tenantId,
        owner.riverUserId,
        'staff',
        `v2:${createHash('sha256')
          .update(JSON.stringify(['tenant', owner.tenantId]))
          .digest('hex')}:${key}`,
        id,
      ],
    );
    expect(await scoped.agentConversation(owner, 'staff', scope)).toBeNull();
    expect(await scoped.pendingAgentConversation(owner, 'staff', scope)).toBe(id);
    await expect(
      scoped.claimAgentConversation(owner, 'staff', id, scope, async () => {}),
    ).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
    await scoped.normalizeAgentConversation(owner, 'staff', id, scope, async () => {});
    expect(await scoped.agentConversation(owner, 'staff', scope)).toBe(id);
    expect(await scoped.resolveAgentBinding(owner, id, scope)).toBe('staff');
  });
  it('normalizes at most once under concurrent claims and keeps the same ID', async () => {
    const id = randomUUID();
    const scope = { type: 'single' as const, groupIds: ['1'] };
    const scoped = new LeafConversationStore(pool, foundation, () => ({
      kind: 'tenant',
      tenantId: owner.tenantId,
    }));
    await store.capture(owner, id, true, scope);
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const prefix = createHash('sha256')
      .update(JSON.stringify(['tenant', owner.tenantId]))
      .digest('hex');
    await pool.query(
      'INSERT INTO leaf_foundation.personal_agent_chats (tenant_id,river_user_id,agent_id,scope_key,conversation_id) VALUES ($1,$2,$3,$4,$5)',
      [owner.tenantId, owner.riverUserId, 'staff', `v2:${prefix}:${key}`, id],
    );
    const results = await Promise.allSettled([
      scoped.normalizeAgentConversation(owner, 'staff', id, scope, async () => {}),
      scoped.normalizeAgentConversation(owner, 'staff', id, scope, async () => {}),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await scoped.agentConversation(owner, 'staff', scope)).toBe(id);
  });
  it('keeps the v2 pointer when current write authorization is revoked', async () => {
    const id = randomUUID();
    const scope = { type: 'single' as const, groupIds: ['1'] };
    const scoped = new LeafConversationStore(pool, foundation, () => ({
      kind: 'tenant',
      tenantId: owner.tenantId,
    }));
    await store.capture(owner, id, true, scope);
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const prefix = createHash('sha256')
      .update(JSON.stringify(['tenant', owner.tenantId]))
      .digest('hex');
    await pool.query(
      'INSERT INTO leaf_foundation.personal_agent_chats (tenant_id,river_user_id,agent_id,scope_key,conversation_id) VALUES ($1,$2,$3,$4,$5)',
      [owner.tenantId, owner.riverUserId, 'staff', `v2:${prefix}:${key}`, id],
    );
    await expect(
      scoped.normalizeAgentConversation(owner, 'staff', id, scope, async () => {
        throw new Error('revoked');
      }),
    ).rejects.toThrow('revoked');
    expect(await scoped.agentConversation(owner, 'staff', scope)).toBeNull();
    expect(await scoped.pendingAgentConversation(owner, 'staff', scope)).toBe(id);
  });
  it('filters history by selected Group without changing the underlying conversation binding', async () => {
    const one = randomUUID();
    const two = randomUUID();
    const both = randomUUID();
    await store.capture(owner, one, true, { type: 'single', groupIds: ['1'] });
    await store.capture(owner, two, true, { type: 'single', groupIds: ['2'] });
    await store.capture(owner, both, true, { type: 'all-group', groupIds: ['1', '2'] });
    const first = await store.readableIds(owner, ['1']);
    expect(first).toContain(one);
    expect(first).toContain(both);
    expect(first).not.toContain(two);
    const second = await store.readableIds(owner, ['2']);
    expect(second).toContain(two);
    expect(second).toContain(both);
    expect(second).not.toContain(one);
    expect((await store.get(owner, one))?.groupIds).toEqual(['1']);
    await expect(store.readableIds(owner, ['outside'])).rejects.toThrow(
      'CONVERSATION_SCOPE_NOT_USABLE',
    );
  });
  it('binds a snapshot-backed conversation without Login role codes', async () => {
    const identityWithoutCodes = {
      ...identity,
      memberships: identity.memberships.map((group) => ({ ...group, roles: [] })),
    };
    await foundation.bindSession(owner, identityWithoutCodes, expires);
    expect((await foundation.refresh(owner, 'manual', { requestId: randomUUID() })).success).toBe(
      true,
    );
    expect(
      (await store.capture(owner, randomUUID(), true, { type: 'single', groupIds: ['1'] })).state,
    ).toBe('READY');
    await foundation.bindSession(owner, identity, expires);
    await foundation.refresh(owner, 'manual', { requestId: randomUUID() });
  });
  it('marks bound conversation revoked after authoritative membership removal', async () => {
    const id = randomUUID();
    const aggregate = randomUUID();
    const remaining = randomUUID();
    await store.capture(owner, aggregate, true, { type: 'all-group', groupIds: ['1', '2'] });
    await store.capture(owner, remaining, true, { type: 'single', groupIds: ['1'] });
    await foundation.selectRoom(owner, { type: 'single', groupIds: ['2'] });
    await store.capture(owner, id, true, { type: 'single', groupIds: ['2'] });
    await foundation.bindSession(
      owner,
      { ...identity, memberships: [identity.memberships[0]] },
      expires,
    );
    expect((await store.get(owner, id))?.state).toBe('REVOKED');
    const readable = await store.readableIds(owner);
    expect(readable).toContain(remaining);
    expect(readable).not.toContain(id);
    expect(readable).not.toContain(aggregate);
    await expect(store.capture(owner, id, false)).rejects.toThrow('CONVERSATION_SCOPE_NOT_USABLE');
  });
  it('reads the last committed Group snapshot while refresh is waiting on the remote Access API', async () => {
    const previousHistory = await store.readableIds(owner);
    let signalAccessStarted!: () => void;
    let releaseAccess!: () => void;
    const accessStarted = new Promise<void>((resolve) => {
      signalAccessStarted = resolve;
    });
    const accessGate = new Promise<void>((resolve) => {
      releaseAccess = resolve;
    });
    const refreshingFoundation = new LeafFoundation({
      pool,
      accessClient: {
        getUserAccess: async (leafUserId, groupId) => {
          signalAccessStarted();
          await accessGate;
          return accessFixture(leafUserId, groupId);
        },
      },
    });
    const refresh = refreshingFoundation.refresh(owner, 'manual', {
      requestId: randomUUID(),
    });

    try {
      await accessStarted;
      let timeout: NodeJS.Timeout | undefined;
      const history = await Promise.race([
        store.readableIds(owner),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('History read waited behind refresh')), 1000);
        }),
      ]).finally(() => {
        if (timeout) clearTimeout(timeout);
      });
      expect(history).toEqual(previousHistory);
    } finally {
      releaseAccess();
      await refresh;
    }
  });

  it('rejects history after its authenticated session is revoked, without calling MCP', async () => {
    await foundation.logout(owner);
    await expect(store.readableIds(owner)).rejects.toThrow('SESSION_INVALID');
  });
});
