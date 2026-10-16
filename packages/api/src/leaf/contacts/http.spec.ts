import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WhatsAppBinding } from '../whatsapp/types';
import { canonicalWhatsAppSource } from '../whatsapp/bindings';
import { WhatsAppStore } from '../whatsapp/store';
import { FoundationError } from '../foundation/types';
import { createContactsRouter } from './http';

const integration = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;

describe('Contacts API cache headers', () => {
  test('sets no-store before authentication can return 401', async () => {
    const app = express();
    app.use(
      '/contacts',
      createContactsRouter({
        pool: {} as Pool,
        publicOrigin: 'http://localhost:33090',
        requireAuth(_req, res) {
          res.status(401).end();
        },
        async context() {
          throw new Error('authentication must stop before context lookup');
        },
        async resolveBindings() {
          throw new Error('authentication must stop before binding lookup');
        },
        async authorizeWrite() {
          throw new Error('authentication must stop before write authorization');
        },
        reportFailure() {
          throw new Error('authentication must stop before failure reporting');
        },
      }),
    );

    const response = await request(app)
      .get('/contacts/accounts/account/contacts/person/interactions')
      .expect(401);

    expect(response.headers['cache-control']).toBe('no-store');
  });
});

integration('Contacts API with actual isolated PostgreSQL and SQLite', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 4,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  });
  const store = new WhatsAppStore(pool);
  const jid = '60111111111@s.whatsapp.net';
  const origin = 'http://localhost:33090';
  let verified = false;
  let directory: string;
  let source: DatabaseSync;
  let binding: WhatsAppBinding;
  let currentBindings: WhatsAppBinding[];
  let app: express.Express;
  let checks: number;
  let revokeAt: number | undefined;
  let removeAt: number | undefined;
  let bindingChangeAt: number | undefined;
  let denyWrite: boolean;
  let writeChecks: number;
  const failures: string[] = [];

  beforeAll(async () => {
    const actual = (await pool.query('SELECT current_database() AS database,current_user AS role'))
      .rows[0];
    if (actual?.database !== 'leaf_foundation_test' || actual.role !== 'leaf_test')
      throw new Error('CONTACTS_TEST_DATABASE_MISMATCH');
    verified = true;
    await store.bootstrap();
  });
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-contacts-api-'));
    source = new DatabaseSync(join(directory, 'wacli.db'));
    source.exec(`CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
      full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
    source
      .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
      .run(jid, 'Synthetic source name', 1791252000);
    binding = {
      tenantId: `contacts-api-${randomUUID()}`,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Synthetic Contacts API',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    await store.ensureAccount(binding, 'off');
    await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
    currentBindings = [binding];
    checks = 0;
    writeChecks = 0;
    revokeAt = undefined;
    removeAt = undefined;
    bindingChangeAt = undefined;
    denyWrite = false;
    failures.length = 0;
    app = express();
    app.use(express.json());
    app.use(
      '/contacts',
      createContactsRouter({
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
          checks += 1;
          if (checks === removeAt) source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
          if (checks === bindingChangeAt)
            currentBindings = [{ ...binding, storePath: join(directory, 'replaced-source') }];
          if (checks === revokeAt) throw new FoundationError('SESSION_INVALID');
          return { tenantId: binding.tenantId, riverUserId: req.get('x-test-user')! };
        },
        resolveBindings: async () => currentBindings,
        async authorizeWrite() {
          writeChecks += 1;
          if (denyWrite) throw new FoundationError('SESSION_INVALID');
        },
        reportFailure: (code) => {
          failures.push(code);
        },
      }),
    );
  });
  afterEach(async () => {
    if (verified && binding) {
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [binding.tenantId, binding.riverUserId, binding.accountId],
      );
      const rows = (
        await pool.query(
          `SELECT
        (SELECT count(*) FROM leaf_contacts.contacts WHERE tenant_id=$1)::int AS contacts,
        (SELECT count(*) FROM leaf_contacts.interactions WHERE tenant_id=$1)::int AS interactions`,
          [binding.tenantId],
        )
      ).rows[0];
      if (rows.contacts !== 0 || rows.interactions !== 0)
        throw new Error('CONTACTS_TEST_CLEANUP_FAILED');
    }
    source?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  afterAll(async () => pool.end());
  const path = (suffix: string, accountId = binding.accountId, contact = jid) =>
    `/contacts/accounts/${accountId}/contacts/${encodeURIComponent(contact)}/${suffix}`;
  const resolve = (user = binding.riverUserId) =>
    request(app).post(path('resolve')).set('origin', origin).set('x-test-user', user).send({});
  const count = async (table: 'contacts' | 'interactions') =>
    (
      await pool.query(
        `SELECT count(*)::int AS total FROM leaf_contacts.${table} WHERE tenant_id=$1`,
        [binding.tenantId],
      )
    ).rows[0].total;
  const capture = async () =>
    store.capture(binding, binding.accountId, {
      messages: [
        {
          id: 'message-one',
          chatId: jid,
          timestamp: '2026-10-07T01:02:03Z',
          fromMe: false,
          text: 'Synthetic private content must not be copied.',
        },
      ],
      removals: [],
      sourceCursor: 1,
    });

  test('resolves a stable source link across requests without duplicating source data', async () => {
    const first = await resolve().expect(200);
    const second = await resolve().expect(200);
    expect(second.body).toEqual(first.body);
    expect(first.body).toMatchObject({ accountId: binding.accountId, jid, source: 'whatsapp' });
    expect(first.body.contactId).toMatch(/^[a-f0-9-]{36}$/);
    expect(JSON.stringify(first.body)).not.toContain('Synthetic source name');
    expect(await count('contacts')).toBe(1);
    expect(writeChecks).toBe(4);
    expect(first.headers['cache-control']).toBe('no-store');
  });
  test('requires native authentication before source or database access', async () => {
    const response = await request(app)
      .post(path('resolve'))
      .set('origin', origin)
      .send({})
      .expect(401);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(checks).toBe(0);
  });
  test.each([undefined, 'http://other.invalid'])(
    'rejects a write from origin %j',
    async (value) => {
      const req = request(app)
        .post(path('resolve'))
        .set('x-test-user', binding.riverUserId)
        .send({});
      if (value) req.set('origin', value);
      expect((await req.expect(403)).body.error_code).toBe('ORIGIN_REJECTED');
      expect(checks).toBe(0);
    },
  );
  test('foreign owner cannot resolve a contact', async () => {
    expect((await resolve('foreign-owner').expect(404)).body.error_code).toBe(
      'WHATSAPP_ACCOUNT_NOT_FOUND',
    );
    expect(writeChecks).toBe(0);
  });
  test.each(['not-uuid', randomUUID()])('rejects unknown account %j', async (accountId) => {
    await request(app)
      .post(path('resolve', accountId))
      .set('origin', origin)
      .set('x-test-user', binding.riverUserId)
      .send({})
      .expect(404);
    expect(writeChecks).toBe(0);
  });
  test('does not trust supplied source names, IDs or phone numbers', async () => {
    const result = await request(app)
      .post(path('resolve'))
      .set('origin', origin)
      .set('x-test-user', binding.riverUserId)
      .send({ full_name: 'Invented', contactId: randomUUID() })
      .expect(400);
    expect(result.body.error_code).toBe('CONTACTS_REQUEST_INVALID');
    expect(await count('contacts')).toBe(0);
  });
  test('unregistered source link is not replaced with a successful empty history', async () => {
    const result = await request(app)
      .get(path('interactions'))
      .set('x-test-user', binding.riverUserId)
      .expect(404);
    expect(result.body.error_code).toBe('CONTACTS_SOURCE_LINK_NOT_FOUND');
  });
  test('records and reads captured-message references without private bodies', async () => {
    await resolve().expect(200);
    await capture();
    const recorded = await request(app)
      .post(path('interactions'))
      .set('origin', origin)
      .set('x-test-user', binding.riverUserId)
      .send({ messageId: 'message-one' })
      .expect(200);
    const page = await request(app)
      .get(path('interactions'))
      .set('x-test-user', binding.riverUserId)
      .expect(200);
    expect(page.body.items).toEqual([recorded.body]);
    expect(page.body.nextCursor).toBeNull();
    expect(JSON.stringify(page.body)).not.toContain('Synthetic private content');
    expect(await count('interactions')).toBe(1);
  });
  test('missing source message cannot be recorded', async () => {
    await resolve().expect(200);
    const result = await request(app)
      .post(path('interactions'))
      .set('origin', origin)
      .set('x-test-user', binding.riverUserId)
      .send({ messageId: 'not-captured' })
      .expect(404);
    expect(result.body.error_code).toBe('CONTACTS_MESSAGE_SOURCE_MISSING');
    expect(await count('interactions')).toBe(0);
  });
  test.each([2, 3])(
    'session invalidation at context check %i rolls back resolution',
    async (at) => {
      revokeAt = at;
      const result = await resolve().expect(401);
      expect(result.body.error_code).toBe('SESSION_INVALID');
      expect(await count('contacts')).toBe(0);
    },
  );
  test.each([2, 3])('source removal at context check %i rolls back resolution', async (at) => {
    removeAt = at;
    const result = await resolve().expect(404);
    expect(result.body.error_code).toBe('WHATSAPP_CONTACT_NOT_FOUND');
    expect(await count('contacts')).toBe(0);
  });
  test.each([2, 3])('binding replacement at context check %i rolls back resolution', async (at) => {
    const replacement = join(directory, 'replaced-source');
    mkdirSync(replacement);
    const replacementDatabase = new DatabaseSync(join(replacement, 'wacli.db'));
    replacementDatabase.close();
    bindingChangeAt = at;
    const result = await resolve().expect(409);
    expect(result.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
    expect(await count('contacts')).toBe(0);
  });
  test('unavailable replacement source rejects the write without substituting the old source', async () => {
    bindingChangeAt = 2;
    const result = await resolve().expect(503);
    expect(result.body.error_code).toBe('WHATSAPP_SOURCE_UNAVAILABLE');
    expect(await count('contacts')).toBe(0);
  });
  test('does not turn denied write authorization into a persisted contact', async () => {
    denyWrite = true;
    expect((await resolve().expect(401)).body.error_code).toBe('SESSION_INVALID');
    expect(await count('contacts')).toBe(0);
  });
  test.each([2, 3])(
    'history read fails closed after session revocation at check %i',
    async (at) => {
      await resolve().expect(200);
      checks = 0;
      revokeAt = at;
      const result = await request(app)
        .get(path('interactions'))
        .set('x-test-user', binding.riverUserId)
        .expect(401);
      expect(result.body.error_code).toBe('SESSION_INVALID');
      expect(result.body.items).toBeUndefined();
    },
  );
  test.each(['?cursor=a&cursor=b', '?cursor[x]=a', '?other=a'])(
    'rejects malformed query %s',
    async (query) => {
      await request(app)
        .get(path('interactions') + query)
        .set('x-test-user', binding.riverUserId)
        .expect(400);
      expect(checks).toBe(0);
    },
  );
});
