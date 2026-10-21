import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import type { WhatsAppBinding } from './types';
import { canonicalWhatsAppSource } from './bindings';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration(
  'native WhatsApp group HTTP on real PostgreSQL and SQLite with synthetic auth only',
  () => {
    const pool = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 3,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
    });
    const store = new WhatsAppStore(pool);
    const tenantId = `whatsapp-group-http-${randomUUID()}`;
    const jid = '120363001001@g.us';
    const hidden = '120363002002@g.us';
    const member = '60111111111@s.whatsapp.net';
    const origin = 'http://localhost:33090';
    let directory: string;
    let database: DatabaseSync;
    let binding: WhatsAppBinding;
    let sibling: WhatsAppBinding;
    let app: express.Express;
    let verified = false;
    const reported: string[] = [];
    const accounts: WhatsAppBinding[] = [];
    const route = (suffix: string, accountId = binding.accountId) =>
      `/whatsapp/accounts/${accountId}${suffix}`;
    const get = (
      suffix: string,
      user = binding.riverUserId,
      tenant = tenantId,
      accountId = binding.accountId,
    ) =>
      request(app)
        .get(route(suffix, accountId))
        .set('x-test-user', user)
        .set('x-test-tenant', tenant);

    beforeAll(async () => {
      const check = await pool.query<{ database: string; role: string }>(
        'SELECT current_database() AS database,current_user AS role',
      );
      if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
        throw new Error('GROUP_HTTP_TEST_REQUIRES_ISOLATED_DATABASE');
      verified = true;
      await store.bootstrap();
    });
    beforeEach(async () => {
      reported.length = 0;
      directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-group-http-'));
      database = new DatabaseSync(join(directory, 'wacli.db'));
      database.exec(`
      CREATE TABLE groups (jid TEXT PRIMARY KEY,name TEXT,owner_jid TEXT,created_ts INTEGER,
        is_parent INTEGER,linked_parent_jid TEXT,left_at INTEGER,updated_at INTEGER);
      CREATE TABLE group_participants (group_jid TEXT,user_jid TEXT,role TEXT,updated_at INTEGER,
        PRIMARY KEY (group_jid,user_jid));
      CREATE TABLE contacts (jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,full_name TEXT,
        first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER);`);
      database
        .prepare('INSERT INTO groups(jid,name,owner_jid,updated_at) VALUES(?,?,?,?)')
        .run(jid, 'Synthetic group', member, 1791252000);
      database
        .prepare('INSERT INTO groups(jid,name,owner_jid,updated_at) VALUES(?,?,?,?)')
        .run(hidden, 'Other group source', member, 1791252001);
      database
        .prepare('INSERT INTO group_participants VALUES(?,?,?,?)')
        .run(jid, member, 'member', 1791252000);
      database
        .prepare('INSERT INTO group_participants VALUES(?,?,?,?)')
        .run(hidden, member, 'superadmin', 1791252001);
      database
        .prepare('INSERT INTO group_participants VALUES(?,?,?,?)')
        .run(hidden, '60222222222@s.whatsapp.net', 'admin', 1791252001);
      database
        .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
        .run(member, 'Synthetic exact member', 1791252000);
      database
        .prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)')
        .run('60222222222@s.whatsapp.net', 'Hidden member', 1791252000);
      binding = {
        tenantId,
        riverUserId: 'synthetic-owner',
        accountId: randomUUID(),
        label: 'Synthetic group HTTP',
        storePath: directory,
        timeZone: 'Asia/Singapore',
      };
      sibling = {
        ...binding,
        accountId: randomUUID(),
        storePath: join(directory, 'absent-source'),
      };
      accounts.push(binding, sibling);
      for (const account of [binding, sibling]) await store.ensureAccount(account);
      await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
      await store.capture(binding, binding.accountId, {
        messages: [
          {
            id: 'original',
            chatId: jid,
            timestamp: '2026-10-06T10:00:00Z',
            fromMe: false,
            text: 'Exact saved original',
          },
          {
            id: 'other-chat',
            chatId: '120363003003@g.us',
            timestamp: '2026-10-06T10:00:00Z',
            fromMe: false,
            text: 'Other group message',
          },
          {
            id: 'original',
            chatId: '60111111111@s.whatsapp.net',
            timestamp: '2026-10-06T11:00:00Z',
            fromMe: false,
            text: 'Direct original',
          },
          {
            id: 'lid-message',
            chatId: '90222222222@lid',
            timestamp: '2026-10-06T11:00:00Z',
            fromMe: false,
            text: 'Direct LID',
          },
        ],
        removals: [],
        sourceCursor: 1,
      });
      app = createApp([binding, sibling]);
    });
    function createApp(bindings: WhatsAppBinding[]) {
      const instance = express();
      instance.use(
        '/whatsapp',
        createWhatsAppRouter({
          pool,
          bindings: undefined,
          resolveBindings: async () => bindings,
          publicOrigin: origin,
          requireAuth(req, res, next) {
            if (!req.get('x-test-user') || !req.get('x-test-tenant')) {
              res.status(401).end();
              return;
            }
            next();
          },
          async context(req) {
            const riverUserId = req.get('x-test-user');
            const tenant = req.get('x-test-tenant');
            if (!riverUserId || !tenant) throw new Error('SYNTHETIC_AUTH_REQUIRED');
            return { tenantId: tenant, riverUserId };
          },
          async authorizeWrite() {
            throw new Error('GROUP_GET_MUST_NOT_AUTHORIZE_A_WRITE');
          },
          reportFailure(code) {
            reported.push(code);
          },
        }),
      );
      return instance;
    }
    afterEach(() => {
      database?.close();
      if (directory) rmSync(directory, { recursive: true, force: true });
    });
    afterAll(async () => {
      try {
        if (verified)
          for (const account of accounts)
            await pool.query(
              'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
              [account.tenantId, account.riverUserId, account.accountId],
            );
      } finally {
        await pool.end();
      }
    });

    test('serves account-owned group source evidence, not another group role or contact list', async () => {
      const response = await get(`/chats/${jid}/group`).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual({
        id: jid,
        name: 'Synthetic group',
        ownerId: member,
        updatedAt: '2026-10-06T02:00:00.000Z',
        participantsUpdatedAt: '2026-10-06T02:00:00.000Z',
        participants: [{ id: member, name: 'Synthetic exact member', role: 'member' }],
        source: 'local_wacli_store',
      });
      expect(JSON.stringify(response.body)).not.toContain('Hidden member');
      expect(JSON.stringify(response.body)).not.toContain('superadmin');
      expect(JSON.stringify(response.body)).not.toContain(directory);
      expect(response.body).not.toHaveProperty('isAdmin');
    });
    test('verifies auth, exact user/tenant/account and PostgreSQL chat before opening the source', async () => {
      await request(app)
        .get(route(`/chats/${jid}/group`))
        .expect(401);
      database.close();
      renameSync(join(directory, 'wacli.db'), join(directory, 'offline.db'));
      database = new DatabaseSync(join(directory, 'offline.db'));
      for (const [suffix, user, tenant, accountId, code] of [
        [
          `/chats/${jid}/group`,
          'synthetic-other',
          tenantId,
          binding.accountId,
          'WHATSAPP_ACCOUNT_NOT_FOUND',
        ],
        [
          `/chats/${jid}/group`,
          binding.riverUserId,
          `${tenantId}-other`,
          binding.accountId,
          'WHATSAPP_ACCOUNT_NOT_FOUND',
        ],
        [
          `/chats/${jid}/group`,
          binding.riverUserId,
          tenantId,
          randomUUID(),
          'WHATSAPP_ACCOUNT_NOT_FOUND',
        ],
        [
          `/chats/${hidden}/group`,
          binding.riverUserId,
          tenantId,
          binding.accountId,
          'WHATSAPP_CHAT_NOT_FOUND',
        ],
        [
          `/chats/${jid}/group`,
          binding.riverUserId,
          tenantId,
          sibling.accountId,
          'WHATSAPP_CHAT_NOT_FOUND',
        ],
      ]) {
        const denied = await get(suffix, user, tenant, accountId).expect(404);
        expect(denied.body).toEqual({ success: false, error_code: code, write_allowed: false });
      }
      const offline = await get(`/chats/${jid}/group`).expect(503);
      expect(offline.body.error_code).toBe('WHATSAPP_SOURCE_UNAVAILABLE');
      const original = await get(`/chats/${jid}/messages/original`).expect(200);
      expect(original.body.text).toBe('Exact saved original');
    });
    test.each([member, '90222222222@lid', 'synthetic@g.us', '1@g.us.extra'])(
      'rejects non-group or malformed JID %s',
      async (id) => {
        const response = await get(`/chats/${encodeURIComponent(id)}/group`).expect(400);
        expect(response.body.error_code).toBe('WHATSAPP_GROUP_ID_INVALID');
      },
    );
    test('rejects an encoded newline before the group route is matched', async () => {
      const response = await get(`/chats/${encodeURIComponent('1@g.us\n')}/group`);
      expect(response.status).toBe(404);
    });
    test('returns explicit source-not-found without a synthesized empty group', async () => {
      const response = await get('/chats/120363003003@g.us/group').expect(404);
      expect(response.body.error_code).toBe('WHATSAPP_GROUP_NOT_FOUND');
      expect(response.body).not.toHaveProperty('participants');
    });
    test.each(['groups', 'group_participants', 'contacts'])(
      'returns 503 for missing %s source schema',
      async (table) => {
        database.exec(`DROP TABLE ${table}`);
        const response = await get(`/chats/${jid}/group`).expect(503);
        expect(response.body).toEqual({
          success: false,
          error_code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
          write_allowed: false,
        });
        expect(reported).toContain('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
      },
    );
    test('returns 503 for an invalid source role without making the owner an admin', async () => {
      database.prepare('UPDATE group_participants SET role=? WHERE group_jid=?').run('owner', jid);
      const response = await get(`/chats/${jid}/group`).expect(503);
      expect(response.body.error_code).toBe('WHATSAPP_GROUP_SOURCE_INVALID');
      expect(response.body).not.toHaveProperty('participants');
    });
    test('bounds SQLite writer contention and returns a failed read', async () => {
      database.exec('BEGIN EXCLUSIVE');
      try {
        const response = await get(`/chats/${jid}/group`).timeout({ deadline: 3000 }).expect(503);
        expect(response.body.error_code).toBe('WHATSAPP_SOURCE_READ_FAILED');
      } finally {
        database.exec('ROLLBACK');
      }
      await get(`/chats/${jid}/group`).expect(200);
    });
    test('rejects source changes and a cross-owner canonical alias without claiming it from GET', async () => {
      const alias = join(directory, 'alias');
      symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const aliasBinding = { ...sibling, storePath: alias };
      const aliasApp = createApp([aliasBinding]);
      await pool.query(
        'UPDATE leaf_whatsapp.accounts SET source_account_ref=$4 WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [sibling.tenantId, sibling.riverUserId, sibling.accountId, alias],
      );
      await store.capture(aliasBinding, aliasBinding.accountId, {
        messages: [
          {
            id: 'alias',
            chatId: jid,
            timestamp: '2026-10-06T10:00:00Z',
            fromMe: false,
            text: 'Synthetic scoped alias chat',
          },
        ],
        removals: [],
        sourceCursor: 1,
      });
      const response = await request(aliasApp)
        .get(route(`/chats/${jid}/group`, sibling.accountId))
        .set('x-test-user', sibling.riverUserId)
        .set('x-test-tenant', tenantId)
        .expect(409);
      expect(response.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
      const row = await pool.query<{ canonical_source_ref: string | null }>(
        'SELECT canonical_source_ref FROM leaf_whatsapp.accounts WHERE account_id=$1',
        [sibling.accountId],
      );
      expect(row.rows[0].canonical_source_ref).toBeNull();
      await pool.query(
        'UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$2 WHERE account_id=$1',
        [binding.accountId, join(directory, 'different.db')],
      );
      const changed = await get(`/chats/${jid}/group`).expect(409);
      expect(changed.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
    });
    test('filters known direct and group chats and rejects invalid kind query shapes', async () => {
      const groups = await get('/chats?kind=group').expect(200);
      expect(groups.body.items.map((item: { id: string }) => item.id)).toEqual([
        '120363003003@g.us',
        jid,
      ]);
      const direct = await get('/chats?kind=direct').expect(200);
      expect(direct.body.items.map((item: { id: string }) => item.id)).toEqual([
        '90222222222@lid',
        member,
      ]);
      expect((await get('/chats').expect(200)).body).toEqual(
        (await get('/chats?kind=all').expect(200)).body,
      );
      for (const query of ['kind=other', 'kind=', 'kind=group&kind=direct', 'kind[x]=group']) {
        const response = await get(`/chats?${query}`).expect(400);
        expect(response.body.error_code).toBe('WHATSAPP_CHAT_FILTER_INVALID');
      }
    });
    test('returns only the exact saved quoted original and explicit 404 for removed, absent or cross-chat IDs', async () => {
      const group = await get(`/chats/${jid}/messages/original`).expect(200);
      expect(group.body.text).toBe('Exact saved original');
      const direct = await get(`/chats/${member}/messages/original`).expect(200);
      expect(direct.body.text).toBe('Direct original');
      for (const suffix of [
        `/chats/${jid}/messages/other-chat`,
        `/chats/${hidden}/messages/original`,
        `/chats/${jid}/messages/absent`,
      ]) {
        const absent = await get(suffix).expect(404);
        expect(absent.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
      }
      const other = await get(`/chats/${jid}/messages/original`, 'synthetic-other').expect(404);
      expect(other.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
      await store.capture(binding, binding.accountId, {
        messages: [],
        removals: [{ chatId: jid, messageId: 'original' }],
        sourceCursor: 2,
      });
      const removed = await get(`/chats/${jid}/messages/original`).expect(404);
      expect(removed.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
      const removedChat = await get(`/chats/${jid}/group`).expect(404);
      expect(removedChat.body.error_code).toBe('WHATSAPP_CHAT_NOT_FOUND');
    });
  },
);
