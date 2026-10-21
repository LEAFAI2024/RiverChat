import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import type { WhatsAppPage, WhatsAppMessage, WhatsAppMessageQuery } from 'librechat-data-provider';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp message content search with real isolated PostgreSQL', () => {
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
  const tenantId = `whatsapp-message-search-${randomUUID()}`;
  const riverUserId = `isolated-owner-${randomUUID()}`;
  const binding = (owner: WhatsAppOwner): WhatsAppBinding => ({
    ...owner,
    accountId: randomUUID(),
    label: 'Isolated message search fixture',
    storePath: join(tmpdir(), `unused-message-search-${randomUUID()}`),
    timeZone: 'Asia/Singapore',
  });
  const primary = binding({ tenantId, riverUserId });
  const sibling = binding(primary);
  const otherUser = binding({ tenantId, riverUserId: `isolated-other-${randomUUID()}` });
  const otherTenant = binding({ tenantId: `${tenantId}-other`, riverUserId });
  const bindings = [primary, sibling, otherUser, otherTenant];
  const owned: WhatsAppBinding[] = [];
  const sourceDirectories: string[] = [];
  const chatId = '120363901001@g.us';
  let verified = false;
  let revoked = false;
  let app: express.Express;
  const reported: string[] = [];

  const message = (id: string, fields: Partial<WhatsAppMessage> = {}): WhatsAppMessage => ({
    id,
    chatId,
    timestamp: '2026-10-07T00:00:00.000000Z',
    fromMe: false,
    senderId: '90111111111@lid',
    ...fields,
  });
  const matching = Array.from({ length: 1061 }, (_, index) =>
    message(`match-${String(index).padStart(4, '0')}`, {
      timestamp: `2026-10-06T00:00:00.${String(index).padStart(6, '0')}Z`,
      text: 'Needle 中文',
    }),
  );
  const micros = Array.from({ length: 151 }, (_, index) =>
    message(`micro-${String(151 - index).padStart(3, '0')}`, {
      timestamp: `2026-10-05T00:00:00.${String(index).padStart(6, '0')}Z`,
      text: 'microsecond needle',
    }),
  );
  const types = ['image', 'video', 'audio', 'document'] as const;
  const fixtures = [
    ...Array.from({ length: 75 }, (_, index) =>
      message(`newer-${index}`, { text: 'Unrelated recent message' }),
    ),
    ...matching,
    ...micros,
    message('literal', { text: "Literal 50%_done ' OR 1=1 -- C:\\files\\report" }),
    message('wildcard-decoy', { text: 'Literal 50AXdone' }),
    message('caption', { media: { type: 'image', caption: '工程維修 中文 caption' } }),
    message('filename', { media: { type: 'document', filename: '工程報價 中文.PDF' } }),
    message('no-content'),
    message('removed', {
      text: 'removed-only-needle',
      media: { type: 'document', filename: 'removed.pdf' },
    }),
    ...types.map((type) =>
      message(`type-${type}`, { media: { type, filename: 'typed attachment' } }),
    ),
    message('sender-b', {
      senderId: '90222222222@lid',
      text: 'sender-filter',
      media: { type: 'document' },
    }),
    message('sender-absent', { senderId: undefined, text: 'sender-filter' }),
    message('http-link', { text: 'Visit https://example.org/report?q=1.' }),
    message('http-caption', { media: { type: 'image', caption: 'See HTTP://example.org:8080/' } }),
    message('ipv6-link', { text: 'http://[::1]/report' }),
    message('non-http-link', { text: 'ftp://example.org www.example.org javascript:alert(1)' }),
    message('empty-host-link', { text: 'https://' }),
    message('invalid-host-link', { text: 'http://?a=1 http://[broken] http://invalid:port' }),
    message('embedded-scheme-link', { text: 'nothttps://example.org' }),
    message('credential-link', { text: 'https://name:password@example.org' }),
    message('filename-link', { media: { type: 'document', filename: 'https://example.org' } }),
    message('declared-link-only', { media: { type: 'link' } }),
    message('date-low', { text: 'date-boundary', timestamp: '2026-10-04T00:00:00.123456Z' }),
    message('date-mid', { text: 'date-boundary', timestamp: '2026-10-04T08:00:00.123457+08:00' }),
    message('date-high', { text: 'date-boundary', timestamp: '2026-10-04T00:00:00.123458Z' }),
  ];
  const read = (
    query?: WhatsAppMessageQuery,
    cursor?: string,
    owner = primary,
    targetChat = chatId,
  ) => store.messages(owner, owner.accountId, targetChat, cursor, query);
  const ids = (page: WhatsAppPage<WhatsAppMessage>) => page.items.map(({ id }) => id);
  const next = (page: WhatsAppPage<WhatsAppMessage>): string => {
    if (page.nextCursor === null) throw new Error('MESSAGE_SEARCH_TEST_REQUIRES_CURSOR');
    return page.nextCursor;
  };
  const route = (account = primary.accountId, chat = chatId) =>
    `/whatsapp/accounts/${encodeURIComponent(account)}/chats/${encodeURIComponent(chat)}/messages`;
  const http = (query = '', owner = primary, account = owner.accountId, chat = chatId) =>
    request(app)
      .get(`${route(account, chat)}${query ? `?${query}` : ''}`)
      .set('x-isolated-tenant', owner.tenantId)
      .set('x-isolated-user', owner.riverUserId);

  beforeAll(async () => {
    const actual = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (
      actual.rows.length !== 1 ||
      actual.rows[0].database !== 'leaf_foundation_test' ||
      actual.rows[0].role !== 'leaf_test'
    )
      throw new Error('MESSAGE_SEARCH_TEST_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await store.bootstrap();
    for (const account of bindings) {
      mkdirSync(account.storePath);
      sourceDirectories.push(account.storePath);
      const sourcePath = join(account.storePath, 'wacli.db');
      const source = new DatabaseSync(sourcePath);
      source.exec(`CREATE TABLE contacts(jid TEXT PRIMARY KEY,phone TEXT,push_name TEXT,
        full_name TEXT,first_name TEXT,business_name TEXT,system_name TEXT,updated_at INTEGER)`);
      source.close();
      owned.push(account);
      await store.ensureAccount(account);
      await store.claimSource(account, account.accountId, sourcePath);
      await store.capture(account, account.accountId, {
        messages:
          account === primary
            ? [
                ...fixtures,
                message('other-chat-only', {
                  chatId: '120363901002@g.us',
                  text: 'other-chat-private',
                }),
                ...Array.from({ length: 121 }, (_, index) =>
                  message(`invalid-link-${index}`, {
                    chatId: '120363901003@g.us',
                    text: 'http://[broken]',
                  }),
                ),
                ...Array.from({ length: 65 }, (_, index) =>
                  message(`valid-link-${String(index).padStart(3, '0')}`, {
                    chatId: '120363901003@g.us',
                    timestamp: '2026-10-06T00:00:00Z',
                    text: 'https://example.org/report',
                  }),
                ),
              ]
            : [
                message('foreign-private', { text: `foreign-private-${account.accountId}` }),
                ...matching.slice(0, 60),
              ],
        removals: [],
        sourceCursor: 1,
      });
    }
    await store.capture(primary, primary.accountId, {
      messages: [],
      removals: [{ chatId, messageId: 'removed' }],
      sourceCursor: 2,
    });
    app = express();
    app.set('query parser', 'extended');
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool,
        bindings: JSON.stringify(bindings),
        publicOrigin: 'http://isolated-test.invalid',
        /** Test owner headers exercise the router boundary, not production authentication. */
        requireAuth(req, res, nextMiddleware) {
          if (
            !bindings.some(
              (account) =>
                account.tenantId === req.get('x-isolated-tenant') &&
                account.riverUserId === req.get('x-isolated-user'),
            )
          ) {
            res.status(401).end();
            return;
          }
          nextMiddleware();
        },
        async context(req) {
          const tenant = req.get('x-isolated-tenant');
          const user = req.get('x-isolated-user');
          if (revoked || !tenant || !user) throw new FoundationError('SESSION_INVALID');
          return { tenantId: tenant, riverUserId: user };
        },
        async authorizeWrite() {
          throw new Error('MESSAGE_SEARCH_TEST_MUST_NOT_AUTHORIZE_WRITES');
        },
        reportFailure(code) {
          reported.push(code);
        },
      }),
    );
  });

  afterAll(async () => {
    try {
      if (verified)
        for (const account of owned) {
          const values = [account.tenantId, account.riverUserId, account.accountId];
          await pool.query(
            'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
            values,
          );
          const remaining = await pool.query<{ count: string }>(
            `SELECT count(*) AS count FROM (
          SELECT 1 FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
          UNION ALL SELECT 1 FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
          UNION ALL SELECT 1 FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
        ) owned_rows`,
            values,
          );
          if (remaining.rows.length !== 1 || remaining.rows[0].count !== '0')
            throw new Error(`MESSAGE_SEARCH_TEST_CLEANUP_FAILED:${account.accountId}`);
        }
    } finally {
      await pool.end();
      for (const directory of sourceDirectories)
        rmSync(directory, { recursive: true, force: true });
    }
  });

  test('filters before LIMIT, traverses 1061 older matches with no cap or duplicate', async () => {
    expect(ids(await read()).every((id) => !id.startsWith('match-'))).toBe(true);
    const all: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await read({ search: 'needle 中文' }, cursor);
      expect(page.items.length).toBeLessThanOrEqual(50);
      all.push(...ids(page));
      cursor = page.nextCursor === null ? undefined : page.nextCursor;
    } while (cursor);
    expect(all).toEqual([...matching].reverse().map(({ id }) => id));
    expect(new Set(all).size).toBe(1061);
  });

  test('uses actual microsecond timestamps, including opposite lexical IDs', async () => {
    const first = await read({ search: 'microsecond needle' });
    const second = await read({ search: 'microsecond needle' }, next(first));
    const third = await read({ search: 'microsecond needle' }, next(second));
    const fourth = await read({ search: 'microsecond needle' }, next(third));
    expect([...ids(first), ...ids(second), ...ids(third), ...ids(fourth)]).toEqual(
      [...micros].reverse().map(({ id }) => id),
    );
    expect(fourth.nextCursor).toBeNull();
    const decoded = JSON.parse(Buffer.from(next(first), 'base64url').toString('utf8'));
    expect(decoded.at).toBe('2026-10-05T00:00:00.000101Z');
  });

  test.each([
    ['工程維修', 'caption'],
    ['工程報價', 'filename'],
    ["' OR 1=1 --", 'literal'],
    ['%_', 'literal'],
    ['C:\\files\\report', 'literal'],
  ])('searches literal text/caption/filename: %s', async (search, id) => {
    expect(ids(await read({ search }))).toEqual([id]);
  });

  test('case insensitive literal search, absence and removal do not fabricate results', async () => {
    expect(ids(await read({ search: '中文.pdf' }))).toEqual(['filename']);
    for (const search of [
      'absent needle',
      "'; DROP TABLE leaf_whatsapp.messages; --",
      'removed-only-needle',
    ])
      expect(await read({ search })).toEqual({ items: [], nextCursor: null });
    expect(await read({ search: '  ', type: 'all' })).toEqual(await read());
  });

  test.each(types)('browses only source media type %s', async (type) => {
    const page = await read({ type });
    expect(ids(page)).toContain(`type-${type}`);
    expect(page.items.every((item) => item.media?.type === type)).toBe(true);
    expect(ids(page)).not.toContain('removed');
  });

  test('link browsing requires an actual HTTP(S) text/caption URL', async () => {
    expect(ids(await read({ type: 'link' }))).toEqual(['ipv6-link', 'http-link', 'http-caption']);
  });

  test('paginates valid links beyond multiple pages of invalid URL candidates', async () => {
    const first = await read({ type: 'link' }, undefined, primary, '120363901003@g.us');
    const second = await read({ type: 'link' }, next(first), primary, '120363901003@g.us');
    expect([...ids(first), ...ids(second)]).toEqual(
      Array.from({ length: 65 }, (_, index) => `valid-link-${String(64 - index).padStart(3, '0')}`),
    );
    expect(first.items).toHaveLength(50);
    expect(second.items).toHaveLength(15);
    expect(second.nextCursor).toBeNull();
  });

  test('combines sender/search/type/date filters and excludes unknown senders', async () => {
    expect(
      ids(
        await read({
          senderId: '90222222222@lid',
          search: 'sender-filter',
          type: 'document',
          after: '2026-10-06T00:00:00Z',
          before: '2026-10-08T00:00:00Z',
        }),
      ),
    ).toEqual(['sender-b']);
    expect(await read({ senderId: '90333333333@lid' })).toEqual({ items: [], nextCursor: null });
    expect(await read({ senderId: '90222222222@lid', type: 'image' })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  test('date comparisons are timezone equivalent and strictly microsecond bounded', async () => {
    const page = await read({
      search: 'date-boundary',
      after: '2026-10-04T08:00:00.123456+08:00',
      before: '2026-10-04T00:00:00.123458Z',
    });
    expect(ids(page)).toEqual(['date-mid']);
  });

  test('binds cursor to all filters and retains default old cursor compatibility', async () => {
    const query: WhatsAppMessageQuery = {
      search: 'needle 中文',
      senderId: '90111111111@lid',
      after: '2026-10-05T00:00:00Z',
      before: '2026-10-07T00:00:00Z',
    };
    const cursor = next(await read(query));
    for (const changed of [
      undefined,
      { ...query, search: 'needle' },
      { ...query, senderId: '90222222222@lid' },
      { ...query, type: 'image' as const },
      { ...query, after: '2026-10-04T00:00:00Z' },
      { ...query, before: '2026-10-08T00:00:00Z' },
    ])
      await expect(read(changed, cursor)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    expect(
      await read(
        { ...query, search: ' needle 中文 ', type: 'all', after: '2026-10-05T08:00:00+08:00' },
        cursor,
      ),
    ).toEqual(await read(query, cursor));
    const oldCursor = next(await read());
    expect(await read({ type: 'all', search: ' ' }, oldCursor)).toEqual(
      await read(undefined, oldCursor),
    );
  });

  test('isolates owner/account/chat on actual queries and cursor replay', async () => {
    expect(await read({ search: 'other-chat-private' })).toEqual({ items: [], nextCursor: null });
    expect(await read({ search: `foreign-private-${sibling.accountId}` })).toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(
      store.messages(otherUser, primary.accountId, chatId, undefined, { search: 'Needle' }),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    await expect(
      store.messages(otherTenant, primary.accountId, chatId, undefined, { search: 'Needle' }),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    const cursor = next(await read({ search: 'Needle' }));
    for (const account of [sibling, otherUser, otherTenant])
      await expect(read({ search: 'Needle' }, cursor, account)).rejects.toThrow(
        'WHATSAPP_CURSOR_INVALID',
      );
    await expect(read({ search: 'Needle' }, cursor, primary, '120363901002@g.us')).rejects.toThrow(
      'WHATSAPP_CURSOR_INVALID',
    );
  });

  test('HTTP preserves the page contract, exact source payload and cache boundary', async () => {
    const response = await http(
      new URLSearchParams({
        search: '工程報價',
        type: 'document',
        senderId: '90111111111@lid',
      }).toString(),
    ).expect(200);
    expect(response.body).toEqual(
      await read({ search: '工程報價', type: 'document', senderId: '90111111111@lid' }),
    );
    expect(Object.keys(response.body).sort()).toEqual(['items', 'nextCursor']);
    expect(response.headers['cache-control']).toBe('no-store');
    const first = await http('search=Needle').expect(200);
    const page: WhatsAppPage<WhatsAppMessage> = first.body;
    await http(new URLSearchParams({ search: 'Needle', cursor: next(page) }).toString()).expect(
      200,
    );
    await http(new URLSearchParams({ search: '工程報價', cursor: next(page) }).toString()).expect(
      400,
    );
  });

  test.each([
    'unknown=1',
    'ownerId=forged',
    'search[]=a',
    'search[a]=b',
    'type[0]=image',
    'cursor[]=a',
    'after[x]=a',
    'senderId[]=a',
    'search=a&search=b',
    'type=image&type=video',
    'senderId=a&senderId=b',
    'after=a&after=b',
    'before=a&before=b',
    'cursor=a&cursor=b',
    'type=image&%74ype=image',
    'type=photo',
    'senderId=',
    'after=2026-10-07',
    'after=2026-10-07T00%3A00%3A00',
    'after=2026-10-07T00%3A00%3A00Z&before=2026-10-06T00%3A00%3A00Z',
    `search=${'a'.repeat(257)}`,
    'search=%00',
    'senderId=%00',
  ])('HTTP rejects unknown/bracket/duplicate/invalid query: %s', async (query) => {
    const result = await http(query).expect(400);
    expect(result.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MESSAGE_QUERY_INVALID',
      write_allowed: false,
    });
  });

  test('HTTP rejects auth, foreign ownership, invalid cursor and revoked context', async () => {
    await request(app).get(route()).expect(401);
    await http('search=Needle', otherUser, primary.accountId).expect(404);
    await http('search=Needle', otherTenant, primary.accountId).expect(404);
    expect((await http('cursor=invalid').expect(400)).body.error_code).toBe(
      'WHATSAPP_CURSOR_INVALID',
    );
    revoked = true;
    try {
      expect((await http('search=Needle').expect(401)).body.error_code).toBe('SESSION_INVALID');
    } finally {
      revoked = false;
    }
    expect(reported).toContain('WHATSAPP_MESSAGE_QUERY_INVALID');
  });
});
