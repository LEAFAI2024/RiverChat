import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import type { WhatsAppMessage, WhatsAppChat, WhatsAppPage } from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp search: real isolated PostgreSQL and synthetic-auth HTTP', () => {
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
  const tenantId = `whatsapp-search-${randomUUID()}`;
  const riverUserId = `synthetic-owner-${randomUUID()}`;
  const makeBinding = (owner: WhatsAppOwner): WhatsAppBinding => ({
    ...owner,
    accountId: randomUUID(),
    label: 'Synthetic isolated search account',
    storePath: join(tmpdir(), `leaf-whatsapp-search-unused-${randomUUID()}`),
    timeZone: 'Asia/Singapore',
  });
  const primary = makeBinding({ tenantId, riverUserId });
  const sibling = makeBinding(primary);
  const otherUser = makeBinding({ tenantId, riverUserId: `synthetic-other-${randomUUID()}` });
  const otherTenant = makeBinding({ tenantId: `${tenantId}-other`, riverUserId });
  const bindings = [primary, sibling, otherUser, otherTenant];
  const owned: WhatsAppBinding[] = [];
  const sourceDirectories: string[] = [];
  const reported: string[] = [];
  let databaseVerified = false;
  let app: express.Express;

  const message = (
    chatId: string,
    chatTitle?: string,
    timestamp = '2026-10-06T10:00:00.000Z',
  ): WhatsAppMessage => ({
    id: `synthetic-message-${chatId}`,
    chatId,
    ...(chatTitle === undefined ? {} : { chatTitle }),
    timestamp,
    fromMe: false,
    text: 'Synthetic isolated search fixture',
  });
  const matching = Array.from({ length: 65 }, (_, index) => ({
    ...message(`match-${String(index).padStart(3, '0')}@g.us`, `Needle 中文 ${index}`),
    text: 'BodyPageOnly',
  }));
  const distractors = Array.from({ length: 65 }, (_, index) =>
    message(
      `newer-${String(index).padStart(3, '0')}@g.us`,
      `Unrelated newer chat ${index}`,
      '2026-10-06T11:00:00.000Z',
    ),
  );
  const special = [
    message('chinese@g.us', '工程維修小組'),
    message('mixed-title@g.us', 'PreMiXeD CaSe Team'),
    message('PREFIX-MiXeD-ID@s.whatsapp.net'),
    message('60123456789@s.whatsapp.net', 'Synthetic contact'),
    message('60123456780@s.whatsapp.net', 'Synthetic different contact'),
    message('local@60123456789', 'Synthetic domain-only digits'),
    message('literal-title@g.us', 'Literal 50%_done'),
    message('identifier%_tag@g.us', 'Literal identifier'),
    message('literal-decoy@g.us', 'Literal 50AXdone'),
    message('plain@g.us', 'Plain punctuation decoy'),
    message('quotes@g.us', "Literal ' OR 1=1 -- payload"),
    message('space@g.us', 'Team  Alpha'),
    message('max-length@g.us', 'x'.repeat(256)),
    message('renamed@g.us', 'HistoricalTitle'),
    message('removed@g.us', 'RemovedTitle'),
  ];
  const expectedMatches = [...matching].reverse().map(({ chatId }) => chatId);
  const seedLegacyChats = async (binding: WhatsAppBinding, messages: WhatsAppMessage[]) => {
    const values = [
      binding.tenantId,
      binding.riverUserId,
      binding.accountId,
      JSON.stringify(messages),
    ];
    await pool.query(
      `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id)
       SELECT DISTINCT $1,$2,$3,m->>'chatId' FROM jsonb_array_elements($4::jsonb) m
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO NOTHING`,
      values,
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp.messages AS stored
       (tenant_id,river_user_id,account_id,chat_id,message_id,source_timestamp,payload,removed)
       SELECT $1,$2,$3,m->>'chatId',m->>'id',(m->>'timestamp')::timestamptz,m,false
       FROM jsonb_array_elements($4::jsonb) m
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id)
       DO UPDATE SET source_timestamp=EXCLUDED.source_timestamp,payload=EXCLUDED.payload
       WHERE NOT stored.removed`,
      values,
    );
  };
  const read = (search?: string, cursor?: string, binding = primary) =>
    store.chats(binding, binding.accountId, cursor, search);
  const ids = (page: WhatsAppPage<WhatsAppChat>) => page.items.map(({ id }) => id);
  const route = (accountId = primary.accountId) => `/whatsapp/accounts/${accountId}/chats`;
  const http = (query = '', binding = primary, accountId = binding.accountId) =>
    request(app)
      .get(`${route(accountId)}${query ? `?${query}` : ''}`)
      .set('x-synthetic-search-tenant', binding.tenantId)
      .set('x-synthetic-search-user', binding.riverUserId);
  const requireCursor = (page: WhatsAppPage<WhatsAppChat>): string => {
    expect(page.nextCursor).toEqual(expect.any(String));
    if (page.nextCursor === null) throw new Error('SEARCH_TEST_REQUIRES_NEXT_CURSOR');
    return page.nextCursor;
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
      throw new Error('WHATSAPP_SEARCH_TEST_REQUIRES_ISOLATED_DATABASE');
    }
    databaseVerified = true;
    await store.bootstrap();
    for (const binding of bindings) {
      mkdirSync(binding.storePath);
      sourceDirectories.push(binding.storePath);
      const database = new DatabaseSync(join(binding.storePath, 'wacli.db'));
      try {
        database.exec(`CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
          full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
      } finally {
        database.close();
      }
      owned.push(binding);
      await store.ensureAccount(binding);
      await store.claimSource(binding, binding.accountId, join(binding.storePath, 'wacli.db'));
    }
    // Search must still cover historical rows with IDs that current capture rejects.
    await seedLegacyChats(primary, [...distractors, ...matching, ...special]);
    await seedLegacyChats(primary, [
      { ...message('renamed@g.us', 'CurrentTitle', '2026-10-06T12:00:00.000Z'), id: 'rename' },
      {
        ...message('body-only@g.us', 'Maintenance', '2026-10-06T09:00:00.000Z'),
        text: '水管漏水 LeakBodyOnly 50%_done',
      },
      {
        ...message('body-only@g.us', 'Maintenance', '2026-10-06T09:01:00.000Z'),
        id: 'newer-body',
        text: 'Latest unrelated message',
      },
      {
        ...message('caption-only@g.us', 'Photo discussion'),
        media: { type: 'image', caption: '天花板滲水 CaptionOnly' },
      },
      { ...message('removed@g.us', 'RemovedTitle'), text: 'DeletedBodyOnly' },
      { ...message('foreign-body@g.us', 'Local discussion'), text: 'Unrelated local content' },
    ]);
    await pool.query(
      `UPDATE leaf_whatsapp.messages SET removed=true,payload=NULL,source_timestamp=NULL
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
         AND chat_id='removed@g.us' AND message_id='synthetic-message-removed@g.us'`,
      [primary.tenantId, primary.riverUserId, primary.accountId],
    );
    await seedLegacyChats(primary, [
      {
        ...message('removed@g.us', 'Retained discussion', '2026-10-06T09:00:00.000Z'),
        id: 'retained-after-removal',
        text: 'Unrelated retained message',
      },
    ]);
    for (const binding of [sibling, otherUser, otherTenant]) {
      await seedLegacyChats(binding, [
        ...Array.from({ length: 60 }, (_, index) =>
          message(
            `foreign-${String(index).padStart(3, '0')}@g.us`,
            `Needle foreign ${index}`,
            '2026-10-06T13:00:00.000Z',
          ),
        ),
        message('foreign-secret@g.us', `Private ${binding.accountId}`),
        { ...message('foreign-body@g.us', 'Private body'), text: 'ForeignBodyOnly' },
      ]);
    }
    app = express();
    app.set('query parser', 'extended');
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool,
        bindings: JSON.stringify(bindings),
        publicOrigin: 'http://synthetic-search.invalid',
        /** Synthetic test adapter only; this does not validate production login/session auth. */
        requireAuth(req, res, next) {
          const tenant = req.get('x-synthetic-search-tenant');
          const user = req.get('x-synthetic-search-user');
          if (
            !bindings.some((binding) => binding.tenantId === tenant && binding.riverUserId === user)
          ) {
            res.status(401).end();
            return;
          }
          next();
        },
        async context(req) {
          const tenant = req.get('x-synthetic-search-tenant');
          const user = req.get('x-synthetic-search-user');
          if (!tenant || !user) throw new FoundationError('SESSION_INVALID');
          return { tenantId: tenant, riverUserId: user };
        },
        async authorizeWrite() {
          throw new Error('SEARCH_TEST_MUST_NOT_AUTHORIZE_WRITES');
        },
        reportFailure(code) {
          reported.push(code);
        },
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
          if (remaining.rows.length !== 1 || remaining.rows[0].count !== '0') {
            throw new Error(`WHATSAPP_SEARCH_TEST_CLEANUP_FAILED:${binding.accountId}`);
          }
        }
      }
    } finally {
      await pool.end();
      for (const directory of sourceDirectories) rmSync(directory, { recursive: true });
    }
  });

  test('filters older matches before LIMIT and paginates all 65 without gaps or duplicates', async () => {
    const unfiltered = await read();
    expect(unfiltered.items).toHaveLength(50);
    expect(ids(unfiltered).every((id) => id.startsWith('newer-') || id === 'renamed@g.us')).toBe(
      true,
    );
    const first = await read('needle');
    expect(ids(first)).toEqual(expectedMatches.slice(0, 50));
    const second = await read('needle', requireCursor(first));
    expect(ids(second)).toEqual(expectedMatches.slice(50));
    expect(second.nextCursor).toBeNull();
    expect(new Set([...ids(first), ...ids(second)]).size).toBe(65);
  });

  test('finds a single chat absent from the unfiltered first page', async () => {
    expect(ids(await read())).not.toContain('chinese@g.us');
    const page = await read('維修');
    expect(page.items).toMatchObject([{ id: 'chinese@g.us', title: '工程維修小組' }]);
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  test.each([
    ['水管漏水', 'body-only@g.us'],
    ['leakbodyonly', 'body-only@g.us'],
    ['天花板滲水', 'caption-only@g.us'],
    ['captiononly', 'caption-only@g.us'],
    ['50%_done', 'body-only@g.us'],
  ])('finds captured message text or captions, including older messages: %s', async (term, id) => {
    expect(ids(await read(term))).toContain(id);
    const response = await http(`search=${encodeURIComponent(term)}`);
    expect(response.status).toBe(200);
    expect(ids(response.body)).toContain(id);
  });

  test('does not return removed content or message matches from another account, user or tenant', async () => {
    expect(ids(await read('DeletedBodyOnly'))).toEqual([]);
    expect(ids(await read('ForeignBodyOnly'))).toEqual([]);
    expect(ids(await read('ForeignBodyOnly', undefined, sibling))).toEqual(['foreign-body@g.us']);
  });

  test('paginates message-content matches without gaps or duplicate conversations', async () => {
    const first = await read('BodyPageOnly');
    const second = await read('BodyPageOnly', requireCursor(first));
    expect(ids(first)).toEqual(expectedMatches.slice(0, 50));
    expect(ids(second)).toEqual(expectedMatches.slice(50));
    expect(second.nextCursor).toBeNull();
  });

  test('also finds message-content matches through the preferred chat endpoint', async () => {
    const response = await request(app)
      .get(`${route()}/preferred?search=LeakBodyOnly`)
      .set('x-synthetic-search-tenant', primary.tenantId)
      .set('x-synthetic-search-user', primary.riverUserId);
    expect(response.status).toBe(200);
    expect(ids(response.body)).toEqual(['body-only@g.us']);
  });

  test.each([
    ['mIxEd CaSe', 'mixed-title@g.us'],
    ['prefix-mixed-id', 'PREFIX-MiXeD-ID@s.whatsapp.net'],
    ['中文', 'match-064@g.us'],
  ])('matches Chinese and case-insensitive title/chat ID substrings: %s', async (term, id) => {
    const page = await read(term);
    expect(ids(page)).toContain(id);
    if (term !== '中文') expect(ids(page)).toEqual([id]);
  });

  test.each(['+60 (12) 345-6789', '60.12.345.6789', '(12) 345-6789'])(
    'matches formatting-normalized phone digits only in the localpart: %s',
    async (term) => {
      expect(ids(await read(term))).toEqual(['60123456789@s.whatsapp.net']);
    },
  );

  test('also matches unformatted digits literally anywhere in the chat ID', async () => {
    expect(ids(await read('60123456789'))).toEqual([
      'local@60123456789',
      '60123456789@s.whatsapp.net',
    ]);
  });

  test.each(['+', '().-', '+60letters123456789', '60123456781'])(
    'does not broaden invalid or nonmatching phone-like search: %s',
    async (term) => {
      expect(await read(term)).toEqual({ items: [], nextCursor: null });
    },
  );

  test.each(['%', '_', '%_'])(
    'treats SQL LIKE wildcard %s literally in title and chat ID',
    async (term) => {
      expect(ids(await read(term))).toEqual([
        'literal-title@g.us',
        'identifier%_tag@g.us',
        'body-only@g.us',
      ]);
    },
  );

  test('treats SQL injection text as a literal substring, without broadening results', async () => {
    expect(ids(await read("' OR 1=1 --"))).toEqual(['quotes@g.us']);
    expect(await read("' OR '1'='1")).toEqual({ items: [], nextCursor: null });
    expect(await read("'; DROP TABLE leaf_whatsapp.chats; --")).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(ids(await read('needle'))).toEqual(expectedMatches.slice(0, 50));
  });

  test('returns an empty terminal page for a nonmatching term', async () => {
    expect(await read('nonexistent synthetic search')).toEqual({ items: [], nextCursor: null });
  });

  test('trims surrounding whitespace, preserves inner whitespace, and treats empty search as absent', async () => {
    expect(await read(' \tneedle\n ')).toEqual(await read('needle'));
    expect(await read('')).toEqual(await read());
    expect(await read(' \t\n ')).toEqual(await read());
    expect(ids(await read(' Team  Alpha '))).toEqual(['space@g.us']);
    expect(await read('Team Alpha')).toEqual({ items: [], nextCursor: null });
    const cursor = requireCursor(await read());
    expect(await read(' \t ', cursor)).toEqual(await read(undefined, cursor));
  });

  test('binds cursors to the search and permits the same trimmed term', async () => {
    const cursor = requireCursor(await read('needle'));
    expect(ids(await read(' \tneedle\n', cursor))).toEqual(expectedMatches.slice(50));
    for (const term of ['中文', '', undefined]) {
      await expect(read(term, cursor)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    }
    await expect(read('needle', requireCursor(await read()))).rejects.toThrow(
      'WHATSAPP_CURSOR_INVALID',
    );
  });

  test('scopes matching rows and cursors to tenant, user, and account', async () => {
    const cursor = requireCursor(await read('needle'));
    for (const binding of [sibling, otherUser, otherTenant]) {
      expect(await read(`Private ${binding.accountId}`)).toEqual({ items: [], nextCursor: null });
      expect(ids(await read('needle', undefined, binding))).toHaveLength(50);
      expect(
        ids(await read('needle', undefined, binding)).every((id) => id.startsWith('foreign-')),
      ).toBe(true);
      await expect(read('needle', cursor, binding)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    }
    for (const owner of [otherUser, otherTenant]) {
      await expect(store.chats(owner, primary.accountId, undefined, 'needle')).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
    }
    await expect(
      read('needle', undefined, { ...primary, accountId: randomUUID() }),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
  });

  test('searches the latest active chat title and excludes fully removed chats', async () => {
    expect(await read('HistoricalTitle')).toEqual({ items: [], nextCursor: null });
    expect(await read('RemovedTitle')).toEqual({ items: [], nextCursor: null });
    expect(ids(await read('CurrentTitle'))).toEqual(['renamed@g.us']);
  });

  test('accepts the 256-character boundary and rejects longer or NUL-containing search', async () => {
    expect(ids(await read('x'.repeat(256)))).toEqual(['max-length@g.us']);
    await expect(read('x'.repeat(257))).rejects.toThrow('WHATSAPP_SEARCH_INVALID');
    await expect(read('needle\0')).rejects.toThrow('WHATSAPP_SEARCH_INVALID');
  });

  test('serves both search pages through real HTTP with synthetic authentication', async () => {
    const first = await http(`search=${encodeURIComponent(' \tneedle\n ')}`).expect(200);
    expect(first.body.items).toHaveLength(50);
    expect(first.headers['cache-control']).toBe('no-store');
    const page = first.body as WhatsAppPage<WhatsAppChat>;
    expect(ids(page)).toEqual(expectedMatches.slice(0, 50));
    const cursor = requireCursor(page);
    const second = await http(`search=needle&cursor=${encodeURIComponent(cursor)}`).expect(200);
    expect(second.body).toMatchObject({ nextCursor: null });
    expect(ids(second.body as WhatsAppPage<WhatsAppChat>)).toEqual(expectedMatches.slice(50));
    const rejected = await http(`search=維修&cursor=${encodeURIComponent(cursor)}`).expect(400);
    expect(rejected.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_CURSOR_INVALID',
      write_allowed: false,
    });
  });

  test.each([
    'search=needle&search=other',
    'search[]=needle',
    'search[term]=needle',
    'search[0]=needle&search[1]=other',
    `search=${'x'.repeat(257)}`,
    'search=needle%00',
  ])('rejects malformed search through the real HTTP parser: %s', async (query) => {
    const before = reported.length;
    const response = await http(query).expect(400);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_SEARCH_INVALID',
      write_allowed: false,
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(reported.slice(before)).toEqual(['WHATSAPP_SEARCH_INVALID']);
  });

  test('preserves empty HTTP search and enforces owner/account privacy', async () => {
    await request(app).get(route()).expect(401);
    const absent = await http().expect(200);
    expect((await http('search=')).body).toEqual(absent.body);
    expect((await http('search=%20%09%20')).body).toEqual(absent.body);
    const empty = await http('search=nonexistent').expect(200);
    expect(empty.body).toEqual({ items: [], nextCursor: null });
    for (const binding of [otherUser, otherTenant]) {
      const denied = await http('search=needle', binding, primary.accountId).expect(404);
      expect(denied.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
        write_allowed: false,
      });
    }
    const ownSibling = await http('search=needle', primary, sibling.accountId).expect(200);
    expect(
      ids(ownSibling.body as WhatsAppPage<WhatsAppChat>).every((id) => id.startsWith('foreign-')),
    ).toBe(true);
    const foreignSecret = await http(
      `search=${encodeURIComponent(`Private ${sibling.accountId}`)}`,
    ).expect(200);
    expect(foreignSecret.body).toEqual({ items: [], nextCursor: null });
  });
});
