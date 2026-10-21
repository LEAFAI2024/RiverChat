import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import type { WhatsAppMessage, WhatsAppChat, WhatsAppPage } from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp recent sorting: real isolated PostgreSQL and synthetic-auth HTTP', () => {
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
  const tenantId = `whatsapp-recent-${randomUUID()}`;
  const riverUserId = `synthetic-owner-${randomUUID()}`;
  const makeBinding = (owner: WhatsAppOwner): WhatsAppBinding => ({
    ...owner,
    accountId: randomUUID(),
    label: 'Synthetic isolated recent sorting account',
    storePath: join(tmpdir(), `leaf-whatsapp-recent-unused-${randomUUID()}`),
    timeZone: 'Asia/Singapore',
  });
  const primary = makeBinding({ tenantId, riverUserId });
  const sibling = makeBinding(primary);
  const otherUser = makeBinding({ tenantId, riverUserId: `synthetic-other-${randomUUID()}` });
  const otherTenant = makeBinding({ tenantId: `${tenantId}-other`, riverUserId });
  const bindings = [primary, sibling, otherUser, otherTenant];
  const owned: WhatsAppBinding[] = [];
  const sourceDirectories: string[] = [];
  let databaseVerified = false;
  let app: express.Express;

  const message = (
    id: string,
    chatId: string,
    timestamp: string,
    chatTitle?: string,
  ): WhatsAppMessage => ({
    id,
    chatId,
    ...(chatTitle === undefined ? {} : { chatTitle }),
    timestamp,
    fromMe: false,
    text: 'Synthetic isolated recent sorting fixture',
  });
  const seedLegacy = async (
    binding: WhatsAppBinding,
    accountId: string,
    batch: {
      messages: WhatsAppMessage[];
      removals: Array<{ chatId: string; messageId: string }>;
      sourceCursor: number;
    },
  ) => {
    if (accountId !== binding.accountId) throw new Error('RECENT_TEST_ACCOUNT_MISMATCH');
    const values = [binding.tenantId, binding.riverUserId, accountId];
    await pool.query(
      `INSERT INTO leaf_whatsapp.messages AS stored
       (tenant_id,river_user_id,account_id,chat_id,message_id,removed)
       SELECT $1,$2,$3,r."chatId",r."messageId",true
       FROM jsonb_to_recordset($4::jsonb) AS r("chatId" text,"messageId" text)
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id)
       DO UPDATE SET removed=true,payload=NULL,source_timestamp=NULL`,
      [...values, JSON.stringify(batch.removals)],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id)
       SELECT DISTINCT $1,$2,$3,m->>'chatId' FROM jsonb_array_elements($4::jsonb) m
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO NOTHING`,
      [...values, JSON.stringify(batch.messages)],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp.messages AS stored
       (tenant_id,river_user_id,account_id,chat_id,message_id,source_timestamp,payload,removed)
       SELECT $1,$2,$3,m->>'chatId',m->>'id',(m->>'timestamp')::timestamptz,m,false
       FROM jsonb_array_elements($4::jsonb) m
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id)
       DO UPDATE SET source_timestamp=EXCLUDED.source_timestamp,payload=EXCLUDED.payload
       WHERE NOT stored.removed`,
      [...values, JSON.stringify(batch.messages)],
    );
    await pool.query(
      `UPDATE leaf_whatsapp.accounts SET source_cursor=GREATEST(source_cursor,$4)
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [...values, batch.sourceCursor],
    );
  };
  const at = '2026-10-06T10:00:00.000000Z';
  const tiedIds = [
    ...Array.from({ length: 121 }, (_, i) => `tie-${String(i).padStart(3, '0')}`),
    'Tie-A',
    'Tie-a',
    'tie-É',
    'tie-é',
    'tie-Α',
    'tie-α',
    'tie-Б',
    'tie-б',
    'tie-中',
    'tie-ف',
  ];
  const tied = tiedIds.map((chatId, index) =>
    message(
      'source',
      chatId,
      index % 2 ? '2026-10-06T18:00:00.000000+08:00' : at,
      `Captured tie ${index}`,
    ),
  );
  const newest = message(
    'newest',
    'z-newest',
    '2026-10-06T10:00:00.000002Z',
    'Zulu newest captured',
  );
  const nextNewest = message(
    'next',
    'a-next-newest',
    '2026-10-06T10:00:00.000001Z',
    'Aardvark next captured',
  );
  const sameChat = [
    message(
      'z-historical',
      newest.chatId,
      '2026-10-06T09:59:59.999999Z',
      'Historical newest title',
    ),
    newest,
    {
      ...message(
        'a-latest-outgoing',
        newest.chatId,
        '2026-10-06T18:00:00.000003+08:00',
        'Outgoing latest captured',
      ),
      fromMe: true,
    },
  ];
  const offset = message(
    'offset',
    'offset-older',
    '2026-10-06T18:00:00+09:00',
    'Offset older captured',
  );
  const noTitle = message('no-title', 'no-title-older', '2026-10-06T08:00:00Z');
  const removed = message(
    'removed',
    'removed-chat',
    '2026-10-06T20:00:00Z',
    'Removed newest captured',
  );
  const expectedTies = [...tiedIds].sort((a, b) => Buffer.compare(Buffer.from(b), Buffer.from(a)));
  const expectedIds = [
    newest.chatId,
    nextNewest.chatId,
    ...expectedTies,
    offset.chatId,
    noTitle.chatId,
  ];
  const read = (search?: string, cursor?: string, binding = primary) =>
    store.chats(binding, binding.accountId, cursor, search);
  const ids = (page: WhatsAppPage<WhatsAppChat>) => page.items.map(({ id }) => id);
  const route = (accountId = primary.accountId) => `/whatsapp/accounts/${accountId}/chats`;
  const http = (query = '', binding = primary, accountId = binding.accountId) =>
    request(app)
      .get(`${route(accountId)}${query ? `?${query}` : ''}`)
      .set('x-synthetic-recent-tenant', binding.tenantId)
      .set('x-synthetic-recent-user', binding.riverUserId);
  const requireCursor = (page: WhatsAppPage<WhatsAppChat>): string => {
    expect(page.nextCursor).toEqual(expect.any(String));
    if (page.nextCursor === null) throw new Error('RECENT_TEST_REQUIRES_NEXT_CURSOR');
    return page.nextCursor;
  };
  const collect = async (search?: string): Promise<WhatsAppChat[]> => {
    const all: WhatsAppChat[] = [];
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
      const page = await read(search, cursor);
      expect(page.items.length).toBeLessThanOrEqual(50);
      all.push(...page.items);
      if (page.nextCursor === null) return all;
      cursor = page.nextCursor;
    }
    throw new Error('RECENT_TEST_PAGINATION_DID_NOT_TERMINATE');
  };

  beforeAll(async () => {
    const actual = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (
      actual.rows.length !== 1 ||
      actual.rows[0].database !== 'leaf_foundation_test' ||
      actual.rows[0].role !== 'leaf_test'
    ) {
      throw new Error('WHATSAPP_RECENT_TEST_REQUIRES_ISOLATED_DATABASE');
    }
    databaseVerified = true;
    await store.bootstrap();
    for (const binding of bindings) {
      mkdirSync(binding.storePath);
      sourceDirectories.push(binding.storePath);
      const sourcePath = join(binding.storePath, 'wacli.db');
      const source = new DatabaseSync(sourcePath);
      source.exec(`CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
        full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
      source.close();
      owned.push(binding);
      await store.ensureAccount(binding);
      await store.claimSource(binding, binding.accountId, sourcePath);
    }
    await seedLegacy(primary, primary.accountId, {
      messages: [...tied, ...sameChat, nextNewest, offset, noTitle, removed],
      removals: [],
      sourceCursor: 1,
    });
    await seedLegacy(primary, primary.accountId, {
      messages: [],
      removals: [{ chatId: removed.chatId, messageId: removed.id }],
      sourceCursor: 2,
    });
    for (const binding of [sibling, otherUser, otherTenant]) {
      await seedLegacy(binding, binding.accountId, {
        messages: Array.from({ length: 60 }, (_, i) =>
          message(
            `private-${i}`,
            `foreign-${String(i).padStart(3, '0')}`,
            '2026-10-06T23:00:00Z',
            'Captured private',
          ),
        ),
        removals: [],
        sourceCursor: 1,
      });
    }
    app = express();
    app.set('query parser', 'extended');
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool,
        bindings: JSON.stringify(bindings),
        publicOrigin: 'http://synthetic-recent.invalid',
        /** Synthetic test adapter only; this does not validate production login/session auth. */
        requireAuth(req, res, next) {
          if (
            !bindings.some(
              (binding) =>
                binding.tenantId === req.get('x-synthetic-recent-tenant') &&
                binding.riverUserId === req.get('x-synthetic-recent-user'),
            )
          ) {
            res.status(401).end();
            return;
          }
          next();
        },
        async context(req) {
          const tenant = req.get('x-synthetic-recent-tenant');
          const user = req.get('x-synthetic-recent-user');
          if (!tenant || !user) throw new FoundationError('SESSION_INVALID');
          return { tenantId: tenant, riverUserId: user };
        },
        async authorizeWrite() {
          throw new Error('RECENT_TEST_MUST_NOT_AUTHORIZE_WRITES');
        },
        reportFailure() {},
      }),
    );
  });

  afterAll(async () => {
    try {
      if (databaseVerified) {
        for (const binding of owned) {
          const values = [binding.tenantId, binding.riverUserId, binding.accountId];
          await pool.query(
            'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
            values,
          );
          const remaining = await pool.query<{ count: string }>(
            `SELECT count(*) AS count FROM (
              SELECT 1 FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
              UNION ALL
              SELECT 1 FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
              UNION ALL
              SELECT 1 FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
            ) owned_rows`,
            values,
          );
          if (remaining.rows.length !== 1 || remaining.rows[0].count !== '0')
            throw new Error(`WHATSAPP_RECENT_TEST_CLEANUP_FAILED:${binding.accountId}`);
        }
      }
    } finally {
      await pool.end();
      for (const directory of sourceDirectories)
        rmSync(directory, { recursive: true, force: true });
    }
  });

  test('actual chat/message ID columns use C collation for both ORDER BY and cursor comparisons', async () => {
    const columns = await pool.query<{
      table_name: string;
      column_name: string;
      collation: string;
    }>(
      `SELECT t.relname AS table_name,a.attname AS column_name,c.collname AS collation
       FROM pg_attribute a
       JOIN pg_class t ON t.oid=a.attrelid
       JOIN pg_namespace n ON n.oid=t.relnamespace
       JOIN pg_collation c ON c.oid=a.attcollation
       WHERE n.nspname='leaf_whatsapp' AND
         ((t.relname='chats' AND a.attname='chat_id') OR
          (t.relname='messages' AND a.attname IN ('chat_id','message_id')))
       ORDER BY t.relname,a.attname`,
    );
    expect(columns.rows).toEqual([
      { table_name: 'chats', column_name: 'chat_id', collation: 'C' },
      { table_name: 'messages', column_name: 'chat_id', collation: 'C' },
      { table_name: 'messages', column_name: 'message_id', collation: 'C' },
    ]);
  });

  test('newest captured message time comes first, including outgoing, microseconds, and timezone offsets', async () => {
    const first = await read();
    expect(first.items.slice(0, 2)).toEqual([
      {
        id: newest.chatId,
        title: 'Outgoing latest captured',
        lastMessageAt: sameChat[2].timestamp,
        mode: null,
      },
      {
        id: nextNewest.chatId,
        title: nextNewest.chatTitle,
        lastMessageAt: nextNewest.timestamp,
        mode: null,
      },
    ]);
    expect(first.items[0].lastMessageAt).toBe(
      (await store.messages(primary, primary.accountId, newest.chatId)).items[0].timestamp,
    );
    expect(ids(first)).toEqual(expectedIds.slice(0, 50));
    const all = await collect();
    expect(all.map(({ id }) => id)).toEqual(expectedIds);
    expect(all[all.length - 1]).toEqual({
      id: noTitle.chatId,
      lastMessageAt: noTitle.timestamp,
      mode: null,
    });
    expect(all.some(({ id }) => id === removed.chatId)).toBe(false);
  });

  test('same-instant mixed case and nonLatin ties cross three pages without gaps or duplicates', async () => {
    const all = await collect('Captured tie');
    expect(all.map(({ id }) => id)).toEqual(expectedTies);
    expect(new Set(all.map(({ id }) => id)).size).toBe(tied.length);
    const first = await read('Captured tie');
    const decoded: { v: number; scope: string; at: string; id: string } = JSON.parse(
      Buffer.from(requireCursor(first), 'base64url').toString('utf8'),
    );
    expect(decoded.at).toBe(at);
    expect(decoded.id).toBe(expectedTies[49]);
    const second = await read('Captured tie', requireCursor(first));
    expect(ids(second)).toEqual(expectedTies.slice(50, 100));
    const third = await read('Captured tie', requireCursor(second));
    expect(ids(third)).toEqual(expectedTies.slice(100));
    expect(third.nextCursor).toBeNull();
  });

  test('keeps legacy v1 cursor structure, UTC microseconds, and search/owner scope', async () => {
    const first = await read();
    const last = first.items[49];
    const scope = createHash('sha256')
      .update(JSON.stringify(['chats', primary.tenantId, primary.riverUserId, primary.accountId]))
      .digest('hex');
    const legacy = Buffer.from(JSON.stringify({ v: 1, scope, at, id: last.id })).toString(
      'base64url',
    );
    expect(requireCursor(first)).toBe(legacy);
    expect(ids(await read(undefined, legacy))).toEqual(expectedIds.slice(50, 100));
    await expect(read('Captured tie', legacy)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    const searched = requireCursor(await read('Captured tie'));
    expect(await read('  Captured tie  ', searched)).toEqual(await read('Captured tie', searched));
    for (const binding of [sibling, otherUser, otherTenant])
      await expect(read('Captured tie', searched, binding)).rejects.toThrow(
        'WHATSAPP_CURSOR_INVALID',
      );
  });

  test('HTTP uses newest message time and carries tie cursors across every page', async () => {
    const collected: string[] = [];
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
      const response = await http(cursor ? `cursor=${encodeURIComponent(cursor)}` : '').expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      const page = response.body as WhatsAppPage<WhatsAppChat>;
      expect(ids(page)).toEqual(expectedIds.slice(pageNumber * 50, (pageNumber + 1) * 50));
      collected.push(...ids(page));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(collected).toEqual(expectedIds);
    const first = (await http(`search=${encodeURIComponent('Captured tie')}`).expect(200))
      .body as WhatsAppPage<WhatsAppChat>;
    const second = await http(
      `search=${encodeURIComponent('Captured tie')}&cursor=${requireCursor(first)}`,
    ).expect(200);
    expect(second.body).toEqual(
      await store.chats(
        primary,
        primary.accountId,
        requireCursor(first),
        'Captured tie',
        'all',
        'newest',
        primary,
      ),
    );
  });

  test('newer private owner/account messages do not change the public owner page', async () => {
    await request(app).get(route()).expect(401);
    expect(await read('private')).toEqual({ items: [], nextCursor: null });
    for (const binding of [otherUser, otherTenant]) {
      await expect(store.chats(binding, primary.accountId)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      expect((await http('', binding, primary.accountId).expect(404)).body).toEqual({
        success: false,
        error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
        write_allowed: false,
      });
    }
    const cursor = requireCursor(await read());
    for (const binding of [sibling, otherUser, otherTenant]) {
      expect((await http(`cursor=${cursor}`, binding).expect(400)).body.error_code).toBe(
        'WHATSAPP_CURSOR_INVALID',
      );
    }
    expect(ids(await read())).toEqual(expectedIds.slice(0, 50));
  });

  test('bounded SQL orders actual timestamps rather than title, capture position, or message ID', async () => {
    const spy = jest.spyOn(pool, 'query');
    try {
      await read();
      expect(spy).toHaveBeenCalledTimes(2);
      const queries = spy.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && sql.includes('SELECT c.chat_id'),
      );
      expect(queries).toHaveLength(1);
      expect(queries[0][0]).toContain('ORDER BY m.source_timestamp DESC, c.chat_id DESC LIMIT 51');
      expect(queries[0][0]).toContain(
        'ORDER BY m.source_timestamp DESC, m.message_id DESC LIMIT 1',
      );
      expect(queries[0][1]).toEqual([
        primary.tenantId,
        primary.riverUserId,
        primary.accountId,
        null,
        null,
        '',
        '',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test('an actual newer capture moves an old chat to the top and removal exposes the remaining latest message', async () => {
    const newMessage = message(
      'newly-captured',
      noTitle.chatId,
      '2026-10-06T22:00:00.123456Z',
      'Newest newly captured',
    );
    try {
      await seedLegacy(primary, primary.accountId, {
        messages: [newMessage],
        removals: [],
        sourceCursor: 4,
      });
      expect((await read()).items[0]).toEqual({
        id: noTitle.chatId,
        title: newMessage.chatTitle,
        lastMessageAt: newMessage.timestamp,
        mode: null,
      });
      expect((await store.messages(primary, primary.accountId, noTitle.chatId)).items[0]).toEqual(
        newMessage,
      );
      await seedLegacy(primary, primary.accountId, {
        messages: [],
        removals: [{ chatId: noTitle.chatId, messageId: newMessage.id }],
        sourceCursor: 5,
      });
      expect(ids(await read())).toEqual(expectedIds.slice(0, 50));
      expect((await read('no-title-older')).items).toEqual([
        { id: noTitle.chatId, lastMessageAt: noTitle.timestamp, mode: null },
      ]);
    } finally {
      await seedLegacy(primary, primary.accountId, {
        messages: [],
        removals: [{ chatId: noTitle.chatId, messageId: newMessage.id }],
        sourceCursor: 5,
      });
    }
  });

  test('fresh sequential cursors reflect an existing message timestamp update in both search and all pages', async () => {
    const original = tied.find(({ chatId }) => chatId === expectedTies[expectedTies.length - 1]);
    if (!original) throw new Error('RECENT_TEST_REQUIRES_EXISTING_TIED_MESSAGE');
    const updated = { ...original, timestamp: '2026-10-06T23:00:00.123456Z' };
    expect((await collect('Captured tie')).map(({ id }) => id)).toEqual(expectedTies);
    try {
      await seedLegacy(primary, primary.accountId, {
        messages: [updated],
        removals: [],
        sourceCursor: 6,
      });
      const all = await collect();
      expect(all.map(({ id }) => id)).toEqual([
        original.chatId,
        ...expectedIds.filter((id) => id !== original.chatId),
      ]);
      expect(new Set(all.map(({ id }) => id)).size).toBe(expectedIds.length);
      const searched = await collect('Captured tie');
      expect(searched.map(({ id }) => id)).toEqual([
        original.chatId,
        ...expectedTies.filter((id) => id !== original.chatId),
      ]);
      expect(searched[0].lastMessageAt).toBe(updated.timestamp);
      expect((await store.messages(primary, primary.accountId, original.chatId)).items).toEqual([
        updated,
      ]);
    } finally {
      await seedLegacy(primary, primary.accountId, {
        messages: [original],
        removals: [],
        sourceCursor: 7,
      });
    }
    expect((await collect()).map(({ id }) => id)).toEqual(expectedIds);
  });

  test('same-chat message ID ties use C after timestamp equality and retain the actual selected title/time', async () => {
    const binding = makeBinding(primary);
    owned.push(binding);
    await store.ensureAccount(binding);
    const ids = ['a', 'A', 'z', 'É', 'é', 'Α', 'α', 'Б', 'б', '中', 'ف'];
    const messages = ids.map((id) => message(id, 'same-chat-ties', at, `Title from ${id}`));
    const expected = [...messages].sort((a, b) =>
      Buffer.compare(Buffer.from(b.id), Buffer.from(a.id)),
    );
    await seedLegacy(binding, binding.accountId, { messages, removals: [], sourceCursor: 1 });
    expect((await store.messages(binding, binding.accountId, 'same-chat-ties')).items).toEqual(
      expected,
    );
    expect((await store.chats(binding, binding.accountId)).items).toEqual([
      { id: 'same-chat-ties', title: expected[0].chatTitle, lastMessageAt: at, mode: null },
    ]);
  });
});
