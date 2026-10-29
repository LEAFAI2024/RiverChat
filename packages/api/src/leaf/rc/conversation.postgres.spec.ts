import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { LeafFoundation } from '../foundation/service';
import { createRcConversationStore } from '../../../../data-schemas/src/methods/rcConversations';
import { createRcAccountStore } from '../../../../data-schemas/src/methods/rcAccounts';
import { getIsolatedPostgresTestDatabaseURL } from '../login/postgres-test-guard';
import { LeafConversationStore } from '../login/conversations';
import { createLeafHistory } from '../login/history';
import { LEAF_SESSION_COOKIE } from '../login/http';
import { createRcConversationVerifier } from './conversation';
import { createRcHistoryRestriction } from './history';
import { bootstrapSQL } from '../foundation/migration';

const url = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = url ? describe : describe.skip;

integration('RC conversation binding with isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: url });
  const session = 'a'.repeat(64);
  const legacyConversationId = randomUUID();
  const actor = {
    tenantId: 'test-tenant',
    riverUserId: 'user-a',
    leafUserId: 'leaf-a',
    sessionId: session,
  };
  const adapter = {
    connect: async () => {
      const client = await pool.connect();
      return {
        query: async <T extends object>(
          sql: string,
          values?: readonly (string | number | null)[],
        ) => {
          const result = await client.query<T>(sql, values ? [...values] : undefined);
          return { rows: result.rows };
        },
        release: () => client.release(),
      };
    },
  };
  const store = createRcConversationStore(adapter);
  const accountStore = createRcAccountStore(adapter);
  beforeAll(async () => {
    const result = await pool.query<{ db: string }>('SELECT current_database() AS db');
    if (result.rows[0]?.db !== 'leaf_foundation_test') throw new Error('UNSAFE_TEST_DATABASE');
    await pool.query(`CREATE SCHEMA leaf_foundation;
      CREATE TABLE leaf_foundation.identities (tenant_id text, river_user_id text, leaf_user_id text, PRIMARY KEY(tenant_id,river_user_id));
      CREATE TABLE leaf_foundation.memberships (tenant_id text, river_user_id text, group_id text, revoked_at timestamptz, PRIMARY KEY (tenant_id,river_user_id,group_id));
      CREATE TABLE leaf_foundation.sessions (tenant_id text, river_user_id text, session_hash text, expires_at timestamptz, revoked_at timestamptz);
      CREATE TABLE leaf_foundation.bridge_sessions (tenant_id text, river_user_id text, leaf_user_id text, session_hash text, expires_at timestamptz, revoked_at timestamptz);
      CREATE TABLE leaf_foundation.rc_accounts (tenant_id text, id text, project_id text, holder_id text, version integer, PRIMARY KEY (tenant_id,id));
      CREATE TABLE leaf_foundation.conversations (tenant_id text, river_user_id text, conversation_id uuid, definition jsonb, PRIMARY KEY (tenant_id,river_user_id,conversation_id));`);
    // The foundation bootstrap may run before the RC binding migration. In that
    // order version 6 must remain pending until the binding table exists.
    await pool.query(bootstrapSQL);
    const migrationBeforeBinding = await pool.query<{ version: number }>(
      'SELECT version FROM leaf_foundation.migrations WHERE version=6',
    );
    expect(migrationBeforeBinding.rows).toEqual([]);
    await pool.query(`CREATE TABLE leaf_foundation.rc_conversation_bindings (
      tenant_id text NOT NULL,
      conversation_id uuid NOT NULL,
      rc_id text NOT NULL,
      project_id text NOT NULL,
      source_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, conversation_id),
      FOREIGN KEY (tenant_id, rc_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id),
      FOREIGN KEY (tenant_id, source_user_id, conversation_id)
        REFERENCES leaf_foundation.conversations (tenant_id, river_user_id, conversation_id)
    )`);
    const hash = createHash('sha256').update(session).digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('test-tenant','user-a','leaf-a');
      INSERT INTO leaf_foundation.identities VALUES ('test-tenant','user-c','leaf-c');
      INSERT INTO leaf_foundation.memberships VALUES ('test-tenant','user-a','project-a',NULL);
      INSERT INTO leaf_foundation.rc_accounts VALUES ('test-tenant','rc-a','project-a','user-a',1),('test-tenant','rc-b','project-a','user-a',1);`);
    await pool.query('INSERT INTO leaf_foundation.conversations VALUES ($1,$2,$3,$4::jsonb)', [
      actor.tenantId,
      actor.riverUserId,
      legacyConversationId,
      JSON.stringify({ type: 'single', groupIds: ['project-a'] }),
    ]);
    await pool.query(
      `INSERT INTO leaf_foundation.rc_conversation_bindings (tenant_id,conversation_id,rc_id,project_id,source_user_id)
       VALUES ($1,$2,'rc-a','project-a',$3)`,
      [actor.tenantId, legacyConversationId, actor.riverUserId],
    );
    const migrationPath = path.resolve(
      __dirname,
      '../../../../data-schemas/src/methods/rcConversationCreationToken.sql',
    );
    await pool.query(readFileSync(migrationPath, 'utf8'));
    // A subsequent bootstrap applies the owner migration after the table is ready.
    await pool.query(bootstrapSQL);
    const migratedLegacyOwner = await pool.query<{ storage_owner_id: string | null }>(
      'SELECT storage_owner_id FROM leaf_foundation.rc_conversation_bindings WHERE tenant_id=$1 AND conversation_id=$2',
      [actor.tenantId, legacyConversationId],
    );
    expect(migratedLegacyOwner.rows).toEqual([{ storage_owner_id: null }]);
    const ownerMigration = await pool.query<{ version: number }>(
      'SELECT version FROM leaf_foundation.migrations WHERE version=6',
    );
    expect(ownerMigration.rows).toEqual([{ version: 6 }]);
    const legacyBinding = await store.findBinding(actor.tenantId, legacyConversationId);
    if (!legacyBinding || legacyBinding.creationToken !== null)
      throw new Error('LEGACY_BINDING_MIGRATION_INVALID');
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ($1,$2,$3,clock_timestamp()+interval '1 hour',NULL)",
      [actor.tenantId, actor.riverUserId, hash],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1 hour',NULL)",
      [actor.tenantId, actor.riverUserId, actor.leafUserId, hash],
    );
    // The legacy owner cannot be inferred from RiverChat identity, so it must stay out of
    // ordinary native history until a verified storage owner is available.
    await expect(store.listInaccessibleIds(actor, 'native-user-a')).resolves.toContain(legacyConversationId);
  });
  beforeEach(async () => {
    await pool.query(
      "UPDATE leaf_foundation.rc_accounts SET holder_id='user-a',version=1 WHERE tenant_id='test-tenant' AND id='rc-a'",
    );
    await pool.query(
      "UPDATE leaf_foundation.sessions SET revoked_at=NULL WHERE tenant_id='test-tenant' AND river_user_id='user-b'",
    );
    await pool.query(
      "UPDATE leaf_foundation.bridge_sessions SET revoked_at=NULL WHERE tenant_id='test-tenant' AND river_user_id='user-b'",
    );
  });
  afterAll(async () => {
    await pool.end();
  });

  it('persists selection per tenant/user and rejects stale assignment versions', async () => {
    await pool.query(
      "INSERT INTO leaf_foundation.rc_selection_preferences (tenant_id,river_user_id,rc_id,version) VALUES ('test-tenant','user-a','rc-a',1)",
    );
    await expect(accountStore.getSelectionPreference('test-tenant', 'user-a')).resolves.toEqual({
      rcId: 'rc-a',
      version: 1,
    });
    await expect(
      accountStore.setSelectionPreference('test-tenant', 'user-a', 'rc-b', 1),
    ).resolves.toBe(true);
    await expect(accountStore.getSelectionPreference('test-tenant', 'user-a')).resolves.toEqual({
      rcId: 'rc-b',
      version: 1,
    });
    await expect(accountStore.getSelectionPreference('test-tenant', 'user-c')).resolves.toBeNull();
    await expect(
      accountStore.setSelectionPreference('test-tenant', 'user-a', 'rc-b', 99),
    ).resolves.toBe(false);
    await expect(accountStore.getSelectionPreference('test-tenant', 'user-a')).resolves.toEqual({
      rcId: 'rc-b',
      version: 1,
    });
  });

  it('rejects RC B for an RC A conversation even when both use the same project', async () => {
    const binding = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    expect(binding?.conversationId).toMatch(/^[0-9a-f-]{36}$/);
    const verify = createRcConversationVerifier({
      context: async () => actor,
      getById: async (tenantId, id) => {
        const result = await pool.query(
          'SELECT * FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND id=$2',
          [tenantId, id],
        );
        const row = result.rows[0];
        return row
          ? {
              id: row.id,
              tenantId: row.tenant_id,
              projectId: row.project_id,
              holderId: row.holder_id,
              version: row.version,
            }
          : null;
      },
      canAccessProject: async (context, projectId) => {
        const result = await pool.query(
          'SELECT 1 FROM leaf_foundation.memberships WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL',
          [context.tenantId, context.riverUserId, projectId],
        );
        return result.rowCount === 1;
      },
      findBinding: store.findBinding,
    });
    const request = (id?: string) =>
      ({
        get: (name: string) =>
          name === 'X-LEAF-RC-ID'
            ? id
            : name === 'X-LEAF-RC-VERSION'
              ? id
                ? '1'
                : undefined
              : undefined,
      }) as Request;
    await expect(verify(request('rc-a'), binding!.conversationId)).resolves.toMatchObject({
      ok: true,
    });
    // Reloads may not have the tab-local selection restored yet. The trusted persisted binding
    // must recover the RC, while the current assignment and actor checks still apply.
    await expect(verify(request(), binding!.conversationId)).resolves.toMatchObject({
      ok: true,
      binding,
    });
    await expect(verify(request('rc-b'), binding!.conversationId)).resolves.toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
    await pool.query(
      "UPDATE leaf_foundation.rc_accounts SET holder_id='user-b',version=2 WHERE tenant_id='test-tenant' AND id='rc-a'",
    );
    await expect(verify(request(), binding!.conversationId)).resolves.toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
  });

  it('exposes that existing group-scoped history includes both RCs in the same project', async () => {
    const first = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    const second = await store.createNew(
      actor,
      'rc-b',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    if (!first || !second) throw new Error('SYNTHETIC_BINDING_NOT_CREATED');
    const foundation = {
      listGroupsForHistory: async () => [{ groupId: 'project-a', snapshot: {}, state: 'FRESH' }],
    } as unknown as LeafFoundation;
    const history = new LeafConversationStore(pool, foundation);
    const ids = await history.readableIds(actor);
    expect(ids).toEqual(expect.arrayContaining([first.conversationId, second.conversationId]));
    const selectedA = await store.listStorageBindingsForActor(actor, 'rc-a', 1);
    const selectedB = await store.listStorageBindingsForActor(actor, 'rc-b', 1);
    expect(selectedA).toContainEqual({
      conversationId: first.conversationId,
      storageOwnerId: 'native-user-a',
    });
    expect(selectedA).not.toContainEqual(
      expect.objectContaining({ conversationId: second.conversationId }),
    );
    expect(selectedB).toContainEqual({
      conversationId: second.conversationId,
      storageOwnerId: 'native-user-a',
    });
    expect(selectedB).not.toContainEqual(
      expect.objectContaining({ conversationId: first.conversationId }),
    );
    await expect(store.listStorageBindingsForActor(actor, 'rc-a', 2)).resolves.toBeNull();
    await expect(
      store.listStorageBindingsForActor({ ...actor, riverUserId: 'user-b' }, 'rc-a', 1),
    ).resolves.toBeNull();
  });

  it('limits the actual history middleware to the selected RC in one project', async () => {
    const first = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    const second = await store.createNew(
      actor,
      'rc-b',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    if (!first || !second) throw new Error('SYNTHETIC_BINDING_NOT_CREATED');
    const foundation = {
      listGroupsForHistory: async () => [{ groupId: 'project-a', snapshot: {}, state: 'FRESH' }],
    } as unknown as LeafFoundation;
    const conversations = new LeafConversationStore(pool, foundation);
    const restrictIds = createRcHistoryRestriction({
      context: async () => actor,
      getById: async (tenantId, id) => {
        const result = await pool.query(
          'SELECT * FROM leaf_foundation.rc_accounts WHERE tenant_id=$1 AND id=$2',
          [tenantId, id],
        );
        const row = result.rows[0];
        return row
          ? {
              id: row.id,
              tenantId: row.tenant_id,
              projectId: row.project_id,
              holderId: row.holder_id,
              version: row.version,
            }
          : null;
      },
      canAccessProject: async (context, projectId) => {
        const result = await pool.query(
          'SELECT 1 FROM leaf_foundation.memberships WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL',
          [context.tenantId, context.riverUserId, projectId],
        );
        return result.rowCount === 1;
      },
      listStorageBindingsForActor: store.listStorageBindingsForActor,
      listInaccessibleIds: store.listInaccessibleIds,
      getNativeUserId: () => 'native-user-a',
    });
    const history = createLeafHistory({
      ready: Promise.resolve(),
      bridge: { context: async () => actor },
      conversations,
      restrictIds,
      getNativeUserId: () => 'native-user-a',
      isLeafUser: () => true,
      reportFailure: () => undefined,
    });
    const app = express();
    app.use((req, _res, next) => {
      req.cookies = { [LEAF_SESSION_COOKIE]: session };
      next();
    });
    app.use(history.prepare);
    app.get('/history', async (req, res) => {
      const ids = history.ids(res);
      if (await history.verify(req, res)) res.json({ ids });
    });
    app.get('/history/:id', async (req, res) => {
      if (!history.permits(req, res, req.params.id)) return;
      if (await history.verify(req, res)) res.json({ id: req.params.id });
    });
    const get = (id: string) =>
      request(app).get('/history').set('X-LEAF-RC-ID', id).set('X-LEAF-RC-VERSION', '1');
    const a = await get('rc-a').expect(200);
    expect(a.body.ids).toContain(first.conversationId);
    expect(a.body.ids).not.toContain(second.conversationId);
    const b = await get('rc-b').expect(200);
    expect(b.body.ids).toContain(second.conversationId);
    expect(b.body.ids).not.toContain(first.conversationId);
    await request(app)
      .get(`/history/${second.conversationId}`)
      .set('X-LEAF-RC-ID', 'rc-a')
      .set('X-LEAF-RC-VERSION', '1')
      .expect(403);

    // Simulate a binding retained from another native owner after reassignment.
    // No native Mongo data is touched by this fixture.
    await pool.query(
      'UPDATE leaf_foundation.rc_conversation_bindings SET storage_owner_id=$1 WHERE tenant_id=$2 AND conversation_id=$3',
      ['native-user-b', actor.tenantId, second.conversationId],
    );
    const personalId = randomUUID();
    await pool.query(
      'INSERT INTO leaf_foundation.conversations (tenant_id,river_user_id,conversation_id,definition) VALUES ($1,$2,$3,$4::jsonb)',
      [actor.tenantId, actor.riverUserId, personalId, JSON.stringify({ type: 'single', groupIds: ['project-a'] })],
    );
    // A matching UUID from another tenant must not exclude this user's own chat.
    await pool.query(
      "INSERT INTO leaf_foundation.rc_accounts VALUES ('other-tenant','other-rc','other-project','other-user',1)",
    );
    await pool.query(
      'INSERT INTO leaf_foundation.conversations (tenant_id,river_user_id,conversation_id,definition) VALUES ($1,$2,$3,$4::jsonb)',
      ['other-tenant', 'other-user', personalId, JSON.stringify({ type: 'single', groupIds: ['other-project'] })],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.rc_conversation_bindings
       (tenant_id,conversation_id,rc_id,project_id,source_user_id,storage_owner_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      ['other-tenant', personalId, 'other-rc', 'other-project', 'other-user', 'other-native-owner'],
    );
    const unselected = await request(app).get('/history').expect(200);
    expect(unselected.body.ids).toContain(first.conversationId);
    expect(unselected.body.ids).toContain(personalId);
    expect(unselected.body.ids).not.toContain(second.conversationId);
    await request(app).get(`/history/${second.conversationId}`).expect(403);
    await request(app).get(`/history/${personalId}`).expect(200);
  });

  it('removes token-matched provenance before its parent conversation', async () => {
    const creationToken = randomUUID();
    const binding = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      creationToken,
      'native-user-a',
    );
    if (!binding) throw new Error('SYNTHETIC_BINDING_NOT_CREATED');
    await expect(
      store.releaseNew(actor.tenantId, 'other-user', binding.conversationId, creationToken),
    ).resolves.toBe(false);
    expect(await store.findBinding(actor.tenantId, binding.conversationId)).toEqual(binding);
    await expect(
      store.releaseNew(actor.tenantId, actor.riverUserId, binding.conversationId, creationToken),
    ).resolves.toBe(true);
    expect(await store.findBinding(actor.tenantId, binding.conversationId)).toBeNull();
    const parent = await pool.query(
      'SELECT 1 FROM leaf_foundation.conversations WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3',
      [actor.tenantId, actor.riverUserId, binding.conversationId],
    );
    expect(parent.rowCount).toBe(0);
  });

  it('restricts candidate IDs to the currently assigned holder and session', async () => {
    const binding = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    if (!binding) throw new Error('SYNTHETIC_BINDING_NOT_CREATED');
    const sessionB = 'b'.repeat(64);
    const actorB = { ...actor, riverUserId: 'user-b', leafUserId: 'leaf-b', sessionId: sessionB };
    const hashB = createHash('sha256').update(sessionB).digest('hex');
    await pool.query(`INSERT INTO leaf_foundation.identities VALUES ('test-tenant','user-b','leaf-b');
      INSERT INTO leaf_foundation.memberships VALUES ('test-tenant','user-b','project-a',NULL);`);
    await pool.query(
      "INSERT INTO leaf_foundation.sessions VALUES ($1,$2,$3,clock_timestamp()+interval '1 hour',NULL)",
      [actorB.tenantId, actorB.riverUserId, hashB],
    );
    await pool.query(
      "INSERT INTO leaf_foundation.bridge_sessions VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1 hour',NULL)",
      [actorB.tenantId, actorB.riverUserId, actorB.leafUserId, hashB],
    );
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 1)).resolves.toBeNull();
    await pool.query(
      "UPDATE leaf_foundation.rc_accounts SET holder_id='user-b',version=2 WHERE tenant_id='test-tenant' AND id='rc-a'",
    );
    await expect(store.listStorageBindingsForActor(actor, 'rc-a', 1)).resolves.toBeNull();
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 1)).resolves.toBeNull();
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 2)).resolves.toContainEqual({
      conversationId: binding.conversationId,
      storageOwnerId: 'native-user-a',
    });
    const holderChat = await store.createNew(
      actorB,
      'rc-a',
      2,
      randomUUID(),
      randomUUID(),
      'native-user-b',
    );
    if (!holderChat) throw new Error('NEW_HOLDER_CHAT_NOT_CREATED');
    await expect(store.listInaccessibleIds(actor, 'native-user-a')).resolves.toContain(binding.conversationId);
    await expect(store.listInaccessibleIds(actorB, 'native-user-b')).resolves.toContain(binding.conversationId);
    await expect(store.listInaccessibleIds(actorB, 'native-user-b')).resolves.not.toContain(
      holderChat.conversationId,
    );
    await pool.query(
      "UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id='test-tenant' AND river_user_id='user-b' AND group_id='project-a'",
    );
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 2)).resolves.toBeNull();
    await expect(store.listInaccessibleIds(actorB, 'native-user-b')).resolves.toContain(binding.conversationId);
    await pool.query(
      "UPDATE leaf_foundation.memberships SET revoked_at=NULL WHERE tenant_id='test-tenant' AND river_user_id='user-b' AND group_id='project-a'",
    );
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 2)).resolves.toContainEqual({
      conversationId: binding.conversationId,
      storageOwnerId: 'native-user-a',
    });
    await pool.query(
      "UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id='test-tenant' AND river_user_id='user-b'",
    );
    await expect(store.listStorageBindingsForActor(actorB, 'rc-a', 2)).resolves.toBeNull();
    await expect(store.listInaccessibleIds(actorB, 'native-user-b')).resolves.toContain(holderChat.conversationId);
  });

  it('preserves the winning binding when a concurrent same-owner create compensates', async () => {
    const conversationId = randomUUID();
    const tokenA = randomUUID();
    const tokenB = randomUUID();
    const attempts = await Promise.allSettled([
      store.createNew(actor, 'rc-a', 1, conversationId, tokenA, 'native-user-a'),
      store.createNew(actor, 'rc-a', 1, conversationId, tokenB, 'native-user-a'),
    ]);
    const winner = attempts.flatMap((attempt) =>
      attempt.status === 'fulfilled' && attempt.value !== null ? [attempt.value] : [],
    )[0];
    if (!winner) throw new Error('CONCURRENT_CREATE_DID_NOT_BIND');
    const loserToken = winner.creationToken === tokenA ? tokenB : tokenA;
    await expect(
      store.releaseNew(actor.tenantId, actor.riverUserId, conversationId, loserToken),
    ).resolves.toBe(false);
    await expect(store.findBinding(actor.tenantId, conversationId)).resolves.toEqual(winner);
  });

  it('locks before releasing an unbound Group scope and refuses an RC-bound scope', async () => {
    const unboundId = randomUUID();
    await pool.query('INSERT INTO leaf_foundation.conversations VALUES ($1,$2,$3,$4::jsonb)', [
      actor.tenantId,
      actor.riverUserId,
      unboundId,
      JSON.stringify({ type: 'single', groupIds: ['project-a'] }),
    ]);
    await expect(
      store.releaseUnboundNew(actor.tenantId, actor.riverUserId, unboundId),
    ).resolves.toBe(true);
    const unbound = await pool.query(
      'SELECT 1 FROM leaf_foundation.conversations WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3',
      [actor.tenantId, actor.riverUserId, unboundId],
    );
    expect(unbound.rowCount).toBe(0);

    const bound = await store.createNew(
      actor,
      'rc-a',
      1,
      randomUUID(),
      randomUUID(),
      'native-user-a',
    );
    if (!bound) throw new Error('SYNTHETIC_BINDING_NOT_CREATED');
    await expect(
      store.releaseUnboundNew(actor.tenantId, actor.riverUserId, bound.conversationId),
    ).resolves.toBe(false);
    await expect(store.findBinding(actor.tenantId, bound.conversationId)).resolves.toEqual(bound);
  });
});
