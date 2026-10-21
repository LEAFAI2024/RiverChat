import { Pool } from 'pg';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { WhatsAppChatFilter, WhatsAppMessage } from 'librechat-data-provider';
import type { WhatsAppBinding } from './types';
import { validateWhatsAppMessage, WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp groups and exact messages on real isolated PostgreSQL', () => {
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
  const tenantId = `whatsapp-groups-${randomUUID()}`;
  const bindings: WhatsAppBinding[] = [];
  let verified = false;
  let primary: WhatsAppBinding;
  let sibling: WhatsAppBinding;
  let otherUser: WhatsAppBinding;
  let otherTenant: WhatsAppBinding;
  const message = (
    chatId: string,
    id = 'source',
    timestamp = '2026-10-06T10:00:00Z',
  ): WhatsAppMessage => ({
    id,
    chatId,
    timestamp,
    fromMe: false,
    text: 'Synthetic group source',
    chatTitle: 'Synthetic Needle',
  });
  const capture = (binding: WhatsAppBinding, messages: WhatsAppMessage[]) =>
    store.capture(binding, binding.accountId, { messages, removals: [], sourceCursor: 1 });
  const create = async (riverUserId = 'synthetic-owner', tenant = tenantId) => {
    const binding: WhatsAppBinding = {
      tenantId: tenant,
      riverUserId,
      accountId: randomUUID(),
      label: 'Synthetic group test',
      storePath: join(tmpdir(), `leaf-groups-unused-${randomUUID()}`),
      timeZone: 'Asia/Singapore',
    };
    bindings.push(binding);
    await store.ensureAccount(binding);
    return binding;
  };
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('GROUP_TEST_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await store.bootstrap();
    primary = await create();
    sibling = await create();
    otherUser = await create('synthetic-other');
    otherTenant = await create('synthetic-owner', `${tenantId}-other`);
    await capture(primary, [
      ...Array.from({ length: 121 }, (_, i) => message(`${120363000000 + i}@g.us`)),
      ...Array.from({ length: 65 }, (_, i) => message(`${60000000000 + i}@s.whatsapp.net`)),
      ...Array.from({ length: 65 }, (_, i) => message(`${90000000000 + i}@lid`)),
      message('60111111111-1234567890@g.us'),
    ]);
    const legacy = [
      message('status@broadcast'),
      message('123@newsletter'),
      message('synthetic@g.us'),
      message('123@g.us.extra'),
      message('123@lid.extra'),
      message('arbitrary'),
      message('123@g.us\n'),
    ];
    // Preserve the legacy-read case without passing invalid IDs through new capture validation.
    for (const entry of legacy) {
      const values = [primary.tenantId, primary.riverUserId, primary.accountId, entry.chatId];
      await pool.query(
        `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id)
         VALUES ($1,$2,$3,$4)`,
        values,
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp.messages
         (tenant_id,river_user_id,account_id,chat_id,message_id,source_timestamp,payload,removed)
         VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::jsonb,false)`,
        [...values, entry.id, entry.timestamp, JSON.stringify(entry)],
      );
    }
  });
  afterAll(async () => {
    try {
      if (verified)
        for (const binding of bindings)
          await pool.query(
            'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
            [binding.tenantId, binding.riverUserId, binding.accountId],
          );
    } finally {
      await pool.end();
    }
  });

  test.each(['group', 'direct'] as const)(
    'filters %s server-wide before pagination without duplicates or omissions',
    async (kind: WhatsAppChatFilter) => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.chats(primary, primary.accountId, cursor, undefined, kind);
        expect(page.items.length).toBeLessThanOrEqual(50);
        ids.push(...page.items.map((chat) => chat.id));
        cursor = page.nextCursor === null ? undefined : page.nextCursor;
      } while (cursor !== undefined);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(kind === 'group' ? 122 : 130);
      const expected =
        kind === 'group'
          ? [
              ...Array.from({ length: 121 }, (_, i) => `${120363000000 + i}@g.us`),
              '60111111111-1234567890@g.us',
            ]
          : [
              ...Array.from({ length: 65 }, (_, i) => `${60000000000 + i}@s.whatsapp.net`),
              ...Array.from({ length: 65 }, (_, i) => `${90000000000 + i}@lid`),
            ];
      expect(ids).toEqual(expected.sort().reverse());
    },
  );
  test('keeps all as the backward-compatible default, including unclassified stored chats', async () => {
    const omitted = await store.chats(primary, primary.accountId);
    const explicit = await store.chats(primary, primary.accountId, undefined, undefined, 'all');
    expect(explicit).toEqual(omitted);
    expect(omitted.items.some((chat) => chat.id === 'synthetic@g.us')).toBe(true);
  });
  test('binds cursors to filter, search, owner, tenant and account', async () => {
    const group = await store.chats(primary, primary.accountId, undefined, 'Needle', 'group');
    if (!group.nextCursor) throw new Error('GROUP_TEST_REQUIRES_CURSOR');
    for (const kind of ['all', 'direct'] as const)
      await expect(
        store.chats(primary, primary.accountId, group.nextCursor, 'Needle', kind),
      ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      store.chats(primary, primary.accountId, group.nextCursor, 'Changed', 'group'),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    for (const binding of [sibling, otherUser, otherTenant])
      await expect(
        store.chats(binding, binding.accountId, group.nextCursor, 'Needle', 'group'),
      ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    const old = await store.chats(primary, primary.accountId);
    if (!old.nextCursor) throw new Error('GROUP_TEST_REQUIRES_ALL_CURSOR');
    await expect(
      store.chats(primary, primary.accountId, old.nextCursor, undefined, 'group'),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    const next = await store.chats(primary, primary.accountId, group.nextCursor, 'Needle', 'group');
    expect(next.items).toHaveLength(50);
  });
  test('keeps filter/search intersection and literal search semantics', async () => {
    await capture(sibling, [message('120363099001@g.us'), message('60199999999@s.whatsapp.net')]);
    expect(
      (await store.chats(sibling, sibling.accountId, undefined, 'Needle', 'group')).items.map(
        (c) => c.id,
      ),
    ).toEqual(['120363099001@g.us']);
    expect(
      (await store.chats(sibling, sibling.accountId, undefined, 'Needle', 'direct')).items.map(
        (c) => c.id,
      ),
    ).toEqual(['60199999999@s.whatsapp.net']);
    expect(
      (await store.chats(sibling, sibling.accountId, undefined, "' OR 1=1 --", 'group')).items,
    ).toEqual([]);
  });
  test('validates metadata through actual capture and retrieves only the exact owner/account/chat/message', async () => {
    const chatId = '120363088001@g.us';
    const original: WhatsAppMessage = {
      ...message(chatId, 'original'),
      senderName: 'Synthetic exact sender',
      senderId: '90000000000@lid',
      replyTo: { messageId: 'prior', senderId: '60100000000@s.whatsapp.net' },
      forwarded: false,
    };
    await capture(primary, [
      original,
      { ...message('120363088002@g.us', 'original'), text: 'Other chat' },
    ]);
    await capture(otherUser, [{ ...original, text: 'Other user' }]);
    expect(await store.message(primary, primary.accountId, chatId, 'original')).toEqual(original);
    expect((await store.messages(primary, primary.accountId, chatId)).items).toEqual([original]);
    expect(await store.message(otherUser, otherUser.accountId, chatId, 'original')).toMatchObject({
      text: 'Other user',
    });
    for (const binding of [otherUser, otherTenant]) {
      await expect(store.message(binding, primary.accountId, chatId, 'original')).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
    }
    await expect(store.message(sibling, sibling.accountId, chatId, 'original')).rejects.toThrow(
      'WHATSAPP_MESSAGE_NOT_FOUND',
    );
    await expect(
      store.message(primary, primary.accountId, '120363088003@g.us', 'original'),
    ).rejects.toThrow('WHATSAPP_MESSAGE_NOT_FOUND');
    await expect(store.message(primary, primary.accountId, chatId, 'absent')).rejects.toThrow(
      'WHATSAPP_MESSAGE_NOT_FOUND',
    );
    await store.capture(primary, primary.accountId, {
      messages: [],
      removals: [{ chatId, messageId: 'original' }],
      sourceCursor: 2,
    });
    await expect(store.message(primary, primary.accountId, chatId, 'original')).rejects.toThrow(
      'WHATSAPP_MESSAGE_NOT_FOUND',
    );
    await expect(store.chat(primary, primary.accountId, chatId)).rejects.toThrow(
      'WHATSAPP_CHAT_NOT_FOUND',
    );
  });
  test('rejects invalid new metadata rather than stripping it or persisting a substitute', async () => {
    for (const invalid of [
      { ...message('120363088099@g.us'), senderName: ' ' },
      { ...message('120363088099@g.us'), replyTo: { messageId: '' } },
      { ...message('120363088099@g.us'), replyTo: { messageId: 'prior', senderId: '' } },
    ]) {
      expect(() => validateWhatsAppMessage(invalid)).toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
      await expect(capture(primary, [invalid])).rejects.toThrow('WHATSAPP_INVALID_SOURCE_BATCH');
    }
    await expect(
      store.message(primary, primary.accountId, '120363088099@g.us', 'source'),
    ).rejects.toThrow('WHATSAPP_MESSAGE_NOT_FOUND');
  });
});
