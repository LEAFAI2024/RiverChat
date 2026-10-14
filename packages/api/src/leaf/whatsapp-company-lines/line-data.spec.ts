import type { WhatsAppSourceBatch } from '../whatsapp/types';
import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import { WhatsAppCompanyLineDataStore } from './line-data';

interface Call {
  sql: string;
  values?: unknown[];
}

class ScriptedPool implements PostgresPool {
  readonly calls: Call[] = [];
  released: boolean[] = [];
  identityRows = [{ lifecycle: 'active' }];
  sourceCursor = '12';
  reads: object[][] = [];
  contacts: object[] = [];
  changedMessages: object[] = [];
  removedMessages: object[] = [];
  sourceLockHeld = false;

  async connect(): Promise<PostgresClient> {
    return {
      query: async <Row extends object = object>(sql: string, values?: unknown[]) => {
        this.calls.push({ sql, values });
        let rows: object[] = [];
        if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
          rows = this.identityRows;
        else if (sql.includes('FROM leaf_whatsapp_company.source_state'))
          rows = [{ source_cursor: this.sourceCursor }];
        else if (sql.includes('FROM pg_locks')) rows = [{ locked: this.sourceLockHeld }];
        else if (sql.includes('SELECT chat.chat_id FROM leaf_whatsapp_company.chats'))
          rows = [{ chat_id: '12025550123@s.whatsapp.net' }];
        else if (sql.includes('FROM leaf_whatsapp_company.contacts contact')) rows = this.contacts;
        else if (sql.includes('SELECT m.payload')) rows = this.reads.shift() ?? [];
        else if (sql.includes('RETURNING stored.chat_id,stored.message_id,stored.source_cursor'))
          rows = this.removedMessages;
        else if (sql.includes('RETURNING stored.chat_id,stored.message_id,stored.payload'))
          rows = this.changedMessages;
        return { rows, rowCount: rows.length } as PostgresQueryResult<Row>;
      },
      release: (error?: Error | boolean) => this.released.push(Boolean(error)),
    };
  }
}

const scope = {
  tenantId: 'line-data-test-tenant',
  lineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  identityGeneration: 2,
  providerAccountReference: 'provider-account-uuid',
} as const;
const access = { platformUserId: 'line-data-test-user' } as const;

const message = {
  id: 'source-message-1',
  chatId: '12025550123@s.whatsapp.net',
  chatTitle: 'Facilities contact',
  senderId: '12025550123@s.whatsapp.net',
  senderName: 'Facilities contact',
  timestamp: '2026-10-11T12:30:00.000Z',
  fromMe: false,
  text: 'Please review the quote.',
};

function batch(overrides: Partial<WhatsAppSourceBatch> = {}): WhatsAppSourceBatch {
  return {
    messages: [message],
    removals: [{ chatId: '12025550123@s.whatsapp.net', messageId: 'old-message' }],
    sourceCursor: 14,
    ...overrides,
  };
}

describe('WhatsApp company-line data store', () => {
  test('persists messages and observed contacts under verified phone-generation scope', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    const authorize = jest.fn(async () => undefined);
    pool.changedMessages = [{ chat_id: message.chatId, message_id: message.id, payload: message }];
    pool.removedMessages = [
      { chat_id: message.chatId, message_id: 'old-message', source_cursor: 14 },
    ];

    await store.capture(scope, batch(), authorize);

    expect(authorize).toHaveBeenCalledTimes(2);
    expect(pool.calls[0].sql).toBe('BEGIN');
    const identityCall = pool.calls.find(({ sql }) => sql.includes('FOR UPDATE'));
    expect(identityCall?.values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      scope.providerAccountReference,
    ]);
    expect(identityCall?.sql).toContain("lifecycle='active'");
    expect(pool.calls.some(({ sql }) => /river_user_id|leaf_whatsapp\.accounts/.test(sql))).toBe(
      false,
    );
    const chatCall = pool.calls.find(({ sql }) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.chats'),
    );
    expect(chatCall?.sql).toContain('FROM jsonb_array_elements');
    const messageCall = pool.calls.find(({ sql }) => sql.includes('payload=EXCLUDED.payload'));
    expect(messageCall?.sql).toContain('source_cursor');
    expect(messageCall?.sql).toContain('payload=EXCLUDED.payload');
    expect(messageCall?.sql).toContain('WHERE NOT stored.removed');
    expect(
      pool.calls.some(({ sql }) => sql.includes('INSERT INTO leaf_whatsapp_company.contacts')),
    ).toBe(true);
    const analysisCalls = pool.calls.filter(({ sql }) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.analysis_work_items'),
    );
    expect(analysisCalls).toHaveLength(2);
    expect(analysisCalls[0].values).toMatchObject([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      expect.stringMatching(/^[\da-f]{64}$/),
      'company-analysis-v1',
      JSON.stringify([message.chatId, 'old-message']),
      'removed:14',
      'remove',
      expect.any(String),
    ]);
    expect(analysisCalls[1].values).toMatchObject([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      expect.stringMatching(/^[\da-f]{64}$/),
      'company-analysis-v1',
      JSON.stringify([message.chatId, message.id]),
      expect.stringMatching(/^[\da-f]{64}$/),
      'upsert',
      message.timestamp,
    ]);
    expect(JSON.stringify(analysisCalls.map(({ values }) => values)).includes(message.text)).toBe(
      false,
    );
    expect(analysisCalls[0].sql).toContain('ON CONFLICT');
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('COMMIT');
    expect(pool.released).toEqual([false]);
  });

  test('fails closed when the provider account does not identify the active verified generation', async () => {
    const pool = new ScriptedPool();
    pool.identityRows = [];
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(store.capture(scope, batch())).rejects.toMatchObject({
      code: 'LINE_IDENTITY_NOT_VERIFIED',
    });

    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
    expect(
      pool.calls.some(({ sql }) => sql.includes('INSERT INTO leaf_whatsapp_company.messages')),
    ).toBe(false);
  });

  test('rejects a stale removal-only batch before writing chats or messages', async () => {
    const pool = new ScriptedPool();
    pool.sourceCursor = '15';
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 14,
        }),
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    expect(
      pool.calls.some(({ sql }) =>
        /INSERT INTO leaf_whatsapp_company\.(?:chats|messages)/.test(sql),
      ),
    ).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('allows the source reader zero-cursor removal reconciliation sentinel', async () => {
    const pool = new ScriptedPool();
    pool.sourceCursor = '15';
    pool.sourceLockHeld = true;
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 0,
        }),
      ),
    ).resolves.toBeUndefined();

    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('COMMIT');
  });

  test('rejects the zero-cursor removal sentinel without the matching source lock', async () => {
    const pool = new ScriptedPool();
    pool.sourceCursor = '15';
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 0,
        }),
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CAPTURE_LOCK_REQUIRED' });

    expect(
      pool.calls.some(({ sql }) =>
        /INSERT INTO leaf_whatsapp_company\.(?:chats|messages)/.test(sql),
      ),
    ).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('validates duplicate message identities before acquiring a database connection', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    const invalid = batch({ messages: [message, message] });

    await expect(store.capture(scope, invalid)).rejects.toMatchObject({
      code: 'WHATSAPP_INVALID_SOURCE_BATCH',
    });
    expect(pool.calls).toEqual([]);
  });

  test('reads only the requested line generation and returns a scoped page', async () => {
    const pool = new ScriptedPool();
    pool.reads = [
      [
        { payload: { ...message, id: 'newer' }, at: '2026-10-11T12:31:00.000000Z' },
        { payload: { ...message, id: 'older' }, at: '2026-10-11T12:30:00.000000Z' },
      ],
    ];
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(store.readMessages(scope, access, message.chatId)).resolves.toEqual({
      items: [
        { ...message, id: 'newer' },
        { ...message, id: 'older' },
      ],
      nextCursor: null,
    });
    const read = pool.calls.find(({ sql }) => sql.includes('SELECT m.payload'))!;
    expect(read.sql).toContain('m.identity_generation=$3');
    expect(read.sql).toContain('m.line_id=$2');
    expect(read.values).toEqual([
      scope.tenantId,
      scope.lineId,
      2,
      message.chatId,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      access.platformUserId,
      false,
    ]);
    expect(read.sql).toContain('line_assignment_events assignment');
    expect(read.sql).toContain("staff.status='active'");
    await expect(
      store.readMessages(scope, access, message.chatId, 'bad-cursor'),
    ).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
  });

  test('requires a platform user before issuing a company-data read', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    await expect(
      store.readMessages(scope, { platformUserId: ' ' }, message.chatId),
    ).rejects.toMatchObject({ code: 'INVALID_PLATFORM_USER_ID' });
    expect(pool.calls).toEqual([]);
  });

  test('lists contacts only from the requested line generation and current assignment scope', async () => {
    const pool = new ScriptedPool();
    pool.contacts = [
      {
        chat_id: message.chatId,
        contact_id: message.senderId,
        observed_name: message.senderName,
        first_seen_at: '2026-10-11T12:30:00.000000Z',
        last_seen_at: '2026-10-11T12:30:00.000000Z',
        last_source_message_id: message.id,
      },
    ];
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(
      store.listContacts(scope, access, { chatId: message.chatId, search: 'Facilities' }),
    ).resolves.toEqual({
      items: [
        {
          chatId: message.chatId,
          contactId: message.senderId,
          observedName: message.senderName,
          firstSeenAt: '2026-10-11T12:30:00.000000Z',
          lastSeenAt: '2026-10-11T12:30:00.000000Z',
          lastSourceMessageId: message.id,
        },
      ],
      nextCursor: null,
    });
    const read = pool.calls[0];
    expect(read.sql).toContain('contact.identity_generation=$3');
    expect(read.sql).toContain("identity.lifecycle IN ('active','disconnected')");
    expect(read.sql).toContain('line_assignment_events assignment');
    expect(read.sql).toContain("staff.status='active'");
    expect(read.sql).toContain(
      'ORDER BY contact.last_seen_at DESC,contact.contact_id DESC,contact.chat_id DESC',
    );
    expect(read.values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      message.chatId,
      'Facilities',
      null,
      null,
      null,
      access.platformUserId,
      false,
    ]);

    await expect(store.listContacts(scope, access, { cursor: 'bad-cursor' })).rejects.toMatchObject(
      {
        code: 'CURSOR_INVALID',
      },
    );
    await expect(
      store.listContacts(scope, access, { search: 'x'.repeat(257) }),
    ).rejects.toMatchObject({ code: 'DATABASE_RECORD_INVALID' });
    await expect(
      Reflect.apply(store.listContacts, store, [scope, access, { search: 1 }]),
    ).rejects.toMatchObject({ code: 'DATABASE_RECORD_INVALID' });
    expect(pool.calls).toHaveLength(1);
  });

  test('paginates contacts with tied timestamps and identifiers using the chat id tie-breaker', async () => {
    const pool = new ScriptedPool();
    const lastSeenAt = '2026-10-11T12:30:00.000000Z';
    const contacts = Array.from({ length: 51 }, (_, index) => ({
      chat_id: `contact-chat-${String(51 - index).padStart(3, '0')}`,
      contact_id: 'shared-contact-id',
      observed_name: 'Facilities contact',
      first_seen_at: lastSeenAt,
      last_seen_at: lastSeenAt,
      last_source_message_id: `message-${index + 1}`,
    }));
    pool.contacts = contacts;
    const store = new WhatsAppCompanyLineDataStore(pool);

    const firstPage = await store.listContacts(scope, access, { search: 'Facilities' });
    expect(firstPage.items).toHaveLength(50);
    expect(firstPage.nextCursor).not.toBeNull();
    expect(pool.calls[0].sql).toContain(
      '(contact.last_seen_at,contact.contact_id,contact.chat_id) <',
    );

    pool.contacts = [contacts[50]];
    const secondPage = await store.listContacts(scope, access, {
      search: 'Facilities',
      cursor: firstPage.nextCursor ?? undefined,
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
    expect(pool.calls[1].values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      null,
      'Facilities',
      lastSeenAt,
      'shared-contact-id',
      contacts[49].chat_id,
      access.platformUserId,
      false,
    ]);
    expect(
      new Set([...firstPage.items, ...secondPage.items].map(({ chatId }) => chatId)).size,
    ).toBe(51);
  });

  test('lists chats in recent-first cursor pages', async () => {
    const pool = new ScriptedPool();
    pool.reads = [];
    const store = new WhatsAppCompanyLineDataStore(pool);

    await store.listChats(scope, access, { search: 'Facilities', kind: 'direct' });

    const query = pool.calls[0];
    expect(query.sql).toContain('ORDER BY MAX(m.source_timestamp) DESC,c.chat_id DESC');
    expect(query.sql).toContain('LIMIT 51');
    expect(query.sql).toContain('line_assignment_events assignment');
    expect(query.sql).toContain("staff.status='active'");
    expect(query.values?.slice(0, 5)).toEqual([
      scope.tenantId,
      scope.lineId,
      2,
      'Facilities',
      'direct',
    ]);
    expect(query.values?.[7]).toBe(access.platformUserId);
  });

  test('supports captured unread filtering and preferred pin ordering with scoped cursors', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);

    await store.listChats(scope, access, {
      kind: 'group',
      unreadOnly: true,
      includePreferences: true,
    });

    const query = pool.calls[0];
    expect(query.sql).toContain('preference.pinned');
    expect(query.sql).toContain('preference.read_timestamp');
    expect(query.sql).toContain('source_state.source_cursor >= 0 AND unread.count > 0');
    expect(query.sql).toContain('END) < $8::boolean');
    expect(query.sql).toContain("staff.platform_user_id=$9 AND staff.status='active'");
    expect(query.sql).toContain('$10::boolean OR EXISTS');
    expect(query.sql).toContain('ORDER BY pinned DESC,MAX(m.source_timestamp) DESC');
    expect(query.values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      '',
      'group',
      null,
      null,
      false,
      access.platformUserId,
      false,
    ]);
  });
});
