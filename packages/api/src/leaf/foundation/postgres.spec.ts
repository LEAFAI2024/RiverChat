import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { AuthContext, MembershipVerifiedIdentity, VerifiedIdentity } from './types';
import { LeafFoundation, MAX_CACHE_AGE_MS, FRESH_AGE_MS, payloadHash } from './service';
import { workOrderReadPermission } from '../workorders/permissions';
import { accessFixture } from './fixtures';
import { FoundationError } from './types';

/** Sole write target is the supervisor-owned disposable PostgreSQL test database. */
const enabled = process.env.LEAF_FOUNDATION_PG_TEST === '1';
const database = process.env.LEAF_FOUNDATION_PG_DATABASE ?? 'leaf_foundation_test';
if (!/^leaf_foundation_test(?:_[a-z0-9_]+)?$/.test(database)) {
  throw new Error('INVALID_FOUNDATION_TEST_DATABASE');
}
const integration = enabled ? describe : describe.skip;
integration('durable PostgreSQL foundation', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database,
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
  });
  const tenant = `foundation-test-${randomUUID()}`;
  const collisionTenant = `foundation-test-${randomUUID()}`;
  let time = new Date('2026-09-28T00:00:00Z');
  const context: AuthContext = {
    tenantId: tenant,
    riverUserId: 'river-a',
    leafUserId: '1',
    sessionId: randomUUID(),
  };
  const identity: MembershipVerifiedIdentity = {
    leafUserId: '1',
    email: 'unit@example.test',
    name: '',
    memberships: [
      { groupId: '1', name: '', roles: ['ROLE_COMMUNITY_MANAGER'] },
      { groupId: '2', name: 'Other', roles: ['ROLE_COMMUNITY_MANAGER'] },
    ],
  };
  const remote = jest.fn(async (userId: string, groupId: string) => accessFixture(userId, groupId));
  const service = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: remote },
    now: () => time,
  });
  const replica = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: remote },
    now: () => time,
  });
  const permission = { moduleCode: 'MODULE__PMS', capability: 'read' as const };
  const requestId = (): string => randomUUID();

  beforeAll(async () => {
    await service.bootstrap();
    await replica.bootstrap();
    await service.bindSession(context, identity, new Date('2027-01-01'));
  });
  afterAll(async () => {
    for (const table of [
      'audits',
      'jobs',
      'rooms',
      'scopes',
      'snapshots',
      'memberships',
      'projects',
      'sessions',
      'identities',
    ]) {
      await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id IN ($1,$2)`, [
        tenant,
        collisionTenant,
      ]);
    }
    await pool.end();
  });
  beforeEach(async () => {
    time = new Date('2026-09-28T00:00:00Z');
    remote.mockReset();
    remote.mockImplementation(async (userId, groupId) => accessFixture(userId, groupId));
    await service.bindSession(context, identity, new Date('2027-01-01'));
    await service.refresh(context, 'login', { requestId: requestId() });
    remote.mockClear();
  });

  test('bootstrap creates the RC account preference schema idempotently', async () => {
    const before = await pool.query<{ version: number }>(
      'SELECT version FROM leaf_foundation.migrations WHERE version=5',
    );
    const tables = await pool.query<{ accounts: string | null; preferences: string | null }>(
      `SELECT to_regclass('leaf_foundation.rc_accounts') AS accounts,
              to_regclass('leaf_foundation.rc_selection_preferences') AS preferences`,
    );
    expect(before.rows).toEqual([{ version: 5 }]);
    expect(tables.rows[0]).toEqual({
      accounts: 'leaf_foundation.rc_accounts',
      preferences: 'leaf_foundation.rc_selection_preferences',
    });
    await replica.bootstrap();
    const after = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_foundation.migrations WHERE version=5',
    );
    expect(after.rows).toEqual([{ count: '1' }]);
  });

  test('bootstrap creates project assistant assignment tables and records schema version 11 idempotently', async () => {
    const columns = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name,column_name
      FROM information_schema.columns
      WHERE table_schema='leaf_foundation'
        AND table_name IN ('project_assistant_assignments','project_assistant_assignment_events')
      ORDER BY table_name,ordinal_position`,
    );
    expect(columns.rows).toEqual([
      { table_name: 'project_assistant_assignment_events', column_name: 'event_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'tenant_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'group_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'river_user_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'assistant_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'previous_assigned' },
      { table_name: 'project_assistant_assignment_events', column_name: 'previous_enabled' },
      { table_name: 'project_assistant_assignment_events', column_name: 'assigned' },
      { table_name: 'project_assistant_assignment_events', column_name: 'enabled' },
      { table_name: 'project_assistant_assignment_events', column_name: 'revision' },
      { table_name: 'project_assistant_assignment_events', column_name: 'changed_by_user_id' },
      { table_name: 'project_assistant_assignment_events', column_name: 'reason' },
      { table_name: 'project_assistant_assignment_events', column_name: 'occurred_at' },
      { table_name: 'project_assistant_assignments', column_name: 'tenant_id' },
      { table_name: 'project_assistant_assignments', column_name: 'group_id' },
      { table_name: 'project_assistant_assignments', column_name: 'river_user_id' },
      { table_name: 'project_assistant_assignments', column_name: 'assistant_id' },
      { table_name: 'project_assistant_assignments', column_name: 'assigned' },
      { table_name: 'project_assistant_assignments', column_name: 'enabled' },
      { table_name: 'project_assistant_assignments', column_name: 'revision' },
      { table_name: 'project_assistant_assignments', column_name: 'updated_by_user_id' },
      { table_name: 'project_assistant_assignments', column_name: 'updated_at' },
    ]);

    await replica.bootstrap();

    const version = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_foundation.migrations WHERE version=11',
    );
    expect(version.rows).toEqual([{ count: '1' }]);
  });

  test('persists observed PMS Projects independently from each User membership response', async () => {
    const before = await pool.query<{ group_id: string; source_name: string }>(
      `SELECT group_id,source_name FROM leaf_foundation.projects WHERE tenant_id=$1 ORDER BY group_id`,
      [tenant],
    );
    expect(before.rows).toEqual([
      { group_id: '1', source_name: '' },
      { group_id: '2', source_name: 'Other' },
    ]);

    await service.bindSession(
      context,
      { ...identity, memberships: identity.memberships.slice(0, 1) },
      new Date('2027-01-01'),
    );
    const after = await pool.query<{ group_id: string; source_name: string }>(
      `SELECT group_id,source_name FROM leaf_foundation.projects WHERE tenant_id=$1 ORDER BY group_id`,
      [tenant],
    );
    expect(after.rows).toEqual(before.rows);
  });

  test('offline recipient checks exact tenant, user and Group with a fresh Access Right call', async () => {
    const recipient: AuthContext = {
      tenantId: tenant,
      riverUserId: 'river-recipient',
      leafUserId: '52',
      sessionId: randomUUID(),
    };
    const recipientIdentity: MembershipVerifiedIdentity = {
      leafUserId: recipient.leafUserId,
      email: 'recipient@example.test',
      name: 'Recipient',
      memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
    };
    await service.bindSession(recipient, recipientIdentity, new Date('2027-01-01'));
    const actor = { tenantId: tenant, userId: recipient.riverUserId };
    await expect(service.verifyUserGroupRead(actor, '1', workOrderReadPermission)).resolves.toBe(
      true,
    );
    expect(remote).toHaveBeenCalledWith('52', '1');
    await expect(
      service.verifyUserGroupRead(
        { ...actor, tenantId: 'other-tenant' },
        '1',
        workOrderReadPermission,
      ),
    ).resolves.toBe(false);
    await expect(
      service.verifyUserGroupRead(
        { ...actor, userId: 'unknown-user' },
        '1',
        workOrderReadPermission,
      ),
    ).resolves.toBe(false);
    await expect(service.verifyUserGroupRead(actor, '2', workOrderReadPermission)).resolves.toBe(
      false,
    );
    await service.bindSession(
      { ...recipient, tenantId: collisionTenant, sessionId: randomUUID() },
      recipientIdentity,
      new Date('2027-01-01'),
    );
    remote.mockClear();
    await expect(service.verifyUserGroupRead(actor, '1', workOrderReadPermission)).resolves.toBe(
      false,
    );
    expect(remote).not.toHaveBeenCalled();
    await service.bindSession(
      recipient,
      { ...recipientIdentity, memberships: [] },
      new Date('2027-01-01'),
    );
    await expect(service.verifyUserGroupRead(actor, '1', workOrderReadPermission)).resolves.toBe(
      false,
    );
  });

  test('replicas share persistent snapshot and jsonb hash round trip', async () => {
    const groups = await replica.listGroups(context);
    expect(groups.map((group) => group.state)).toEqual(['FRESH', 'FRESH']);
    expect(groups[0].snapshot?.version).toMatch(/^AR-/);
  });
  test('open reuses fresh snapshots and refreshes them after the freshness window', async () => {
    const before = await service.listGroups(context);
    const opened = await service.refresh(context, 'open', {
      requestId: requestId(),
    });
    expect(remote).not.toHaveBeenCalled();
    expect(opened.groups).toEqual(
      before.map((group) => ({
        groupId: group.groupId,
        success: true,
        version: group.snapshot?.version,
      })),
    );
    expect((await service.listGroups(context)).map((group) => group.snapshot?.version)).toEqual(
      before.map((group) => group.snapshot?.version),
    );

    await pool.query(
      `UPDATE leaf_foundation.snapshots SET captured_at=$3
      WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='2'`,
      [tenant, context.riverUserId, new Date(time.getTime() - FRESH_AGE_MS)],
    );
    const partiallyStale = await service.refresh(context, 'open', {
      requestId: requestId(),
    });
    expect(remote).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenCalledWith(context.leafUserId, '2');
    expect(partiallyStale.groups.map((group) => group.groupId)).toEqual(['1', '2']);

    remote.mockClear();
    time = new Date(time.getTime() + FRESH_AGE_MS);
    const refreshed = await service.refresh(context, 'open', {
      requestId: requestId(),
    });
    expect(remote).toHaveBeenCalledTimes(2);
    expect(refreshed.groups.every((group) => group.success)).toBe(true);
  });
  test.each(['hash', 'identity'])(
    'stored %s corruption isolates the affected group',
    async (kind) => {
      if (kind === 'hash') {
        await pool.query(
          `UPDATE leaf_foundation.snapshots SET payload_hash='corrupt'
        WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='2'`,
          [tenant, context.riverUserId],
        );
      } else {
        const payload = accessFixture('different-user', '2');
        await pool.query(
          `UPDATE leaf_foundation.snapshots SET payload=$3::jsonb,payload_hash=$4
        WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='2'`,
          [tenant, context.riverUserId, JSON.stringify(payload), payloadHash(payload)],
        );
      }
      const groups = await replica.listGroups(context);
      expect(groups[0].state).toBe('FRESH');
      expect(groups[1].state).toBe('INVALID');
      expect(groups[1].snapshot).toBeUndefined();
      await expect(
        service.selectRoom(context, { type: 'single', groupIds: ['1'] }),
      ).resolves.toMatchObject({ state: 'READY' });
      await expect(
        service.createScope(context, {
          type: 'single',
          groupIds: ['1'],
          permission,
        }),
      ).resolves.toMatchObject({ groupIds: ['1'] });
      await expect(
        service.createScope(context, {
          type: 'single',
          groupIds: ['2'],
          permission,
        }),
      ).rejects.toThrow('SNAPSHOT_NOT_USABLE');
      await expect(
        service.createScope(context, {
          type: 'all-group',
          groupIds: ['1', '2'],
          permission,
        }),
      ).rejects.toThrow('SNAPSHOT_NOT_USABLE');
      expect(remote).not.toHaveBeenCalled();
    },
  );
  test('fresh24h and offline72h expire at boundaries without extending capture time', async () => {
    time = new Date(time.getTime() + FRESH_AGE_MS);
    expect((await service.listGroups(context))[0].state).toBe('CACHED');
    await service.createScope(context, {
      type: 'all-group',
      groupIds: ['1', '2'],
      permission,
    });
    time = new Date('2026-09-28T00:00:00Z');
    time = new Date(time.getTime() + MAX_CACHE_AGE_MS);
    expect((await service.listGroups(context))[0].state).toBe('STALE');
    await expect(
      service.createScope(context, {
        type: 'single',
        groupIds: ['1'],
        permission,
      }),
    ).rejects.toThrow('SNAPSHOT_NOT_USABLE');
  });
  test('shorter explicit application cache limit enforced', async () => {
    const strict = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: remote },
      now: () => time,
      cacheMaxAgeMs: 1000,
    });
    time = new Date(time.getTime() + 1000);
    expect((await strict.listGroups(context))[0].state).toBe('STALE');
  });
  test('transport failure is failure, preserves only prior snapshot and does not refresh time', async () => {
    const before = (await service.listGroups(context))[0].snapshot;
    time = new Date(time.getTime() + FRESH_AGE_MS + 1);
    remote.mockRejectedValue(new FoundationError('ACCESS_TRANSPORT_FAILED'));
    const result = await service.refresh(context, 'reconnect', {
      requestId: requestId(),
    });
    expect(result.success).toBe(false);
    const group = (await service.listGroups(context))[0];
    expect(group.snapshot).toEqual(before);
    expect(group.state).toBe('CACHED');
    expect(group.lastError).toBe('ACCESS_TRANSPORT_FAILED');
  });
  test('empty packages invalidates group but session and other group remain', async () => {
    remote.mockImplementation(async (userId, groupId) => ({
      ...accessFixture(userId, groupId),
      packages: [],
    }));
    expect(
      (
        await service.refresh(context, 'manual', {
          requestId: requestId(),
          groupIds: ['1'],
        })
      ).success,
    ).toBe(false);
    const groups = await service.listGroups(context);
    expect(groups[0].state).toBe('INVALID');
    expect(groups[0].snapshot).toBeUndefined();
    expect(groups[1].state).toBe('FRESH');
    await expect(
      service.createScope(context, {
        type: 'all-group',
        groupIds: ['1', '2'],
        permission,
      }),
    ).rejects.toThrow('SNAPSHOT_NOT_USABLE');
  });
  test('malformed or mismatched refresh clears cached allow', async () => {
    remote.mockImplementation(async () => accessFixture('different', '1'));
    await service.refresh(context, 'manual', {
      requestId: requestId(),
      groupIds: ['1'],
    });
    await expect(
      service.createScope(context, {
        type: 'single',
        groupIds: ['1'],
        permission,
      }),
    ).rejects.toThrow('SNAPSHOT_NOT_USABLE');
  });
  test('all-group checks each group independently without a remote switch call', async () => {
    const scope = await service.createScope(context, {
      type: 'all-group',
      groupIds: ['1', '2'],
      permission,
    });
    expect(scope.snapshotVersions.map((entry) => entry.groupId)).toEqual(['1', '2']);
    expect(remote).not.toHaveBeenCalled();
    await expect(
      service.createScope(context, {
        type: 'all-group',
        groupIds: ['1', 'unlisted'],
        permission,
      }),
    ).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    remote.mockImplementation(async (userId, groupId) => {
      const payload = accessFixture(userId, groupId);
      payload.packages[0].modules[0].actions.disabled = ['all'];
      return payload;
    });
    await service.refresh(context, 'manual', {
      requestId: requestId(),
      groupIds: ['2'],
    });
    await expect(
      service.createScope(context, {
        type: 'all-group',
        groupIds: ['1', '2'],
        permission,
      }),
    ).rejects.toThrow('PERMISSION_DENIED');
  });
  test('room is module-independent, durable and conveys no resource permission', async () => {
    const room = await service.selectRoom(context, {
      type: 'all-group',
      groupIds: ['1', '2'],
    });
    expect(room.state).toBe('READY');
    expect(await replica.getSavedRoom(context)).toEqual(room);
    expect(remote).not.toHaveBeenCalled();
    await expect(
      service.createScope(context, {
        type: 'all-group',
        groupIds: room.groupIds,
        permission: { moduleCode: 'MODULE__PMS', capability: 'execute' },
      }),
    ).rejects.toThrow('HIGH_RISK_ONLINE_REQUIRED');
  });
  test('membership removal revokes cached snapshot and saved room', async () => {
    await service.selectRoom(context, {
      type: 'all-group',
      groupIds: ['1', '2'],
    });
    await service.bindSession(
      context,
      { ...identity, memberships: [identity.memberships[0]] },
      new Date('2027-01-01'),
    );
    expect((await replica.listGroups(context)).map((group) => group.groupId)).toEqual(['1']);
    expect((await replica.getSavedRoom(context))?.state).toBe('REVOKED');
    await expect(
      service.createScope(context, {
        type: 'single',
        groupIds: ['2'],
        permission,
      }),
    ).rejects.toThrow('GROUP_NOT_AUTHORIZED');
  });
  test('profile-only session binding preserves previously verified memberships and snapshots', async () => {
    const before = await service.listGroups(context);
    const profileOnly: VerifiedIdentity = {
      leafUserId: identity.leafUserId,
      email: 'updated@example.test',
      name: 'Updated profile name',
    };

    await service.bindSession(context, profileOnly, new Date('2027-01-01'));

    expect(await service.listGroups(context)).toEqual(before);
    const storedIdentity = await pool.query<{ email: string; name: string }>(
      'SELECT email,name FROM leaf_foundation.identities WHERE tenant_id=$1 AND river_user_id=$2',
      [tenant, context.riverUserId],
    );
    expect(storedIdentity.rows).toEqual([{ email: 'unit@example.test', name: '' }]);

    const firstLogin: AuthContext = {
      ...context,
      riverUserId: 'profile-only-first-login',
      leafUserId: '72',
      sessionId: requestId(),
    };
    await service.bindSession(
      firstLogin,
      { ...profileOnly, leafUserId: firstLogin.leafUserId },
      new Date('2027-01-01'),
    );
    expect(await service.listGroups(firstLogin)).toEqual([]);
    const firstLoginIdentity = await pool.query<{
      email: string;
      name: string;
    }>(
      'SELECT email,name FROM leaf_foundation.identities WHERE tenant_id=$1 AND river_user_id=$2',
      [tenant, firstLogin.riverUserId],
    );
    expect(firstLoginIdentity.rows).toEqual([
      { email: 'updated@example.test', name: 'Updated profile name' },
    ]);
    await expect(
      service.createScope(firstLogin, {
        type: 'single',
        groupIds: ['1'],
        permission,
      }),
    ).rejects.toThrow('GROUP_NOT_AUTHORIZED');
  });
  test('role change requires a new snapshot rather than reusing cached rights', async () => {
    await service.bindSession(
      context,
      {
        ...identity,
        memberships: [
          { ...identity.memberships[0], roles: ['ROLE_OTHER'] },
          identity.memberships[1],
        ],
      },
      new Date('2027-01-01'),
    );
    expect((await service.listGroups(context))[0].state).toBe('INVALID');
  });
  test('session invalidation isolates relogin while cloud room is retained', async () => {
    const another = { ...context, sessionId: requestId() };
    await service.bindSession(another, identity, new Date('2027-01-01'));
    await service.selectRoom(another, { type: 'single', groupIds: ['1'] });
    await service.logout(another);
    await expect(replica.listGroups(another)).rejects.toThrow('SESSION_INVALID');
    const relogin = { ...context, sessionId: requestId() };
    await service.bindSession(relogin, identity, new Date('2027-01-01'));
    expect((await replica.getSavedRoom(relogin))?.groupIds).toEqual(['1']);
    await expect(service.bindSession(another, identity, new Date('2027-01-01'))).rejects.toThrow(
      'REVOKED_SESSION_REUSE',
    );
  });
  test('tenant, user, session and leaf identity cannot be substituted', async () => {
    for (const altered of [
      { ...context, tenantId: 'other' },
      { ...context, riverUserId: 'river-b' },
      { ...context, leafUserId: '2' },
      { ...context, sessionId: 'other' },
    ]) {
      await expect(service.listGroups(altered)).rejects.toThrow('SESSION_INVALID');
    }
  });
  test('concurrent replicas reuse one committed idempotent job', async () => {
    const key = requestId();
    const [a, b] = await Promise.all([
      service.refresh(context, 'manual', { requestId: key }),
      replica.refresh(context, 'manual', { requestId: key }),
    ]);
    expect(a).toEqual(b);
    expect(remote).toHaveBeenCalledTimes(2);
    await expect(service.refresh(context, 'open', { requestId: key })).rejects.toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
  });
  test('each refresh reason audited and high-risk replay cannot use stored success', async () => {
    for (const reason of [
      'login',
      'open',
      'foreground',
      'daily',
      'manual',
      'reconnect',
      'high-risk',
    ] as const) {
      const key = requestId();
      expect(
        (
          await service.refresh(context, reason, {
            requestId: key,
            groupIds: ['1'],
          })
        ).success,
      ).toBe(true);
      const events = await pool.query<{ event: string }>(
        'SELECT event FROM leaf_foundation.audits WHERE tenant_id=$1 AND event=$2',
        [tenant, `refresh:${reason}:success`],
      );
      expect(events.rows.length).toBeGreaterThan(0);
      if (reason === 'high-risk')
        await expect(
          service.refresh(context, reason, { requestId: key, groupIds: ['1'] }),
        ).rejects.toThrow('HIGH_RISK_RECHECK_REPLAY');
    }
    await expect(
      service.createScope(context, {
        type: 'single',
        groupIds: ['1'],
        permission: { ...permission, capability: 'execute' },
      }),
    ).rejects.toThrow('HIGH_RISK_ONLINE_REQUIRED');
  });
  test('empty legitimate memberships and nameless identity do not grant scopes', async () => {
    const empty = {
      ...context,
      riverUserId: 'empty-user',
      leafUserId: '3',
      sessionId: requestId(),
    };
    await service.bindSession(
      empty,
      { ...identity, leafUserId: '3', memberships: [] },
      new Date('2027-01-01'),
    );
    expect(await service.listGroups(empty)).toEqual([]);
    expect((await service.refresh(empty, 'login', { requestId: requestId() })).groups).toEqual([]);
    await expect(service.selectRoom(empty, { type: 'single', groupIds: ['1'] })).rejects.toThrow(
      'ROOM_REVOKED',
    );
  });
  test('empty Login codes still query MCP and persist its independent role namespace', async () => {
    await service.bindSession(
      context,
      {
        ...identity,
        memberships: [{ ...identity.memberships[0], roles: [] }, identity.memberships[1]],
      },
      new Date('2027-01-01'),
    );
    const refreshed = (
      await service.refresh(context, 'manual', {
        requestId: requestId(),
        groupIds: ['1'],
      })
    ).groups[0];
    expect(refreshed.success).toBe(true);
    expect(remote).toHaveBeenCalledWith('1', '1');
    const group = (await replica.listGroups(context))[0];
    expect(group.roles).toEqual([]);
    expect(group.state).toBe('FRESH');
    expect(group.snapshot?.payload.packages[0].roles[0].role_code).toBe('ROLE_COMMUNITY_MANAGER');
    expect((await service.selectRoom(context, { type: 'single', groupIds: ['1'] })).state).toBe(
      'READY',
    );
  });
  test('distinct Login/MCP roles and unmarked empty denial lists survive a replica read', async () => {
    remote.mockImplementation(async (userId, groupId) => {
      const payload = accessFixture(userId, groupId);
      payload.packages[0].roles[0].role_code = 'MANAGER';
      payload.packages[0].modules = [];
      return payload;
    });
    const refreshed = await service.refresh(context, 'manual', {
      requestId: requestId(),
      groupIds: ['1'],
    });
    expect(refreshed.groups[0].success).toBe(true);
    expect(
      (await replica.listGroups(context))[0].snapshot?.payload.packages[0].roles[0].role_code,
    ).toBe('MANAGER');
    expect(
      (
        await replica.createScope(context, {
          type: 'single',
          groupIds: ['1'],
          permission,
        })
      ).groupIds,
    ).toEqual(['1']);
  });
  test('empty Login codes with no MCP packages still fail and clear the old snapshot', async () => {
    await service.bindSession(
      context,
      {
        ...identity,
        memberships: [{ ...identity.memberships[0], roles: [] }, identity.memberships[1]],
      },
      new Date('2027-01-01'),
    );
    remote.mockImplementation(async (userId, groupId) => ({
      user_id: userId,
      group_id: groupId,
      packages: [],
    }));
    const result = await service.refresh(context, 'manual', {
      requestId: requestId(),
      groupIds: ['1'],
    });
    expect(result.groups[0].errorCode).toBe('ACCESS_NO_GROUP_ACCESS');
    expect(remote).toHaveBeenCalledWith('1', '1');
    expect((await service.listGroups(context))[0].snapshot).toBeUndefined();
    expect((await service.listGroups(context))[1].state).toBe('FRESH');
  });
  test('explicit revoke invalidates allow and transport failures cannot resurrect it', async () => {
    remote.mockRejectedValue(new FoundationError('ACCESS_REVOKED'));
    expect(
      (
        await service.refresh(context, 'manual', {
          requestId: requestId(),
          groupIds: ['1'],
        })
      ).success,
    ).toBe(false);
    remote.mockRejectedValue(new FoundationError('ACCESS_TRANSPORT_FAILED'));
    await service.refresh(context, 'reconnect', {
      requestId: requestId(),
      groupIds: ['1'],
    });
    await expect(
      service.createScope(context, {
        type: 'single',
        groupIds: ['1'],
        permission,
      }),
    ).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    expect((await service.listGroups(context)).map((group) => group.groupId)).toEqual(['2']);
  });
});
