import { Pool } from 'pg';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRcAssignmentWriter } from './rcAssignmentWrite';
import { createRcAccountStore } from './rcAccounts';

const integration = process.env.RC_PROVISION_PG_TEST === '1' ? describe : describe.skip;
integration('RC provisioning and handover in PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55490,
    user: 'rc_test',
    password: 'isolated_test',
    database: 'rc_test',
    max: 8,
  });
  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA leaf_foundation;
      CREATE TABLE leaf_foundation.identities (tenant_id text,river_user_id text,leaf_user_id text);
      CREATE TABLE leaf_foundation.sessions (tenant_id text,river_user_id text,session_hash text,expires_at timestamptz,revoked_at timestamptz);
      CREATE TABLE leaf_foundation.bridge_sessions (tenant_id text,river_user_id text,leaf_user_id text,session_hash text,expires_at timestamptz,revoked_at timestamptz);
      CREATE TABLE leaf_foundation.memberships (tenant_id text,river_user_id text,group_id text,revoked_at timestamptz);
      CREATE TABLE leaf_foundation.rooms (tenant_id text,river_user_id text,definition jsonb,PRIMARY KEY(tenant_id,river_user_id));
      CREATE TABLE leaf_foundation.test_snapshot (river_user_id text PRIMARY KEY, usable boolean NOT NULL);
      CREATE TABLE leaf_foundation.projects (tenant_id text,group_id text);
      CREATE TABLE leaf_foundation.rc_accounts (tenant_id text,id text,project_id text,holder_id text,version integer NOT NULL DEFAULT 0,PRIMARY KEY (tenant_id,id));
      CREATE TABLE leaf_foundation.rc_assignment_events (tenant_id text,request_id text,operation text,account_id text,project_id text,actor_id text,from_user_id text,to_user_id text,expected_version integer,resulting_version integer,reason text,PRIMARY KEY(tenant_id,request_id));
      INSERT INTO leaf_foundation.identities VALUES ('t','A','leaf-A'),('t','B','leaf-B');
      INSERT INTO leaf_foundation.memberships VALUES ('t','A','p',NULL),('t','B','p',NULL);
      INSERT INTO leaf_foundation.projects VALUES ('t','p');`);
    await pool.query(readFileSync(join(__dirname, 'rcAutoOrigins.sql'), 'utf8'));
    for (const user of ['A', 'B']) {
      const digest = createHash('sha256').update(`session-${user}`).digest('hex');
      await pool.query(
        "INSERT INTO leaf_foundation.sessions VALUES ('t',$1,$2,clock_timestamp() + interval '1 hour',NULL)",
        [user, digest],
      );
      await pool.query(
        "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t',$1,$2,$3,clock_timestamp() + interval '1 hour',NULL)",
        [user, `leaf-${user}`, digest],
      );
    }
  });
  it('does not provision for a project after the selected room changes', async () => {
    const digest = createHash('sha256').update('session-H').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','H','leaf-H');
      INSERT INTO leaf_foundation.memberships VALUES ('t','H','p',NULL);
      INSERT INTO leaf_foundation.rooms VALUES ('t','H','{"type":"single","groupIds":["other"]}');`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','H',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','H','leaf-H',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    const store = createRcAccountStore(pool, async () => true);
    await expect(
      store.ensureForHolderProjects('t', 'H', 'leaf-H', 'session-H', ['p'], 'p'),
    ).rejects.toThrow('RC_PROVISION_SELECTION_CHANGED');
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='H'")).rows,
    ).toHaveLength(0);
    await pool.query(
      'UPDATE leaf_foundation.rooms SET definition=\'{"type":"single","groupIds":["p"]}\' WHERE river_user_id=\'H\'',
    );
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureForHolderProjects('t', 'H', 'leaf-H', 'session-H', ['p'], 'p'),
      ),
    );
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='H'")).rows,
    ).toHaveLength(1);
  });
  it('can apply the additive origin migration again without changing existing data', async () => {
    await pool.query(
      "INSERT INTO leaf_foundation.rc_accounts VALUES ('migration','kept','p','owner',0)",
    );
    await pool.query(
      "INSERT INTO leaf_foundation.rc_auto_origins VALUES ('migration','p','owner','kept')",
    );
    await pool.query(readFileSync(join(__dirname, 'rcAutoOrigins.sql'), 'utf8'));
    const result = await pool.query(
      "SELECT to_regclass('leaf_foundation.rc_auto_origins') AS name",
    );
    expect(result.rows[0].name).toBe('leaf_foundation.rc_auto_origins');
    expect(
      (
        await pool.query(
          "SELECT account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id='migration'",
        )
      ).rows,
    ).toEqual([{ account_id: 'kept' }]);
  });
  it('rejects the older owner-key schema rather than silently accepting it', async () => {
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA rc_old_schema;
        CREATE TABLE rc_old_schema.rc_accounts (tenant_id text, id text, PRIMARY KEY(tenant_id,id));
        CREATE TABLE rc_old_schema.rc_auto_origins (tenant_id text,project_id text,user_id text,account_id text,PRIMARY KEY(tenant_id,project_id,user_id),UNIQUE(tenant_id,account_id));`);
      const migration = readFileSync(join(__dirname, 'rcAutoOrigins.sql'), 'utf8').replaceAll(
        'leaf_foundation.',
        'rc_old_schema.',
      );
      await expect(client.query(migration)).rejects.toThrow('RC_AUTO_ORIGINS_SCHEMA_MISMATCH');
      await client.query('ROLLBACK');
      const result = await client.query(
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='rc_old_schema.rc_auto_origins'::regclass AND contype='p'",
      );
      expect(result.rows[0].definition).toBe('PRIMARY KEY (tenant_id, project_id, user_id)');
    } finally {
      client.release();
    }
  });
  it('rejects an account-key schema that still enforces the old unique owner key', async () => {
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA rc_hybrid_schema;
        CREATE TABLE rc_hybrid_schema.rc_accounts (tenant_id text, id text, PRIMARY KEY(tenant_id,id));
        CREATE TABLE rc_hybrid_schema.rc_auto_origins (tenant_id text,project_id text,user_id text,account_id text,PRIMARY KEY(tenant_id,account_id),UNIQUE(tenant_id,project_id,user_id));`);
      const migration = readFileSync(join(__dirname, 'rcAutoOrigins.sql'), 'utf8').replaceAll(
        'leaf_foundation.',
        'rc_hybrid_schema.',
      );
      await expect(client.query(migration)).rejects.toThrow('RC_AUTO_ORIGINS_SCHEMA_MISMATCH');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
  it('rechecks the selected room after waiting for a concurrent room change', async () => {
    const digest = createHash('sha256').update('session-I').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','I','leaf-I');
      INSERT INTO leaf_foundation.memberships VALUES ('t','I','p',NULL);
      INSERT INTO leaf_foundation.rooms VALUES ('t','I','{"type":"single","groupIds":["p"]}');`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','I',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','I','leaf-I',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', 't', 'I']),
      ]);
      const pending = createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'I',
        'leaf-I',
        'session-I',
        ['p'],
        'p',
      );
      const result = expect(pending).rejects.toThrow('RC_PROVISION_SELECTION_CHANGED');
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await blocker.query(
        'UPDATE leaf_foundation.rooms SET definition=\'{"type":"single","groupIds":["other"]}\' WHERE river_user_id=\'I\'',
      );
      await blocker.query('COMMIT');
      await result;
      expect(
        (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='I'")).rows,
      ).toHaveLength(0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('rechecks snapshot authority after waiting for the foundation lock', async () => {
    const digest = createHash('sha256').update('session-J').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','J','leaf-J');
      INSERT INTO leaf_foundation.memberships VALUES ('t','J','p',NULL);
      INSERT INTO leaf_foundation.rooms VALUES ('t','J','{"type":"single","groupIds":["p"]}');
      INSERT INTO leaf_foundation.test_snapshot VALUES ('J',true);`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','J',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','J','leaf-J',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', 't', 'J']),
      ]);
      const store = createRcAccountStore(pool, async (connection) => {
        const row = await connection.query<{ usable: boolean }>(
          "SELECT usable FROM leaf_foundation.test_snapshot WHERE river_user_id='J'",
        );
        return row.rows[0]?.usable === true;
      });
      const result = expect(
        store.ensureForHolderProjects('t', 'J', 'leaf-J', 'session-J', ['p'], 'p'),
      ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await blocker.query(
        "UPDATE leaf_foundation.test_snapshot SET usable=false WHERE river_user_id='J'",
      );
      await blocker.query('COMMIT');
      await result;
      expect(
        (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='J'")).rows,
      ).toHaveLength(0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('rejects manual provisioning when the snapshot authority is unavailable', async () => {
    const digest = createHash('sha256').update('session-K').digest('hex');
    await pool.query(
      "INSERT INTO leaf_foundation.identities VALUES ('t','K','leaf-K'); INSERT INTO leaf_foundation.memberships VALUES ('t','K','p',NULL)",
    );
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','K',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','K','leaf-K',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await expect(
      createRcAccountStore(pool, async () => false).ensureForHolderProjects(
        't',
        'K',
        'leaf-K',
        'session-K',
        ['p'],
      ),
    ).rejects.toThrow('RC_PROVISION_SNAPSHOT_NOT_USABLE');
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='K'")).rows,
    ).toHaveLength(0);
  });
  it('creates a distinct original RC after an incoming handover, once under concurrency', async () => {
    const digest = createHash('sha256').update('session-F').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','F','leaf-F');
      INSERT INTO leaf_foundation.memberships VALUES ('t','F','p',NULL);
      INSERT INTO leaf_foundation.rc_accounts VALUES ('t','inherited-F','p','F',1);
      INSERT INTO leaf_foundation.rc_auto_origins VALUES ('t','p','old-F','inherited-F');
      INSERT INTO leaf_foundation.rc_assignment_events VALUES ('t','F-incoming','assign','inherited-F','p','admin','A','F',0,1,'handover');`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','F',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','F','leaf-F',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    const store = createRcAccountStore(pool, async () => true);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureForHolderProjects('t', 'F', 'leaf-F', 'session-F', ['p']),
      ),
    );
    const result = await pool.query(
      "SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id='t' AND holder_id='F' ORDER BY id",
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows.some((row) => row.id === 'inherited-F')).toBe(true);
    const origin = await pool.query(
      "SELECT account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id='t' AND project_id='p' AND user_id='F'",
    );
    expect(origin.rows).toHaveLength(1);
    expect(origin.rows[0].account_id).not.toBe('inherited-F');
  });
  it('does not guess the origin of an existing legacy account', async () => {
    const digest = createHash('sha256').update('session-G').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','G','leaf-G');
      INSERT INTO leaf_foundation.memberships VALUES ('t','G','p',NULL);
      INSERT INTO leaf_foundation.rc_accounts VALUES ('t','legacy-G','p','G',1);
      INSERT INTO leaf_foundation.rc_assignment_events VALUES ('t','G-incoming','assign','legacy-G','p','admin','A','G',0,1,'handover');`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','G',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','G','leaf-G',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'G',
        'leaf-G',
        'session-G',
        ['p'],
      ),
    ).rejects.toThrow('RC_PROVISION_ORIGIN_UNKNOWN');
    const result = await pool.query(
      "SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id='t' AND holder_id='G'",
    );
    expect(result.rows).toEqual([{ id: 'legacy-G' }]);
  });
  it('accepts an existing first assignment without creating a duplicate or inventing an origin', async () => {
    const digest = createHash('sha256').update('session-L').digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('t','L','leaf-L');
      INSERT INTO leaf_foundation.memberships VALUES ('t','L','p',NULL);
      INSERT INTO leaf_foundation.rc_accounts VALUES ('t','initial-L','p','L',1);
      INSERT INTO leaf_foundation.rc_assignment_events VALUES ('t','L-initial','assign','initial-L','p','admin',NULL,'L',0,1,'initial assignment');`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','L',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','L','leaf-L',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'L',
        'leaf-L',
        'session-L',
        ['p'],
      ),
    ).resolves.toBeUndefined();
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'L',
        'leaf-L',
        'session-L',
        ['p'],
      ),
    ).resolves.toBeUndefined();
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='L'")).rows,
    ).toEqual([{ id: 'initial-L' }]);
    expect(
      (
        await pool.query(
          "SELECT account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id='t' AND user_id='L'",
        )
      ).rows,
    ).toEqual([]);
  });
  it('preserves each RC origin when A creates a replacement before B and C take over', async () => {
    for (const user of ['M', 'N', 'P']) {
      const digest = createHash('sha256').update(`session-${user}`).digest('hex');
      await pool.query("INSERT INTO leaf_foundation.identities VALUES ('t',$1,$2)", [
        user,
        `leaf-${user}`,
      ]);
      await pool.query("INSERT INTO leaf_foundation.memberships VALUES ('t',$1,'p',NULL)", [user]);
      await pool.query(
        "INSERT INTO leaf_foundation.sessions VALUES ('t',$1,$2,clock_timestamp() + interval '1 hour',NULL)",
        [user, digest],
      );
      await pool.query(
        "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t',$1,$2,$3,clock_timestamp() + interval '1 hour',NULL)",
        [user, `leaf-${user}`, digest],
      );
    }
    const store = createRcAccountStore(pool, async () => true);
    const writer = createRcAssignmentWriter(pool);
    await store.ensureForHolderProjects('t', 'M', 'leaf-M', 'session-M', ['p']);
    const original = (
      await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='M'")
    ).rows[0].id;
    const transfer = async (from: string, to: string, version: number) =>
      writer.write({
        tenantId: 't',
        requestId: `origin-${from}-${to}`,
        operation: 'assign',
        accountId: original,
        projectId: 'p',
        actorId: 'admin',
        fromUserId: from,
        toUserId: to,
        toLeafUserId: `leaf-${to}`,
        expectedVersion: version,
        reason: 'handover',
      });
    expect((await transfer('M', 'N', 0)).ok).toBe(true);
    await store.ensureForHolderProjects('t', 'M', 'leaf-M', 'session-M', ['p']);
    await store.ensureForHolderProjects('t', 'N', 'leaf-N', 'session-N', ['p']);
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='N'")).rows,
    ).toHaveLength(2);
    expect((await transfer('N', 'P', 1)).ok).toBe(true);
    await store.ensureForHolderProjects('t', 'P', 'leaf-P', 'session-P', ['p']);
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='P'")).rows,
    ).toHaveLength(2);
    const origins = await pool.query(
      "SELECT user_id,account_id FROM leaf_foundation.rc_auto_origins WHERE tenant_id='t' AND user_id IN ('M','N','P') ORDER BY user_id,account_id",
    );
    expect(origins.rows).toHaveLength(4);
    expect(origins.rows.filter((row) => row.user_id === 'M')).toHaveLength(2);
    expect(origins.rows).toContainEqual({ user_id: 'M', account_id: original });
  });
  afterAll(async () => {
    await pool.end();
  });
  it('serializes concurrent provisioning and preserves both RCs after handover', async () => {
    const store = createRcAccountStore(pool, async () => true);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureForHolderProjects('t', 'A', 'leaf-A', 'session-A', ['p']),
      ),
    );
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureForHolderProjects('t', 'B', 'leaf-B', 'session-B', ['p']),
      ),
    );
    const before = await pool.query<{ id: string; holder_id: string }>(
      "SELECT id,holder_id FROM leaf_foundation.rc_accounts WHERE holder_id IN ('A','B') ORDER BY holder_id",
    );
    expect(before.rows).toHaveLength(2);
    const writer = createRcAssignmentWriter(pool);
    const [handover] = await Promise.all([
      writer.write({
        tenantId: 't',
        requestId: 'handover',
        operation: 'assign',
        accountId: before.rows[0].id,
        projectId: 'p',
        actorId: 'admin',
        fromUserId: 'A',
        toUserId: 'B',
        toLeafUserId: 'leaf-B',
        expectedVersion: 0,
        reason: 'handover',
      }),
      store.ensureForHolderProjects('t', 'B', 'leaf-B', 'session-B', ['p']),
    ]);
    expect(handover).toEqual({ ok: true, replayed: false, resultingVersion: 1 });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.ensureForHolderProjects('t', 'B', 'leaf-B', 'session-B', ['p']),
      ),
    );
    const after = await pool.query(
      'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND project_id=$2 AND holder_id=$3',
      ['t', 'p', 'B'],
    );
    expect(after.rows).toHaveLength(2);
    await store.ensureForHolderProjects('t', 'A', 'leaf-A', 'session-A', ['p']);
    const replacement = await pool.query(
      'SELECT id FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND holder_id=$2',
      ['t', 'A'],
    );
    expect(replacement.rows).toHaveLength(1);
    expect(replacement.rows[0].id).not.toBe(before.rows[0].id);
  });
  it('rejects a revoked session before creating anything', async () => {
    await pool.query(
      "UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE river_user_id='A'",
    );
    const before = await pool.query(
      'SELECT count(*)::integer AS count FROM leaf_foundation.rc_accounts',
    );
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'A',
        'leaf-A',
        'session-A',
        ['p'],
      ),
    ).rejects.toThrow('RC_PROVISION_SESSION_INVALID');
    const after = await pool.query(
      'SELECT count(*)::integer AS count FROM leaf_foundation.rc_accounts',
    );
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });
  it('rolls back all projects if a membership is missing', async () => {
    const digest = createHash('sha256').update('session-C').digest('hex');
    await pool.query(
      "INSERT INTO leaf_foundation.identities VALUES ('t','C','leaf-C'); INSERT INTO leaf_foundation.memberships VALUES ('t','C','p',NULL)",
    );
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','C',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','C','leaf-C',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await expect(
      createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'C',
        'leaf-C',
        'session-C',
        ['p', 'z'],
      ),
    ).rejects.toThrow('RC_PROVISION_MEMBERSHIP_NOT_CONFIRMED');
    expect(
      (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='C'")).rows,
    ).toHaveLength(0);
  });
  it('rolls back if the session expires while waiting for the provisioning lock', async () => {
    const digest = createHash('sha256').update('session-D').digest('hex');
    await pool.query(
      "INSERT INTO leaf_foundation.identities VALUES ('t','D','leaf-D'); INSERT INTO leaf_foundation.memberships VALUES ('t','D','p',NULL)",
    );
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','D',$1,clock_timestamp() + interval '2 seconds',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','D','leaf-D',$1,clock_timestamp() + interval '2 seconds',NULL)",
      [digest],
    );
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['rc-auto', 't', 'p', 'D']),
      ]);
      const provisioning = createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'D',
        'leaf-D',
        'session-D',
        ['p'],
      );
      const result = expect(provisioning).rejects.toThrow('RC_PROVISION_SESSION_INVALID');
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 2100));
      await blocker.query('COMMIT');
      await result;
      expect(
        (await pool.query("SELECT id FROM leaf_foundation.rc_accounts WHERE holder_id='D'")).rows,
      ).toHaveLength(0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('serializes concurrent logout with provisioning without deadlock', async () => {
    const digest = createHash('sha256').update('session-E').digest('hex');
    await pool.query(
      "INSERT INTO leaf_foundation.identities VALUES ('t','E','leaf-E'); INSERT INTO leaf_foundation.memberships VALUES ('t','E','p',NULL)",
    );
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ('t','E',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ('t','E','leaf-E',$1,clock_timestamp() + interval '1 hour',NULL)",
      [digest],
    );
    const blocker = await pool.connect();
    const logout = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['rc-auto', 't', 'p', 'E']),
      ]);
      const provisioning = createRcAccountStore(pool, async () => true).ensureForHolderProjects(
        't',
        'E',
        'leaf-E',
        'session-E',
        ['p'],
      );
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'",
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      const revoke = (async () => {
        await logout.query('BEGIN');
        await logout.query(
          "UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp() WHERE river_user_id='E'",
        );
        await logout.query(
          "UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE river_user_id='E'",
        );
        await logout.query('COMMIT');
      })();
      await blocker.query('COMMIT');
      await Promise.all([provisioning, revoke]);
      await expect(
        createRcAccountStore(pool, async () => true).ensureForHolderProjects(
          't',
          'E',
          'leaf-E',
          'session-E',
          ['p'],
        ),
      ).rejects.toThrow('RC_PROVISION_SESSION_INVALID');
    } finally {
      await blocker.query('ROLLBACK');
      await logout.query('ROLLBACK');
      blocker.release();
      logout.release();
    }
  });
});
