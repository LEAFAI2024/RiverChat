import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { ContactProfileReader } from './profiles';
import { createCommunityContactsRouter } from './directory';
import { FoundationError } from '../foundation/types';

const integration = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;
describe('Community Contacts admission cache headers', () => {
  test('marks unauthenticated and denied responses as non-cacheable', async () => {
    const app = express();
    app.use(
      '/contacts',
      createCommunityContactsRouter({
        pool: {} as Pool,
        publicOrigin: 'http://localhost:33090',
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) return void res.status(401).end();
          next();
        },
        async context(req) {
          return {
            tenantId: 'synthetic-tenant',
            riverUserId: req.get('x-test-user')!,
            leafUserId: 'synthetic-user',
            sessionId: 'synthetic-session',
          };
        },
        async authorize() {
          throw new FoundationError('PERMISSION_DENIED');
        },
        async readSource() {
          throw new Error('SOURCE_MUST_NOT_BE_CALLED');
        },
        reportFailure() {},
      }),
    );

    const unauthenticated = await request(app).get('/contacts/groups/764');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers['cache-control']).toBe('no-store');

    const denied = await request(app).get('/contacts/groups/764').set('x-test-user', 'synthetic');
    expect(denied.status).toBe(403);
    expect(denied.headers['cache-control']).toBe('no-store');
  });
});

describe('Community Wiki profile HTTP', () => {
  const owner = {
    tenantId: 'synthetic-tenant',
    riverUserId: 'synthetic-owner',
    leafUserId: '7',
    sessionId: 'synthetic-session',
  };
  const profile = {
    reference: {
      source: 'wiki' as const,
      scope: 'community' as const,
      groupId: '764',
      leafUserId: '7',
      path: 'User_Profile/user-7.md',
      sourceReadAt: '2026-10-08T01:00:00.000Z',
      sha1: 'a'.repeat(40),
      byteLength: 38,
    },
    markdown: '# User Profile\nVerified fixture content.',
  };

  function setup(
    input: {
      paths?: string[];
      failDiscovery?: FoundationError;
      currentOwner?: typeof owner;
      configured?: boolean;
    } = {},
  ) {
    const app = express();
    const discover = jest.fn(async () => input.paths ?? ['User_Profile/user-7.md']);
    const read = jest.fn(async () => profile);
    const context = jest
      .fn()
      .mockResolvedValueOnce(owner)
      .mockResolvedValue(input.currentOwner ?? owner);
    if (input.failDiscovery) discover.mockRejectedValue(input.failDiscovery);
    const reader = { discover, read } as unknown as ContactProfileReader;
    const createProfileReader = jest.fn(
      (_req: Request, _owner: AuthContext, _groupId: string) => reader,
    );
    app.use(
      '/contacts',
      createCommunityContactsRouter({
        pool: {} as Pool,
        publicOrigin: 'http://localhost:33090',
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) return void res.status(401).end();
          next();
        },
        context,
        async authorize() {
          throw new Error('PMS_DIRECTORY_AUTH_MUST_NOT_BE_REUSED_FOR_WIKI');
        },
        ...(input.configured === false ? {} : { createProfileReader }),
        async readSource() {
          throw new Error('PROFILE_REQUEST_MUST_NOT_READ_PMS_DIRECTORY');
        },
        reportFailure() {},
      }),
    );
    return { app, discover, read, createProfileReader, context };
  }

  test('reads only the exact discovered user path and rechecks the authenticated session', async () => {
    const { app, discover, read, context } = setup();
    const response = await request(app)
      .get('/contacts/groups/764/profiles/7')
      .set('x-test-user', 'owner')
      .expect(200);
    expect(response.body).toEqual(profile);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('User_Profile/user-7.md', '7');
    expect(context).toHaveBeenCalledTimes(2);
  });

  test('returns explicit not-found without attempting a guessed or undiscovered path', async () => {
    const { app, read } = setup({ paths: ['User_Profile/user-8.md'] });
    const response = await request(app)
      .get('/contacts/groups/764/profiles/7')
      .set('x-test-user', 'owner')
      .expect(404);
    expect(response.body.error_code).toBe('WIKI_PROFILE_NOT_FOUND');
    expect(response.body.markdown).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  test('does not return profile data if the authenticated identity changes during the read', async () => {
    const { app } = setup({
      currentOwner: { ...owner, sessionId: 'replaced-session' },
    });
    const response = await request(app)
      .get('/contacts/groups/764/profiles/7')
      .set('x-test-user', 'owner')
      .expect(401);
    expect(response.body.markdown).toBeUndefined();
  });

  test('requires authentication and fails closed when the profile adapter is not configured', async () => {
    const unconfigured = setup({ configured: false });
    await request(unconfigured.app).get('/contacts/groups/764/profiles/7').expect(401);
    const response = await request(unconfigured.app)
      .get('/contacts/groups/764/profiles/7')
      .set('x-test-user', 'owner')
      .expect(503);
    expect(response.body.error_code).toBe('WIKI_PROFILE_UNAVAILABLE');
    expect(unconfigured.discover).not.toHaveBeenCalled();
  });

  test('maps Wiki authorization denial to a non-cacheable forbidden response', async () => {
    const { app } = setup({ failDiscovery: new FoundationError('LEAF_FEATURE_DENIED') });
    const response = await request(app)
      .get('/contacts/groups/764/profiles/7')
      .set('x-test-user', 'owner')
      .expect(403);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.markdown).toBeUndefined();
  });
});

integration('Community Contacts HTTP with actual isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  });
  const origin = 'http://localhost:33090';
  let tenantId: string;
  let app: express.Express;
  let sourceCalls: number;
  let allowed: boolean;
  let sourceFails: boolean;
  let revokeDuringSource: boolean;
  beforeAll(async () => {
    const row = (await pool.query('SELECT current_database() AS db,current_user AS role')).rows[0];
    if (row.db !== 'leaf_foundation_test' || row.role !== 'leaf_test')
      throw Error('TEST_DB_MISMATCH');
  });
  beforeEach(() => {
    tenantId = 'contacts-directory-' + randomUUID();
    sourceCalls = 0;
    allowed = true;
    sourceFails = false;
    revokeDuringSource = false;
    app = express();
    app.use(express.json());
    app.use(
      '/contacts',
      createCommunityContactsRouter({
        pool,
        publicOrigin: origin,
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) {
            res.status(401).end();
            return;
          }
          next();
        },
        async context(req) {
          return {
            tenantId,
            riverUserId: req.get('x-test-user')!,
            leafUserId: '1',
            sessionId: 'test-session',
          };
        },
        async authorize(_req, _owner, groupId) {
          if (!allowed || groupId !== '764') throw new FoundationError('PERMISSION_DENIED');
        },
        async readSource(groupId) {
          sourceCalls++;
          if (sourceFails) throw new FoundationError('COMMUNITY_SOURCE_HTTP_FAILED');
          if (revokeDuringSource) allowed = false;
          return {
            sourceTool: 'get_users_by_group',
            groupId,
            sourceReadAt: new Date().toISOString(),
            completeness: 'bounded_source_response',
            limit: 200,
            content: [
              JSON.stringify([
                {
                  id_user: 7,
                  legalname: 'Synthetic directory contact',
                  phonenumber: null,
                  roles: [{ id_role: 2, role_name: 'Synthetic role' }],
                },
              ]),
            ],
          };
        },
        reportFailure() {},
      }),
    );
  });
  const sync = (user = 'owner') =>
    request(app)
      .post('/contacts/groups/764/sync')
      .set('x-test-user', user)
      .set('origin', origin)
      .send({});
  const read = (user = 'owner') =>
    request(app).get('/contacts/groups/764').set('x-test-user', user);
  test('requires native authentication', async () => {
    expect((await request(app).get('/contacts/groups/764')).status).toBe(401);
    expect(sourceCalls).toBe(0);
  });
  test('missing local snapshot is explicit and does not call the remote', async () => {
    const result = await read();
    expect(result.status).toBe(404);
    expect(result.body.error_code).toBe('CONTACTS_COMMUNITY_NOT_FOUND');
    expect(sourceCalls).toBe(0);
  });
  test('sync persists source provenance; subsequent GET stays local', async () => {
    const synced = await sync();
    expect(synced.status).toBe(200);
    expect(synced.body.coverage).toBe('bounded_source_response');
    expect(synced.body.items[0].leafUserId).toBe('7');
    expect(synced.body.items[0].phone).toBeUndefined();
    const local = await read();
    expect(local.status).toBe(200);
    expect(local.body).toEqual(synced.body);
    expect(sourceCalls).toBe(1);
  });
  test('owner isolation prevents reading another user snapshot', async () => {
    await sync();
    expect((await read('other')).status).toBe(404);
  });
  test('permission is checked before source call and again for local reads', async () => {
    await sync();
    allowed = false;
    expect((await sync()).status).toBe(403);
    expect((await read()).status).toBe(403);
    expect(sourceCalls).toBe(1);
  });
  test('source failure does not return a previously saved snapshot as sync success', async () => {
    await sync();
    sourceFails = true;
    const result = await sync();
    expect(result.status).toBe(503);
    expect(result.body.success).toBe(false);
    expect(result.body.items).toBeUndefined();
  });
  test('revocation while source is running prevents persistence', async () => {
    revokeDuringSource = true;
    expect((await sync()).status).toBe(403);
    allowed = true;
    expect((await read()).status).toBe(404);
  });
  test('rejects foreign origin, unknown query and untrusted body', async () => {
    const badOrigin = await request(app)
      .post('/contacts/groups/764/sync')
      .set('x-test-user', 'owner')
      .set('origin', 'http://untrusted.invalid')
      .send({});
    expect(badOrigin.status).toBe(403);
    expect(
      (await request(app).get('/contacts/groups/764?groupId=765').set('x-test-user', 'owner'))
        .status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/contacts/groups/764/sync')
          .set('x-test-user', 'owner')
          .set('origin', origin)
          .send({ items: [] })
      ).status,
    ).toBe(400);
    expect(sourceCalls).toBe(0);
  });
  afterEach(async () => {
    // Exact test-owned scope only; never clear a whole shared table.
    await pool.query(
      'DELETE FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [tenantId],
    );
  });
  afterAll(async () => {
    await pool.end();
  });
});
