import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import type { WhatsAppMessage, WhatsAppPage, WhatsAppChat } from 'librechat-data-provider';
import type { WhatsAppContactsPage } from 'librechat-data-provider';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';
import * as contacts from './contacts';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('Contacts HTTP and current display with real isolated PostgreSQL/SQLite', () => {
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
  const tenantId = `contacts-http-${randomUUID()}`;
  const direct = '60111111111@s.whatsapp.net';
  const lid = '90111111111@lid';
  const deviceLid = '90111111111:2@lid';
  const group = '120363001001@g.us';
  const noHistory = '60222222222@s.whatsapp.net';
  const missingContact = '60333333333@s.whatsapp.net';
  const origin = 'http://localhost:33090';
  let directory: string;
  let database: DatabaseSync;
  let binding: WhatsAppBinding;
  let sibling: WhatsAppBinding;
  let app: express.Express;
  let verified = false;
  let revoked = false;
  const accounts: WhatsAppBinding[] = [];
  const reported: string[] = [];
  const route = (suffix: string, id = binding.accountId) => `/whatsapp/accounts/${id}${suffix}`;
  const get = (
    suffix: string,
    user = binding.riverUserId,
    tenant = tenantId,
    id = binding.accountId,
  ) => request(app).get(route(suffix, id)).set('x-test-user', user).set('x-test-tenant', tenant);
  const message = (chatId: string, id: string, senderId = direct): WhatsAppMessage => ({
    id,
    chatId,
    senderId,
    senderName: 'Historical sender',
    chatTitle: 'Historical title',
    timestamp: '2026-10-07T00:00:00.000Z',
    fromMe: false,
    text: 'Synthetic original text',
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
          if (revoked) throw new FoundationError('SESSION_INVALID');
          const riverUserId = req.get('x-test-user');
          const tenant = req.get('x-test-tenant');
          if (!riverUserId || !tenant) throw new Error('SYNTHETIC_AUTH_REQUIRED');
          return { tenantId: tenant, riverUserId };
        },
        async authorizeWrite() {
          throw new Error('CONTACT_GET_MUST_NOT_AUTHORIZE_WRITE');
        },
        reportFailure(code) {
          reported.push(code);
        },
      }),
    );
    return instance;
  }
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('CONTACT_HTTP_TEST_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await store.bootstrap();
  });
  beforeEach(async () => {
    reported.length = 0;
    revoked = false;
    directory = mkdtempSync(join(tmpdir(), 'leaf-contacts-http-'));
    database = new DatabaseSync(join(directory, 'wacli.db'));
    database.exec(`
      CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,full_name TEXT,
        first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER NOT NULL);
      CREATE TABLE contact_aliases(jid TEXT PRIMARY KEY,alias TEXT NOT NULL,notes TEXT,updated_at INTEGER NOT NULL);
      CREATE TABLE groups(jid TEXT PRIMARY KEY,name TEXT,owner_jid TEXT,updated_at INTEGER);
      CREATE TABLE group_participants(group_jid TEXT,user_jid TEXT,role TEXT,updated_at INTEGER);`);
    const insert = database.prepare(
      'INSERT INTO contacts(jid,system_name,full_name,updated_at) VALUES(?,?,?,?)',
    );
    for (const id of [direct, lid, noHistory])
      insert.run(id, 'Current system', 'Old full', 1791252000);
    database
      .prepare('INSERT INTO contact_aliases VALUES(?,?,NULL,?)')
      .run(direct, 'Current alias', 1791252060);
    database
      .prepare('INSERT INTO groups VALUES(?,?,?,?)')
      .run(group, 'Actual group', direct, 1791252000);
    database
      .prepare('INSERT INTO group_participants VALUES(?,?,?,?)')
      .run(group, direct, 'member', 1791252000);
    binding = {
      tenantId,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Contacts fixture',
      storePath: directory,
      timeZone: 'Asia/Singapore',
    };
    sibling = { ...binding, accountId: randomUUID(), storePath: join(directory, 'absent-source') };
    accounts.push(binding, sibling);
    for (const account of [binding, sibling]) await store.ensureAccount(account);
    await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
    await store.capture(binding, binding.accountId, {
      messages: [
        message(direct, 'direct'),
        message(lid, 'lid', lid),
        message(missingContact, 'unknown', missingContact),
        ...Array.from({ length: 61 }, (_, index) =>
          message(group, `group-${String(index).padStart(3, '0')}`),
        ),
      ],
      removals: [],
      sourceCursor: 1,
    });
    app = createApp([binding, sibling]);
  });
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

  test('returns source-backed contacts with account scope, cache isolation and alias search', async () => {
    const response = await get('/contacts?query=alias').expect(200);
    const page: WhatsAppContactsPage = response.body;
    expect(page.items.map((item) => item.id)).toEqual([direct]);
    expect(page.items[0].nameSource).toBe('alias');
    expect(page.items[0].accountId).toBe(binding.accountId);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(page.nextCursor).toBeNull();
    expect(Number.isFinite(Date.parse(page.sourceReadAt))).toBe(true);
    expect(JSON.stringify(page)).not.toContain(directory);
  });
  test('omits device LID addresses while loading direct contacts and preserves exact chat selection', async () => {
    database
      .prepare('INSERT INTO contacts(jid,system_name,updated_at) VALUES(?,?,?)')
      .run(deviceLid, 'Device LID contact', 1791252000);
    const response: WhatsAppContactsPage = (await get('/contacts').expect(200)).body;
    expect(response.items.map((contact) => contact.id)).toContain(direct);
    expect(response.items.map((contact) => contact.id)).not.toContain(deviceLid);
    const chat = await get(`/contacts/${encodeURIComponent(direct)}/chat`).expect(200);
    expect(chat.body).toMatchObject({ id: direct, title: 'Current alias' });
  });
  test('traverses contacts through HTTP and rejects reuse across query/account scope', async () => {
    const insert = database.prepare('INSERT INTO contacts(jid,full_name,updated_at) VALUES(?,?,?)');
    for (let index = 0; index < 201; index++)
      insert.run(`${60400000000 + index}@s.whatsapp.net`, 'Needle', 1791252000);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const suffix = `/contacts?query=Needle${cursor === null ? '' : `&cursor=${cursor}`}`;
      const page: WhatsAppContactsPage = (await get(suffix).expect(200)).body;
      expect(page.items.length).toBeLessThanOrEqual(100);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(ids).toHaveLength(201);
    expect(new Set(ids).size).toBe(201);
    const first: WhatsAppContactsPage = (await get('/contacts?query=Needle').expect(200)).body;
    const mismatch = await get(`/contacts?query=alias&cursor=${first.nextCursor}`).expect(400);
    expect(mismatch.body.error_code).toBe('WHATSAPP_CURSOR_INVALID');
  });
  test('requires auth and exact account owner/tenant before opening SQLite', async () => {
    await request(app).get(route('/contacts')).expect(401);
    database.close();
    renameSync(join(directory, 'wacli.db'), join(directory, 'offline.db'));
    database = new DatabaseSync(join(directory, 'offline.db'));
    for (const suffix of ['/contacts', `/contacts/${direct}/chat`]) {
      for (const [user, tenant, id] of [
        ['other-user', tenantId, binding.accountId],
        [binding.riverUserId, `${tenantId}-other`, binding.accountId],
        [binding.riverUserId, tenantId, randomUUID()],
      ])
        expect((await get(suffix, user, tenant, id).expect(404)).body.error_code).toBe(
          'WHATSAPP_ACCOUNT_NOT_FOUND',
        );
    }
    expect((await get('/contacts').expect(503)).body.error_code).toBe(
      'WHATSAPP_SOURCE_UNAVAILABLE',
    );
    revoked = true;
    expect((await get('/contacts').expect(401)).body.error_code).toBe('SESSION_INVALID');
  });
  test.each([
    'query=one&query=two',
    'query[x]=name',
    'cursor[x]=bad',
    'cursor=',
    'cursor=a&cursor=b',
    'limit=101',
    'query=%00',
    `query=${'a'.repeat(257)}`,
  ])('fails closed for malformed contact query %s', async (query) => {
    const response = await get(`/contacts?${query}`).expect(400);
    expect(response.body.success).toBe(false);
    expect(response.body.write_allowed).toBe(false);
    expect(response.body).not.toHaveProperty('items');
  });
  test('does not hide schema, invalid metadata or lock failures behind an empty page', async () => {
    database.exec('ALTER TABLE contacts DROP COLUMN system_name');
    expect((await get('/contacts').expect(503)).body.error_code).toBe(
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    );
    database.exec('ALTER TABLE contacts ADD COLUMN system_name TEXT');
    database.prepare('UPDATE contacts SET updated_at=? WHERE jid=?').run(-1, direct);
    expect((await get('/contacts').expect(503)).body.error_code).toBe(
      'WHATSAPP_CONTACT_SOURCE_INVALID',
    );
    database.prepare('UPDATE contacts SET updated_at=? WHERE jid=?').run(1791252000, direct);
    database.exec('BEGIN EXCLUSIVE');
    try {
      expect((await get('/contacts').expect(503)).body.error_code).toBe(
        'WHATSAPP_SOURCE_READ_FAILED',
      );
    } finally {
      database.exec('ROLLBACK');
    }
    await get('/contacts').expect(200);
  });
  test('rejects canonical source changes and aliases owned by a different account', async () => {
    const alias = join(directory, 'alias');
    symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const aliased = { ...sibling, storePath: alias };
    await pool.query(
      'UPDATE leaf_whatsapp.accounts SET source_account_ref=$2 WHERE account_id=$1',
      [sibling.accountId, alias],
    );
    app = createApp([binding, aliased]);
    const conflict = await get(
      '/contacts',
      binding.riverUserId,
      tenantId,
      sibling.accountId,
    ).expect(409);
    expect(conflict.body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
    const row = await pool.query<{ canonical_source_ref: string | null }>(
      'SELECT canonical_source_ref FROM leaf_whatsapp.accounts WHERE account_id=$1',
      [sibling.accountId],
    );
    expect(row.rows[0].canonical_source_ref).toBeNull();
    await pool.query(
      'UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$2 WHERE account_id=$1',
      [binding.accountId, join(directory, 'different.db')],
    );
    expect((await get('/contacts').expect(409)).body.error_code).toBe('WHATSAPP_BINDING_CONFLICT');
  });
  test('returns the actual existing contact chat and explicit absence without inventing history', async () => {
    const response = await get(`/contacts/${encodeURIComponent(direct)}/chat`).expect(200);
    expect(response.body).toEqual({
      id: direct,
      title: 'Current alias',
      mode: null,
      lastMessageAt: '2026-10-07T00:00:00.000Z',
    });
    expect((await get(`/contacts/${noHistory}/chat`).expect(404)).body.error_code).toBe(
      'WHATSAPP_CHAT_NOT_FOUND',
    );
    expect((await get(`/contacts/${missingContact}/chat`).expect(404)).body.error_code).toBe(
      'WHATSAPP_CONTACT_NOT_FOUND',
    );
    expect((await get(`/contacts/${group}/chat`).expect(400)).body.error_code).toBe(
      'WHATSAPP_CONTACT_ID_INVALID',
    );
    expect((await get(`/contacts/${direct}/chat?query=x`).expect(400)).body.error_code).toBe(
      'WHATSAPP_CONTACT_QUERY_INVALID',
    );
    const count = await pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM leaf_whatsapp.chats WHERE account_id=$1 AND chat_id=$2',
      [binding.accountId, noHistory],
    );
    expect(count.rows[0].count).toBe('0');
    expect((await get(`/chats/${noHistory}/messages`).expect(200)).body.items).toEqual([]);
    await store.capture(binding, binding.accountId, {
      messages: [],
      removals: [{ chatId: direct, messageId: 'direct' }],
      sourceCursor: 2,
    });
    expect((await get(`/contacts/${direct}/chat`).expect(404)).body.error_code).toBe(
      'WHATSAPP_CHAT_NOT_FOUND',
    );
  });
  test('opens a captured personal group and rejects a chat without captured history', async () => {
    const path = `/chats/${encodeURIComponent(group)}`;
    const response = await get(path).expect(200);
    expect(response.body).toMatchObject({
      id: group,
      title: 'Historical title',
      lastMessageAt: '2026-10-07T00:00:00.000Z',
    });
    expect((await get(`/chats/${encodeURIComponent(noHistory)}`).expect(404)).body.error_code).toBe(
      'WHATSAPP_CHAT_NOT_FOUND',
    );
    await get(`/chats/${encodeURIComponent(group.toUpperCase())}`).expect(404);
    await get(`${path}?search=x`).expect(404);
    await get(path, binding.riverUserId, tenantId, sibling.accountId).expect(404);
    await get(path, 'different-user').expect(404);
    await get(path, binding.riverUserId, 'different-tenant').expect(404);
  });
  test('hydrates current names per page without excluding unknown contacts or changing historical payload', async () => {
    const namesRead = jest.spyOn(contacts, 'readWhatsAppContactNames');
    try {
      const page = await get(`/chats/${group}/messages`).expect(200);
      expect(page.body.items).toHaveLength(50);
      expect(
        page.body.items.every((item: WhatsAppMessage) => item.senderName === 'Current alias'),
      ).toBe(true);
      expect(namesRead).toHaveBeenCalledTimes(1);
      expect(page.body.items[0].chatTitle).toBe('Historical title');
      const chats = await get('/chats').expect(200);
      expect(chats.body.items).toHaveLength(4);
      expect(chats.body.items.find((item: { id: string }) => item.id === direct).title).toBe(
        'Current alias',
      );
      expect(
        chats.body.items.find((item: { id: string }) => item.id === missingContact).title,
      ).toBe('Historical title');
      expect(chats.body.items.find((item: { id: string }) => item.id === group).title).toBe(
        'Historical title',
      );
      expect((await get(`/chats/${group}/group`).expect(200)).body.participants[0].name).toBe(
        'Current alias',
      );
      database
        .prepare('UPDATE contact_aliases SET alias=? WHERE jid=?')
        .run('Renamed alias', direct);
      const single = await get(`/chats/${direct}/messages/direct`).expect(200);
      expect(single.body.senderName).toBe('Renamed alias');
      expect(single.body.chatTitle).toBe('Renamed alias');
      const stored = await pool.query<{ payload: WhatsAppMessage }>(
        'SELECT payload FROM leaf_whatsapp.messages WHERE account_id=$1 AND chat_id=$2 AND message_id=$3',
        [binding.accountId, direct, 'direct'],
      );
      expect(stored.rows[0].payload).toEqual(message(direct, 'direct'));
      database.prepare('UPDATE contact_aliases SET alias=? WHERE jid=?').run(' ', direct);
      database
        .prepare('UPDATE contacts SET system_name=NULL,full_name=NULL WHERE jid=?')
        .run(direct);
      const cleared = await get(`/chats/${direct}/messages/direct`).expect(200);
      expect(cleared.body).not.toHaveProperty('senderName');
      expect(cleared.body).not.toHaveProperty('chatTitle');
    } finally {
      namesRead.mockRestore();
    }
  });
  test('enriches complete message traversal including unknown senders', async () => {
    await store.capture(binding, binding.accountId, {
      messages: [message(group, 'unknown-sender', missingContact)],
      removals: [],
      sourceCursor: 2,
    });
    const first = await get(`/chats/${group}/messages`).expect(200);
    const second = await get(`/chats/${group}/messages?cursor=${first.body.nextCursor}`).expect(
      200,
    );
    const messages: WhatsAppMessage[] = [...first.body.items, ...second.body.items];
    expect(messages).toHaveLength(62);
    expect(new Set(messages.map((item) => item.id)).size).toBe(62);
    expect(messages.find((item) => item.id === 'unknown-sender')?.senderName).toBe(
      'Historical sender',
    );
  });
  test('keeps unknown direct contacts on every chat page while hydrating known contacts', async () => {
    const additional = Array.from({ length: 121 }, (_, index) =>
      message(`${60500000000 + index}@s.whatsapp.net`, `additional-${index}`),
    );
    await store.capture(binding, binding.accountId, {
      messages: additional,
      removals: [],
      sourceCursor: 2,
    });
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: WhatsAppPage<WhatsAppChat> = (
        await get(`/chats${cursor === null ? '' : `?cursor=${cursor}`}`).expect(200)
      ).body;
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(ids).toHaveLength(125);
    expect(new Set(ids).size).toBe(125);
    expect(ids).toEqual(expect.arrayContaining(additional.map((item) => item.chatId)));
  });

  test('searches the current displayed alias/system name, retains group/unknown search, and leaves history unchanged', async () => {
    database
      .prepare('UPDATE contact_aliases SET alias=? WHERE jid=?')
      .run('Renamed ÉLODIE 50%_done', direct);
    database
      .prepare('UPDATE contacts SET system_name=? WHERE jid=?')
      .run('Renamed system 中文', lid);
    const byAlias: WhatsAppPage<WhatsAppChat> = (await get('/chats?search=%C3%A9lodie').expect(200))
      .body;
    expect(byAlias.items.map((chat) => chat.id)).toEqual([direct]);
    expect(byAlias.items[0].title).toBe('Renamed ÉLODIE 50%_done');
    expect(
      (await get('/chats?search=50%25_done').expect(200)).body.items.map(
        (chat: WhatsAppChat) => chat.id,
      ),
    ).toEqual([direct]);
    expect(
      (await get('/chats?search=Renamed%20system').expect(200)).body.items.map(
        (chat: WhatsAppChat) => chat.id,
      ),
    ).toEqual([lid]);
    expect(
      (await get('/chats?search=Historical%20title').expect(200)).body.items
        .map((chat: WhatsAppChat) => chat.id)
        .sort(),
    ).toEqual([group, missingContact].sort());
    expect((await get('/chats?search=Old%20full').expect(200)).body.items).toEqual([]);
    expect(
      (await get('/chats?search=60111111111&kind=direct').expect(200)).body.items.map(
        (chat: WhatsAppChat) => chat.id,
      ),
    ).toEqual([direct]);
    const stored = await pool.query<{ payload: WhatsAppMessage }>(
      'SELECT payload FROM leaf_whatsapp.messages WHERE account_id=$1 AND chat_id=$2 AND message_id=$3',
      [binding.accountId, direct, 'direct'],
    );
    expect(stored.rows[0].payload).toEqual(message(direct, 'direct'));
    database.prepare('UPDATE contact_aliases SET alias=? WHERE jid=?').run(direct, direct);
    const roundtrip: WhatsAppContactsPage = JSON.parse(
      JSON.stringify((await get('/contacts?query=60111111111').expect(200)).body),
    );
    expect(roundtrip.items[0].names.alias).toBe(direct);
    expect(roundtrip.items[0].nameSource).toBe('system_name');
    expect(
      (await get('/chats?search=Current%20system').expect(200)).body.items
        .map((chat: WhatsAppChat) => chat.id)
        .sort(),
    ).toEqual([direct]);
  });

  test('fully traverses more than 1000 current-name matches with bounded candidate lookups and no uncaptured results', async () => {
    const insert = database.prepare(
      'INSERT INTO contacts(jid,system_name,updated_at) VALUES(?,?,?)',
    );
    const messages = Array.from({ length: 1007 }, (_, index) =>
      message(`${60600000000 + index}@s.whatsapp.net`, `search-${index}`),
    );
    database.exec('BEGIN');
    for (const entry of messages) insert.run(entry.chatId, 'Current search needle', 1791252000);
    for (let index = 0; index < 2007; index++)
      insert.run(`${60700000000 + index}@s.whatsapp.net`, 'Current search needle', 1791252000);
    database.exec('COMMIT');
    await store.capture(binding, binding.accountId, { messages, removals: [], sourceCursor: 3 });
    const lookup = jest.spyOn(contacts, 'readWhatsAppContactNames');
    try {
      for (const sort of ['newest', 'oldest'] as const) {
        const ids: string[] = [];
        let cursor: string | undefined;
        do {
          const page: WhatsAppPage<WhatsAppChat> = await store.chats(
            binding,
            binding.accountId,
            cursor,
            'CURRENT SEARCH',
            'direct',
            sort,
            binding,
          );
          expect(page.items.length).toBeLessThanOrEqual(50);
          expect(page.items.every((chat) => chat.title === 'Current search needle')).toBe(true);
          ids.push(...page.items.map((chat) => chat.id));
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        const expected = messages.map((entry) => entry.chatId);
        expect(ids).toEqual(sort === 'newest' ? expected.reverse() : expected);
        expect(new Set(ids).size).toBe(1007);
      }
      expect(lookup.mock.calls.length).toBeGreaterThan(20);
      expect(lookup.mock.calls.every(([, ids]) => ids.length <= 100)).toBe(true);
      expect(lookup.mock.calls.flatMap(([, ids]) => ids).every((id) => !id.startsWith('607'))).toBe(
        true,
      );
    } finally {
      lookup.mockRestore();
    }
  }, 30000);

  test('keeps current-name search compatible with preferences paging, pinned order and unread filtering', async () => {
    const insert = database.prepare(
      'INSERT INTO contacts(jid,system_name,updated_at) VALUES(?,?,?)',
    );
    const messages = Array.from({ length: 121 }, (_, index) =>
      message(`${60800000000 + index}@s.whatsapp.net`, `preferred-${index}`),
    );
    for (const entry of messages) insert.run(entry.chatId, 'Preferred current name', 1791252000);
    await store.capture(binding, binding.accountId, { messages, removals: [], sourceCursor: 3 });
    for (const entry of messages.slice(0, 51))
      await store.preferences(binding, binding.accountId, entry.chatId, { pinned: true });
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.preferredChats(
        binding,
        binding.accountId,
        cursor,
        'Preferred current',
        'direct',
        'newest',
        binding,
        true,
      );
      expect(page.items.every((chat) => chat.preferences.unreadCount === 1)).toBe(true);
      ids.push(...page.items.map((chat) => chat.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(ids).toEqual(
      [...messages.slice(0, 51).reverse(), ...messages.slice(51).reverse()].map(
        (entry) => entry.chatId,
      ),
    );
    const first = await store.preferredChats(
      binding,
      binding.accountId,
      undefined,
      'Preferred current',
      'direct',
      'newest',
      binding,
      true,
    );
    if (first.nextCursor === null) throw new Error('CURRENT_SEARCH_TEST_REQUIRES_CURSOR');
    await expect(
      store.chats(
        binding,
        binding.accountId,
        first.nextCursor,
        'Preferred current',
        'direct',
        'newest',
        binding,
      ),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      store.preferredChats(
        binding,
        binding.accountId,
        first.nextCursor,
        'Other',
        'direct',
        'newest',
        binding,
        true,
      ),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
  });

  test('works with one PostgreSQL connection and removes temp search state on success and source failure', async () => {
    const single = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 1,
      connectionTimeoutMillis: 1000,
      statement_timeout: 5000,
    });
    const singleStore = new WhatsAppStore(single);
    try {
      expect(
        (
          await singleStore.chats(
            binding,
            binding.accountId,
            undefined,
            'Current alias',
            'all',
            'newest',
            binding,
          )
        ).items.map((chat) => chat.id),
      ).toEqual([direct]);
      expect(
        (
          await single.query<{ name: string | null }>(
            "SELECT to_regclass('pg_temp.leaf_whatsapp_contact_search')::text AS name",
          )
        ).rows[0].name,
      ).toBeNull();
      database.prepare('UPDATE contact_aliases SET updated_at=? WHERE jid=?').run(-1, direct);
      await expect(
        singleStore.chats(
          binding,
          binding.accountId,
          undefined,
          'Current alias',
          'all',
          'newest',
          binding,
        ),
      ).rejects.toThrow('WHATSAPP_CONTACT_SOURCE_INVALID');
      expect(
        (
          await single.query<{ name: string | null }>(
            "SELECT to_regclass('pg_temp.leaf_whatsapp_contact_search')::text AS name",
          )
        ).rows[0].name,
      ).toBeNull();
      database
        .prepare('UPDATE contact_aliases SET updated_at=? WHERE jid=?')
        .run(1791252060, direct);
      expect(
        (
          await singleStore.chats(
            binding,
            binding.accountId,
            undefined,
            'Current alias',
            'all',
            'newest',
            binding,
          )
        ).items,
      ).toHaveLength(1);
    } finally {
      await single.end();
    }
  });

  test('uses only sourced PN phone after absent human names across chats, messages and group members', async () => {
    database.prepare('DELETE FROM contact_aliases WHERE jid=?').run(direct);
    database
      .prepare('UPDATE contacts SET system_name=NULL,full_name=?,phone=? WHERE jid=?')
      .run(direct, '+60 199-888-777', direct);
    const page: WhatsAppPage<WhatsAppChat> = (await get('/chats').expect(200)).body;
    expect(page.items.find((chat) => chat.id === direct)?.title).toBe('+60 199-888-777');
    expect((await get(`/contacts/${direct}/chat`).expect(200)).body.title).toBe('+60 199-888-777');
    const single = (await get(`/chats/${direct}/messages/direct`).expect(200)).body;
    expect(single.senderName).toBe('+60 199-888-777');
    expect(single.chatTitle).toBe('+60 199-888-777');
    expect((await get(`/chats/${group}/group`).expect(200)).body.participants[0].name).toBe(
      '+60 199-888-777',
    );
    for (const query of ['199-888-777', '+60 199 888 777']) {
      const matches: WhatsAppPage<WhatsAppChat> = (
        await get(`/chats?search=${encodeURIComponent(query)}`).expect(200)
      ).body;
      expect(matches.items.map((chat) => chat.id)).toEqual([direct]);
    }
    const contact: WhatsAppContactsPage = (await get('/contacts').expect(200)).body;
    expect(contact.items.find((item) => item.id === direct)).not.toHaveProperty('displayName');
    const stored = await pool.query<{ payload: WhatsAppMessage }>(
      'SELECT payload FROM leaf_whatsapp.messages WHERE account_id=$1 AND chat_id=$2 AND message_id=$3',
      [binding.accountId, direct, 'direct'],
    );
    expect(stored.rows[0].payload).toEqual(message(direct, 'direct'));
  });
  test('does not require contact metadata when no captured direct chat candidates exist', async () => {
    await store.capture(binding, binding.accountId, {
      messages: [],
      removals: [
        { chatId: direct, messageId: 'direct' },
        { chatId: lid, messageId: 'lid' },
        { chatId: missingContact, messageId: 'unknown' },
      ],
      sourceCursor: 2,
    });
    database.close();
    renameSync(join(directory, 'wacli.db'), join(directory, 'offline.db'));
    try {
      const result: WhatsAppPage<WhatsAppChat> = (await get('/chats?search=Historical').expect(200))
        .body;
      expect(result.items.map((chat) => chat.id)).toEqual([group]);
    } finally {
      renameSync(join(directory, 'offline.db'), join(directory, 'wacli.db'));
      database = new DatabaseSync(join(directory, 'wacli.db'));
    }
  });
  test('does not treat bare or formatted LID digits as a phone, but accepts explicit full JID and real human names', async () => {
    database
      .prepare('UPDATE contacts SET system_name=NULL,full_name=?,phone=? WHERE jid=?')
      .run(lid, '90111111111', lid);
    for (const query of ['90111111111', '+90 111 111 111', '111111']) {
      const page: WhatsAppPage<WhatsAppChat> = (
        await get(`/chats?kind=direct&search=${encodeURIComponent(query)}`).expect(200)
      ).body;
      expect(page.items.map((chat) => chat.id)).not.toContain(lid);
      const contactPage: WhatsAppContactsPage = (
        await get(`/contacts?query=${encodeURIComponent(query)}`).expect(200)
      ).body;
      expect(contactPage.items.map((contact) => contact.id)).not.toContain(lid);
    }
    const full: WhatsAppPage<WhatsAppChat> = (
      await get(`/chats?search=${encodeURIComponent(lid)}`).expect(200)
    ).body;
    expect(full.items.map((chat) => chat.id)).toEqual([lid]);
    expect(full.items[0]).not.toHaveProperty('title');
    expect(
      (await get(`/contacts?query=${encodeURIComponent(lid)}`).expect(200)).body.items[0],
    ).not.toHaveProperty('displayName');
    database
      .prepare('UPDATE contacts SET system_name=? WHERE jid=?')
      .run('Human reference 90111111111', lid);
    const byName: WhatsAppPage<WhatsAppChat> = (await get('/chats?search=90111111111').expect(200))
      .body;
    expect(byName.items.map((chat) => chat.id)).toEqual([lid]);
    expect(byName.items[0].title).toBe('Human reference 90111111111');
  });
});
