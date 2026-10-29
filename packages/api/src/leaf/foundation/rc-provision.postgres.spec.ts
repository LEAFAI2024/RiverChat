import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRcAccountStore } from '../../../../data-schemas/src/methods/rcAccounts';
import { LeafFoundation, MAX_CACHE_AGE_MS } from './service';
import { accessFixture } from './fixtures';
import { createRcRuntimeRouter } from '../rc/runtime';

const integration = process.env.RC_PROVISION_PG_TEST === '1' ? describe : describe.skip;
integration('RC provisioning with real foundation snapshots', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55490,
    user: 'rc_test',
    password: 'isolated_test',
    database: 'rc_test',
    max: 6,
  });
  const actor = {
    tenantId: 'rc-integration',
    riverUserId: 'river',
    leafUserId: '1',
    sessionId: randomBytes(32).toString('hex'),
  };
  let now = new Date();
  const foundation = new LeafFoundation({
    pool,
    now: () => now,
    accessClient: { getUserAccess: async (u, g) => accessFixture(u, g) },
  });
  const adapter = {
    connect: async () => {
      const client = await pool.connect();
      await client.query("SET application_name='rc_provision_test'");
      return {
        query: async <T extends object>(
          sql: string,
          parameters?: readonly (string | number | null)[],
        ) => {
          const result = await client.query<T>(sql, parameters ? [...parameters] : undefined);
          return { rows: result.rows };
        },
        release: () => client.release(),
      };
    },
  };
  const store = createRcAccountStore(adapter, (connection, owner, projectId) =>
    foundation.selectedSnapshotUsable(connection, owner, projectId),
  );
  beforeAll(async () => {
    await foundation.bootstrap();
    await pool.query(`CREATE TABLE leaf_foundation.bridge_sessions (tenant_id text,river_user_id text,leaf_user_id text,session_hash text,expires_at timestamptz,revoked_at timestamptz);
      CREATE TABLE leaf_foundation.rc_assignment_events (tenant_id text,operation text,account_id text,project_id text,from_user_id text,to_user_id text,resulting_version integer);`);
    await pool.query(
      readFileSync(
        join(__dirname, '../../../../data-schemas/src/methods/rcAutoOrigins.sql'),
        'utf8',
      ),
    );
    await foundation.bindSession(
      actor,
      {
        leafUserId: '1',
        email: 'fixture@example.invalid',
        name: '',
        memberships: [
          { groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] },
          { groupId: '2', name: 'Two', roles: ['ROLE_COMMUNITY_MANAGER'] },
        ],
      },
      new Date(Date.now() + 3600000),
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp() + interval '1 hour',NULL)",
      [
        actor.tenantId,
        actor.riverUserId,
        actor.leafUserId,
        createHash('sha256').update(actor.sessionId).digest('hex'),
      ],
    );
    await foundation.refresh(actor, 'login', { requestId: randomUUID() });
    await foundation.selectRoom(actor, { type: 'single', groupIds: ['1'] });
  });
  afterAll(async () => {
    await pool.end();
  });
  it('lists and selects an existing account even when unknown origin blocks auto provisioning', async () => {
    const existing = {
      tenantId: 'rc-existing-isolated',
      riverUserId: 'existing-owner',
      leafUserId: '4',
      sessionId: randomBytes(32).toString('hex'),
    };
    await foundation.bindSession(
      existing,
      {
        leafUserId: existing.leafUserId,
        email: 'existing@example.invalid',
        name: '',
        memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
      },
      new Date(Date.now() + 3600000),
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp() + interval '1 hour',NULL)",
      [
        existing.tenantId,
        existing.riverUserId,
        existing.leafUserId,
        createHash('sha256').update(existing.sessionId).digest('hex'),
      ],
    );
    await foundation.refresh(existing, 'login', { requestId: randomUUID() });
    await foundation.selectRoom(existing, { type: 'single', groupIds: ['1'] });
    await pool.query(
      'INSERT INTO leaf_foundation.rc_accounts (tenant_id,id,project_id,holder_id,version) VALUES ($1,$2,$3,$4,1)',
      [existing.tenantId, 'existing-rc', '1', existing.riverUserId],
    );
    const app = express();
    app.use(express.json());
    app.use(
      '/rc',
      createRcRuntimeRouter({
        ready: Promise.resolve(),
        publicOrigin: 'http://localhost',
        requireAuth: (_req, _res, next) => next(),
        isLeafUser: () => true,
        getNativeUserId: () => existing.riverUserId,
        getSessionId: () => existing.sessionId,
        bridge: { context: async () => existing },
        foundation,
        store,
      }),
    );
    const list = await request(app).get('/rc/accounts');
    expect(list.status).toBe(200);
    expect(list.body.value.map((value: { id: string }) => value.id)).toEqual(['existing-rc']);
    const selected = await request(app).get('/rc/accounts/selection');
    expect(selected.status).toBe(200);
    expect(selected.body.value).toMatchObject({ state: 'auto', selection: { id: 'existing-rc' } });
    const attempted = await request(app)
      .post('/rc/accounts/auto')
      .set('Origin', 'http://localhost')
      .send({ projectId: '1' });
    expect(attempted.status).toBe(503);
    expect(attempted.body).toEqual({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    const after = await request(app).get('/rc/accounts/selection');
    expect(after.status).toBe(200);
    expect(after.body.value).toMatchObject({ state: 'auto', selection: { id: 'existing-rc' } });
    const rows = await pool.query(
      'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND holder_id=$2',
      [existing.tenantId, existing.riverUserId],
    );
    expect(rows.rows).toEqual([{ id: 'existing-rc' }]);
    await pool.query(
      `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3`,
      [existing.tenantId, existing.riverUserId, '1'],
    );
    const revokedList = await request(app).get('/rc/accounts');
    expect(revokedList.status).toBe(200);
    expect(revokedList.body).toEqual({ ok: true, value: [] });
    const revokedSelection = await request(app).get('/rc/accounts/selection');
    expect(revokedSelection.status).toBe(200);
    expect(revokedSelection.body.value).toEqual({ state: 'none' });
    expect(
      (
        await pool.query('SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1', [
          existing.tenantId,
        ])
      ).rows,
    ).toEqual([{ id: 'existing-rc' }]);
  });
  it('persists a choice between two assigned RCs and removes a revoked site from selection', async () => {
    const holder = {
      tenantId: 'rc-multi-isolated',
      riverUserId: 'multi-owner',
      leafUserId: '5',
      sessionId: randomBytes(32).toString('hex'),
    };
    await foundation.bindSession(
      holder,
      {
        leafUserId: holder.leafUserId,
        email: 'multi@example.invalid',
        name: '',
        memberships: [
          { groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] },
          { groupId: '2', name: 'Two', roles: ['ROLE_COMMUNITY_MANAGER'] },
        ],
      },
      new Date(Date.now() + 3600000),
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp() + interval '1 hour',NULL)",
      [
        holder.tenantId,
        holder.riverUserId,
        holder.leafUserId,
        createHash('sha256').update(holder.sessionId).digest('hex'),
      ],
    );
    await foundation.refresh(holder, 'login', { requestId: randomUUID() });
    await pool.query(
      `INSERT INTO leaf_foundation.rc_accounts (tenant_id,id,project_id,holder_id,version)
       VALUES ($1,'first-rc','1',$2,1),($1,'second-rc','2',$2,1)`,
      [holder.tenantId, holder.riverUserId],
    );
    const app = express();
    app.use(express.json());
    app.use(
      '/rc',
      createRcRuntimeRouter({
        ready: Promise.resolve(),
        publicOrigin: 'http://localhost',
        requireAuth: (_req, _res, next) => next(),
        isLeafUser: () => true,
        getNativeUserId: () => holder.riverUserId,
        getSessionId: () => holder.sessionId,
        bridge: { context: async () => holder },
        foundation,
        store,
      }),
    );
    const list = await request(app).get('/rc/accounts');
    expect(list.status).toBe(200);
    expect(list.body.value.map((value: { id: string }) => value.id)).toEqual([
      'first-rc',
      'second-rc',
    ]);
    expect((await request(app).get('/rc/accounts/selection')).body.value).toEqual({
      state: 'required',
    });
    const select = await request(app)
      .put('/rc/accounts/selection')
      .set('Origin', 'http://localhost')
      .send({ id: 'second-rc', version: 1 });
    expect(select.status).toBe(200);
    const restored = await request(app).get('/rc/accounts/selection');
    expect(restored.body.value).toMatchObject({
      state: 'selected',
      selection: { id: 'second-rc', projectId: '2' },
    });
    await pool.query(
      `UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='2'`,
      [holder.tenantId, holder.riverUserId],
    );
    const after = await request(app).get('/rc/accounts/selection');
    expect(after.status).toBe(200);
    expect(after.body.value).toMatchObject({
      state: 'auto',
      selection: { id: 'first-rc', projectId: '1' },
    });
    expect(
      (await request(app).get('/rc/accounts')).body.value.map((value: { id: string }) => value.id),
    ).toEqual(['first-rc']);
  });
  it('uses valid real snapshots for multiple projects and rejects corrupt snapshots', async () => {
    await store.ensureForHolderProjects(
      actor.tenantId,
      actor.riverUserId,
      actor.leafUserId,
      actor.sessionId,
      ['1', '2'],
    );
    expect(
      (
        await pool.query('SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1', [
          actor.tenantId,
        ])
      ).rows,
    ).toHaveLength(2);
    await pool.query(
      "UPDATE leaf_foundation.snapshots SET payload_hash='corrupt' WHERE tenant_id=$1 AND group_id='2'",
      [actor.tenantId],
    );
    await expect(
      store.ensureForHolderProjects(
        actor.tenantId,
        actor.riverUserId,
        actor.leafUserId,
        actor.sessionId,
        ['1', '2'],
      ),
    ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
    expect(
      (
        await pool.query('SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1', [
          actor.tenantId,
        ])
      ).rows,
    ).toHaveLength(2);
  });
  it('does not partially create accounts when a multi-project request has a corrupt snapshot', async () => {
    const other = {
      tenantId: actor.tenantId,
      riverUserId: 'other',
      leafUserId: '2',
      sessionId: randomBytes(32).toString('hex'),
    };
    await foundation.bindSession(
      other,
      {
        leafUserId: '2',
        email: 'other@example.invalid',
        name: '',
        memberships: [
          { groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] },
          { groupId: '2', name: 'Two', roles: ['ROLE_COMMUNITY_MANAGER'] },
        ],
      },
      new Date(Date.now() + 3600000),
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp() + interval '1 hour',NULL)",
      [
        other.tenantId,
        other.riverUserId,
        other.leafUserId,
        createHash('sha256').update(other.sessionId).digest('hex'),
      ],
    );
    await foundation.refresh(other, 'login', { requestId: randomUUID() });
    await pool.query(
      "UPDATE leaf_foundation.snapshots SET payload_hash='corrupt' WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='2'",
      [other.tenantId, other.riverUserId],
    );
    await expect(
      store.ensureForHolderProjects(
        other.tenantId,
        other.riverUserId,
        other.leafUserId,
        other.sessionId,
        ['1', '2'],
      ),
    ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
    expect(
      (
        await pool.query(
          'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND holder_id=$2',
          [other.tenantId, other.riverUserId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await pool.query(
          'SELECT account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id=$1 AND user_id=$2',
          [other.tenantId, other.riverUserId],
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('does not create an RC for an empty project list', async () => {
    const before = await pool.query(
      'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 ORDER BY id',
      [actor.tenantId],
    );
    await store.ensureForHolderProjects(
      actor.tenantId,
      actor.riverUserId,
      actor.leafUserId,
      actor.sessionId,
      [],
    );
    const after = await pool.query(
      'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 ORDER BY id',
      [actor.tenantId],
    );
    expect(after.rows).toEqual(before.rows);
  });
  it('rejects a snapshot that becomes stale while waiting for the foundation lock', async () => {
    await foundation.refresh(actor, 'manual', { requestId: randomUUID() });
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', actor.tenantId, actor.riverUserId]),
      ]);
      const result = expect(
        store.ensureForHolderProjects(
          actor.tenantId,
          actor.riverUserId,
          actor.leafUserId,
          actor.sessionId,
          ['1'],
          '1',
        ),
      ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='rc_provision_test' AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await blocker.query(
        "UPDATE leaf_foundation.snapshots SET captured_at=clock_timestamp() - interval '4 days' WHERE tenant_id=$1 AND group_id='1'",
        [actor.tenantId],
      );
      await blocker.query('COMMIT');
      await result;
      expect(
        (
          await pool.query('SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1', [
            actor.tenantId,
          ])
        ).rows,
      ).toHaveLength(2);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('rejects expiry while waiting on the RC lock and preserves existing accounts', async () => {
    now = new Date();
    await foundation.refresh(actor, 'manual', { requestId: randomUUID() });
    const before = await pool.query(
      'SELECT * FROM leaf_foundation.rc_auto_origins WHERE tenant_id=$1 ORDER BY project_id',
      [actor.tenantId],
    );
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['rc-auto', actor.tenantId, '1', actor.riverUserId]),
      ]);
      const result = expect(
        store.ensureForHolderProjects(
          actor.tenantId,
          actor.riverUserId,
          actor.leafUserId,
          actor.sessionId,
          ['1'],
          '1',
        ),
      ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='rc_provision_test' AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      now = new Date(now.getTime() + MAX_CACHE_AGE_MS);
      await blocker.query('COMMIT');
      await result;
      const after = await pool.query(
        'SELECT * FROM leaf_foundation.rc_auto_origins WHERE tenant_id=$1 ORDER BY project_id',
        [actor.tenantId],
      );
      expect(after.rows).toEqual(before.rows);
      expect(
        (
          await pool.query('SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1', [
            actor.tenantId,
          ])
        ).rows,
      ).toHaveLength(2);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      now = new Date();
    }
  });
  it('rolls back a newly inserted RC when the final snapshot check expires', async () => {
    const fresh = {
      tenantId: actor.tenantId,
      riverUserId: 'fresh',
      leafUserId: '3',
      sessionId: randomBytes(32).toString('hex'),
    };
    await foundation.bindSession(
      fresh,
      {
        leafUserId: '3',
        email: 'fresh@example.invalid',
        name: '',
        memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
      },
      new Date(Date.now() + 3600000),
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp() + interval '1 hour',NULL)",
      [
        fresh.tenantId,
        fresh.riverUserId,
        fresh.leafUserId,
        createHash('sha256').update(fresh.sessionId).digest('hex'),
      ],
    );
    await foundation.refresh(fresh, 'login', { requestId: randomUUID() });
    let reads = 0;
    const expiring = new LeafFoundation({
      pool,
      now: () => new Date(now.getTime() + (reads++ > 0 ? MAX_CACHE_AGE_MS : 0)),
      accessClient: { getUserAccess: async (u, g) => accessFixture(u, g) },
    });
    const expiringStore = createRcAccountStore(adapter, (connection, owner, projectId) =>
      expiring.selectedSnapshotUsable(connection, owner, projectId),
    );
    await expect(
      expiringStore.ensureForHolderProjects(
        fresh.tenantId,
        fresh.riverUserId,
        fresh.leafUserId,
        fresh.sessionId,
        ['1'],
      ),
    ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
    expect(reads).toBe(2);
    expect(
      (
        await pool.query(
          'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND holder_id=$2',
          [fresh.tenantId, fresh.riverUserId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await pool.query(
          'SELECT account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id=$1 AND user_id=$2',
          [fresh.tenantId, fresh.riverUserId],
        )
      ).rows,
    ).toHaveLength(0);
  });
});
