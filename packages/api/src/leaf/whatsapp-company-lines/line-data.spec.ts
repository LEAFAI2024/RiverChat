import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import type { WhatsAppSourceBatch } from '../whatsapp/types';
import { WhatsAppCompanyLineDataStore } from './line-data';
import { readWhatsAppSource } from '../whatsapp/source';

interface Call {
  sql: string;
  values?: unknown[];
}

class ScriptedPool implements PostgresPool {
  readonly calls: Call[] = [];
  released: boolean[] = [];
  identityRows = [{ lifecycle: 'active' }];
  sourceCursor = '12';
  sourceScanId: string | null = null;
  lastSourceCursor = '-1';
  sourceScanCompleted = false;
  reads: object[][] = [];
  exactChatRows: object[] = [];
  contacts: object[] = [];
  changedMessages: object[] = [];
  removedMessages: object[] = [];
  sourceLockHeld = false;
  failAfterMessageWrites: number | null = null;

  async connect(): Promise<PostgresClient> {
    return {
      query: async <Row extends object = object>(sql: string, values?: unknown[]) => {
        this.calls.push({ sql, values });
        const messageBatch = sql.includes('payload=EXCLUDED.payload')
          ? (JSON.parse(String(values?.[4])) as unknown[])
          : [];
        if (messageBatch.length > 0 && this.failAfterMessageWrites !== null) {
          if (this.failAfterMessageWrites === 0) {
            this.failAfterMessageWrites = null;
            throw new Error('ISOLATED_BATCH_WRITE_FAILURE');
          }
          this.failAfterMessageWrites -= 1;
        }
        let rows: object[] = [];
        if (sql.includes('FROM leaf_whatsapp_company.identity_generations'))
          rows = this.identityRows;
        else if (sql.includes('FROM leaf_whatsapp_company.source_scan_state'))
          rows = this.sourceScanId
            ? [
                {
                  scan_id: this.sourceScanId,
                  last_source_cursor: this.lastSourceCursor,
                  completed: this.sourceScanCompleted,
                },
              ]
            : [];
        else if (sql.includes('FROM leaf_whatsapp_company.source_state'))
          rows = [{ source_cursor: this.sourceCursor }];
        else if (sql.includes('FROM pg_locks')) rows = [{ locked: this.sourceLockHeld }];
        else if (sql.includes('INSERT INTO leaf_whatsapp_company.source_scan_state')) {
          this.sourceScanId = String(values?.[3]);
          this.lastSourceCursor = '-1';
          this.sourceScanCompleted = false;
        } else if (
          sql.includes('UPDATE leaf_whatsapp_company.source_scan_state SET') &&
          /completed\s*=\s*true/.test(sql)
        ) {
          if (this.sourceScanId === values?.[3] && !this.sourceScanCompleted) {
            this.sourceScanCompleted = true;
            rows = [{ scan_id: this.sourceScanId }];
          }
        } else if (sql.includes('UPDATE leaf_whatsapp_company.source_scan_state SET')) {
          if (this.sourceScanId === values?.[4] && !this.sourceScanCompleted) {
            this.lastSourceCursor = String(
              Math.max(Number(this.lastSourceCursor), Number(values?.[3])),
            );
            rows = [{ scan_id: this.sourceScanId }];
          }
        } else if (sql.includes('UPDATE leaf_whatsapp_company.source_state SET')) {
          this.sourceCursor = String(Math.max(Number(this.sourceCursor), Number(values?.[3])));
        } else if (sql.includes('SELECT chat.chat_id,chat.title,')) rows = this.exactChatRows;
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
const testScanId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
  test('reads an exact assigned chat and fails closed for a missing or empty chat', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    await expect(store.readChat(scope, access, message.chatId)).rejects.toMatchObject({
      code: 'CHAT_NOT_FOUND',
    });
    pool.exactChatRows = [
      {
        chat_id: message.chatId,
        title: 'Facilities contact',
        last_message_at: message.timestamp,
      },
    ];
    await expect(store.readChat(scope, access, message.chatId)).resolves.toEqual({
      id: message.chatId,
      title: 'Facilities contact',
      lastMessageAt: message.timestamp,
      mode: null,
    });
    const read = pool.calls.find(({ sql }) => sql.includes('SELECT chat.chat_id,chat.title,'));
    expect(read?.sql).toContain('chat.chat_id=$4');
    expect(read?.sql).toContain('NOT message.removed');
    expect(read?.sql).toContain('line_assignment_events assignment');
    expect(read?.values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      message.chatId,
      access.platformUserId,
      false,
    ]);
  });

  test('persists messages and observed contacts under verified phone-generation scope', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    const authorize = jest.fn(async () => undefined);
    pool.changedMessages = [{ chat_id: message.chatId, message_id: message.id, payload: message }];
    pool.removedMessages = [
      { chat_id: message.chatId, message_id: 'old-message', source_cursor: 14 },
    ];

    pool.sourceLockHeld = true;
    await store.beginSourceScan(scope, testScanId);
    await store.capture(scope, batch(), testScanId, authorize);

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
    const contactPrune = pool.calls.find(({ sql }) =>
      sql.startsWith('DELETE FROM leaf_whatsapp_company.contacts'),
    );
    expect(contactPrune?.sql).toContain('NOT EXISTS');
    expect(contactPrune?.sql).toContain('AND NOT active.removed');
    expect(contactPrune?.sql).toContain('active.payload IS NOT NULL');
    expect(contactPrune?.values).toEqual([
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      JSON.stringify(batch().removals),
    ]);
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
    expect(pool.released).toEqual([false, false]);
  });

  test('merges contact names by the newest source timestamp and message id', async () => {
    const pool = new ScriptedPool();
    pool.sourceLockHeld = true;
    const store = new WhatsAppCompanyLineDataStore(pool);

    await store.beginSourceScan(scope, testScanId);
    await store.capture(scope, batch(), testScanId);

    const contactWrite = pool.calls.find(({ sql }) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.contacts'),
    );
    expect(contactWrite?.sql).toMatch(
      /observed_name=CASE[\s\S]*?stored\.observed_name IS NULL[\s\S]*?stored\.observed_name_at IS NOT NULL[\s\S]*?stored\.observed_name_message_id IS NOT NULL[\s\S]*?EXCLUDED\.observed_name_at,EXCLUDED\.observed_name_message_id\)[\s\S]*?stored\.observed_name_at,stored\.observed_name_message_id\)[\s\S]*?THEN EXCLUDED\.observed_name ELSE stored\.observed_name END/,
    );
    expect(contactWrite?.sql.match(/stored\.observed_name IS NULL/g)).toHaveLength(3);
    expect(contactWrite?.sql).not.toContain('stored.observed_name_at IS NULL');
    expect(contactWrite?.sql).not.toContain('stored.observed_name_message_id IS NULL');
    expect(contactWrite?.sql).not.toContain(
      'COALESCE(stored.observed_name_at,stored.last_seen_at)',
    );
    expect(contactWrite?.sql).not.toContain(
      'COALESCE(stored.observed_name_message_id,stored.last_source_message_id)',
    );
    expect(contactWrite?.sql).toMatch(
      /last_source_message_id=CASE WHEN[\s\S]*?EXCLUDED\.last_seen_at,EXCLUDED\.last_source_message_id\)[\s\S]*?stored\.last_seen_at,stored\.last_source_message_id\)/,
    );
  });

  test('fails closed when the provider account does not identify the active verified generation', async () => {
    const pool = new ScriptedPool();
    pool.identityRows = [];
    const store = new WhatsAppCompanyLineDataStore(pool);

    await expect(store.capture(scope, batch(), testScanId)).rejects.toMatchObject({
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
    pool.sourceLockHeld = true;
    await store.beginSourceScan(scope, testScanId);
    await store.capture(scope, batch({ sourceCursor: 15 }), testScanId);
    await expect(
      store.capture(scope, batch({ sourceCursor: 15 }), testScanId),
    ).resolves.toBeUndefined();
    const priorCallCount = pool.calls.length;

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 14,
        }),
        testScanId,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    await expect(
      store.capture(scope, batch({ messages: [], removals: [], sourceCursor: 14 }), testScanId),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    expect(
      pool.calls
        .slice(priorCallCount)
        .some(({ sql }) => /INSERT INTO leaf_whatsapp_company\.(?:chats|messages)/.test(sql)),
    ).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('allows the source reader zero-cursor removal reconciliation sentinel', async () => {
    const pool = new ScriptedPool();
    pool.sourceCursor = '15';
    pool.sourceLockHeld = true;
    const store = new WhatsAppCompanyLineDataStore(pool);
    await store.beginSourceScan(scope, testScanId);

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 0,
        }),
        testScanId,
      ),
    ).resolves.toBeUndefined();

    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('COMMIT');
  });

  test('rejects the zero-cursor removal sentinel without the matching source lock', async () => {
    const pool = new ScriptedPool();
    pool.sourceCursor = '15';
    const store = new WhatsAppCompanyLineDataStore(pool);
    pool.sourceLockHeld = true;
    await store.beginSourceScan(scope, testScanId);
    pool.sourceLockHeld = false;

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: message.id }],
          sourceCursor: 0,
        }),
        testScanId,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CAPTURE_LOCK_REQUIRED' });

    expect(
      pool.calls.some(({ sql }) =>
        /INSERT INTO leaf_whatsapp_company\.(?:chats|messages)/.test(sql),
      ),
    ).toBe(false);
    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('rejects zero-cursor removal reconciliation after ordered scanning has advanced', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    pool.sourceLockHeld = true;
    await store.beginSourceScan(scope, testScanId);
    await store.capture(
      scope,
      batch({ messages: [message], removals: [], sourceCursor: 1 }),
      testScanId,
    );

    await expect(
      store.capture(
        scope,
        batch({
          messages: [],
          removals: [{ chatId: message.chatId, messageId: 'deleted' }],
          sourceCursor: 0,
        }),
        testScanId,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    expect(pool.calls[pool.calls.length - 1]?.sql).toBe('ROLLBACK');
  });

  test('validates duplicate message identities before acquiring a database connection', async () => {
    const pool = new ScriptedPool();
    const store = new WhatsAppCompanyLineDataStore(pool);
    const invalid = batch({ messages: [message, message] });

    await expect(store.capture(scope, invalid, testScanId)).rejects.toMatchObject({
      code: 'WHATSAPP_INVALID_SOURCE_BATCH',
    });
    expect(pool.calls).toEqual([]);
  });

  test('replays a changed full source scan after 501 rows, including a retry after partial progress', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'leaf-company-line-source-'));
    const database = new DatabaseSync(join(directory, 'wacli.db'));
    database.exec(`CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY, chat_jid TEXT, msg_id TEXT, chat_name TEXT,
      sender_jid TEXT, ts INTEGER, from_me INTEGER, text TEXT, media_type TEXT,
      media_caption TEXT, filename TEXT, mime_type TEXT, deleted_at INTEGER, display_text TEXT);
      CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT);`);
    const insert = (id: number, text: string) =>
      database
        .prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          id,
          'source-sync-chat@s.whatsapp.net',
          `source-sync-message-${id}`,
          'Source sync chat',
          'source-sync-sender@s.whatsapp.net',
          1791252000 + id,
          id % 2,
          text,
          null,
          null,
          null,
          null,
          null,
          text,
        );
    const pool = new ScriptedPool();
    pool.sourceCursor = '-1';
    pool.sourceLockHeld = true;
    const store = new WhatsAppCompanyLineDataStore(pool);
    const observedBatches: WhatsAppSourceBatch[] = [];
    const readScan = async (sourceScanId: string) => {
      const result = await readWhatsAppSource(directory, async (source) => {
        observedBatches.push(source);
        await store.capture(scope, source, sourceScanId);
      });
      await store.finishSourceScan(scope, sourceScanId);
      return result;
    };
    const scan = async (sourceScanId: string) => {
      await store.beginSourceScan(scope, sourceScanId);
      return readScan(sourceScanId);
    };

    try {
      for (let id = 1; id <= 501; id += 1) insert(id, `Initial message ${id}`);
      await expect(scan('cccccccc-cccc-4ccc-8ccc-cccccccccccc')).resolves.toMatchObject({
        captured: 501,
        sourceCursor: 501,
      });
      expect(observedBatches.map(({ messages }) => messages.length)).toEqual([250, 250, 1]);
      expect(pool.sourceCursor).toBe('501');
      expect(pool.lastSourceCursor).toBe('501');
      expect(pool.sourceScanCompleted).toBe(true);

      database
        .prepare('UPDATE messages SET text=?,display_text=? WHERE rowid=1')
        .run('Changed message from an earlier row', 'Changed message from an earlier row');
      database.prepare('UPDATE messages SET deleted_at=1 WHERE rowid=2').run();
      insert(502, 'New message after the first full scan');
      observedBatches.length = 0;
      pool.failAfterMessageWrites = 1;
      await expect(scan('dddddddd-dddd-4ddd-8ddd-dddddddddddd')).rejects.toThrow(
        'WHATSAPP_SOURCE_READ_FAILED',
      );
      expect(observedBatches.map(({ messages }) => messages.length)).toEqual([0, 250, 250]);
      expect(observedBatches[0].removals).toEqual([
        { chatId: 'source-sync-chat@s.whatsapp.net', messageId: 'source-sync-message-2' },
      ]);
      expect(pool.sourceScanId).toBe('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
      expect(pool.lastSourceCursor).toBe('251');
      expect(pool.sourceCursor).toBe('501');
      expect(pool.sourceScanCompleted).toBe(false);

      observedBatches.length = 0;
      const retryScanId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      await store.beginSourceScan(scope, retryScanId);
      await expect(
        store.capture(scope, batch({ sourceCursor: 250 }), 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
      ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });
      const retryStart = pool.calls.length;
      await expect(readScan(retryScanId)).resolves.toMatchObject({
        captured: 501,
        reconciled: 1,
        sourceCursor: 502,
      });
      expect(observedBatches.map(({ messages }) => messages.length)).toEqual([0, 250, 250, 1]);
      expect(observedBatches[0].removals).toEqual([
        { chatId: 'source-sync-chat@s.whatsapp.net', messageId: 'source-sync-message-2' },
      ]);
      expect(observedBatches[1].messages[0].text).toBe('Changed message from an earlier row');
      expect(pool.sourceCursor).toBe('502');
      expect(pool.lastSourceCursor).toBe('502');
      expect(pool.sourceScanCompleted).toBe(true);
      const retryWrites = pool.calls.slice(retryStart);
      const retryMessageWrite = retryWrites.find(
        ({ sql, values }) =>
          sql.includes('payload=EXCLUDED.payload') &&
          (JSON.parse(String(values?.[4])) as unknown[]).length > 0,
      );
      expect(JSON.parse(String(retryMessageWrite?.values?.[4]))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'source-sync-message-1',
            text: 'Changed message from an earlier row',
          }),
        ]),
      );
      const retryRemovalWrite = retryWrites.find(({ sql }) =>
        sql.includes('jsonb_to_recordset($5::jsonb)'),
      );
      expect(JSON.parse(String(retryRemovalWrite?.values?.[4]))).toEqual([
        { chatId: 'source-sync-chat@s.whatsapp.net', messageId: 'source-sync-message-2' },
      ]);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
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
        chat_title: 'Facilities group',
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
          chatTitle: 'Facilities group',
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
    expect(read.sql).toContain('CASE WHEN chat.is_group THEN chat.title END AS chat_title');
    expect(read.sql).toContain('member.river_user_id=$9');
    expect(read.sql).toContain('member.revoked_at IS NULL');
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
      chat_title: null,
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
