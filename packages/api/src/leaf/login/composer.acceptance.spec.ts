import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import type { LeafComposerTarget, LeafComposerState } from 'librechat-data-provider';
import type { AuthContext, MembershipVerifiedIdentity } from '../foundation/types';
import { accessFixture } from '../foundation/fixtures';
import { LeafFoundation } from '../foundation/service';
import { LeafConversationStore } from './conversations';
import { LeafComposerStore } from './composer';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { LeafDraftStore } from './drafts';
import { createLeafRouter, LEAF_SESSION_COOKIE } from './http';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const compiled: {
  LeafFoundation: typeof LeafFoundation;
  LeafComposerStore: typeof LeafComposerStore;
  LeafLoginClient: typeof LeafLoginClient;
  LeafLoginBridge: typeof LeafLoginBridge;
  createLeafRouter: typeof createLeafRouter;
} | null = process.env.LEAF_TEST_API_ENTRY
  ? createRequire(__filename)(process.env.LEAF_TEST_API_ENTRY)
  : null;
const implementation = compiled
  ? {
      LeafFoundation: compiled.LeafFoundation,
      LeafComposerStore: compiled.LeafComposerStore,
      LeafLoginClient: compiled.LeafLoginClient,
      LeafLoginBridge: compiled.LeafLoginBridge,
      createLeafRouter: compiled.createLeafRouter,
    }
  : { LeafFoundation, LeafComposerStore, LeafLoginClient, LeafLoginBridge, createLeafRouter };
for (const [name, exported] of Object.entries(implementation)) {
  if (typeof exported !== 'function') throw new Error(`COMPOSER_TEST_EXPORT_MISSING:${name}`);
}

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('personal composer persistence in dedicated real PostgreSQL', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const replicaPool = new Pool({ connectionString: testDatabaseURL });
  const foundation = new implementation.LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (user, group) => accessFixture(user, group) },
  });
  const ownedFiles = async (user: string, ids: string[]) =>
    ids.filter((id) => id === (user === 'native-a' ? 'synthetic-owned-a' : 'synthetic-owned-b'));
  const store = new implementation.LeafComposerStore(pool, ownedFiles);
  const replica = new implementation.LeafComposerStore(replicaPool, ownedFiles);
  const conversations = new LeafConversationStore(pool, foundation);
  let owner: AuthContext;
  let other: AuthContext;
  const target: LeafComposerTarget = {
    room: { type: 'single', groupIds: ['1'] },
    slot: { kind: 'new', index: 0 },
  };
  const state: LeafComposerState = {
    text: 'Synthetic draft content',
    files: { fileIds: [], pendingPastes: {} },
  };
  const identity = (id: string): MembershipVerifiedIdentity => ({
    leafUserId: id,
    name: '',
    email: 'composer-fixture@example.org',
    memberships: [
      { groupId: '1', name: 'One', roles: [] },
      { groupId: '2', name: 'Two', roles: [] },
    ],
  });
  const save = (payload = state, scope = target, expectedRevision = 0) =>
    store.save(owner, { ...scope, operationId: randomUUID(), expectedRevision, state: payload });

  beforeAll(async () => {
    await foundation.bootstrap();
    await conversations.bootstrap();
    await store.bootstrap();
    // The shared cleanup below revokes bridge sessions for every fixture tenant.
    // Bootstrap that table before the HTTP test creates its first bridge session.
    const schemaBridge = new implementation.LeafLoginBridge({
      pool,
      foundation,
      tenantId: 'composer-acceptance-schema',
      encryptionKey: Buffer.alloc(32, 5),
      sessionTtlMs: 86400000,
      loginClient: new implementation.LeafLoginClient({
        baseUrl: 'http://127.0.0.1/synthetic-login/',
        getAppSecret: () => 'synthetic-app-secret',
      }),
      provisionUser: async () => undefined,
    });
    await schemaBridge.bootstrap();
  });
  beforeEach(async () => {
    owner = {
      tenantId: `composer-acceptance-${randomUUID()}`,
      riverUserId: 'native-a',
      leafUserId: '51',
      sessionId: randomUUID(),
    };
    other = { ...owner, riverUserId: 'native-b', leafUserId: '52', sessionId: randomUUID() };
    const expires = new Date(Date.now() + 86400000);
    for (const user of [owner, other]) {
      await foundation.bindSession(user, identity(user.leafUserId), expires);
      const refreshed = await foundation.refresh(user, 'login', { requestId: randomUUID() });
      if (!refreshed.success) throw new Error('COMPOSER_FIXTURE_REFRESH_FAILED');
    }
  });
  afterEach(async () => {
    await pool.query(
      'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND revoked_at IS NULL',
      [owner.tenantId],
    );
    await pool.query(
      "UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp(),protected_session='' WHERE tenant_id=$1 AND revoked_at IS NULL",
      [owner.tenantId],
    );
  });
  afterAll(async () => {
    await replicaPool.end();
    await pool.end();
  });

  it('separates A/B records and retains A cloud data across logout and a new verified A session', async () => {
    await save();
    expect(await store.list(other)).toEqual([]);
    await foundation.logout(owner);
    await expect(store.list(owner)).rejects.toThrow('SESSION_INVALID');
    const returning = { ...owner, sessionId: randomUUID() };
    await foundation.bindSession(returning, identity('51'), new Date(Date.now() + 86400000));
    expect((await store.list(returning))[0].state.text).toBe(state.text);
    await foundation.logout(returning);
  });

  it('stores complete text, pending paste and explicitly local upload correlation metadata', async () => {
    const pending: LeafComposerState = {
      text: '',
      files: {
        fileIds: ['synthetic-paste', 'synthetic-upload'],
        pendingPastes: { 'synthetic-paste': { text: 'Synthetic paste', selectionStart: 0 } },
        pendingUploadIds: ['synthetic-upload'],
      },
    };
    const ack = await save(pending);
    expect(ack.records[0].state).toEqual(pending);
    expect((await store.list(owner))[0].state).toEqual(pending);
  });

  it('replays an exact operation ACK and rejects altered payload reuse without changing the row', async () => {
    const mutation = { ...target, operationId: randomUUID(), expectedRevision: 0, state };
    const first = await store.save(owner, mutation);
    expect(await replica.save(owner, mutation)).toEqual(first);
    await expect(
      store.save(owner, { ...mutation, state: { ...state, text: 'Different payload' } }),
    ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    expect((await store.list(owner))[0].revision).toBe(1);
  });

  it('admits one of two independent-pool CAS writes instead of silently overwriting the winner', async () => {
    const results = await Promise.allSettled([
      save(),
      replica.save(owner, {
        ...target,
        operationId: randomUUID(),
        expectedRevision: 0,
        state: { ...state, text: 'Synthetic replica contender' },
      }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason.message).toBe(
      'COMPOSER_REVISION_CONFLICT',
    );
    expect((await store.list(owner))[0].revision).toBe(1);
  });

  it('keeps simultaneous browser-tab drafts independent while retaining same-tab revision checks', async () => {
    const tabOne = { ...target, clientId: 'tab-one' };
    const tabTwo = { ...target, clientId: 'tab-two' };
    const [first, second] = await Promise.all([
      store.save(owner, {
        ...tabOne,
        operationId: randomUUID(),
        expectedRevision: 0,
        state: { ...state, text: 'Synthetic tab one draft' },
      }),
      replica.save(owner, {
        ...tabTwo,
        operationId: randomUUID(),
        expectedRevision: 0,
        state: { ...state, text: 'Synthetic tab two draft' },
      }),
    ]);

    expect(first.records[0]).toMatchObject({ clientId: 'tab-one', revision: 1 });
    expect(second.records[0]).toMatchObject({ clientId: 'tab-two', revision: 1 });
    expect(await store.list(owner)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clientId: 'tab-one',
          state: expect.objectContaining({ text: 'Synthetic tab one draft' }),
        }),
        expect.objectContaining({
          clientId: 'tab-two',
          state: expect.objectContaining({ text: 'Synthetic tab two draft' }),
        }),
      ]),
    );
    await expect(
      store.save(owner, {
        ...tabOne,
        operationId: randomUUID(),
        expectedRevision: 0,
        state,
      }),
    ).rejects.toThrow('COMPOSER_REVISION_CONFLICT');
  });

  it('moves pending to its owned immutable conversation atomically and clears source at a new revision', async () => {
    const pending: LeafComposerTarget = { room: target.room, slot: { kind: 'pending', index: 0 } };
    await save(state, pending);
    const id = randomUUID();
    await conversations.capture(owner, id, true, target.room);
    const destination: LeafComposerTarget = {
      room: target.room,
      slot: { kind: 'conversation', id },
    };
    const move = {
      operationId: randomUUID(),
      from: { ...pending, expectedRevision: 1 },
      to: { ...destination, expectedRevision: 0 },
    };
    const ack = await store.move(owner, move);
    expect(ack.records.map((record) => record.revision)).toEqual([2, 1]);
    expect(ack.records[0].state.text).toBe('');
    expect(ack.records[1].state).toEqual(state);
    expect(await replica.move(owner, move)).toEqual(ack);
    await expect(save(state, pending, 1)).rejects.toThrow('COMPOSER_REVISION_CONFLICT');
  });

  it('preserves the source after a destination revision conflict', async () => {
    const id = randomUUID();
    await conversations.capture(owner, id, true, target.room);
    const destination: LeafComposerTarget = {
      room: target.room,
      slot: { kind: 'conversation', id },
    };
    await save();
    await save({ ...state, text: 'Synthetic existing destination' }, destination);
    await expect(
      store.move(owner, {
        operationId: randomUUID(),
        from: { ...target, expectedRevision: 1 },
        to: { ...destination, expectedRevision: 0 },
      }),
    ).rejects.toThrow('COMPOSER_REVISION_CONFLICT');
    expect((await store.list(owner)).find((record) => record.slot.kind === 'new')?.state).toEqual(
      state,
    );
  });

  it('does not accept an unbound or differently scoped durable conversation', async () => {
    const id = randomUUID();
    const destination: LeafComposerTarget = {
      room: target.room,
      slot: { kind: 'conversation', id },
    };
    await expect(save(state, destination)).rejects.toThrow('CONVERSATION_UNSCOPED');
    await conversations.capture(owner, id, true, { type: 'single', groupIds: ['2'] });
    await expect(save(state, destination)).rejects.toThrow('CONVERSATION_SCOPE_CONFLICT');
  });

  it('rejects durable files not owned by the authenticated native account before ACK', async () => {
    const foreign: LeafComposerState = {
      ...state,
      files: { fileIds: ['synthetic-owned-b'], pendingPastes: {} },
    };
    await expect(save(foreign)).rejects.toThrow('COMPOSER_FILE_NOT_OWNED');
    expect(await store.list(owner)).toEqual([]);
    const owned: LeafComposerState = {
      ...state,
      files: { fileIds: ['synthetic-owned-a'], pendingPastes: {} },
    };
    expect((await save(owned)).records[0].state).toEqual(owned);
  });

  it('rejects a session that expires during durable file lookup without persisting a record or ACK', async () => {
    await pool.query(
      "UPDATE leaf_foundation.sessions SET expires_at=clock_timestamp()+interval '1 second' WHERE tenant_id=$1 AND river_user_id=$2",
      [owner.tenantId, owner.riverUserId],
    );
    const delayed = new implementation.LeafComposerStore(pool, async (user, ids) => {
      await replicaPool.query('SELECT pg_sleep(1.1)');
      return ownedFiles(user, ids);
    });
    const mutation = {
      ...target,
      operationId: randomUUID(),
      expectedRevision: 0,
      state: { ...state, files: { fileIds: ['synthetic-owned-a'], pendingPastes: {} } },
    };
    await expect(delayed.save(owner, mutation)).rejects.toThrow('SESSION_INVALID');
    const records = await pool.query(
      'SELECT 1 FROM leaf_foundation.composer_records WHERE tenant_id=$1 AND river_user_id=$2',
      [owner.tenantId, owner.riverUserId],
    );
    const operations = await pool.query(
      'SELECT 1 FROM leaf_foundation.composer_operations WHERE tenant_id=$1 AND river_user_id=$2',
      [owner.tenantId, owner.riverUserId],
    );
    expect(records.rows).toEqual([]);
    expect(operations.rows).toEqual([]);
  });

  it('does not silently shrink an aggregate composer after one required membership is removed', async () => {
    const aggregate: LeafComposerTarget = {
      ...target,
      room: { type: 'all-group', groupIds: ['2', '1'] },
    };
    await save(state, aggregate);
    await foundation.bindSession(
      owner,
      { ...identity('51'), memberships: [identity('51').memberships[0]] },
      new Date(Date.now() + 86400000),
    );
    await expect(save(state, aggregate, 1)).rejects.toThrow('COMPOSER_SCOPE_NOT_AUTHORIZED');
    expect(await store.list(owner)).toEqual([]);
    const persisted = await pool.query<{ target: { room: { groupIds: string[] } } }>(
      'SELECT target FROM leaf_foundation.composer_records WHERE tenant_id=$1 AND river_user_id=$2',
      [owner.tenantId, owner.riverUserId],
    );
    expect(persisted.rows[0].target.room.groupIds).toEqual(['1', '2']);
  });

  it('keeps a versioned empty clear so a delayed older save cannot resurrect text', async () => {
    await save();
    const empty: LeafComposerState = { text: '', files: { fileIds: [], pendingPastes: {} } };
    expect((await save(empty, target, 1)).records[0].revision).toBe(2);
    await expect(save(state, target, 1)).rejects.toThrow('COMPOSER_REVISION_CONFLICT');
    expect((await store.list(owner))[0].state).toEqual(empty);
  });

  it('executes actual HTTP routes with real bridge/PG binding, origin rejection and CAS failure responses', async () => {
    let sourceId = '61';
    const bridge = new implementation.LeafLoginBridge({
      pool,
      foundation,
      tenantId: owner.tenantId,
      encryptionKey: Buffer.alloc(32, 5),
      sessionTtlMs: 86400000,
      loginClient: new implementation.LeafLoginClient({
        baseUrl: 'http://127.0.0.1/synthetic-login/',
        getAppSecret: () => 'synthetic-app-secret',
        fetchImpl: Object.assign(
          async (url: Parameters<typeof fetch>[0]) =>
            new Response(
              JSON.stringify(
                String(url).endsWith('user/group')
                  ? { status_code: 1, group: [{ id_group: '1', group_name: 'One' }] }
                  : {
                      status_code: 1,
                      id_user: sourceId,
                      user_email: 'http-fixture@example.org',
                      user_name: '',
                      user_fullname: '',
                      user_role_codes: [],
                      session_token: 'synthetic-opaque-token',
                    },
              ),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          {
            preconnect: () => {
              throw new Error('UNEXPECTED_FIXTURE_PRECONNECT');
            },
          },
        ),
      }),
      provisionUser: async () => undefined,
    });
    await bridge.bootstrap();
    const a = await bridge.login('http-fixture@example.org', 'synthetic-password');
    const aContext = await bridge.context(a.riverUserId, a.sessionId);
    const aRefresh = await bridge.refresh(aContext, 'login', randomUUID());
    if (!aRefresh.success) throw new Error('COMPOSER_HTTP_FIXTURE_REFRESH_FAILED');
    sourceId = '62';
    const b = await bridge.login('http-fixture@example.org', 'synthetic-password');
    const bContext = await bridge.context(b.riverUserId, b.sessionId);
    const bRefresh = await bridge.refresh(bContext, 'login', randomUUID());
    if (!bRefresh.success) throw new Error('COMPOSER_HTTP_FIXTURE_REFRESH_FAILED');
    const origin = 'http://127.0.0.1';
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api/auth/leaf',
      implementation.createLeafRouter({
        foundation,
        bridge,
        conversations,
        drafts: new LeafDraftStore(pool, foundation),
        composer: store,
        ready: Promise.resolve(),
        loginReady: Promise.resolve(),
        publicOrigin: origin,
        secureCookies: false,
        requireAuth: (req, _res, next) => {
          // Fixture native authentication only; production JWT remains a separate gate.
          req.user = {
            id: req.get('synthetic-native-owner') === 'B' ? b.riverUserId : a.riverUserId,
          };
          next();
        },
        getNativeUserId: (req) =>
          req.get('synthetic-native-owner') === 'B' ? b.riverUserId : a.riverUserId,
        loginLimiter: (_req, _res, next) => next(),
        checkBan: (_req, _res, next) => next(),
        issueNativeSession: async () => undefined,
        reportFailure: () => undefined,
      }),
    );
    const cookie = `${LEAF_SESSION_COOKIE}=${a.sessionId}`;
    const mutation = { ...target, operationId: randomUUID(), expectedRevision: 0, state };
    const saved = await request(app)
      .post('/api/auth/leaf/composer')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send(mutation);
    if (saved.status !== 200) {
      throw new Error(`COMPOSER_HTTP_SAVE_FAILED:${String(saved.body.error_code ?? saved.status)}`);
    }
    expect(saved.body.records[0]).toMatchObject({ revision: 1, state });
    const fetched = await request(app).get('/api/auth/leaf/composer').set('Cookie', cookie);
    expect(fetched.status).toBe(200);
    expect(fetched.body[0].state).toEqual(state);
    expect((await request(app).get('/api/auth/leaf/composer')).status).toBe(401);
    const foreign = await request(app)
      .get('/api/auth/leaf/composer')
      .set('Cookie', cookie)
      .set('synthetic-native-owner', 'B');
    expect(foreign.status).toBe(401);
    const originDenied = await request(app)
      .post('/api/auth/leaf/composer')
      .set('Origin', 'https://foreign.invalid')
      .set('Cookie', cookie)
      .send(mutation);
    expect(originDenied.status).toBe(403);
    expect(originDenied.body.error_code).toBe('ORIGIN_REJECTED');
    const conflict = await request(app)
      .post('/api/auth/leaf/composer')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send({ ...mutation, operationId: randomUUID() });
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      success: false,
      error_code: 'COMPOSER_REVISION_CONFLICT',
      write_allowed: false,
    });
    const spoofed = await request(app)
      .post('/api/auth/leaf/composer')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send({ ...mutation, riverUserId: b.riverUserId });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body.error_code).toBe('COMPOSER_STATE_INVALID');
    await bridge.logout(await bridge.context(a.riverUserId, a.sessionId));
    expect((await request(app).get('/api/auth/leaf/composer').set('Cookie', cookie)).status).toBe(
      401,
    );
  });
});
