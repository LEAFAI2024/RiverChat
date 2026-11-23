import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import type { Pool } from 'pg';
import type { ProjectedCallEvent } from './callEvents';
import type { WhatsAppSourceBatch } from './types';
import type { WhatsAppStore } from './store';
import { readWhatsAppSource, closeWhatsAppSourceReaders } from './source';
import { captureWhatsAppSource } from './capture';

describe('read-only wacli companion source', () => {
  let directory: string;
  let database: DatabaseSync;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-source-'));
    database = new DatabaseSync(join(directory, 'wacli.db'));
    database.exec(`CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY, chat_jid TEXT, msg_id TEXT, chat_name TEXT,
      sender_jid TEXT, ts INTEGER, from_me INTEGER, text TEXT, media_type TEXT,
      media_caption TEXT, filename TEXT, mime_type TEXT, deleted_at INTEGER, display_text TEXT);
      CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT);`);
  });
  afterEach(() => {
    closeWhatsAppSourceReaders();
    jest.restoreAllMocks();
    jest.useRealTimers();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const insert = (id: number, text: string | null, media: string | null = null) =>
    database
      .prepare(`INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id,
        'test-chat@s.whatsapp.net',
        `test-message-${id}`,
        'Test chat',
        'test-sender@s.whatsapp.net',
        1791252000 + id,
        id % 2,
        text,
        media,
        null,
        null,
        media === 'audio' ? 'audio/ogg' : null,
        null,
        null,
      );

  const gate = (scopeKey = 'test-tenant/test-owner/test-account') => ({
    scopeKey,
    afterRead: async () => {},
  });

  it('reads call events in the same snapshot and rescans when calls are enabled', async () => {
    insert(1, 'Message');
    database.exec(`CREATE TABLE call_events (
      chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
      outcome TEXT,duration_secs INTEGER,ts INTEGER
    )`);
    database
      .prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)')
      .run(
        'test-chat@s.whatsapp.net',
        'call-1',
        'call_log',
        'incoming',
        'audio',
        'missed',
        0,
        1791252002,
      );
    const calls: (ProjectedCallEvent[] | null)[] = [];
    const consumeCalls = async (batch: ProjectedCallEvent[] | null) => {
      calls.push(batch);
    };
    const readGate = gate();
    await readWhatsAppSource(directory, async () => {}, readGate);
    await readWhatsAppSource(directory, async () => {}, readGate, { consumeCalls });
    expect(calls).toEqual([
      [
        {
          chatId: 'test-chat@s.whatsapp.net',
          callId: 'call-1',
          eventType: 'call_log',
          direction: 'incoming',
          media: 'audio',
          outcome: 'missed',
          timestamp: 1791252002,
        },
      ],
    ]);
    await readWhatsAppSource(directory, async () => {}, readGate, { consumeCalls });
    expect(calls).toHaveLength(1);
  });

  it('does not mark a source scan complete when call capture fails', async () => {
    const readGate = gate();
    await expect(
      readWhatsAppSource(directory, async () => {}, readGate, {
        consumeCalls: async () => {
          throw new Error('storage unavailable');
        },
      }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_READ_FAILED' });
    const consumeCalls = jest.fn(async (_calls: ProjectedCallEvent[] | null) => {});
    await readWhatsAppSource(directory, async () => {}, readGate, { consumeCalls });
    expect(consumeCalls).toHaveBeenCalledWith(null);
  });

  it('streams call records in bounded batches, including an empty available table', async () => {
    database.exec(`CREATE TABLE call_events (
      chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
      outcome TEXT,duration_secs INTEGER,ts INTEGER
    )`);
    const consumeCalls = jest.fn(async (_calls: ProjectedCallEvent[] | null) => {});
    await readWhatsAppSource(directory, async () => {}, undefined, { consumeCalls });
    expect(consumeCalls).toHaveBeenCalledWith([]);
    consumeCalls.mockClear();
    const insertCall = database.prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 501; i++) {
      insertCall.run('chat', `call-${i}`, 'offer', null, null, null, null, i);
    }
    await readWhatsAppSource(directory, async () => {}, undefined, { consumeCalls });
    expect(consumeCalls.mock.calls.map(([batch]) => batch?.length)).toEqual([250, 250, 1]);
  });

  it('captures calls within a transaction and rolls back when authorization is revoked', async () => {
    database.exec(`CREATE TABLE call_events (
      chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
      outcome TEXT,duration_secs INTEGER,ts INTEGER
    ); INSERT INTO call_events VALUES ('chat','call','offer',NULL,NULL,NULL,NULL,100)`);
    const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
    const connection = { query, release: jest.fn() };
    const pool = { connect: async () => connection } as unknown as Pool;
    const store = {
      claimSource: jest.fn(async () => {}),
      capture: jest.fn(async () => {}),
    } as unknown as WhatsAppStore;
    const binding = {
      tenantId: 'tenant',
      riverUserId: 'user',
      accountId: 'account',
      label: 'Test',
      storePath: directory,
      timeZone: 'UTC',
    };
    let authorizationCount = 0;
    const authorize = jest.fn(async () => {
      authorizationCount++;
      if (authorizationCount === 3) throw new Error('access revoked');
    });
    const captureCallBatch = jest.fn(async () => {});
    await expect(
      captureWhatsAppSource({ pool, store, binding, authorize, captureCallBatch }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_READ_FAILED' });
    expect(captureCallBatch).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
    expect(query.mock.calls.map(([sql]) => sql)).not.toContain('COMMIT');
  });

  it('rolls back all call batches when a later batch fails', async () => {
    database.exec(`CREATE TABLE call_events (
      chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
      outcome TEXT,duration_secs INTEGER,ts INTEGER
    )`);
    const insertCall = database.prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 251; i++)
      insertCall.run('chat', `call-${i}`, 'offer', null, null, null, null, i);
    const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
    const pool = { connect: async () => ({ query, release: jest.fn() }) } as unknown as Pool;
    const store = {
      claimSource: jest.fn(async () => {}),
      capture: jest.fn(async () => {}),
    } as unknown as WhatsAppStore;
    const binding = {
      tenantId: 'tenant',
      riverUserId: 'user',
      accountId: 'account',
      label: 'Test',
      storePath: directory,
      timeZone: 'UTC',
    };
    const captureCallBatch = jest.fn(async () => {});
    captureCallBatch
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(
      captureWhatsAppSource({ pool, store, binding, authorize: async () => {}, captureCallBatch }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_READ_FAILED' });
    expect(captureCallBatch).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
    expect(query.mock.calls.map(([sql]) => sql)).not.toContain('COMMIT');
  });

  it.each(['schema', 'row', 'nul'] as const)(
    'preserves message capture while reporting an invalid call %s and retrying later',
    async (failure) => {
      insert(1, 'Message remains available');
      if (failure === 'schema') database.exec('CREATE TABLE call_events (chat_jid TEXT)');
      else {
        database.exec(`CREATE TABLE call_events (chat_jid TEXT,call_id TEXT,event_type TEXT,
          direction TEXT,media TEXT,outcome TEXT,duration_secs INTEGER,ts INTEGER)`);
        const insertCall = database.prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)');
        for (let i = 0; i < 251; i++)
          insertCall.run(
            'chat',
            `call-${String(i).padStart(3, '0')}`,
            'offer',
            null,
            null,
            null,
            null,
            i,
          );
        insertCall.run(
          'chat',
          'call-999',
          'offer',
          failure === 'nul' ? 'bad\u0000value' : null,
          null,
          null,
          null,
          failure === 'nul' ? 999 : null,
        );
      }
      const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
      const pool = { connect: async () => ({ query, release: jest.fn() }) } as unknown as Pool;
      const capture = jest.fn(async () => {});
      const store = { claimSource: jest.fn(async () => {}), capture } as unknown as WhatsAppStore;
      const binding = {
        tenantId: 'tenant',
        riverUserId: 'user',
        accountId: 'account',
        label: 'Test',
        storePath: directory,
        timeZone: 'UTC',
      };
      const captureCallBatch = jest.fn(async () => {});
      const reportCallSourceError = jest.fn();
      const saveCallAvailability = jest.fn(async () => {});
      const options = {
        pool,
        store,
        binding,
        captureCallBatch,
        reportCallSourceError,
        saveCallAvailability,
        skipUnchanged: true,
        authorize: async () => {},
      };
      const result = await captureWhatsAppSource(options);
      const code =
        failure === 'schema'
          ? 'WHATSAPP_CALL_SOURCE_SCHEMA_UNSUPPORTED'
          : 'WHATSAPP_CALL_SOURCE_ROW_INVALID';
      expect(result).toMatchObject({ captured: 1, callSourceError: code });
      expect(reportCallSourceError).toHaveBeenCalledWith(code);
      expect(saveCallAvailability).toHaveBeenCalledWith(false, expect.anything());
      expect(capture).toHaveBeenCalled();
      const unchanged = await captureWhatsAppSource(options);
      expect(unchanged).toMatchObject({ captured: 0, callSourceError: code });
      expect(reportCallSourceError).toHaveBeenCalledTimes(1);
      if (failure !== 'schema') {
        expect(captureCallBatch).toHaveBeenCalledTimes(1);
        expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
        expect(query.mock.calls.map(([sql]) => sql).indexOf('ROLLBACK')).toBeLessThan(
          query.mock.calls.map(([sql]) => sql).lastIndexOf('COMMIT'),
        );
        database.exec("UPDATE call_events SET ts=999, direction=NULL WHERE call_id='call-999'");
      } else {
        database.exec(
          'DROP TABLE call_events; CREATE TABLE call_events (chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,outcome TEXT,duration_secs INTEGER,ts INTEGER)',
        );
      }
      const recovered = await captureWhatsAppSource(options);
      expect(recovered).not.toHaveProperty('callSourceError');
      expect(saveCallAvailability).toHaveBeenLastCalledWith(true, expect.anything());
      expect(recovered.captured).toBe(1);
    },
  );

  it('reports an older source without call history without blocking its messages', async () => {
    insert(1, 'Message');
    const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
    const pool = { connect: async () => ({ query, release: jest.fn() }) } as unknown as Pool;
    const capture = jest.fn(async () => {});
    const store = { claimSource: jest.fn(async () => {}), capture } as unknown as WhatsAppStore;
    const binding = {
      tenantId: 'tenant',
      riverUserId: 'user',
      accountId: 'account',
      label: 'Test',
      storePath: directory,
      timeZone: 'UTC',
    };
    const reportCallSourceError = jest.fn();
    const result = await captureWhatsAppSource({
      pool,
      store,
      binding,
      authorize: async () => {},
      captureCallBatch: async () => {},
      reportCallSourceError,
    });
    expect(result).toMatchObject({
      captured: 1,
      callSourceError: 'WHATSAPP_CALL_SOURCE_UNAVAILABLE',
    });
    expect(capture).toHaveBeenCalled();
    expect(reportCallSourceError).toHaveBeenCalledWith('WHATSAPP_CALL_SOURCE_UNAVAILABLE');
  });

  it.each([
    ['blank identifier', ' ', 100],
    ['unsupported timestamp', 'call', 253402300800],
  ])(
    'reports a call with %s without blocking message capture',
    async (_label, callId, timestamp) => {
      insert(1, 'Message');
      database.exec(`CREATE TABLE call_events (chat_jid TEXT,call_id TEXT,event_type TEXT,
      direction TEXT,media TEXT,outcome TEXT,duration_secs INTEGER,ts INTEGER)`);
      database
        .prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)')
        .run('chat', callId, 'offer', null, null, null, null, timestamp);
      const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
      const pool = { connect: async () => ({ query, release: jest.fn() }) } as unknown as Pool;
      const capture = jest.fn(async () => {});
      const store = { claimSource: jest.fn(async () => {}), capture } as unknown as WhatsAppStore;
      const binding = {
        tenantId: 'tenant',
        riverUserId: 'user',
        accountId: 'account',
        label: 'Test',
        storePath: directory,
        timeZone: 'UTC',
      };
      const result = await captureWhatsAppSource({
        pool,
        store,
        binding,
        authorize: async () => {},
        captureCallBatch: async () => {},
      });
      expect(result).toMatchObject({
        captured: 1,
        callSourceError: 'WHATSAPP_CALL_SOURCE_ROW_INVALID',
      });
      expect(capture).toHaveBeenCalled();
    },
  );

  it('rescans if the company scan completion fails before the source cache is marked', async () => {
    insert(1, 'Message');
    const query = jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] }));
    const connection = { query, release: jest.fn() };
    const pool = { connect: async () => connection } as unknown as Pool;
    const binding = {
      tenantId: 'tenant',
      riverUserId: 'user',
      accountId: 'account',
      label: 'Test',
      storePath: directory,
      timeZone: 'UTC',
    };
    const captureBatch = jest.fn(async () => {});
    const finishCaptureScan = jest.fn(async () => {}).mockRejectedValueOnce(new Error('failure'));
    const options = {
      pool,
      binding,
      captureBatch,
      finishCaptureScan,
      skipUnchanged: true,
      beginCaptureScan: async () => {},
      authorize: async () => {},
    };
    await expect(captureWhatsAppSource(options)).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_READ_FAILED',
    });
    await captureWhatsAppSource(options);
    expect(captureBatch).toHaveBeenCalledTimes(2);
  });

  it('reads messages and calls from the same SQLite snapshot during a concurrent update', async () => {
    database.exec('PRAGMA journal_mode=WAL');
    insert(1, 'Before');
    database.exec(`CREATE TABLE call_events (
      chat_jid TEXT,call_id TEXT,event_type TEXT,direction TEXT,media TEXT,
      outcome TEXT,duration_secs INTEGER,ts INTEGER
    )`);
    database
      .prepare('INSERT INTO call_events VALUES (?,?,?,?,?,?,?,?)')
      .run(
        'test-chat@s.whatsapp.net',
        'call-1',
        'call_log',
        'incoming',
        'audio',
        'missed',
        0,
        1791252002,
      );
    const calls: (ProjectedCallEvent[] | null)[] = [];
    await readWhatsAppSource(
      directory,
      async (batch) => {
        if (batch.messages.length) database.exec("UPDATE call_events SET outcome='connected'");
      },
      undefined,
      {
        consumeCalls: async (batch) => {
          calls.push(batch);
        },
      },
    );
    expect(calls[0]?.[0].outcome).toBe('missed');
    await readWhatsAppSource(directory, async () => {}, undefined, {
      consumeCalls: async (batch) => {
        calls.push(batch);
      },
    });
    expect(calls[1]?.[0].outcome).toBe('connected');
  });

  it('optionally preserves the provider reply body and rescans when the capture format changes', async () => {
    insert(1, 'Actual reply');
    insert(2, 'Plain message');
    database.exec('ALTER TABLE messages ADD COLUMN quoted_msg_id TEXT');
    database
      .prepare('UPDATE messages SET display_text=?, quoted_msg_id=? WHERE rowid=1')
      .run('> Short excerpt\nActual reply', 'prior');
    const batches: WhatsAppSourceBatch[] = [];
    const consume = async (batch: WhatsAppSourceBatch) => {
      batches.push(batch);
    };
    const readGate = gate();
    await readWhatsAppSource(directory, consume, readGate);
    expect(batches[0].messages[0]).not.toHaveProperty('replyText');
    batches.length = 0;
    await readWhatsAppSource(directory, consume, readGate, { includeReplyText: true });
    expect(batches[0].messages[0]).toMatchObject({
      text: '> Short excerpt\nActual reply',
      replyTo: { messageId: 'prior' },
      replyText: 'Actual reply',
    });
    expect(batches[0].messages[1]).not.toHaveProperty('replyText');
    batches.length = 0;
    expect(
      (await readWhatsAppSource(directory, consume, readGate, { includeReplyText: true })).captured,
    ).toBe(0);
    expect(batches).toHaveLength(0);
    await readWhatsAppSource(directory, consume, readGate);
    expect(batches[0].messages[0]).not.toHaveProperty('replyText');
  });

  it('distinguishes a media reply without text from a legacy reply without the field', async () => {
    insert(1, null, 'image');
    database.exec('ALTER TABLE messages ADD COLUMN quoted_msg_id TEXT');
    database
      .prepare('UPDATE messages SET display_text=?, quoted_msg_id=? WHERE rowid=1')
      .run('> Quoted text\nSent image', 'prior');
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(
      directory,
      async (batch) => {
        batches.push(batch);
      },
      undefined,
      {
        includeReplyText: true,
      },
    );
    expect(batches[0].messages[0]).toMatchObject({
      replyTo: { messageId: 'prior' },
      replyText: null,
      media: { type: 'image' },
    });
  });

  it.each(['personal', 'company'] as const)(
    'captures the original reply body only when requested for %s',
    async (kind) => {
      insert(1, 'Actual reply');
      database.exec('ALTER TABLE messages ADD COLUMN quoted_msg_id TEXT');
      database
        .prepare('UPDATE messages SET display_text=?, quoted_msg_id=? WHERE rowid=1')
        .run('> Excerpt\nActual reply', 'prior');
      const connection = {
        query: jest.fn(async () => ({ rows: [{ locked: true, unlocked: true }] })),
        release: jest.fn(),
      };
      const pool = { connect: async () => connection } as unknown as Pool;
      const captureBatch = jest.fn(async (_batch: WhatsAppSourceBatch) => {});
      const personalCapture = jest.fn(
        async (_binding: unknown, _id: string, _batch: WhatsAppSourceBatch) => {},
      );
      const store = { claimSource: jest.fn(async () => {}), capture: personalCapture };
      const binding = {
        tenantId: 'tenant',
        riverUserId: 'user',
        accountId: 'account',
        storePath: directory,
        label: 'Test',
        timeZone: 'UTC',
      };
      const capture = (includeReplyText: boolean) =>
        captureWhatsAppSource({
          pool,
          binding,
          authorize: async () => {},
          skipUnchanged: true,
          includeReplyText,
          ...(kind === 'personal'
            ? { store: store as unknown as WhatsAppStore }
            : {
                captureBatch,
                beginCaptureScan: async () => {},
                finishCaptureScan: async () => {},
              }),
        });
      await capture(false);
      const captured = () =>
        kind === 'personal' ? personalCapture.mock.calls[0][2] : captureBatch.mock.calls[0][0];
      expect(captured().messages[0]).not.toHaveProperty('replyText');
      captureBatch.mockClear();
      personalCapture.mockClear();
      await capture(true);
      expect(captured().messages[0]).toMatchObject({
        text: '> Excerpt\nActual reply',
        replyText: 'Actual reply',
      });
      captureBatch.mockClear();
      personalCapture.mockClear();
      expect((await capture(true)).captured).toBe(0);
      expect(captureBatch).not.toHaveBeenCalled();
      expect(personalCapture).not.toHaveBeenCalled();
    },
  );

  it('skips unchanged SQLite snapshots without consuming rows or preparing full-scan queries', async () => {
    insert(1, 'Source');
    const consume = jest.fn(async () => {});
    const options = gate();
    options.afterRead = jest.fn(async () => {});
    await readWhatsAppSource(directory, consume, options);
    const prepare = jest.spyOn(DatabaseSync.prototype, 'prepare');
    consume.mockClear();
    expect(await readWhatsAppSource(directory, consume, options)).toEqual({
      captured: 0,
      reconciled: 0,
      sourceCursor: 1,
    });
    expect(consume).not.toHaveBeenCalled();
    expect(prepare.mock.calls.map(([sql]) => sql)).toEqual(['PRAGMA data_version']);
    expect(options.afterRead).toHaveBeenCalledTimes(2);
  });

  it('keeps manual captures full and retains claim, advisory lock and both authorization fences on unchanged background rounds', async () => {
    insert(1, 'Manual repair source');
    const connection = {
      query: jest.fn(async (_sql: string) => ({ rows: [{ locked: true, unlocked: true }] })),
      release: jest.fn(),
    };
    const pool = { connect: async () => connection } as unknown as Pool;
    const store = {
      claimSource: jest.fn(async () => {}),
      capture: jest.fn(async () => {}),
    } as Pick<WhatsAppStore, 'claimSource' | 'capture'>;
    const authorize = jest.fn(async () => {});
    const binding = {
      tenantId: 'test-tenant',
      riverUserId: 'test-owner',
      accountId: 'test-account',
      storePath: directory,
      label: 'Test',
      timeZone: 'UTC',
    };
    const capture = (unchangedSourceGate: boolean) =>
      captureWhatsAppSource({
        pool,
        store: store as WhatsAppStore,
        binding,
        authorize,
        skipUnchanged: unchangedSourceGate,
      });
    expect((await capture(true)).captured).toBe(1);
    expect((await capture(true)).captured).toBe(0);
    expect((await capture(false)).captured).toBe(1);
    expect((await capture(false)).captured).toBe(1);
    expect(store.capture).toHaveBeenCalledTimes(3);
    expect(store.claimSource).toHaveBeenCalledTimes(4);
    expect(authorize).toHaveBeenCalledTimes(8);
    expect(connection.query.mock.calls.map(([sql]) => sql)).toEqual([
      ...Array.from({ length: 4 }, () => [
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
      ]).flat(),
    ]);
  });

  it('uses one scan id for company full-scan batches and only completes after the source read', async () => {
    insert(1, 'Company scan source');
    const events: string[] = [];
    const connection = {
      query: jest.fn(async (sql: string) => {
        events.push(sql.includes('pg_try_advisory_lock') ? 'lock' : 'unlock');
        return { rows: [{ locked: true, unlocked: true }] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: async () => connection } as unknown as Pool;
    const sourceScanIds: string[] = [];
    const captureBatch = jest.fn(
      async (_batch: WhatsAppSourceBatch, client: unknown, sourceScanId: string) => {
        expect(client).toBe(connection);
        events.push('batch');
        sourceScanIds.push(sourceScanId);
      },
    );
    const beginCaptureScan = jest.fn(async (sourceScanId: string, client: unknown) => {
      expect(client).toBe(connection);
      events.push('begin');
      sourceScanIds.push(sourceScanId);
    });
    const finishCaptureScan = jest.fn(async (sourceScanId: string, client: unknown) => {
      expect(client).toBe(connection);
      events.push('finish');
      sourceScanIds.push(sourceScanId);
    });
    const binding = {
      tenantId: 'test-tenant',
      riverUserId: 'test-owner',
      accountId: 'test-account',
      storePath: directory,
      label: 'Test',
      timeZone: 'UTC',
    };

    await expect(
      captureWhatsAppSource({
        pool,
        binding,
        authorize: async () => {},
        captureBatch,
        beginCaptureScan,
        finishCaptureScan,
      }),
    ).resolves.toMatchObject({ captured: 1, source: 'local_wacli_store' });

    expect(beginCaptureScan).toHaveBeenCalledTimes(1);
    expect(captureBatch).toHaveBeenCalledTimes(1);
    expect(finishCaptureScan).toHaveBeenCalledTimes(1);
    expect(sourceScanIds).toHaveLength(3);
    expect(sourceScanIds.every((id) => id === sourceScanIds[0])).toBe(true);
    expect(sourceScanIds[0]).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
    expect(events).toEqual(['lock', 'begin', 'batch', 'finish', 'unlock']);
  });

  it('rejects competing capture sinks before claiming or opening the source', async () => {
    const pool = { connect: jest.fn() } as unknown as Pool;
    const store = {
      claimSource: jest.fn(async () => {}),
      capture: jest.fn(async () => {}),
    } as unknown as WhatsAppStore;
    const captureBatch = jest.fn(async () => {});
    const beginCaptureScan = jest.fn(async () => {});
    const finishCaptureScan = jest.fn(async () => {});
    const binding = {
      tenantId: 'test-tenant',
      riverUserId: 'test-owner',
      accountId: 'test-account',
      storePath: directory,
      label: 'Test',
      timeZone: 'UTC',
    };

    await expect(
      captureWhatsAppSource({
        pool,
        store,
        captureBatch,
        beginCaptureScan,
        finishCaptureScan,
        binding,
        authorize: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_CAPTURE_STORE_REQUIRED' });

    expect(store.claimSource).not.toHaveBeenCalled();
    expect(store.capture).not.toHaveBeenCalled();
    expect(pool.connect).not.toHaveBeenCalled();
    expect(captureBatch).not.toHaveBeenCalled();
    expect(beginCaptureScan).not.toHaveBeenCalled();
    expect(finishCaptureScan).not.toHaveBeenCalled();
  });

  it('captures updates, deletions and purge ledger commits without rowid growth', async () => {
    insert(1, 'Original');
    const batches: WhatsAppSourceBatch[] = [];
    const consume = async (batch: WhatsAppSourceBatch) => {
      batches.push(batch);
    };
    const options = gate();
    await readWhatsAppSource(directory, consume, options);
    database.exec("UPDATE messages SET text='Edited' WHERE rowid=1");
    await readWhatsAppSource(directory, consume, options);
    expect(batches[1].messages[0].text).toBe('Edited');
    database.exec(
      "UPDATE messages SET deleted_at=1 WHERE rowid=1; INSERT INTO message_payload_purges VALUES('purged-chat','purged-id')",
    );
    await readWhatsAppSource(directory, consume, options);
    expect(batches[2].removals).toEqual(
      expect.arrayContaining([
        { chatId: 'test-chat@s.whatsapp.net', messageId: 'test-message-1' },
        { chatId: 'purged-chat', messageId: 'purged-id' },
      ]),
    );
  });

  it('does not checkpoint a writer commit made while consume awaits a WAL snapshot', async () => {
    database.exec('PRAGMA journal_mode=WAL');
    insert(1, 'Before concurrent edit');
    const options = gate();
    const initial: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(
      directory,
      async (batch) => {
        initial.push(batch);
        await Promise.resolve();
        database.exec("UPDATE messages SET text='Concurrent edit' WHERE rowid=1");
      },
      options,
    );
    expect(initial[0].messages[0].text).toBe('Before concurrent edit');
    const next: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(
      directory,
      async (batch) => {
        next.push(batch);
      },
      options,
    );
    expect(next[0].messages[0].text).toBe('Concurrent edit');
    const consume = jest.fn(async () => {});
    await readWhatsAppSource(directory, consume, options);
    expect(consume).not.toHaveBeenCalled();
  });

  it('replays the full source after a failed consume instead of advancing the version', async () => {
    insert(1, 'Retry source');
    const options = gate();
    await expect(
      readWhatsAppSource(
        directory,
        async () => {
          throw new Error('Persistence failed');
        },
        options,
      ),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_READ_FAILED' });
    const consume = jest.fn(async () => {});
    expect((await readWhatsAppSource(directory, consume, options)).captured).toBe(1);
    expect(consume).toHaveBeenCalledTimes(1);
  });

  it('does not advance the version when the final authorization fence fails', async () => {
    insert(1, 'Authorization source');
    const options = gate();
    options.afterRead = async () => {
      throw new Error('Consent revoked');
    };
    await expect(readWhatsAppSource(directory, async () => {}, options)).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_READ_FAILED',
    });
    const consume = jest.fn(async () => {});
    expect((await readWhatsAppSource(directory, consume, gate())).captured).toBe(1);
  });

  it('does not share unchanged checkpoints between owners/accounts or across cleanup/reopen', async () => {
    insert(1, 'Scoped source');
    const consume = jest.fn(async () => {});
    await readWhatsAppSource(directory, consume, gate('owner-a/account-a'));
    await readWhatsAppSource(directory, consume, gate('owner-b/account-b'));
    expect(consume).toHaveBeenCalledTimes(2);
    closeWhatsAppSourceReaders();
    await readWhatsAppSource(directory, consume, gate('owner-a/account-a'));
    expect(consume).toHaveBeenCalledTimes(3);
  });

  it('reopens an idle reader and performs a full capture after bounded cleanup', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    insert(1, 'Idle source');
    const consume = jest.fn(async () => {});
    await readWhatsAppSource(directory, consume, gate());
    const close = jest.spyOn(DatabaseSync.prototype, 'close');
    jest.advanceTimersByTime(75000);
    expect(close).toHaveBeenCalledTimes(1);
    await readWhatsAppSource(directory, consume, gate());
    expect(consume).toHaveBeenCalledTimes(2);
  });

  it('bounds retained reader handles and forces a full capture after capacity eviction', async () => {
    insert(1, 'Bounded source');
    const consume = jest.fn(async () => {});
    const close = jest.spyOn(DatabaseSync.prototype, 'close');
    for (let index = 0; index < 65; index++)
      await readWhatsAppSource(directory, consume, gate(`account-${index}`));
    expect(close).toHaveBeenCalledTimes(1);
    await readWhatsAppSource(directory, consume, gate('account-0'));
    expect(consume).toHaveBeenCalledTimes(66);
  });

  it('detects a same-version replacement database with a different inode', async () => {
    insert(1, 'Original inode');
    const originalVersion = database.prepare('PRAGMA data_version').get()?.data_version;
    const selectedDirectory =
      process.platform === 'win32' ? join(directory, 'selected') : directory;
    if (process.platform === 'win32') symlinkSync(directory, selectedDirectory, 'junction');
    await readWhatsAppSource(selectedDirectory, async () => {}, gate());
    const replacementDirectory = mkdtempSync(join(directory, 'replacement-'));
    const replacementPath = join(replacementDirectory, 'wacli.db');
    const replacement = new DatabaseSync(replacementPath);
    try {
      replacement.exec(
        database.prepare("SELECT sql FROM sqlite_schema WHERE name='messages'").get()
          ?.sql as string,
      );
      replacement.exec('CREATE TABLE message_payload_purges (chat_jid TEXT, msg_id TEXT)');
      replacement.exec(
        "INSERT INTO messages(rowid,chat_jid,msg_id,ts,from_me,text) VALUES(1,'replacement-chat','replacement-message',1,0,'Replacement inode')",
      );
      expect(replacement.prepare('PRAGMA data_version').get()?.data_version).toBe(originalVersion);
    } finally {
      replacement.close();
    }
    if (process.platform === 'win32') {
      // Windows forbids renaming an open SQLite file; switch the real directory junction instead.
      rmSync(selectedDirectory, { recursive: true });
      symlinkSync(replacementDirectory, selectedDirectory, 'junction');
    } else {
      renameSync(join(directory, 'wacli.db'), join(directory, 'previous.db'));
      renameSync(replacementPath, join(directory, 'wacli.db'));
    }
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(
      selectedDirectory,
      async (batch) => {
        batches.push(batch);
      },
      gate(),
    );
    expect(batches[0].messages[0].text).toBe('Replacement inode');
  });

  it('traverses more than two pages without imposing a source total cap', async () => {
    for (let id = 1; id <= 501; id++) insert(id, `Synthetic source ${id}`);
    const batches: WhatsAppSourceBatch[] = [];
    const result = await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(result).toEqual({ captured: 501, reconciled: 0, sourceCursor: 501 });
    expect(batches.map((batch) => batch.messages.length)).toEqual([250, 250, 1]);
    expect(batches[0].messages[0]).toMatchObject({
      id: 'test-message-1',
      text: 'Synthetic source 1',
      fromMe: true,
      chatTitle: 'Test chat',
    });
    expect(database.prepare('SELECT COUNT(*) AS count FROM messages').get()?.count).toBe(501);
  });

  it('advances the source cursor past deleted trailing rows', async () => {
    insert(1, 'Retained');
    insert(2, 'Deleted tail');
    database.exec('UPDATE messages SET deleted_at=1 WHERE rowid=2');
    const batches: WhatsAppSourceBatch[] = [];

    const result = await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });

    expect(result.sourceCursor).toBe(2);
    expect(batches.at(-1)).toMatchObject({ messages: [], sourceCursor: 2 });
  });

  it('reads both inbound and phone-originated outbound messages and retains real audio metadata', async () => {
    insert(1, 'Phone reply');
    insert(2, null, 'audio');
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0].fromMe).toBe(true);
    expect(batches[0].messages[1]).toMatchObject({
      fromMe: false,
      media: { type: 'audio', mimeType: 'audio/ogg' },
    });
    expect(batches[0].messages[1].text).toBeUndefined();
    expect(batches[0].messages[1]).not.toHaveProperty('transcript');
  });

  it.each([
    'https://example.test/article?item=1&lang=en#section',
    'http://example.test/article',
    'https://user:password@example.test/article',
    'https://',
    'https://example.test:invalid/article',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
  ])('retains URL-like source text %j without inventing preview metadata', async (text) => {
    insert(1, text);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0]).toEqual({
      id: 'test-message-1',
      chatId: 'test-chat@s.whatsapp.net',
      chatTitle: 'Test chat',
      senderId: 'test-sender@s.whatsapp.net',
      timestamp: new Date(1791252001 * 1000).toISOString(),
      fromMe: true,
      text,
    });
  });

  it('keeps attachment metadata separate from URLs in its caption', async () => {
    const caption = 'Synthetic attachment https://example.test/article';
    insert(1, null, 'image');
    database
      .prepare('UPDATE messages SET media_caption=?,filename=?,mime_type=? WHERE rowid=1')
      .run(caption, 'synthetic-photo.jpg', 'image/jpeg');
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0]).toEqual({
      id: 'test-message-1',
      chatId: 'test-chat@s.whatsapp.net',
      chatTitle: 'Test chat',
      senderId: 'test-sender@s.whatsapp.net',
      timestamp: new Date(1791252001 * 1000).toISOString(),
      fromMe: true,
      media: {
        type: 'image',
        caption,
        filename: 'synthetic-photo.jpg',
        mimeType: 'image/jpeg',
      },
    });
  });

  it('rereads replaced and removed source URLs without retaining a previous preview', async () => {
    insert(1, 'https://example.test/original');
    const batches: WhatsAppSourceBatch[] = [];
    const consume = async (batch: WhatsAppSourceBatch) => {
      batches.push(batch);
    };
    await readWhatsAppSource(directory, consume);
    database
      .prepare('UPDATE messages SET text=?,display_text=? WHERE rowid=1')
      .run('https://example.test/replaced', 'https://example.test/display');
    await readWhatsAppSource(directory, consume);
    database
      .prepare('UPDATE messages SET text=?,display_text=NULL WHERE rowid=1')
      .run('Synthetic source with URL removed');
    await readWhatsAppSource(directory, consume);
    expect(batches.map((batch) => batch.messages[0].text)).toEqual([
      'https://example.test/original',
      'https://example.test/display',
      'Synthetic source with URL removed',
    ]);
    expect(batches[1].messages[0]).toEqual({
      ...batches[0].messages[0],
      text: 'https://example.test/display',
    });
    expect(batches[2].messages[0]).toEqual({
      ...batches[0].messages[0],
      text: 'Synthetic source with URL removed',
    });
  });

  it('reconciles deleted and purged keys before retained content and rereads edits', async () => {
    insert(1, 'Retained');
    insert(2, 'Removed');
    database.exec(
      "UPDATE messages SET deleted_at=1791252099 WHERE rowid=2; INSERT INTO message_payload_purges VALUES('gone-chat','gone-id');",
    );
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages).toEqual([]);
    expect(batches[0].removals).toEqual(
      expect.arrayContaining([
        { chatId: 'test-chat@s.whatsapp.net', messageId: 'test-message-2' },
        { chatId: 'gone-chat', messageId: 'gone-id' },
      ]),
    );
    expect(batches[1].messages).toHaveLength(1);
    database.exec("UPDATE messages SET text='Edited' WHERE rowid=1");
    const edited: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      edited.push(batch);
    });
    expect(edited[1].messages[0].text).toBe('Edited');
  });

  it('rejects old schemas before importing any content instead of inventing deletion coverage', async () => {
    database.exec(
      'DROP TABLE messages; CREATE TABLE messages(rowid INTEGER PRIMARY KEY, text TEXT);',
    );
    let consumed = false;
    await expect(
      readWhatsAppSource(directory, async () => {
        consumed = true;
      }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED' });
    expect(consumed).toBe(false);
  });

  it('rejects missing required source content without a made-up message', async () => {
    insert(1, null);
    await expect(readWhatsAppSource(directory, async () => {})).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_CONTENT_MISSING',
    });
  });
  it('preserves authoritative display-only location/contact content and display precedence', async () => {
    insert(1, null);
    insert(2, 'Raw wire text');
    database.exec(
      "UPDATE messages SET display_text='geo:3.1,101.6' WHERE rowid=1; UPDATE messages SET display_text='BEGIN:VCARD\\nFN:Synthetic Contact\\nEND:VCARD' WHERE rowid=2",
    );
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0].text).toBe('geo:3.1,101.6');
    expect(batches[0].messages[1].text).toBe('BEGIN:VCARD\\nFN:Synthetic Contact\\nEND:VCARD');
    expect(batches[0].messages[1]).not.toHaveProperty('transcript');
  });
  it.each([null, ''])(
    'rejects empty text and display_text=%j rather than synthesizing visible content',
    async (display) => {
      insert(1, '');
      database.prepare('UPDATE messages SET display_text=? WHERE rowid=1').run(display);
      await expect(readWhatsAppSource(directory, async () => {})).rejects.toMatchObject({
        code: 'WHATSAPP_SOURCE_CONTENT_MISSING',
      });
    },
  );
  it('requires display_text before importing any rows', async () => {
    database.exec('ALTER TABLE messages DROP COLUMN display_text');
    let consumed = false;
    await expect(
      readWhatsAppSource(directory, async () => {
        consumed = true;
      }),
    ).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    });
    expect(consumed).toBe(false);
  });
  it('does not substitute raw text for an explicitly empty official display value', async () => {
    insert(1, 'Raw text not selected by the official visible-content query');
    database.exec("UPDATE messages SET display_text='' WHERE rowid=1");
    await expect(readWhatsAppSource(directory, async () => {})).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_CONTENT_MISSING',
    });
  });

  it('propagates persistence failures and does not report a completed import', async () => {
    insert(1, 'Test');
    await expect(
      readWhatsAppSource(directory, async () => {
        throw new Error('persistence failed');
      }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_READ_FAILED' });
  });

  it('does not create a database for a missing source', async () => {
    await expect(
      readWhatsAppSource(join(directory, 'absent'), async () => {}),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_UNAVAILABLE' });
  });

  it('reads only present optional sender, reply and forwarded columns from the real source', async () => {
    database.exec(`ALTER TABLE messages ADD COLUMN sender_name TEXT;
      ALTER TABLE messages ADD COLUMN quoted_msg_id TEXT;
      ALTER TABLE messages ADD COLUMN quoted_sender_jid TEXT;
      ALTER TABLE messages ADD COLUMN is_forwarded INTEGER;`);
    database
      .prepare(
        `INSERT INTO messages(rowid,chat_jid,msg_id,sender_jid,ts,from_me,text,
      sender_name,quoted_msg_id,quoted_sender_jid,is_forwarded) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        1,
        '120363001001@g.us',
        'reply',
        '60111111111.1:2@s.whatsapp.net',
        1791252000,
        0,
        'Synthetic reply',
        'Synthetic sender',
        'original',
        '90222222222.1:2@s.whatsapp.net',
        1,
      );
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0]).toMatchObject({
      senderName: 'Synthetic sender',
      senderId: '60111111111.1:2@s.whatsapp.net',
      replyTo: { messageId: 'original', senderId: '90222222222.1:2@s.whatsapp.net' },
      forwarded: true,
    });
  });

  it('retains explicit false forwarding but omits absent sender and quoted metadata', async () => {
    insert(1, 'Synthetic legacy message');
    const legacy: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      legacy.push(batch);
    });
    expect(legacy[0].messages[0]).not.toHaveProperty('senderName');
    expect(legacy[0].messages[0]).not.toHaveProperty('replyTo');
    expect(legacy[0].messages[0]).not.toHaveProperty('forwarded');
    database.exec(`ALTER TABLE messages ADD COLUMN is_forwarded INTEGER;
      ALTER TABLE messages ADD COLUMN sender_name TEXT;
      ALTER TABLE messages ADD COLUMN quoted_sender_jid TEXT;
      UPDATE messages SET is_forwarded=0,sender_name='  ',quoted_sender_jid='60111111111@s.whatsapp.net';`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches[0].messages[0]).toHaveProperty('forwarded', false);
    expect(batches[0].messages[0]).not.toHaveProperty('replyTo');
    expect(batches[0].messages[0]).not.toHaveProperty('senderName');
    database.exec('UPDATE messages SET is_forwarded=NULL');
    const absent: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      absent.push(batch);
    });
    expect(absent[0].messages[0]).not.toHaveProperty('forwarded');
  });

  it('rejects invalid forwarding metadata instead of classifying it as false', async () => {
    insert(1, 'Synthetic source');
    database.exec(
      'ALTER TABLE messages ADD COLUMN is_forwarded INTEGER; UPDATE messages SET is_forwarded=2',
    );
    await expect(readWhatsAppSource(directory, async () => {})).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_ROW_INVALID',
    });
  });

  it('reconciles a revoked phone message using migration evidence from the source snapshot', async () => {
    insert(1, 'Synthetic message');
    database.exec("UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1");
    database.exec(`CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1')`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches).toContainEqual(
      expect.objectContaining({
        aliasRemovals: [{ chatId: '10001@lid', messageId: 'test-message-1' }],
      }),
    );
  });

  it('revisits revoked messages when migration evidence arrives after an unchanged source scan', async () => {
    insert(1, 'Synthetic message');
    database.exec("UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1");
    database.exec(
      'CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0)',
    );
    const readGate = gate();
    await readWhatsAppSource(directory, async () => {}, readGate);
    database.exec(
      "INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1')",
    );
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(
      directory,
      async (batch) => {
        batches.push(batch);
      },
      readGate,
    );
    expect(batches).toContainEqual(
      expect.objectContaining({
        aliasRemovals: [{ chatId: '10001@lid', messageId: 'test-message-1' }],
      }),
    );
  });

  it('does not infer a deletion from a mutable session mapping without migration evidence', async () => {
    insert(1, 'Synthetic message');
    database.exec("UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1");
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.exec(
      "CREATE TABLE whatsmeow_lid_map (pn TEXT UNIQUE, lid TEXT UNIQUE); INSERT INTO whatsmeow_lid_map VALUES ('60123456789','10001')",
    );
    session.close();
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches.some((batch) => batch.aliasRemovals?.length)).toBe(false);
  });

  it('does not remove an unrelated active alias, or match a different canonical conversation', async () => {
    insert(1, 'Revoked');
    insert(2, 'Live alias');
    database.exec(`UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1 WHERE rowid=1;
      UPDATE messages SET chat_jid='10001@lid', msg_id='test-message-1' WHERE rowid=2;
      CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1');
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10002@lid','60123456780@s.whatsapp.net','test-message-1')`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches.some((batch) => batch.aliasRemovals?.length)).toBe(false);
  });

  it('does not remove an active canonical message when the original LID is deleted', async () => {
    insert(1, 'Deleted LID');
    insert(2, 'Active phone message');
    database.exec(`UPDATE messages SET chat_jid='10001@lid', deleted_at=1 WHERE rowid=1;
      UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', msg_id='test-message-1' WHERE rowid=2;
      CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1')`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches.some((batch) => batch.aliasRemovals?.length)).toBe(false);
  });

  it('does not reconcile an ambiguous or multiply mapped migration', async () => {
    insert(1, 'Revoked');
    database.exec(`UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1;
      CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1',1);
      INSERT INTO message_identity_migrations VALUES ('10002@lid','60123456789@s.whatsapp.net','test-message-1',0);
      INSERT INTO message_identity_migrations VALUES ('10002@lid','60123456780@s.whatsapp.net','test-message-1',0)`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches.some((batch) => batch.aliasRemovals?.length)).toBe(false);
  });

  it('does not apply stale migration evidence to a reused deleted original key', async () => {
    insert(1, 'Canonical tombstone');
    insert(2, 'Reused original tombstone');
    database.exec(`UPDATE messages SET chat_jid='60123456789@s.whatsapp.net', deleted_at=1 WHERE rowid=1;
      UPDATE messages SET chat_jid='10001@lid', msg_id='test-message-1', deleted_at=1 WHERE rowid=2;
      CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','test-message-1')`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches.some((batch) => batch.aliasRemovals?.length)).toBe(false);
  });

  it('reconciles migration evidence for a canonical purge without a message row', async () => {
    database.exec(`CREATE TABLE message_identity_migrations (original_chat_jid TEXT, canonical_chat_jid TEXT, msg_id TEXT, ambiguous INTEGER NOT NULL DEFAULT 0);
      INSERT INTO message_identity_migrations (original_chat_jid,canonical_chat_jid,msg_id) VALUES ('10001@lid','60123456789@s.whatsapp.net','purged-id');
      INSERT INTO message_payload_purges VALUES ('60123456789@s.whatsapp.net','purged-id')`);
    const batches: WhatsAppSourceBatch[] = [];
    await readWhatsAppSource(directory, async (batch) => {
      batches.push(batch);
    });
    expect(batches).toContainEqual(
      expect.objectContaining({
        removals: [{ chatId: '60123456789@s.whatsapp.net', messageId: 'purged-id' }],
        aliasRemovals: [{ chatId: '10001@lid', messageId: 'purged-id' }],
      }),
    );
  });

  it('rejects an incomplete migration ledger rather than ignoring it', async () => {
    database.exec('CREATE TABLE message_identity_migrations (original_chat_jid TEXT)');
    const consume = jest.fn();
    await expect(readWhatsAppSource(directory, consume)).rejects.toMatchObject({
      code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    });
    expect(consume).not.toHaveBeenCalled();
  });
});
