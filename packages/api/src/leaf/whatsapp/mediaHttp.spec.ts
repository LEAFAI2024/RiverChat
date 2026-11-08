import sharp from 'sharp';
import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import childProcess from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { WhatsAppAccessError } from '@librechat/data-schemas';
import { mkdtemp, writeFile, rm, realpath, mkdir, readFile, symlink } from 'node:fs/promises';
import type { ExecFileException, ExecFileOptions } from 'node:child_process';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { WhatsAppMediaHttpOptions } from './mediaHttp';
import type { WhatsAppOperationAccess } from './operation';
import { bootstrapWhatsAppCompanyLineSchema } from '../whatsapp-company-lines/postgres';
import { bootstrapSQL as foundationBootstrapSQL } from '../foundation/migration';
import { createWhatsAppMediaRouter } from './mediaHttp';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRuntime } from './runtime';
import { ownedWhatsAppBinding } from './bindings';
import { captureWhatsAppSource } from './capture';
import { whatsappMediaFilename } from './media';
import { createWhatsAppRouter } from './http';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

/** Real PG/SQLite/files/HTTP; synthetic identity adapter, only external execFile is mocked. */
integration('original WhatsApp media HTTP fences in isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: Number(process.env.LEAF_WHATSAPP_TEST_PG_PORT ?? 55439),
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 2000,
  });
  const tenantId = `whatsapp-media-test-${randomUUID()}`;
  const origin = 'http://localhost:33090';
  const store = new WhatsAppStore(pool);
  const key = { chatId: '60123456789@s.whatsapp.net', messageId: 'exact-source-id' };
  let directory: string;
  let database: DatabaseSync;
  let sourceDatabaseClosed: boolean;
  let binding: WhatsAppBinding;
  let active: WhatsAppBinding[];
  let options: WhatsAppMediaHttpOptions;
  let app: express.Express;
  let image: Buffer;
  let revoked: boolean;
  let checks: number;
  let revokeAt: number;
  let onContext: (check: number) => void;
  let afterProcess: () => Promise<void>;
  let failure: ExecFileException | null;
  let providerSignal: AbortSignal | undefined;
  let reportFailure: jest.Mock;
  let outputMode: 'normal' | 'no-file' | 'invalid-json' | 'mismatched-id' | 'wrong-size';
  let writePartialOutputOnFailure: boolean;
  let recordPartialOutputPath: boolean;
  const calls: string[][] = [];
  const executableBytes = 'External CLI fixture, never executed';
  const route = () =>
    `/accounts/${binding.accountId}/chats/${encodeURIComponent(key.chatId)}/messages/${encodeURIComponent(key.messageId)}/media`;
  const auth = (test: request.Test, owner = 'test-owner') =>
    test.set('x-test-user', owner).set('origin', origin);
  beforeAll(async () => {
    const check = await pool.query('SELECT current_database() AS db,current_user AS role');
    if (check.rows[0]?.db !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('MEDIA_TEST_REQUIRES_ISOLATED_DATABASE');
    await pool.query(foundationBootstrapSQL);
    await store.bootstrap();
    await bootstrapWhatsAppCompanyLineSchema(pool);
    image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
      .jpeg()
      .toBuffer();
  });
  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'whatsapp-media-http-')));
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.exec('CREATE TABLE whatsmeow_lid_map (pn TEXT NOT NULL, lid TEXT NOT NULL)');
    session.close();
    database = new DatabaseSync(join(directory, 'wacli.db'));
    sourceDatabaseClosed = false;
    database.exec(`CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY,chat_jid TEXT,msg_id TEXT,chat_name TEXT,sender_jid TEXT,
      ts INTEGER,from_me INTEGER,text TEXT,display_text TEXT,media_type TEXT,media_caption TEXT,
      filename TEXT,mime_type TEXT,deleted_at INTEGER,local_path TEXT,payload_purged_at INTEGER,
      file_sha256 BLOB,file_length INTEGER);
      CREATE TABLE message_payload_purges(chat_jid TEXT,msg_id TEXT);`);
    database
      .prepare(
        'INSERT INTO messages(rowid,chat_jid,msg_id,ts,from_me,media_type,mime_type,file_sha256,file_length) VALUES(1,?,?,1791252000,0,?,?,?,?)',
      )
      .run(
        key.chatId,
        key.messageId,
        'image',
        'image/jpeg',
        createHash('sha256').update(image).digest(),
        image.length,
      );
    binding = {
      tenantId,
      riverUserId: 'test-owner',
      accountId: randomUUID(),
      label: 'Test',
      timeZone: 'Asia/Singapore',
      storePath: directory,
    };
    active = [binding];
    revoked = false;
    checks = 0;
    revokeAt = 0;
    onContext = () => {};
    afterProcess = async () => {};
    failure = null;
    providerSignal = undefined;
    reportFailure = jest.fn();
    outputMode = 'normal';
    writePartialOutputOnFailure = false;
    recordPartialOutputPath = false;
    calls.length = 0;
    const executable = join(directory, 'external-cli.exe');
    await writeFile(executable, executableBytes);
    await store.ensureAccount(binding);
    await captureWhatsAppSource({
      pool,
      store,
      binding,
      authorize: async (client) => {
        await client.query('SELECT 1');
      },
    });
    options = {
      pool,
      publicOrigin: origin,
      config: {
        executablePath: executable,
        executableSha256: createHash('sha256').update(executableBytes).digest('hex'),
      },
      requireAuth: (req, res, next) => {
        if (!req.get('x-test-user')) {
          res.status(401).end();
          return;
        }
        next();
      },
      context: async (req, client) => {
        checks++;
        onContext(checks);
        if (revoked || (revokeAt !== 0 && checks >= revokeAt))
          throw new FoundationError('SESSION_INVALID');
        await (client ?? pool).query('SELECT 1');
        return { tenantId, riverUserId: req.get('x-test-user')! };
      },
      resolveBinding: async (owner, id) => ownedWhatsAppBinding(active, owner, id),
      authorizeWrite: async (_req, _owner, client) => {
        await client.query('SELECT 1');
      },
      reportFailure,
    };
    app = express().use(express.json()).use(createWhatsAppMediaRouter(options));
    const implementation = (
      file: string,
      args: string[],
      settings: ExecFileOptions,
      callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
    ) => {
      expect(file).toBe(executable);
      expect(settings.shell).toBe(false);
      expect(settings.timeout).toBeLessThanOrEqual(40000);
      expect(settings.killSignal).toBe('SIGKILL');
      expect(settings.env).not.toHaveProperty('WACLI_STORE_DIR');
      expect(settings.env).not.toHaveProperty('OPENAI_API_KEY');
      calls.push(args);
      if (args[0] === '--version') {
        queueMicrotask(() => callback(null, 'wacli 0.20.0\n', ''));
        return new childProcess.ChildProcess();
      }
      providerSignal = settings.signal;
      const output = args[args.indexOf('--output') + 1];
      const sourceChat = args[args.indexOf('--chat') + 1];
      expect([key.chatId, '10001@lid']).toContain(sourceChat);
      expect(args).toEqual([
        '--store',
        directory,
        '--json',
        '--timeout',
        '30s',
        'media',
        'download',
        '--chat',
        sourceChat,
        '--id',
        key.messageId,
        '--output',
        join(
          directory,
          'media',
          whatsappMediaFilename({ ...key, chatId: sourceChat }, 'image/jpeg'),
        ),
      ]);
      void (async () => {
        if ((!failure || writePartialOutputOnFailure) && outputMode !== 'no-file') {
          const bytes = failure ? image.subarray(0, image.length - 1) : image;
          await writeFile(output, bytes);
          if (!failure || recordPartialOutputPath)
            database.prepare('UPDATE messages SET local_path=?').run(output);
        }
        await afterProcess();
        const response = JSON.stringify({
          success: true,
          error: null,
          data: {
            chat: sourceChat,
            id: outputMode === 'mismatched-id' ? 'other-id' : key.messageId,
            path: output,
            bytes: image.length + (outputMode === 'wrong-size' ? 1 : 0),
            mime_type: 'image/jpeg',
            media_type: 'image',
            downloaded: true,
            downloaded_at: '2026-10-06T01:00:00Z',
          },
        });
        callback(
          failure,
          outputMode === 'invalid-json' ? 'not-json' : response,
          'private provider detail',
        );
      })().catch((error: Error) => callback(error, '', ''));
      return new childProcess.ChildProcess();
    };
    jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(implementation as typeof childProcess.execFile);
  });
  afterEach(async () => {
    await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND account_id=$2', [
      tenantId,
      binding.accountId,
    ]);
    if (!sourceDatabaseClosed) database.close();
    await rm(directory, { recursive: true, force: true });
  });
  afterAll(() => pool.end());
  async function cached() {
    await mkdir(join(directory, 'media'));
    const path = join(directory, 'media', whatsappMediaFilename(key, 'image/jpeg'));
    await writeFile(path, image);
    database.prepare('UPDATE messages SET local_path=?').run(path);
    return path;
  }
  test('requires authentication and hides another owner for both endpoints', async () => {
    for (const method of ['get', 'post'] as const) {
      await request(app)[method](route()).expect(401);
      const response = await auth(request(app)[method](route()), 'other-owner').expect(404);
      expect(response.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
        write_allowed: false,
      });
    }
    expect(calls).toEqual([]);
  });
  test('GET returns exact missing-cache code, never launches CLI or downloads', async () => {
    const response = await auth(request(app).get(route())).expect(503);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MEDIA_NOT_DOWNLOADED',
      write_allowed: false,
    });
    expect(calls).toEqual([]);
  });
  test('resolves a phone chat to its verified source LID for a newly sent image', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    database.prepare('UPDATE messages SET chat_jid=?').run('10001@lid');
    const response = await auth(request(app).get(route())).expect(503);
    expect(response.body.error_code).toBe('WHATSAPP_MEDIA_NOT_DOWNLOADED');
    expect(calls).toEqual([]);
    await auth(request(app).post(route()).send({})).expect(200);
    expect(calls.find((args) => args.includes('download'))).toContain('10001@lid');
    const result = await auth(request(app).get(route())).expect(200);
    expect(result.body).toEqual(image);
    database.prepare('UPDATE messages SET deleted_at=1791252001').run();
    const removed = await auth(request(app).get(route())).expect(404);
    expect(removed.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('never resolves an ambiguous phone-to-LID mapping', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10002');
    session.close();
    database.prepare('UPDATE messages SET chat_jid=?').run('10001@lid');
    await auth(request(app).get(route())).expect(404);
    expect(calls).toEqual([]);
  });
  test('resolves a verified LID to a cached phone source', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    await cached();
    const path = `/accounts/${binding.accountId}/chats/${encodeURIComponent('10001@lid')}/messages/${encodeURIComponent(key.messageId)}/media`;
    const response = await auth(request(app).get(path)).expect(200);
    expect(response.body).toEqual(image);
  });
  test('never resolves one LID mapped to multiple phone numbers', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456780', '10001');
    session.close();
    const response = await auth(request(app).get(route())).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('reports unavailable session evidence without reading cached media', async () => {
    await cached();
    await rm(join(directory, 'session.db'));
    const response = await auth(request(app).get(route())).expect(503);
    expect(response.body.error_code).toBe('WHATSAPP_SOURCE_UNAVAILABLE');
  });
  test('a removed alias prevents reading the original cached image', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    await cached();
    await pool.query(
      `INSERT INTO leaf_whatsapp.messages
       (tenant_id,river_user_id,account_id,chat_id,message_id,removed)
       VALUES ($1,$2,$3,$4,$5,true)`,
      [tenantId, binding.riverUserId, binding.accountId, '10001@lid', key.messageId],
    );
    const response = await auth(request(app).get(route())).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('rejects a changed mapping while the provider downloads an image', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    afterProcess = async () => {
      const current = new DatabaseSync(join(directory, 'session.db'));
      current.exec('DELETE FROM whatsmeow_lid_map');
      current.close();
    };
    const response = await auth(request(app).post(route()).send({})).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('two live source aliases do not disclose either image', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    database
      .prepare(
        `INSERT INTO messages(chat_jid,msg_id,ts,from_me,media_type,mime_type,file_sha256,file_length)
       VALUES(?,?,1791252000,0,?,?,?,?)`,
      )
      .run(
        '10001@lid',
        key.messageId,
        'image',
        'image/jpeg',
        createHash('sha256').update(image).digest(),
        image.length,
      );
    const response = await auth(request(app).get(route())).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('a source tombstone on the other alias blocks a cached image', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    await cached();
    database
      .prepare(
        'INSERT INTO messages(chat_jid,msg_id,ts,from_me,deleted_at) VALUES(?,?,1791252000,1,1791252001)',
      )
      .run('10001@lid', key.messageId);
    const response = await auth(request(app).get(route())).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('company message access does not authorize media through a different source alias', async () => {
    const session = new DatabaseSync(join(directory, 'session.db'));
    session.prepare('INSERT INTO whatsmeow_lid_map VALUES (?, ?)').run('60123456789', '10001');
    session.close();
    database.prepare('UPDATE messages SET chat_jid=?').run('10001@lid');
    const access = {
      actor: { tenantId, riverUserId: binding.riverUserId },
      lineId: randomUUID(),
      identityGeneration: 1,
      gui: true as const,
      assertAccount: jest.fn(async () => {}),
      assertChat: jest.fn(async () => {}),
      messageSender: jest.fn(async () => 'test-sender'),
    } satisfies WhatsAppOperationAccess;
    options.resolveOperation = async () => ({ binding, access });
    const response = await auth(request(app).get(route())).expect(404);
    expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
    expect(access.messageSender).toHaveBeenCalled();
  });
  test('cached GET returns full Blob bytes, ignores Range, uses safe headers and no CLI', async () => {
    await cached();
    const response = await auth(request(app).get(route())).set('Range', 'bytes=2-5').expect(200);
    expect(response.body).toEqual(image);
    expect(response.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'content-length': String(image.length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
    });
    expect(response.headers).not.toHaveProperty('content-range');
    expect(calls).toEqual([]);
  });
  test('PDF GET retains owner fences, returns exact bytes with attachment headers', async () => {
    const path = await cached();
    const bytes = Buffer.from('%PDF-1.4\nPDF transport fixture');
    await writeFile(path, bytes);
    database
      .prepare('UPDATE messages SET media_type=?,mime_type=?,file_sha256=?,file_length=?')
      .run(
        'document',
        'application/pdf',
        createHash('sha256').update(bytes).digest(),
        bytes.length,
      );
    const response = await auth(request(app).get(route())).expect(200);
    expect(response.body).toEqual(bytes);
    expect(response.headers).toMatchObject({
      'content-type': 'application/pdf',
      'content-disposition': 'attachment',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    await auth(request(app).get(route()), 'other-owner').expect(404);
    expect(calls).toEqual([]);
  });
  test.each([
    {
      mime: 'application/octet-stream',
      filename: 'Leaf_IM.pem',
      bytes: Buffer.from('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'),
    },
    {
      mime: 'application/x-putty-private-key',
      filename: 'Leaf_IM.ppk',
      bytes: Buffer.from('PuTTY-User-Key-File-3: ssh-ed25519\nPrivate-Lines: 1\nAQID\n'),
    },
  ])(
    'GET serves verified $filename text bytes for inert client preview',
    async ({ mime, filename, bytes }) => {
      await mkdir(join(directory, 'media'));
      const path = join(directory, 'media', whatsappMediaFilename(key, mime, filename));
      await writeFile(path, bytes);
      database
        .prepare(
          'UPDATE messages SET media_type=?,mime_type=?,filename=?,local_path=?,file_sha256=?,file_length=?',
        )
        .run(
          'document',
          mime,
          filename,
          path,
          createHash('sha256').update(bytes).digest(),
          bytes.length,
        );

      const response = await auth(
        request(app)
          .get(route())
          .buffer(true)
          .parse((res, callback) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
            res.on('end', () => callback(null, Buffer.concat(chunks)));
          }),
      ).expect(200);
      expect(response.body).toEqual(bytes);
      expect(response.headers).toMatchObject({
        'content-type': mime,
        'content-disposition': 'attachment',
        'x-content-type-options': 'nosniff',
      });
      expect(calls).toEqual([]);
    },
  );
  test('GET rejects a valid same-length JPEG substituted into the owned cache', async () => {
    const path = await cached();
    const replacement = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#eeeeee' },
    })
      .jpeg()
      .toBuffer();
    expect(replacement.length).toBe(image.length);
    expect(replacement.equals(image)).toBe(false);
    await writeFile(path, replacement);
    const response = await auth(request(app).get(route())).expect(503);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MEDIA_FILE_INVALID',
      write_allowed: false,
    });
    expect(calls).toEqual([]);
  });
  test('GET rejects a truncated JPEG retaining its valid signature', async () => {
    await writeFile(await cached(), image.subarray(0, image.length - 10));
    expect((await auth(request(app).get(route())).expect(503)).body.error_code).toBe(
      'WHATSAPP_MEDIA_FILE_INVALID',
    );
    expect(calls).toEqual([]);
  });
  test.each(['file_sha256', 'file_length'])(
    'missing %s blocks GET and POST without CLI',
    async (column) => {
      await cached();
      database.exec(`UPDATE messages SET ${column}=NULL`);
      for (const method of ['get', 'post'] as const) {
        const response = await auth(request(app)[method](route())).expect(503);
        expect(response.body).toEqual({
          success: false,
          error_code: 'WHATSAPP_MEDIA_SOURCE_EVIDENCE_INVALID',
          write_allowed: false,
        });
      }
      expect(calls).toEqual([]);
    },
  );
  test.each(['get', 'post'] as const)(
    '%s rechecks the live source digest and length after file I/O',
    async (method) => {
      if (method === 'get') await cached();
      const checkpoint = method === 'get' ? 3 : 5;
      onContext = (check) => {
        if (check === checkpoint)
          database.prepare('UPDATE messages SET file_sha256=?').run(Buffer.alloc(32, 1));
      };
      const response = await auth(request(app)[method](route())).expect(503);
      expect(response.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_MEDIA_FILE_INVALID',
        write_allowed: false,
      });
    },
  );
  test.each(['get', 'post'] as const)(
    '%s rechecks the live source length after file I/O',
    async (method) => {
      if (method === 'get') await cached();
      const checkpoint = method === 'get' ? 3 : 5;
      onContext = (check) => {
        if (check === checkpoint)
          database.prepare('UPDATE messages SET file_length=?').run(image.length + 1);
      };
      expect((await auth(request(app)[method](route())).expect(503)).body.error_code).toBe(
        'WHATSAPP_MEDIA_FILE_INVALID',
      );
    },
  );
  test('POST rejects changed source digest during provider execution', async () => {
    afterProcess = async () => {
      database.prepare('UPDATE messages SET file_sha256=?').run(Buffer.alloc(32, 1));
    };
    expect((await auth(request(app).post(route())).send({}).expect(503)).body.error_code).toBe(
      'WHATSAPP_MEDIA_FILE_INVALID',
    );
  });
  test('POST writes only the hashed server cache, verifies actual bytes, returns only available', async () => {
    const response = await auth(request(app).post(route())).send({}).expect(200);
    expect(response.body).toEqual({ available: true });
    expect(calls).toHaveLength(2);
    expect(
      await readFile(join(directory, 'media', whatsappMediaFilename(key, 'image/jpeg'))),
    ).toEqual(image);
    expect((await auth(request(app).get(route())).expect(200)).body).toEqual(image);
    expect(calls).toHaveLength(2);
  });
  test('serves an uncached outgoing image after simulated provider download', async () => {
    database
      .prepare('UPDATE messages SET from_me=1 WHERE chat_jid=? AND msg_id=?')
      .run(key.chatId, key.messageId);
    await captureWhatsAppSource({ pool, store, binding, authorize: async () => {} });
    expect((await auth(request(app).get(route())).expect(503)).body.error_code).toBe(
      'WHATSAPP_MEDIA_NOT_DOWNLOADED',
    );
    expect((await auth(request(app).post(route())).send({}).expect(200)).body).toEqual({
      available: true,
    });
    expect((await auth(request(app).get(route())).expect(200)).body).toEqual(image);
  });
  test('disconnect aborts the bounded provider download and suppresses stale HTTP failure reporting', async () => {
    let finishProvider!: () => void;
    afterProcess = () =>
      new Promise<void>((resolve) => {
        finishProvider = resolve;
      });
    const server = app.listen(0);
    const pending = auth(request(server).post(route())).send({});
    const settled = pending.then(
      () => undefined,
      () => undefined,
    );
    const until = async (condition: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!condition() && Date.now() < deadline)
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      expect(condition()).toBe(true);
    };
    await until(() => providerSignal instanceof AbortSignal && !!finishProvider);
    expect(providerSignal?.aborted).toBe(false);
    pending.abort();
    await until(() => providerSignal?.aborted === true);
    finishProvider();
    await settled;

    const lockKey = JSON.stringify([
      'leaf_whatsapp.receiver',
      process.platform === 'win32' ? directory.toLowerCase() : directory,
    ]);
    const deadline = Date.now() + 3000;
    let released = false;
    while (!released && Date.now() < deadline) {
      const client = await pool.connect();
      try {
        const lock = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
          [lockKey],
        );
        released = lock.rows[0]?.locked === true;
        if (released)
          await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lockKey]);
      } finally {
        client.release();
      }
      if (!released) await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    expect(released).toBe(true);
    expect(reportFailure).not.toHaveBeenCalled();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  test('accepts a zero-byte POST body', async () => {
    expect((await auth(request(app).post(route())).expect(200)).body).toEqual({ available: true });
  });
  test('origin fence and strict empty body reject client paths before CLI', async () => {
    await auth(request(app).post(route()))
      .set('origin', 'https://other.invalid')
      .send({})
      .expect(403);
    for (const body of [
      { output: '/tmp/escape' },
      { storePath: directory },
      { tenantId: 'other' },
      [],
    ])
      await auth(request(app).post(route())).send(body).expect(400);
    expect(calls).toEqual([]);
  });
  test.each(['GET', 'POST'])('revoked session returns 401 on %s', async (method) => {
    await cached();
    revoked = true;
    const response = await auth(
      method === 'GET' ? request(app).get(route()) : request(app).post(route()).send({}),
    ).expect(401);
    expect(response.body.error_code).toBe('SESSION_INVALID');
    expect(calls).toEqual([]);
  });
  test('GET rechecks authorization after file reads', async () => {
    await cached();
    revokeAt = 3;
    const response = await auth(request(app).get(route())).expect(401);
    expect(response.body.error_code).toBe('SESSION_INVALID');
    expect(calls).toEqual([]);
  });
  test('POST rechecks authorization immediately before download spawn', async () => {
    onContext = () => {
      if (calls.some((args) => args[0] === '--version')) revoked = true;
    };
    const response = await auth(request(app).post(route())).send({}).expect(401);
    expect(response.body.error_code).toBe('SESSION_INVALID');
    expect(calls).toEqual([['--version']]);
  });
  test('cached POST bypasses receiver coordination and does not launch the CLI', async () => {
    await cached();
    options.withMediaDownload = async () => {
      throw new Error('CACHED_FILE_MUST_NOT_PAUSE_RECEIVER');
    };
    await auth(request(app).post(route())).send({}).expect(200);
    expect(calls).toEqual([]);
  });
  test('uncached company-admin media enters coordination through its scoped read grant', async () => {
    const companyBinding = { ...binding, companyLine: true as const };
    const access: WhatsAppOperationAccess = {
      actor: { tenantId, riverUserId: 'test-owner' },
      lineId: 'synthetic-line',
      identityGeneration: 1,
      companyAdminAuthorized: true,
      gui: true,
      assertAccount: async () => {},
      assertChat: async () => {},
      messageSender: async () => null,
    };
    const resolveOperation = jest.fn(
      async (
        _owner: WhatsAppOwner,
        _accountId: string,
        _write: boolean,
        _client: PoolClient | undefined,
        companyAdminRead: boolean | undefined,
      ) => {
        if (!companyAdminRead) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        return { binding: companyBinding, access };
      },
    );
    options.authorizeCompanyAdminRead = jest.fn(async () => true);
    options.resolveOperation = resolveOperation;
    let entered = false;
    options.withMediaDownload = async (received, _authorize, run, resolveAuthorizedBinding) => {
      expect(received).toEqual(companyBinding);
      expect(calls).toEqual([]);
      const client = await pool.connect();
      try {
        expect(await resolveAuthorizedBinding?.(client)).toEqual(companyBinding);
      } finally {
        client.release();
      }
      entered = true;
      return run();
    };
    await auth(request(app).post(route())).send({}).expect(200);
    expect(entered).toBe(true);
    expect(resolveOperation).toHaveBeenCalled();
    expect(
      resolveOperation.mock.calls.every(
        ([, , write, , companyAdminRead]) => write === false && companyAdminRead === true,
      ),
    ).toBe(true);
    expect(options.authorizeCompanyAdminRead).toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });
  test('coordination failure before download returns busy without launching the CLI', async () => {
    options.withMediaDownload = async () => {
      throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
    };
    const response = await auth(request(app).post(route())).send({}).expect(409);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING',
      write_allowed: false,
    });
    expect(calls).toEqual([]);
  });
  test('receiver restoration failure cannot certify attachment availability', async () => {
    options.withMediaDownload = async (_binding, _authorize, run) => {
      await run();
      throw new FoundationError('WHATSAPP_CONNECTION_PROCESS_FAILED');
    };
    const response = await auth(request(app).post(route())).send({}).expect(503);
    expect(response.body.error_code).toBe('WHATSAPP_CONNECTION_PROCESS_FAILED');
    expect(response.body).not.toHaveProperty('available');
    expect(calls).toHaveLength(2);
  });
  test('revocation during successful or failed download never returns availability', async () => {
    afterProcess = async () => {
      revoked = true;
    };
    const response = await auth(request(app).post(route())).send({}).expect(401);
    expect(response.body.error_code).toBe('SESSION_INVALID');
    expect(response.body).not.toHaveProperty('available');
  });
  test('binding replacement after download is fenced', async () => {
    afterProcess = async () => {
      active = [{ ...binding, storePath: join(directory, 'other') }];
    };
    expect((await auth(request(app).post(route())).send({}).expect(404)).body.error_code).toBe(
      'WHATSAPP_ACCOUNT_NOT_FOUND',
    );
  });
  test('rejects receiver concurrency across replicas without invoking the CLI', async () => {
    const lock = await pool.connect();
    const lockKey = JSON.stringify([
      'leaf_whatsapp.receiver',
      process.platform === 'win32' ? directory.toLowerCase() : directory,
    ]);
    try {
      await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lockKey]);
      const response = await auth(request(app).post(route())).send({}).expect(409);
      expect(response.body.error_code).toBe('WHATSAPP_MEDIA_RECEIVER_RUNNING');
      expect(calls).toEqual([]);
    } finally {
      await lock.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lockKey]);
      lock.release();
    }
  });
  test('provider failure returns truthful 503 without raw output or retries', async () => {
    failure = Object.assign(new Error('private provider credentials'), {
      code: 'ETIMEDOUT',
      killed: true,
      signal: 'SIGKILL' as const,
      stderr: 'private provider credentials',
    });
    const response = await auth(request(app).post(route())).send({}).expect(503);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED',
      write_allowed: false,
    });
    expect(reportFailure).toHaveBeenCalledWith(
      'WHATSAPP_MEDIA_PROVIDER_FAILED',
      expect.objectContaining({
        subsystem: 'whatsapp',
        phase: 'media_provider_execution',
        provider_failure_kind: 'timeout',
        provider_system_code: 'ETIMEDOUT',
        provider_signal: 'SIGKILL',
      }),
    );
    expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('private provider credentials');
    expect(calls).toHaveLength(2);
  });
  test('removes a partial provider file so a failed attachment can be retried', async () => {
    failure = Object.assign(new Error('private provider credentials'), { code: 'ETIMEDOUT' });
    writePartialOutputOnFailure = true;
    recordPartialOutputPath = true;
    const output = join(directory, 'media', whatsappMediaFilename(key, 'image/jpeg'));

    const failed = await auth(request(app).post(route())).send({}).expect(503);
    expect(failed.body).toEqual({
      success: false,
      error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED',
      write_allowed: false,
    });
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
    const unavailable = await auth(request(app).get(route())).expect(503);
    expect(unavailable.body.error_code).toBe('WHATSAPP_MEDIA_NOT_DOWNLOADED');

    failure = null;
    writePartialOutputOnFailure = false;
    recordPartialOutputPath = false;
    expect((await auth(request(app).post(route())).send({}).expect(200)).body).toEqual({
      available: true,
    });
    expect((await auth(request(app).get(route())).expect(200)).body).toEqual(image);
    expect(calls).toHaveLength(4);
  });
  test.each([
    [
      'unsupported source schema',
      async () => {
        database.exec('DROP TABLE message_payload_purges');
      },
    ],
    [
      'missing source database',
      async () => {
        database.close();
        sourceDatabaseClosed = true;
        await rm(join(directory, 'wacli.db'));
      },
    ],
    [
      'unreadable source database',
      async () => {
        database.close();
        sourceDatabaseClosed = true;
        await writeFile(join(directory, 'wacli.db'), 'not a SQLite database');
      },
    ],
  ] as const)(
    'preserves partial output when the %s cannot be read',
    async (_reason, invalidate) => {
      failure = Object.assign(new Error('private provider credentials'), { code: 'ETIMEDOUT' });
      writePartialOutputOnFailure = true;
      recordPartialOutputPath = true;
      const output = join(directory, 'media', whatsappMediaFilename(key, 'image/jpeg'));
      afterProcess = invalidate;

      const failed = await auth(request(app).post(route())).send({}).expect(503);
      expect(failed.body.error_code).toBe('WHATSAPP_MEDIA_PROVIDER_FAILED');
      await expect(readFile(output)).resolves.toEqual(image.subarray(0, image.length - 1));
    },
  );
  test.each(['no-file', 'invalid-json', 'mismatched-id', 'wrong-size'] as const)(
    'never trusts CLI success with %s',
    async (mode) => {
      outputMode = mode;
      const response = await auth(request(app).post(route())).send({}).expect(503);
      expect(response.body).not.toHaveProperty('available');
      expect(response.body.error_code).not.toBe('WHATSAPP_MEDIA_NOT_DOWNLOADED');
    },
  );
  test('invalid pin prevents all CLI execution', async () => {
    options.config.executableSha256 = '0'.repeat(64);
    expect((await auth(request(app).post(route())).send({}).expect(503)).body.error_code).toBe(
      'WHATSAPP_MEDIA_PIN_INVALID',
    );
    expect(calls).toEqual([]);
  });
  test.each(['deleted', 'purged', 'removed'] as const)(
    'retained cache cannot bypass %s message',
    async (state) => {
      await cached();
      if (state === 'deleted') database.exec('UPDATE messages SET deleted_at=1');
      if (state === 'purged')
        database.exec('INSERT INTO message_payload_purges SELECT chat_jid,msg_id FROM messages');
      if (state === 'removed')
        await store.capture(binding, binding.accountId, {
          sourceCursor: 1,
          messages: [],
          removals: [key],
        });
      for (const method of ['get', 'post'] as const)
        expect((await auth(request(app)[method](route())).expect(404)).body.error_code).toBe(
          'WHATSAPP_MESSAGE_NOT_FOUND',
        );
      expect(calls).toEqual([]);
    },
  );
  test('downloads and serves an exact retained source message when its PG capture row is missing', async () => {
    await pool.query('DELETE FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND account_id=$2', [
      tenantId,
      binding.accountId,
    ]);

    await auth(request(app).post(route())).send({}).expect(200);
    expect(calls).toHaveLength(2);
    expect((await auth(request(app).get(route())).expect(200)).body).toEqual(image);
    await auth(request(app).get(route()), 'other-owner').expect(404);
  });
  test('live deletion during download prevents success without syncing', async () => {
    afterProcess = async () => {
      database.exec('UPDATE messages SET deleted_at=1');
    };
    expect((await auth(request(app).post(route())).send({}).expect(404)).body.error_code).toBe(
      'WHATSAPP_MESSAGE_NOT_FOUND',
    );
  });
  test('source schema and MIME failures remain diagnostic errors, not missing-cache errors', async () => {
    database.exec("UPDATE messages SET mime_type='image/svg+xml'");
    expect((await auth(request(app).get(route())).expect(400)).body.error_code).toBe(
      'WHATSAPP_MEDIA_TYPE_UNSUPPORTED',
    );
    database.exec('DROP TABLE message_payload_purges');
    expect((await auth(request(app).get(route())).expect(503)).body.error_code).toBe(
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    );
    expect(calls).toEqual([]);
  });
  test('POST rejects a redirected output directory before download', async () => {
    const outside = join(directory, 'other');
    await mkdir(outside);
    await symlink(
      outside,
      join(directory, 'media'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect((await auth(request(app).post(route())).send({}).expect(503)).body.error_code).toBe(
      'WHATSAPP_MEDIA_PATH_INVALID',
    );
    expect(calls).toEqual([['--version']]);
  });
  test('single-connection pool completes POST and GET without nested pool acquisition', async () => {
    const single = new Pool({ ...pool.options, password: 'isolated_local_test_only', max: 1 });
    try {
      const instance = express()
        .use(express.json())
        .use(
          createWhatsAppMediaRouter({
            ...options,
            pool: single,
            context: async (req, client) => {
              await (client ?? single).query('SELECT 1');
              return { tenantId, riverUserId: req.get('x-test-user')! };
            },
          }),
        );
      await auth(request(instance).post(route())).send({}).timeout({ deadline: 5000 }).expect(200);
      expect(
        (await auth(request(instance).get(route())).timeout({ deadline: 5000 }).expect(200)).body,
      ).toEqual(image);
    } finally {
      await single.end();
    }
  });
  test('company media requires an active exact message before cached reads and downloads', async () => {
    const lineId = randomUUID();
    let removed = false;
    const messageSender = jest.fn(
      async (_client: PoolClient, chatId: string, messageId: string) => {
        if (removed || chatId !== key.chatId || messageId !== key.messageId)
          throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
        return null;
      },
    );
    const instance = express()
      .use(express.json())
      .use(
        createWhatsAppMediaRouter({
          ...options,
          resolveOperation: async () => ({
            binding: { ...binding, companyLine: true },
            access: {
              actor: { tenantId, riverUserId: 'test-owner' },
              lineId,
              identityGeneration: 1,
              gui: true as const,
              assertAccount: async (_client: PoolClient) => {},
              assertChat: async (_client: PoolClient, _chatId: string) => {},
              messageSender,
            },
          }),
        }),
      );
    await cached();
    await auth(request(instance).get(route())).expect(200);
    expect(messageSender).toHaveBeenCalledWith(expect.anything(), key.chatId, key.messageId);

    const deniedRoute = `/accounts/${binding.accountId}/chats/${encodeURIComponent('outside-company-scope@s.whatsapp.net')}/messages/${encodeURIComponent(key.messageId)}/media`;
    for (const method of ['get', 'post'] as const) {
      const response = await auth(request(instance)[method](deniedRoute)).send({}).expect(404);
      expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
    }
    removed = true;
    expect((await auth(request(instance).get(route())).expect(404)).body.error_code).toBe(
      'WHATSAPP_MESSAGE_NOT_FOUND',
    );
    expect(calls).toEqual([]);
  });
  test('accounts advertise the registered media capability; features schema stays unchanged', async () => {
    const runtime = createWhatsAppRuntime({
      ...options,
      env: {
        LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
        LEAF_WHATSAPP_EXECUTABLE_PATH: options.config.executablePath,
        LEAF_WHATSAPP_EXECUTABLE_SHA256: options.config.executableSha256,
        LEAF_WHATSAPP_STORE_ROOT: directory,
        LEAF_WHATSAPP_UPLOAD_ROOT: join(directory, 'unused-feature-read-uploads'),
        LEAF_WHATSAPP_MAX_RECEIVERS: '1',
        LEAF_WHATSAPP_BINDINGS: JSON.stringify([binding]),
      },
      findNativeUser: async () => null,
      detectUploadType: async () => {
        throw new Error('UNEXPECTED_UPLOAD_TYPE_READ');
      },
    });
    try {
      const instance = express().use(runtime.router);
      expect((await auth(request(instance).get('/features')).expect(200)).body).toEqual({
        aiReplyMode: 'legacy',
        connections: true,
        dailySummary: true,
        manualSend: true,
      });
      expect(
        (await auth(request(instance).get('/accounts')).expect(200)).body.capabilities
          .mediaRetrieval,
      ).toBe(true);
      await auth(request(instance).get(route())).expect(503);
      expect(calls).toEqual([]);
      const disabled = express().use(
        createWhatsAppRouter({ ...options, bindings: JSON.stringify([binding]) }),
      );
      expect(
        (await auth(request(disabled).get('/accounts')).expect(200)).body.capabilities
          .mediaRetrieval,
      ).toBe(false);
    } finally {
      await runtime.stop();
    }
  });
});

describe('WhatsApp media authorization routes', () => {
  test.each(['GET', 'POST'] as const)(
    '%s resolves company media with read scope and rechecks company-admin read access',
    async (method) => {
      const client = {
        query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
        release: jest.fn(),
      };
      const pool = { connect: async () => client } as unknown as Pool;
      const tenantId = `media-read-${randomUUID()}`;
      const accountId = randomUUID();
      const key = { chatId: '60123456789@s.whatsapp.net', messageId: 'source-message-id' };
      const owner = { tenantId, riverUserId: 'project-reader' };
      const binding: WhatsAppBinding = {
        ...owner,
        accountId,
        label: 'Test account',
        timeZone: 'Asia/Singapore',
        storePath: 'C:/temporary/not-opened',
        companyLine: true,
      };
      const resolveOperation = jest.fn(
        async (
          _owner: WhatsAppOwner,
          _accountId: string,
          _write: boolean,
          _client?: PoolClient,
          _companyAdminRead?: boolean,
        ) => ({ binding }),
      );
      const authorizeCompanyAdminRead = jest.fn(async () => true);
      const authorizeWrite = jest.fn(async () => {});
      const app = express()
        .use(express.json())
        .use(
          createWhatsAppMediaRouter({
            pool,
            publicOrigin: 'http://localhost',
            config: { executablePath: '', executableSha256: '' },
            requireAuth: (_req, _res, next) => next(),
            context: async () => owner,
            authorizeWrite,
            authorizeCompanyAdminRead,
            resolveBinding: async () => binding,
            resolveOperation,
            reportFailure: jest.fn(),
          }),
        );
      const path = `/accounts/${accountId}/chats/${encodeURIComponent(key.chatId)}/messages/${encodeURIComponent(key.messageId)}/media`;
      const endpoint = method === 'GET' ? request(app).get(path) : request(app).post(path).send({});

      const response = await endpoint.set('origin', 'http://localhost');

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(resolveOperation).toHaveBeenCalled();
      expect(
        resolveOperation.mock.calls.every(
          ([, , write, , adminRead]) => write === false && adminRead === true,
        ),
      ).toBe(true);
      expect(authorizeCompanyAdminRead).toHaveBeenCalled();
      if (method === 'POST') expect(authorizeWrite).toHaveBeenCalled();
      else expect(authorizeWrite).not.toHaveBeenCalled();
      expect(client.release).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['GET', 'POST'] as const)(
    '%s maps a denied company chat to 404 before media access',
    async (method) => {
      const client = { query: jest.fn(), release: jest.fn() } as unknown as PoolClient;
      const pool = { connect: async () => client } as Pool;
      const tenantId = `media-auth-${randomUUID()}`;
      const accountId = randomUUID();
      const owner = { tenantId, riverUserId: 'company-holder' };
      const binding: WhatsAppBinding = {
        ...owner,
        accountId,
        label: 'Test account',
        timeZone: 'Asia/Singapore',
        storePath: 'C:/temporary/not-opened',
        companyLine: true,
      };
      const access = {
        actor: owner,
        lineId: randomUUID(),
        identityGeneration: 1,
        gui: true as const,
        assertAccount: jest.fn(async () => {}),
        assertChat: jest.fn(async () => {}),
        messageSender: jest.fn(async () => {
          throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
        }),
      };
      const reportFailure = jest.fn();
      const app = express()
        .use(express.json())
        .use(
          createWhatsAppMediaRouter({
            pool,
            publicOrigin: 'http://localhost',
            config: { executablePath: '', executableSha256: '' },
            requireAuth: (_req, _res, next) => next(),
            context: async () => owner,
            authorizeWrite: async () => {},
            resolveBinding: async () => binding,
            resolveOperation: async () => ({ binding, access }),
            reportFailure,
          }),
        );
      const path = `/accounts/${accountId}/chats/${encodeURIComponent('out-of-scope@s.whatsapp.net')}/messages/id/media`;
      const endpoint = method === 'GET' ? request(app).get(path) : request(app).post(path).send({});

      const response = await endpoint.set('origin', 'http://localhost').expect(404);
      expect(response.body.error_code).toBe('WHATSAPP_MESSAGE_NOT_FOUND');
      expect(access.assertAccount).toHaveBeenCalled();
      expect(access.messageSender).toHaveBeenCalled();
      expect(reportFailure).toHaveBeenCalledWith('WHATSAPP_MESSAGE_NOT_FOUND');
      expect(client.release).toHaveBeenCalledTimes(1);
    },
  );
});
