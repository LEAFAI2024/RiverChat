import { randomUUID, randomBytes } from 'node:crypto';
import express from 'express';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { LeafFoundation, hash } from '../foundation/service';
import { LeafLoginBridge } from '../login/bridge';
import type { LeafLoginClient } from '../login/client';
import type { LeafRuntimeOptions } from '../login/runtime';
import { LEAF_SESSION_COOKIE } from '../login/http';
import { LeafCommunityReadClient } from '../work/community-tools';
import { createCommunityContactsRuntime } from './runtime';
import { accessFixture } from '../foundation/fixtures';
import { CommunityContactsArchive } from './archive';
import { parseCommunityContacts } from './community';

const integration = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;
integration('Community archive with real foundation and a single pooled connection', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 1,
    connectionTimeoutMillis: 500,
    statement_timeout: 5000,
  });
  const owner = {
    tenantId: `contacts-scope-${randomUUID()}`,
    riverUserId: 'test-owner',
    leafUserId: '1',
    sessionId: randomBytes(32).toString('hex'),
  };
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (user, group) => accessFixture(user, group) },
  });
  const archive = new CommunityContactsArchive(pool);
  const bridge = new LeafLoginBridge({
    pool,
    foundation,
    loginClient: {} as LeafLoginClient,
    tenantId: owner.tenantId,
    encryptionKey: randomBytes(32),
    sessionTtlMs: 3600000,
    provisionUser: async () => {},
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.cookies = { [LEAF_SESSION_COOKIE]: req.get('x-test-cookie') };
    next();
  });
  const native = {
    env: { LEAF_WORK_MCP_URL: 'https://example.test/pms/mcp/ai-tools' },
    requireAuth: ((_req, _res, next) => next()) as RequestHandler,
    isLeafUser: () => true,
    getNativeUserId: () => owner.riverUserId,
    reportFailure: jest.fn(),
  } as unknown as LeafRuntimeOptions;
  app.use(
    '/contacts',
    createCommunityContactsRuntime({
      pool,
      ready: Promise.resolve(),
      foundation,
      bridge,
      native,
      publicOrigin: 'http://localhost:33090',
    }),
  );
  const scope = {
    type: 'single' as const,
    groupIds: ['764'],
    permission: { moduleCode: 'MODULE__PMS', capability: 'read' as const },
  };
  const snapshot = parseCommunityContacts(
    {
      sourceTool: 'get_users_by_group',
      groupId: '764',
      sourceReadAt: new Date().toISOString(),
      completeness: 'bounded_source_response',
      limit: 200,
      content: [JSON.stringify([{ id_user: 7, roles: [] }])],
    },
    '764',
  );
  beforeAll(async () => {
    const actual = (await pool.query('SELECT current_database() AS db,current_user AS role'))
      .rows[0];
    if (actual.db !== 'leaf_foundation_test' || actual.role !== 'leaf_test')
      throw Error('TEST_DB_MISMATCH');
    await bridge.bootstrap();
    await archive.bootstrap();
    await foundation.bindSession(
      owner,
      {
        leafUserId: '1',
        email: 'scope@example.test',
        name: '',
        memberships: [
          { groupId: '764', name: 'Synthetic group', roles: ['ROLE_COMMUNITY_MANAGER'] },
        ],
      },
      new Date(Date.now() + 3600000),
    );
    await foundation.refresh(owner, 'login', { requestId: randomUUID() });
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings(tenant_id,leaf_user_id,river_user_id) VALUES($1,$2,$3)',
      [owner.tenantId, owner.leafUserId, owner.riverUserId],
    );
    // Synthetic stored session for real context SQL; this test never decrypts or performs login.
    await pool.query(
      `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,expires_at,last_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())`,
      [
        owner.tenantId,
        owner.riverUserId,
        owner.leafUserId,
        hash(owner.sessionId),
        'synthetic-unused-protected-session',
        new Date(Date.now() + 3600000),
      ],
    );
  });
  afterAll(async () => {
    await pool.query(
      'DELETE FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [owner.tenantId],
    );
    await pool.query('DELETE FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1', [
      owner.tenantId,
    ]);
    await pool.query('DELETE FROM leaf_foundation.login_bindings WHERE tenant_id=$1', [
      owner.tenantId,
    ]);
    for (const table of [
      'audits',
      'jobs',
      'rooms',
      'scopes',
      'snapshots',
      'memberships',
      'sessions',
      'identities',
    ]) {
      await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, [owner.tenantId]);
    }
    await pool.end();
  });
  test('save and local read reuse the acquired transaction rather than acquiring another', async () => {
    const authorize = async (client: Parameters<typeof foundation.createScope>[2]) => {
      await foundation.createScope(owner, scope, client);
    };
    expect(await archive.save(owner, snapshot, authorize)).toEqual(snapshot);
    expect(await archive.read(owner, '764', authorize)).toEqual(snapshot);
  });
  test('caller rollback also removes the scope created on that connection', async () => {
    const client = await pool.connect();
    let scopeId: string;
    try {
      await client.query('BEGIN');
      scopeId = (await foundation.createScope(owner, scope, client)).scopeId;
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(
      (
        await pool.query(
          'SELECT scope_id FROM leaf_foundation.scopes WHERE tenant_id=$1 AND scope_id=$2',
          [owner.tenantId, scopeId!],
        )
      ).rowCount,
    ).toBe(0);
  });
  test('actual factory local GET and concurrent GETs complete with max=1 and real bridge/scope SQL', async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        request(app).get('/contacts/groups/764').set('x-test-cookie', owner.sessionId),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    expect(results.every((result) => result.body.items[0].leafUserId === '7')).toBe(true);
  });
  test('actual factory POST sync reuses transaction and real bridge; only MCP response is synthetic', async () => {
    const call = jest.spyOn(LeafCommunityReadClient.prototype, 'call').mockResolvedValue({
      sourceTool: 'get_users_by_group',
      groupId: '764',
      sourceReadAt: new Date().toISOString(),
      completeness: 'bounded_source_response',
      limit: 200,
      content: [JSON.stringify([{ id_user: 7, roles: [] }])],
    });
    try {
      const result = await request(app)
        .post('/contacts/groups/764/sync')
        .set('x-test-cookie', owner.sessionId)
        .set('origin', 'http://localhost:33090')
        .send({});
      expect(result.status).toBe(200);
      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenCalledWith('leaf_get_group_users', { groupId: '764', limit: 200 });
    } finally {
      call.mockRestore();
    }
  });
  test('actual bridge rejects a stale cookie without returning saved contacts', async () => {
    const result = await request(app)
      .get('/contacts/groups/764')
      .set('x-test-cookie', '0'.repeat(64));
    expect(result.status).toBe(401);
    expect(result.body.error_code).toBe('SESSION_INVALID');
    expect(result.body.items).toBeUndefined();
  });
  test('revoked membership rejects the archive operation without overwriting its snapshot', async () => {
    const before = (
      await pool.query(
        'SELECT snapshot FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
        [owner.tenantId],
      )
    ).rows[0].snapshot;
    await pool.query(
      'UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
      [owner.tenantId],
    );
    await expect(
      archive.save(
        owner,
        { ...snapshot, sourceReadAt: new Date(Date.now() + 1000).toISOString() },
        async (client) => {
          await foundation.createScope(owner, scope, client);
        },
      ),
    ).rejects.toMatchObject({ code: 'GROUP_NOT_AUTHORIZED' });
    const stored = (
      await pool.query(
        'SELECT snapshot FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
        [owner.tenantId],
      )
    ).rows[0];
    expect(stored.snapshot).toEqual(before);
    const result = await request(app)
      .get('/contacts/groups/764')
      .set('x-test-cookie', owner.sessionId);
    expect(result.status).toBe(403);
    expect(result.body.items).toBeUndefined();
  });
});
