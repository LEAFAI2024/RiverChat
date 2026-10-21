import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { WhatsAppBinding } from './types';
import type { WhatsAppMessage } from 'librechat-data-provider';
import { FoundationError } from '../foundation/types';
import { WhatsAppStore } from './store';
import { createWhatsAppRouter } from './http';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;
integration('private preferences on isolated PostgreSQL and synthetic HTTP', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    connectionTimeoutMillis: 3000,
    statement_timeout: 10000,
    max: 3,
  });
  const store = new WhatsAppStore(pool);
  const owned: WhatsAppBinding[] = [];
  let primary: WhatsAppBinding;
  let verified = false;
  const at = '2026-10-07T10:00:00.123456Z';
  function message(
    id: string,
    timestamp = at,
    fromMe = false,
    chatId = '60188888888@s.whatsapp.net',
  ): WhatsAppMessage {
    return { id, timestamp, fromMe, chatId, text: 'Synthetic fixture', chatTitle: 'Needle' };
  }
  async function account(owner?: WhatsAppBinding) {
    const binding = {
      tenantId: owner?.tenantId ?? `preferences-${randomUUID()}`,
      riverUserId: owner?.riverUserId ?? `synthetic-${randomUUID()}`,
      accountId: randomUUID(),
      label: 'Synthetic preferences',
      storePath: join(tmpdir(), `preferences-unused-${randomUUID()}`),
      timeZone: 'Asia/Singapore',
    };
    owned.push(binding);
    await store.ensureAccount(binding);
    return binding;
  }
  const capture = (messages: WhatsAppMessage[], binding = primary) =>
    store.capture(binding, binding.accountId, { messages, removals: [], sourceCursor: 1 });
  const prefs = (
    input?: Parameters<WhatsAppStore['preferences']>[3],
    binding = primary,
    chatId = '60188888888@s.whatsapp.net',
  ) => store.preferences(binding, binding.accountId, chatId, input);
  const chats = (sort: 'newest' | 'oldest' = 'newest', cursor?: string, unread = false) =>
    store.preferredChats(
      primary,
      primary.accountId,
      cursor,
      'Needle',
      'all',
      sort,
      undefined,
      unread,
    );
  beforeAll(async () => {
    const result = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (result.rows[0]?.database !== 'leaf_foundation_test' || result.rows[0]?.role !== 'leaf_test')
      throw new Error('PREFERENCES_REQUIRE_ISOLATED_DATABASE');
    verified = true;
    await store.bootstrap();
  });
  beforeEach(async () => {
    primary = await account();
  });
  afterEach(async () => {
    if (!verified) return;
    for (const binding of owned.splice(0)) {
      const values = [binding.tenantId, binding.riverUserId, binding.accountId];
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        values,
      );
      const remaining = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM leaf_whatsapp.preferences
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        values,
      );
      if (remaining.rows[0].count !== '0') throw new Error('PREFERENCES_SCOPED_ROWS_NOT_REMOVED');
    }
  });
  afterAll(async () => pool.end());

  test('transcription is off for each new account and missing legacy values migrate to off', async () => {
    const sibling = await account(primary);
    expect(
      (await store.account(primary, primary.accountId)).settings.voiceTranscriptionEnabled,
    ).toBe(false);
    const settings = (await store.account(primary, primary.accountId)).settings;
    await store.settings(
      primary,
      primary.accountId,
      { ...settings, voiceTranscriptionEnabled: true },
      1,
    );
    expect(
      (await store.account(primary, primary.accountId)).settings.voiceTranscriptionEnabled,
    ).toBe(true);
    expect(
      (await store.account(sibling, sibling.accountId)).settings.voiceTranscriptionEnabled,
    ).toBe(false);

    await pool.query(
      `UPDATE leaf_whatsapp.accounts SET settings=settings-'voiceTranscriptionEnabled'
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [primary.tenantId, primary.riverUserId, primary.accountId],
    );
    await store.bootstrap();
    expect(
      (await store.account(primary, primary.accountId)).settings.voiceTranscriptionEnabled,
    ).toBe(false);
  });

  test('counts all incoming history, exact microseconds/tied IDs, monotonic reads, outgoing exclusion and removals', async () => {
    await capture([
      ...Array.from({ length: 12001 }, (_, i) =>
        message(`historical-${i}`, '2026-10-06T00:00:00Z'),
      ),
      message('a'),
      message('b'),
      message('c', '2026-10-07T10:00:00.123457Z'),
      message('outgoing', '2026-10-07T10:00:00.123458Z', true),
    ]);
    expect((await prefs()).unreadCount).toBe(12004);
    expect((await prefs({ readPosition: { messageId: 'a', timestamp: at } })).unreadCount).toBe(2);
    const pinned = await prefs({ pinned: true });
    expect(pinned.readPosition).toEqual({ messageId: 'a', timestamp: at });
    await prefs({ readPosition: { messageId: 'historical-0', timestamp: '2026-10-06T00:00:00Z' } });
    expect(
      await new WhatsAppStore(pool).preferences(
        primary,
        primary.accountId,
        '60188888888@s.whatsapp.net',
      ),
    ).toEqual(pinned);
    expect((await prefs({ readPosition: { messageId: 'b', timestamp: at } })).unreadCount).toBe(1);
    await store.capture(primary, primary.accountId, {
      messages: [],
      removals: [{ chatId: '60188888888@s.whatsapp.net', messageId: 'c' }],
      sourceCursor: 2,
    });
    expect((await prefs()).unreadCount).toBe(0);
    expect((await prefs()).pinned).toBe(true);
    expect((await chats('newest', undefined, true)).items).toEqual([]);
    await expect(
      prefs({ readPosition: { messageId: 'c', timestamp: '2026-10-07T10:00:00.123457Z' } }),
    ).rejects.toThrow('WHATSAPP_READ_POSITION_INVALID');
  });

  test.each(['newest', 'oldest'] as const)(
    'pins before paging, chronological %s within both sections, full ties/search/unread',
    async (sort) => {
      const messages = Array.from({ length: 151 }, (_, i) =>
        message(
          'm',
          `2026-10-07T10:00:00.12345${i % 10}Z`,
          i === 150,
          `${60190000000 + i}@s.whatsapp.net`,
        ),
      );
      await capture(messages);
      for (const entry of messages.slice(0, 65))
        await prefs({ pinned: true }, primary, entry.chatId);
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await chats(sort, cursor);
        ids.push(...page.items.map((chat) => chat.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const section = (entries: WhatsAppMessage[]) => {
        const chronological = [...entries].sort((a, b) => {
          if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
          return Buffer.compare(Buffer.from(a.chatId), Buffer.from(b.chatId));
        });
        if (sort === 'newest') chronological.reverse();
        return chronological.map((entry) => entry.chatId);
      };
      expect(ids).toEqual([...section(messages.slice(0, 65)), ...section(messages.slice(65))]);
      expect(new Set(ids).size).toBe(151);
      const first = await chats(sort);
      if (first.nextCursor === null) throw new Error('TEST_REQUIRES_CURSOR');
      await expect(chats(sort, first.nextCursor, true)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
      const unread = await chats(sort, undefined, true);
      expect(unread.items.every((chat) => chat.preferences?.unreadCount === 1)).toBe(true);
      expect(unread.items.every((chat) => chat.preferences?.pinned)).toBe(true);
      const decoded = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString()) as {
        at: string;
        pinned: boolean;
      };
      expect(decoded.at).toBe(first.items[first.items.length - 1].lastMessageAt);
      expect(decoded.pinned).toBe(true);
    },
  );

  test('tenant, owner, account isolation and durable pin/read independence', async () => {
    const sibling = await account(primary);
    const otherUser = await account({ ...primary, riverUserId: 'different-user' });
    const otherTenant = await account({ ...primary, tenantId: `other-${randomUUID()}` });
    for (const binding of [primary, sibling, otherUser, otherTenant])
      await capture([message('a')], binding);
    expect((await prefs()).dailySummaryEnabled).toBe(false);
    expect((await prefs({ dailySummaryEnabled: true })).dailySummaryEnabled).toBe(true);
    await prefs({ pinned: true });
    await prefs({ readPosition: { messageId: 'a', timestamp: at } });
    for (const binding of [sibling, otherUser, otherTenant])
      expect(await prefs(undefined, binding)).toMatchObject({
        pinned: false,
        dailySummaryEnabled: false,
        unreadCount: 1,
        readPosition: null,
      });
    await expect(
      store.preferences(otherUser, primary.accountId, '60188888888@s.whatsapp.net', {
        pinned: true,
      }),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    expect((await prefs({ pinned: false })).readPosition).toEqual({
      messageId: 'a',
      timestamp: at,
    });
  });

  test('base chat reads retain the exact original shape, chronology and cursor scope independently of pins', async () => {
    await capture(
      Array.from({ length: 65 }, (_, i) =>
        message('a', at, false, `${60190000000 + i}@s.whatsapp.net`),
      ),
    );
    const before = await store.chats(primary, primary.accountId);
    await prefs({ pinned: true }, primary, '60190000000@s.whatsapp.net');
    expect(await store.chats(primary, primary.accountId)).toEqual(before);
    expect(Object.keys(before.items[0]).sort()).toEqual(['id', 'lastMessageAt', 'mode', 'title']);
    if (before.nextCursor === null) throw new Error('TEST_REQUIRES_CURSOR');
    const injected = JSON.parse(Buffer.from(before.nextCursor, 'base64url').toString());
    injected.pinned = true;
    await expect(
      store.chats(
        primary,
        primary.accountId,
        Buffer.from(JSON.stringify(injected)).toString('base64url'),
      ),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    expect((await store.chats(primary, primary.accountId, before.nextCursor)).items).toHaveLength(
      15,
    );
    await expect(chats('newest', before.nextCursor)).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    const preferred = await chats();
    expect(preferred.items[0].id).toBe('60190000000@s.whatsapp.net');
    if (preferred.nextCursor === null) throw new Error('TEST_REQUIRES_CURSOR');
    await expect(store.chats(primary, primary.accountId, preferred.nextCursor)).rejects.toThrow(
      'WHATSAPP_CURSOR_INVALID',
    );
  });

  test('unknown snapshot stays unknown rather than becoming zero or complete phone unread', async () => {
    const values = [primary.tenantId, primary.riverUserId, primary.accountId];
    await pool.query(
      `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id) VALUES ($1,$2,$3,'60188888888@s.whatsapp.net')`,
      values,
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp.messages (tenant_id,river_user_id,account_id,chat_id,message_id,source_timestamp,payload,removed)
      VALUES ($1,$2,$3,'60188888888@s.whatsapp.net','a',$4,$5::jsonb,false)`,
      [...values, at, JSON.stringify(message('a'))],
    );
    expect(await prefs()).toMatchObject({ unreadCount: null, unreadScope: 'captured_history' });
    expect((await prefs({ pinned: true })).unreadCount).toBeNull();
    expect((await chats('newest', undefined, true)).items).toEqual([]);
    await capture([message('a')]);
    expect((await prefs()).unreadCount).toBe(1);
  });

  test('invalid/missing/unverified positions and late authorization failure cannot write', async () => {
    await capture([message('a')]);
    const initial = await prefs();
    for (const value of [
      {},
      { pinned: null },
      { pinned: 'true' },
      { pinned: true, extra: 1 },
      { readPosition: null },
      { readPosition: { messageId: '', timestamp: at } },
      { readPosition: { messageId: 'a' } },
      { readPosition: { messageId: 'a', timestamp: '2026-10-07T10:00:00.1234567Z' } },
    ]) {
      const invalid = JSON.parse(JSON.stringify(value));
      await expect(prefs(invalid)).rejects.toThrow('WHATSAPP_PREFERENCES_INVALID');
    }
    for (const position of [
      { messageId: 'absent', timestamp: at },
      { messageId: 'a', timestamp: '2026-10-07T10:00:00.123457Z' },
    ])
      await expect(prefs({ readPosition: position })).rejects.toThrow(
        'WHATSAPP_READ_POSITION_INVALID',
      );
    let checks = 0;
    await expect(
      store.preferences(
        primary,
        primary.accountId,
        '60188888888@s.whatsapp.net',
        { pinned: true },
        async () => {
          if (++checks === 2) throw new FoundationError('SESSION_INVALID');
        },
      ),
    ).rejects.toThrow('SESSION_INVALID');
    expect(checks).toBe(2);
    expect(await prefs()).toEqual(initial);
  });

  test('HTTP enforces origin, current bindings, identity, strict input and failure status', async () => {
    await capture([message('a')]);
    let bindings = [primary];
    let checks = 0;
    let retire = false;
    let revoke = false;
    const app = express();
    app.use(express.json());
    app.use(
      '/whatsapp',
      createWhatsAppRouter({
        pool,
        bindings: undefined,
        resolveBindings: async () => bindings,
        publicOrigin: 'http://synthetic.invalid',
        requireAuth: (req, res, next) => {
          if (req.get('x-test-owner') !== primary.riverUserId) {
            res.status(401).end();
            return;
          }
          next();
        },
        context: async () => primary,
        authorizeWrite: async () => {
          checks++;
          if (retire) bindings = [];
          if (revoke && checks % 2 === 0) throw new FoundationError('SESSION_INVALID');
        },
        reportFailure: () => undefined,
      }),
    );
    const url = `/whatsapp/accounts/${primary.accountId}/chats/60188888888@s.whatsapp.net/preferences`;
    const auth = (call: request.Test) =>
      call.set('x-test-owner', primary.riverUserId).set('Origin', 'http://synthetic.invalid');
    await request(app).patch(url).send({ pinned: true }).expect(401);
    await auth(request(app).patch(url))
      .set('Origin', 'http://wrong.invalid')
      .send({ pinned: true })
      .expect(403);
    await auth(request(app).patch(url))
      .send({ pinned: true, readPosition: { messageId: 'a', timestamp: at } })
      .expect(400);
    await auth(request(app).patch(url)).send({ pinned: true }).expect(200);
    expect((await auth(request(app).get(url)).expect(200)).body.pinned).toBe(true);
    revoke = true;
    expect(
      (await auth(request(app).patch(url)).send({ pinned: false }).expect(401)).body.success,
    ).toBe(false);
    expect((await prefs()).pinned).toBe(true);
    revoke = false;
    retire = true;
    await auth(request(app).patch(url)).send({ pinned: false }).expect(404);
    expect((await prefs()).pinned).toBe(true);
    bindings = [primary];
    for (const query of [
      'unread=1',
      'unread=true&unread=false',
      'unread[x]=true',
      'unread[__proto__]=true',
    ])
      await auth(
        request(app).get(`/whatsapp/accounts/${primary.accountId}/chats/preferred?${query}`),
      ).expect(400);
  });
});
