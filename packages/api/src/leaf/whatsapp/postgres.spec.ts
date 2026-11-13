import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { saveWhatsAppCalls } from '@librechat/data-schemas';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import type {
  WhatsAppSettings,
  WhatsAppMessage,
  WhatsAppChat,
  WhatsAppPage,
} from 'librechat-data-provider';
import type { WhatsAppSourceBatch, WhatsAppBinding, WhatsAppOwner } from './types';
import { FoundationError } from '../foundation/types';
import { readWhatsAppSource } from './source';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsAppStore real isolated PostgreSQL persistence', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 3000,
  });
  const store = new WhatsAppStore(pool);
  const replica = new WhatsAppStore(pool);
  const tenantId = `whatsapp-test-${randomUUID()}`;
  const owned: WhatsAppBinding[] = [];
  const defaultSettings: WhatsAppSettings = {
    mode: 'draft',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  };
  const binding = (owner: Partial<WhatsAppOwner> = {}): WhatsAppBinding => {
    const id = randomUUID();
    return {
      tenantId,
      riverUserId: 'river-test-a',
      ...owner,
      accountId: `wa-${id}`,
      label: 'Test personal account',
      storePath: `/test-owned-whatsapp/${id}`,
      timeZone: 'Asia/Singapore',
    };
  };
  const createAccount = async (owner: Partial<WhatsAppOwner> = {}): Promise<WhatsAppBinding> => {
    const account = binding(owner);
    await store.ensureAccount(account);
    owned.push(account);
    return account;
  };
  const message = (
    id: string,
    chatId = '60111111111@s.whatsapp.net',
    timestamp = '2026-10-06T10:00:00Z',
  ): WhatsAppMessage => ({
    id,
    chatId,
    timestamp,
    fromMe: false,
    text: `Test source content ${id}`,
  });
  const rowsFor = async (account: WhatsAppBinding) =>
    pool.query<{
      message_id: string;
      payload: WhatsAppMessage | null;
      removed: boolean;
      source_timestamp: Date | null;
    }>(
      `SELECT message_id,payload,removed,source_timestamp FROM leaf_whatsapp.messages
      WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 ORDER BY message_id`,
      [account.tenantId, account.riverUserId, account.accountId],
    );
  const sourceCursor = async (account: WhatsAppBinding): Promise<string> => {
    const result = await pool.query<{ source_cursor: string }>(
      `SELECT source_cursor FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [account.tenantId, account.riverUserId, account.accountId],
    );
    return result.rows[0].source_cursor;
  };
  const collect = async <T>(read: (cursor?: string) => Promise<WhatsAppPage<T>>): Promise<T[]> => {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await read(cursor);
      if (page.items.length > 50) throw new Error('TEST_PAGE_EXCEEDS_50_ITEMS');
      items.push(...page.items);
      cursor = page.nextCursor === null ? undefined : page.nextCursor;
    } while (cursor !== undefined);
    return items;
  };

  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database, current_user AS role',
    );
    if (
      check.rows.length !== 1 ||
      check.rows[0].database !== 'leaf_foundation_test' ||
      check.rows[0].role !== 'leaf_test'
    ) {
      throw new Error('WHATSAPP_TEST_REQUIRES_ISOLATED_DATABASE');
    }
    await store.bootstrap();
  });
  test('does not reimport old messages or quoted text across a private capture cutoff', async () => {
    const account = await createAccount();
    const other = await createAccount();
    await pool.query(
      `UPDATE leaf_whatsapp.accounts SET capture_not_before='2026-11-14T10:00:00Z'
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [account.tenantId, account.riverUserId, account.accountId],
    );
    const old = message('old');
    const recent = {
      ...message('recent', old.chatId, '2026-11-14T10:01:00Z'),
      replyTo: { messageId: old.id },
      replyText: old.text,
    };
    const batch = { messages: [old, recent], removals: [], sourceCursor: 2 };
    await store.capture(account, account.accountId, batch);
    await replica.capture(account, account.accountId, batch);
    await store.capture(other, other.accountId, batch);
    const filtered = (await rowsFor(account)).rows;
    expect(filtered.map((row) => row.message_id)).toEqual(['recent']);
    expect(filtered[0].payload).not.toHaveProperty('replyText');
    expect((await rowsFor(other)).rows.map((row) => row.message_id)).toEqual(['old', 'recent']);
  });
  test('lists and opens a chat containing only a call', async () => {
    const account = await createAccount();
    const chatId = '12025559999@s.whatsapp.net';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await saveWhatsAppCalls(
        client,
        {
          kind: 'personal',
          tenantId: account.tenantId,
          userId: account.riverUserId,
          accountId: account.accountId,
        },
        [
          {
            chatId,
            chatName: 'Call only',
            callId: 'call-only',
            timestamp: 1791252000,
            eventType: 'call_log',
            outcome: 'missed',
          },
          { chatId, callId: 'call-later', timestamp: 1791252100, eventType: 'offer' },
        ],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const page = await store.chats(account, account.accountId);
    expect(page.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: chatId, title: 'Call only' })]),
    );
    await expect(store.readCapturedChat(account, chatId)).resolves.toMatchObject({
      id: chatId,
      title: 'Call only',
    });
    await expect(store.preferences(account, account.accountId, chatId)).resolves.toMatchObject({
      chatId,
    });
  });
  afterAll(async () => {
    try {
      for (const account of owned) {
        await pool.query(
          `DELETE FROM leaf_whatsapp.accounts
          WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
          [account.tenantId, account.riverUserId, account.accountId],
        );
      }
    } finally {
      await pool.end();
    }
  });

  test('bootstraps idempotently across concurrent replicas and persists exact bindings privately', async () => {
    const account = await createAccount();
    await Promise.all([store.bootstrap(), replica.bootstrap()]);
    await Promise.all([store.ensureAccount(account), replica.ensureAccount(account)]);
    const result = await replica.account(account, account.accountId);
    expect(result).toEqual({
      id: account.accountId,
      label: account.label,
      kind: 'personal',
      settings: defaultSettings,
      revision: 1,
    });
    expect(await replica.accounts(account)).toContainEqual(result);
    expect(JSON.stringify(result)).not.toContain(account.storePath);
    const source = await pool.query<{ source_account_ref: string }>(
      `SELECT source_account_ref FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      [account.tenantId, account.riverUserId, account.accountId],
    );
    expect(source.rows).toEqual([{ source_account_ref: account.storePath }]);
    const columns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='leaf_whatsapp'`,
    );
    expect(
      columns.rows.some(({ column_name }) => /session|credential|secret/i.test(column_name)),
    ).toBe(false);
  });

  test('rejects competing owners, account IDs, and source references without replacing existing settings', async () => {
    const account = await createAccount();
    await store.settings(account, account.accountId, { ...defaultSettings, mode: 'off' }, 1);
    for (const input of [
      { ...account, riverUserId: 'river-test-b' },
      { ...account, tenantId: `${tenantId}-other` },
      { ...account, accountId: `other-${randomUUID()}` },
      { ...account, storePath: `/test-owned-whatsapp/${randomUUID()}` },
      { ...account, label: 'Replacement' },
    ]) {
      await expect(store.ensureAccount(input)).rejects.toThrow('WHATSAPP_BINDING_CONFLICT');
    }
    await store.ensureAccount(account);
    expect(await replica.account(account, account.accountId)).toMatchObject({
      revision: 2,
      settings: { mode: 'off' },
    });
  });

  test('scopes all reads and writes against forged tenant, user, and account access', async () => {
    const account = await createAccount();
    const another = await createAccount({ riverUserId: 'river-test-b' });
    const otherTenant = await createAccount({ tenantId: `${tenantId}-other` });
    await store.capture(account, account.accountId, {
      messages: [message('private')],
      removals: [],
      sourceCursor: 1,
    });
    for (const forged of [another, otherTenant]) {
      expect((await store.accounts(forged)).map(({ id }) => id)).not.toContain(account.accountId);
      await expect(store.account(forged, account.accountId)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(store.chats(forged, account.accountId)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(
        store.messages(forged, account.accountId, '60111111111@s.whatsapp.net'),
      ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
      await expect(store.settings(forged, account.accountId, defaultSettings, 1)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(
        store.capture(forged, account.accountId, {
          messages: [message('intruder')],
          removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'private' }],
          sourceCursor: 2,
        }),
      ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    expect(
      (await store.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([message('private')]);
    expect(
      (await store.messages(another, another.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([]);
    await expect(store.account(account, `missing-${randomUUID()}`)).rejects.toThrow(
      'WHATSAPP_ACCOUNT_NOT_FOUND',
    );
    await expect(store.account(account, `missing-${randomUUID()}`)).rejects.toBeInstanceOf(
      FoundationError,
    );
  });

  test('CAS allows only one concurrent settings writer and rejects unsupported worker settings', async () => {
    const account = await createAccount();
    const results = await Promise.allSettled([
      store.settings(account, account.accountId, { ...defaultSettings, mode: 'off' }, 1),
      replica.settings(
        account,
        account.accountId,
        { ...defaultSettings, timeZone: 'Europe/London' },
        1,
      ),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason.message).toBe(
      'WHATSAPP_REVISION_CONFLICT',
    );
    await expect(store.settings(account, account.accountId, defaultSettings, 1)).rejects.toThrow(
      'WHATSAPP_REVISION_CONFLICT',
    );
    await expect(
      store.settings(account, account.accountId, defaultSettings, 1),
    ).rejects.toBeInstanceOf(FoundationError);
    await expect(
      store.settings(account, account.accountId, { ...defaultSettings, mode: 'auto' }, 2),
    ).rejects.toThrow('WHATSAPP_SETTINGS_INVALID');
    await expect(
      store.settings(
        account,
        account.accountId,
        { ...defaultSettings, dailySummaryEnabled: true },
        2,
      ),
    ).rejects.toThrow('WHATSAPP_SETTINGS_INVALID');
    expect((await store.account(account, account.accountId)).revision).toBe(2);
  });

  test('upserts exact message metadata and erases fields absent from replacement source', async () => {
    const account = await createAccount();
    const original: WhatsAppMessage = {
      ...message('same'),
      timestamp: '2026-10-06T18:00:00.123456+08:00',
      senderId: '60177777777@s.whatsapp.net',
      fromMe: true,
      chatTitle: 'Exact source title',
      text: '',
      replyTo: { messageId: 'previous-message' },
      replyText: 'Source caption',
      media: {
        type: 'image',
        mimeType: 'image/png',
        filename: 'source.png',
        caption: 'Source caption',
      },
    };
    await store.capture(account, account.accountId, {
      messages: [original],
      removals: [],
      sourceCursor: 1,
    });
    expect(
      (await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([original]);
    expect((await store.chats(account, account.accountId)).items).toEqual([
      {
        id: '60111111111@s.whatsapp.net',
        title: original.chatTitle,
        lastMessageAt: original.timestamp,
        mode: null,
      },
    ]);
    const replacement: WhatsAppMessage = {
      id: 'same',
      chatId: '60111111111@s.whatsapp.net',
      timestamp: original.timestamp,
      fromMe: false,
    };
    await store.capture(account, account.accountId, {
      messages: [replacement],
      removals: [],
      sourceCursor: 1,
    });
    expect(
      (await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([replacement]);
    expect((await store.chats(account, account.accountId)).items).toEqual([
      { id: '60111111111@s.whatsapp.net', lastMessageAt: replacement.timestamp, mode: null },
    ]);
    expect((await rowsFor(account)).rows).toHaveLength(1);
  });

  test('recaptures the provider reply body without changing its original display text', async () => {
    const account = await createAccount();
    const directory = mkdtempSync(join(tmpdir(), 'whatsapp-reply-body-'));
    const database = new DatabaseSync(join(directory, 'wacli.db'));
    try {
      database.exec(`CREATE TABLE messages (
        rowid INTEGER PRIMARY KEY, chat_jid TEXT, msg_id TEXT, chat_name TEXT,
        sender_jid TEXT, ts INTEGER, from_me INTEGER, text TEXT, media_type TEXT,
        media_caption TEXT, filename TEXT, mime_type TEXT, deleted_at INTEGER,
        display_text TEXT, quoted_msg_id TEXT);
        CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT);`);
      database
        .prepare(
          `INSERT INTO messages
        (rowid,chat_jid,msg_id,ts,from_me,text,display_text,quoted_msg_id)
        VALUES (1,?,?,1791252000,0,?,?,?)`,
        )
        .run(
          '60111111111@s.whatsapp.net',
          'reply',
          'Actual reply',
          '> Quoted excerpt\nActual reply',
          'prior',
        );
      const consume = (batch: WhatsAppSourceBatch) =>
        store.capture(account, account.accountId, batch);
      await readWhatsAppSource(directory, consume);
      expect(
        (await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items[0],
      ).not.toHaveProperty('replyText');
      await readWhatsAppSource(directory, consume, undefined, { includeReplyText: true });
      expect(
        (await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items[0],
      ).toMatchObject({ text: '> Quoted excerpt\nActual reply', replyText: 'Actual reply' });
      await pool.query(
        `UPDATE leaf_whatsapp.messages SET payload=payload-'replyText'
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND NOT removed`,
        [account.tenantId, account.riverUserId, account.accountId],
      );
      const rolledBack = (
        await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')
      ).items[0];
      expect(rolledBack).toMatchObject({
        text: '> Quoted excerpt\nActual reply',
        replyTo: { messageId: 'prior' },
      });
      expect(rolledBack).not.toHaveProperty('replyText');
      await readWhatsAppSource(directory, consume, undefined, { includeReplyText: true });
      expect(
        (await replica.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items[0],
      ).toMatchObject({ text: '> Quoted excerpt\nActual reply', replyText: 'Actual reply' });
    } finally {
      database.close();
      rmSync(join(directory, 'wacli.db'));
      rmdirSync(directory);
    }
  });

  test('persists a media reply with an explicitly absent text body', async () => {
    const account = await createAccount();
    const mediaReply: WhatsAppMessage = {
      ...message('media-reply'),
      replyTo: { messageId: 'prior' },
      replyText: null,
      text: '> Quoted text\nSent image',
      media: { type: 'image' },
    };
    await store.capture(account, account.accountId, {
      messages: [mediaReply],
      removals: [],
      sourceCursor: 1,
    });
    const page = await replica.messages(account, account.accountId, mediaReply.chatId);
    expect(page.items).toEqual([mediaReply]);
  });

  test('rejects an invalid mixed batch without persisting valid entries or applying removals', async () => {
    const account = await createAccount();
    await store.capture(account, account.accountId, {
      messages: [message('kept')],
      removals: [],
      sourceCursor: 1,
    });
    const invalid: WhatsAppSourceBatch = JSON.parse(
      JSON.stringify({
        messages: [message('valid'), { ...message('missing-from-me'), fromMe: undefined }],
        removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'kept' }],
        sourceCursor: 2,
      }),
    );
    await expect(store.capture(account, account.accountId, invalid)).rejects.toMatchObject({
      code: 'WHATSAPP_INVALID_SOURCE_BATCH',
    });
    expect(
      (await store.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([message('kept')]);
    expect(await sourceCursor(account)).toBe('1');
    expect((await rowsFor(account)).rows).toHaveLength(1);
  });

  test('pages every message and chat beyond 50 with deterministic timestamp/ID ties and microsecond precision', async () => {
    const account = await createAccount();
    const tied = Array.from({ length: 121 }, (_, i) =>
      message(`m-${String(i).padStart(3, '0')}`, '60133333333@s.whatsapp.net'),
    );
    const precise = [
      message('a', '60144444444@s.whatsapp.net', '2026-10-06T10:00:00.123456Z'),
      message('z', '60144444444@s.whatsapp.net', '2026-10-06T10:00:00.123455Z'),
    ];
    const chats = Array.from({ length: 121 }, (_, i) =>
      message('source', `${120363000000 + i}@g.us`),
    );
    const microPage = Array.from({ length: 60 }, (_, i) =>
      message(
        `p-${String(59 - i).padStart(3, '0')}`,
        '60155555555@s.whatsapp.net',
        `2026-10-06T10:00:00.${String(123400 + i)}Z`,
      ),
    );
    await store.capture(account, account.accountId, {
      messages: [...tied, ...precise, ...chats, ...microPage],
      removals: [],
      sourceCursor: 1,
    });
    const messages = await collect((cursor) =>
      store.messages(account, account.accountId, '60133333333@s.whatsapp.net', cursor),
    );
    expect(messages).toEqual([...tied].reverse());
    expect(
      (await store.messages(account, account.accountId, '60144444444@s.whatsapp.net')).items,
    ).toEqual(precise);
    expect(
      await collect((cursor) =>
        store.messages(account, account.accountId, '60155555555@s.whatsapp.net', cursor),
      ),
    ).toEqual([...microPage].reverse());
    const allChats = await collect<WhatsAppChat>((cursor) =>
      store.chats(account, account.accountId, cursor),
    );
    expect(allChats).toHaveLength(124);
    expect(allChats.slice(0, 2).map(({ id }) => id)).toEqual([
      '60155555555@s.whatsapp.net',
      '60144444444@s.whatsapp.net',
    ]);
    expect(allChats.slice(2).map(({ id }) => id)).toEqual([
      '60133333333@s.whatsapp.net',
      ...chats.map(({ chatId }) => chatId).reverse(),
    ]);
    expect(new Set(allChats.map(({ id }) => id)).size).toBe(124);
  });

  test('validates cursor scope, type, structure and timestamps without exposing another owner', async () => {
    const account = await createAccount();
    const another = await createAccount();
    await store.capture(account, account.accountId, {
      messages: Array.from({ length: 51 }, (_, i) => message(String(i))),
      removals: [],
      sourceCursor: 1,
    });
    const first = await store.messages(account, account.accountId, '60111111111@s.whatsapp.net');
    expect(first.nextCursor).not.toBeNull();
    if (first.nextCursor === null) throw new Error('TEST_EXPECTED_PAGE_CURSOR');
    const cursor = first.nextCursor;
    await expect(
      store.messages(another, another.accountId, '60111111111@s.whatsapp.net', cursor),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      store.messages(
        { ...account, riverUserId: 'river-test-b' },
        account.accountId,
        '60111111111@s.whatsapp.net',
        cursor,
      ),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      store.messages(
        { ...account, tenantId: `${tenantId}-other` },
        account.accountId,
        '60111111111@s.whatsapp.net',
        cursor,
      ),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      store.messages(account, account.accountId, '60166666666@s.whatsapp.net', cursor),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(store.chats(account, account.accountId, cursor)).rejects.toThrow(
      'WHATSAPP_CURSOR_INVALID',
    );
    const decoded: { v: number; scope: string; at: string; id: string } = JSON.parse(
      Buffer.from(cursor, 'base64url').toString(),
    );
    for (const changed of [
      { ...decoded, v: 2 },
      { ...decoded, at: 'bad-date' },
      { ...decoded, id: '' },
      { ...decoded, path: '/private' },
    ]) {
      await expect(
        store.messages(
          account,
          account.accountId,
          '60111111111@s.whatsapp.net',
          Buffer.from(JSON.stringify(changed)).toString('base64url'),
        ),
      ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    }
    expect(JSON.stringify(first)).not.toContain(account.storePath);
  });

  test('alias removals only clear existing records within the same account', async () => {
    const account = await createAccount();
    const other = await createAccount();
    const phone = '12025550001@s.whatsapp.net';
    const alias = '123456789@lid';
    const missing = '987654321@lid';
    const entry = message('alias-revoke', alias);
    await store.capture(account, account.accountId, {
      messages: [entry],
      removals: [],
      sourceCursor: 1,
    });
    await store.capture(other, other.accountId, {
      messages: [entry],
      removals: [],
      sourceCursor: 1,
    });
    await store.capture(account, account.accountId, {
      messages: [],
      removals: [{ chatId: phone, messageId: entry.id }],
      aliasRemovals: [
        { chatId: alias, messageId: entry.id },
        { chatId: missing, messageId: entry.id },
      ],
      sourceCursor: 0,
    });
    const result = await pool.query<{ chat_id: string; removed: boolean; payload: unknown }>(
      `SELECT chat_id,removed,payload FROM leaf_whatsapp.messages
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 ORDER BY chat_id`,
      [account.tenantId, account.riverUserId, account.accountId],
    );
    expect(result.rows).toEqual([
      { chat_id: phone, removed: true, payload: null },
      { chat_id: alias, removed: true, payload: null },
    ]);
    expect((await rowsFor(other)).rows[0]).toMatchObject({ removed: false, payload: entry });
    await store.capture(account, account.accountId, {
      messages: [message(entry.id, missing)],
      removals: [],
      sourceCursor: 2,
    });
    expect(
      (await rowsFor(account)).rows.find((row) => row.payload?.chatId === missing),
    ).toBeDefined();
  });

  test('removals wipe content, hide empty chats, and permanently suppress later and same-batch resurrection', async () => {
    const account = await createAccount();
    await store.capture(account, account.accountId, {
      messages: [message('erase')],
      removals: [],
      sourceCursor: 1,
    });
    await store.capture(account, account.accountId, {
      messages: [message('erase'), message('never-seen', '60122222222@s.whatsapp.net')],
      removals: [
        { chatId: '60111111111@s.whatsapp.net', messageId: 'erase' },
        { chatId: '60122222222@s.whatsapp.net', messageId: 'never-seen' },
      ],
      sourceCursor: 2,
    });
    await store.capture(account, account.accountId, {
      messages: [message('erase'), message('never-seen', '60122222222@s.whatsapp.net')],
      removals: [],
      sourceCursor: 3,
    });
    expect((await store.chats(account, account.accountId)).items).toEqual([]);
    expect(
      (await store.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([]);
    expect((await rowsFor(account)).rows).toEqual([
      { message_id: 'erase', payload: null, removed: true, source_timestamp: null },
      { message_id: 'never-seen', payload: null, removed: true, source_timestamp: null },
    ]);
    const other = await createAccount();
    await store.capture(other, other.accountId, {
      messages: [message('erase')],
      removals: [],
      sourceCursor: 1,
    });
    expect(
      (await store.messages(other, other.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([message('erase')]);
  });

  test('deleting the latest message recomputes chat timestamp from remaining exact source', async () => {
    const account = await createAccount();
    const older = message('older', '60111111111@s.whatsapp.net', '2026-10-06T09:00:00Z');
    await store.capture(account, account.accountId, {
      messages: [older, message('latest')],
      removals: [],
      sourceCursor: 1,
    });
    await store.capture(account, account.accountId, {
      messages: [],
      removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'latest' }],
      sourceCursor: 2,
    });
    expect((await store.chats(account, account.accountId)).items).toEqual([
      { id: '60111111111@s.whatsapp.net', mode: null, lastMessageAt: older.timestamp },
    ]);
  });

  test('accepts removal-first zero cursors and snapshot replay without regressing the high-water cursor', async () => {
    const account = await createAccount();
    await store.capture(account, account.accountId, {
      messages: [message('kept')],
      removals: [],
      sourceCursor: 10,
    });
    await store.capture(account, account.accountId, {
      messages: [],
      removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'kept' }],
      sourceCursor: 0,
    });
    expect(await sourceCursor(account)).toBe('10');
    await store.capture(account, account.accountId, {
      messages: [message('kept'), message('replayed')],
      removals: [],
      sourceCursor: 2,
    });
    expect(
      (await store.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([message('replayed')]);
    expect(await sourceCursor(account)).toBe('10');
    const results = await Promise.allSettled([
      store.capture(account, account.accountId, {
        messages: [message('new')],
        removals: [],
        sourceCursor: 12,
      }),
      replica.capture(account, account.accountId, {
        messages: [message('middle')],
        removals: [],
        sourceCursor: 11,
      }),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1].status).toBe('fulfilled');
    expect(await sourceCursor(account)).toBe('12');
  });

  test('permanently claims canonical sources across replicas and different configured aliases', async () => {
    const first = await createAccount();
    const second = await createAccount({ riverUserId: 'river-test-b' });
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-source-claim-'));
    const canonical = join(directory, 'wacli.db');
    const different = join(directory, 'different.db');
    writeFileSync(canonical, 'source');
    writeFileSync(different, 'different source');
    try {
      await store.claimSource(first, first.accountId, canonical);
      await replica.claimSource(first, first.accountId, canonical);
      await expect(replica.claimSource(second, second.accountId, canonical)).rejects.toMatchObject({
        code: 'WHATSAPP_BINDING_CONFLICT',
      });
      await expect(store.claimSource(first, first.accountId, different)).rejects.toMatchObject({
        code: 'WHATSAPP_BINDING_CONFLICT',
      });
      await expect(store.claimSource(second, first.accountId, canonical)).rejects.toMatchObject({
        code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      expect((await store.chats(second, second.accountId)).items).toEqual([]);
      expect(JSON.stringify(await store.accounts(first))).not.toContain(canonical);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('rolls back deletion, upserts and source cursor on a real database insertion failure', async () => {
    const account = await createAccount();
    await store.capture(account, account.accountId, {
      messages: [message('kept')],
      removals: [],
      sourceCursor: 1,
    });
    await expect(
      store.capture(account, account.accountId, {
        messages: [{ ...message('later'), text: '\ud800' }],
        removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'kept' }],
        sourceCursor: 2,
      }),
    ).rejects.toMatchObject({ code: '22P02' });
    expect(await sourceCursor(account)).toBe('1');
    expect(
      (await store.messages(account, account.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([message('kept')]);
    expect((await rowsFor(account)).rows).toHaveLength(1);
  });
});
