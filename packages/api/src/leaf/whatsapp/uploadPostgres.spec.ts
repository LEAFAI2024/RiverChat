import { z } from 'zod';
import { Pool } from 'pg';
import JSZip from 'jszip';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { WHATSAPP_COMPANY_REGISTRY_SCHEMA } from '@librechat/data-schemas';
import {
  mkdtemp,
  mkdir,
  rm,
  readdir,
  readFile,
  writeFile,
  rename,
  symlink,
  link,
  realpath,
} from 'node:fs/promises';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { PoolClient } from 'pg';
import type { WhatsAppUploadTypeDetector } from './uploadSecurity';
import type { WhatsAppUploadHttpOptions } from './uploadHttp';
import type { WhatsAppSendProvider } from './sendProvider';
import type { AuthContext } from '../foundation/types';
import type { WhatsAppBinding } from './types';
import {
  inspectWhatsAppUpload,
  WHATSAPP_DWG_MIME,
  WHATSAPP_UPLOAD_MAX_BYTES,
} from './uploadSecurity';
import { bootstrapWhatsAppCompanyLineSchema } from '../whatsapp-company-lines/postgres';
import { canonicalWhatsAppSource, ownedWhatsAppBinding } from './bindings';
import { LeafFoundation, hash } from '../foundation/service';
import { createWhatsAppUploadRouter } from './uploadHttp';
import { whatsappSendArguments } from './sendProvider';
import { FoundationError } from '../foundation/types';
import { createWhatsAppSendRouter } from './sendHttp';
import { WhatsAppConnections } from './connection';
import { createWhatsAppRuntime } from './runtime';
import { LeafLoginBridge } from '../login/bridge';
import { LeafLoginClient } from '../login/client';
import { WhatsAppManualSend } from './send';
import { WhatsAppUploads } from './uploads';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

function createOverlapBarrier(participants: number) {
  let arrivals = 0;
  let release!: () => void;
  const allArrived = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    get arrivals() {
      return arrivals;
    },
    async wait(): Promise<void> {
      arrivals++;
      if (arrivals > participants) throw new Error('OVERLAP_BARRIER_OVERFLOW');
      if (arrivals === participants) release();
      await allArrived;
    },
  };
}

describe('WhatsApp upload concurrency test barrier', () => {
  test('holds the first operation until both have reached the overlap point', async () => {
    const barrier = createOverlapBarrier(2);
    let released = 0;
    const first = barrier.wait().then(() => released++);

    expect(barrier.arrivals).toBe(1);
    expect(released).toBe(0);

    const second = barrier.wait().then(() => released++);
    await Promise.all([first, second]);

    expect(barrier.arrivals).toBe(2);
    expect(released).toBe(2);
  });
});

const fileTypeModule = join(process.cwd(), '../../api/node_modules/file-type/index.js');
// Jest's CJS resolver cannot load file-type's module-sync ESM export; execute the real library in Node.
const fileTypeFromFile: WhatsAppUploadTypeDetector = async (path) => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '-e',
      'require(process.argv[1]).fileTypeFromFile(process.argv[2]).then(value=>process.stdout.write(JSON.stringify(value ?? null)))',
      fileTypeModule,
      path,
    ],
    { timeout: 5000, env: { SystemRoot: process.env.SystemRoot } },
  );
  const value = z.object({ mime: z.string() }).nullable().parse(JSON.parse(stdout));
  return value === null ? undefined : value;
};
integration(
  'staged manual attachments/replies/mentions with real PG, SQLite, disk and session fences',
  () => {
    const pool = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 6,
      connectionTimeoutMillis: 2000,
    });
    const tenantId = `whatsapp-upload-test-${randomUUID()}`;
    const context: AuthContext = {
      tenantId,
      riverUserId: randomUUID(),
      leafUserId: '73',
      sessionId: '',
    };
    const foundation = new LeafFoundation({
      pool,
      accessClient: {
        async getUserAccess() {
          throw new Error('NO_EXTERNAL_ACCESS_IN_TEST');
        },
      },
    });
    const bridge = new LeafLoginBridge({
      pool,
      foundation,
      tenantId,
      encryptionKey: Buffer.alloc(32, 9),
      sessionTtlMs: 600000,
      loginClient: new LeafLoginClient({
        baseUrl: 'http://127.0.0.1:1/api/',
        getAppSecret: () => 'unused-isolated-test-only',
      }),
      async provisionUser() {
        throw new Error('NO_NATIVE_USER_MUTATION_IN_TEST');
      },
    });
    const origin = 'http://localhost:33090';
    const chatId = '60123456789@s.whatsapp.net';
    const groupId = '120001@g.us';
    const senderId = '60111111111@s.whatsapp.net';
    const bytes = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
    let directory: string;
    let root: string;
    let binding: WhatsAppBinding;
    let uploads: WhatsAppUploads;
    let service: WhatsAppManualSend;
    const store = new WhatsAppStore(pool);
    const send = jest.fn<
      ReturnType<WhatsAppSendProvider['send']>,
      Parameters<WhatsAppSendProvider['send']>
    >(async (_binding, input, beforeSpawn) => {
      await beforeSpawn();
      return { id: 'external-provider-ack', to: input.chatId, providerHistory: 'stored' };
    });
    const provider: WhatsAppSendProvider = { prepare: async () => {}, send };
    const authorize = async (client: PoolClient) => {
      const current = await bridge.context(context.riverUserId, context.sessionId, client);
      await bridge.authorizeWrite(current, client);
    };
    const sourceUpdate = (sql: string, ...params: Array<string | number>) => {
      const database = new DatabaseSync(join(binding.storePath, 'wacli.db'));
      try {
        database.prepare(sql).run(...params);
      } finally {
        database.close();
      }
    };
    const input = (options: Partial<WhatsAppSendRequest> = {}): WhatsAppSendRequest => ({
      chatId,
      text: 'User caption',
      clientRequestId: randomUUID(),
      ...options,
    });
    const stage = async (chat = chatId, data: Buffer = bytes) => {
      const id = await uploads.begin(binding, authorize);
      await uploads.receive(id, Readable.from([data]));
      return uploads.finish(binding, id, chat, 'document.pdf', authorize);
    };
    const app = (overrides: Partial<WhatsAppUploadHttpOptions> = {}) => {
      const options: WhatsAppUploadHttpOptions = {
        pool,
        uploads,
        publicOrigin: origin,
        requireAuth: (req, res, next) => {
          if (!req.get('x-test-user') || !req.get('x-test-session')) {
            res.status(401).end();
            return;
          }
          next();
        },
        context: (req, client) =>
          bridge.context(req.get('x-test-user')!, req.get('x-test-session')!, client),
        resolveBinding: async (owner, id) => ownedWhatsAppBinding([binding], owner, id),
        authorizeWrite: async (req, _owner, client) => {
          const current = await bridge.context(
            req.get('x-test-user')!,
            req.get('x-test-session')!,
            client,
          );
          await bridge.authorizeWrite(current, client);
        },
        reportFailure: () => {},
        ...overrides,
      };
      return express()
        .use(express.json())
        .use(createWhatsAppUploadRouter(options))
        .use(createWhatsAppSendRouter({ ...options, provider, assertReady: async () => {} }));
    };
    const headers = () => ({
      Origin: origin,
      'x-test-user': context.riverUserId,
      'x-test-session': context.sessionId,
    });
    const count = async () =>
      (
        await pool.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM leaf_whatsapp.uploads WHERE tenant_id=$1 AND account_id=$2',
          [tenantId, binding.accountId],
        )
      ).rows[0].count;

    beforeAll(async () => {
      const check = await pool.query<{ database: string; role: string }>(
        'SELECT current_database() AS database,current_user AS role',
      );
      if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
        throw new Error('ISOLATED_TEST_DATABASE_REQUIRED');
      await bridge.bootstrap();
      await bootstrapWhatsAppCompanyLineSchema(pool);
      for (const sql of WHATSAPP_COMPANY_REGISTRY_SCHEMA) await pool.query(sql);
      await pool.query('INSERT INTO leaf_foundation.login_bindings VALUES($1,$2,$3)', [
        tenantId,
        context.leafUserId,
        context.riverUserId,
      ]);
    });
    beforeEach(async () => {
      send.mockClear();
      context.sessionId = randomBytes(32).toString('hex');
      await foundation.bindSession(
        context,
        {
          leafUserId: context.leafUserId,
          email: 'uploads@example.invalid',
          name: 'Isolated fixture',
          memberships: [],
        },
        new Date(Date.now() + 600000),
      );
      await pool.query(
        `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,expires_at,last_attempt_at)
      VALUES ($1,$2,$3,$4,'unused-isolated-fixture',clock_timestamp()+interval '10 minutes',clock_timestamp())
      ON CONFLICT (tenant_id,session_hash) DO UPDATE SET revoked_at=NULL`,
        [tenantId, context.riverUserId, context.leafUserId, hash(context.sessionId)],
      );
      directory = await mkdtemp(join(await realpath(tmpdir()), 'whatsapp-upload-proof-'));
      root = join(directory, 'staging');
      const accountPath = join(directory, 'source');
      await mkdir(root, { mode: 0o700 });
      await mkdir(accountPath);
      binding = {
        tenantId,
        riverUserId: context.riverUserId,
        accountId: randomUUID(),
        label: 'Isolated account',
        storePath: accountPath,
        timeZone: 'Asia/Singapore',
      };
      const db = new DatabaseSync(join(accountPath, 'wacli.db'));
      db.exec(`CREATE TABLE messages (chat_jid TEXT,msg_id TEXT,sender_jid TEXT,deleted_at INTEGER,payload_purged_at INTEGER);
      CREATE TABLE message_payload_purges (chat_jid TEXT,msg_id TEXT);
      CREATE TABLE groups (jid TEXT,name TEXT,owner_jid TEXT,updated_at INTEGER);
      CREATE TABLE group_participants (group_jid TEXT,user_jid TEXT,role TEXT,updated_at INTEGER);
      CREATE TABLE contacts (jid TEXT,full_name TEXT,push_name TEXT,business_name TEXT,system_name TEXT,first_name TEXT);`);
      db.prepare('INSERT INTO messages VALUES (?,?,?,NULL,NULL)').run(chatId, 'quote', senderId);
      db.prepare('INSERT INTO messages VALUES (?,?,?,NULL,NULL)').run(
        groupId,
        'group-quote',
        senderId,
      );
      db.prepare('INSERT INTO groups VALUES (?,NULL,NULL,?)').run(
        groupId,
        Math.floor(Date.now() / 1000),
      );
      db.prepare('INSERT INTO group_participants VALUES (?,?,?,?)').run(
        groupId,
        senderId,
        'member',
        Math.floor(Date.now() / 1000),
      );
      db.close();
      uploads = new WhatsAppUploads(pool, root, fileTypeFromFile);
      service = new WhatsAppManualSend(pool, provider, uploads);
      await service.bootstrap();
      await store.ensureAccount(binding, 'off');
      await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
      await store.capture(binding, binding.accountId, {
        sourceCursor: 1,
        removals: [],
        messages: [
          {
            id: 'quote',
            chatId,
            senderId,
            timestamp: new Date().toISOString(),
            fromMe: false,
            text: 'Source quote',
          },
          {
            id: 'group-quote',
            chatId: groupId,
            senderId,
            timestamp: new Date().toISOString(),
            fromMe: false,
            text: 'Group quote',
          },
        ],
      });
    });
    afterEach(async () => {
      if (
        directory &&
        directory.startsWith(join(await realpath(tmpdir()), 'whatsapp-upload-proof-'))
      )
        await rm(directory, { recursive: true, force: true });
    });
    afterAll(async () => {
      try {
        if (!/^whatsapp-upload-test-[0-9a-f-]{36}$/.test(tenantId))
          throw new Error('TEST_CLEANUP_SCOPE_INVALID');
        for (const table of [
          'leaf_whatsapp.uploads',
          'leaf_whatsapp.accounts',
          'leaf_foundation.bridge_sessions',
          'leaf_foundation.login_bindings',
          'leaf_foundation.audits',
          'leaf_foundation.sessions',
          'leaf_foundation.identities',
        ])
          if ((await pool.query('SELECT to_regclass($1) AS name', [table])).rows[0].name !== null)
            await pool.query(`DELETE FROM ${table} WHERE tenant_id=$1`, [tenantId]);
      } finally {
        await pool.end();
      }
    });

    test('multipart returns exact receipt from actual bytes; browser MIME is ignored', async () => {
      const response = await request(app())
        .post(`/accounts/${binding.accountId}/uploads`)
        .set(headers())
        .attach('file', bytes, { filename: 'payload', contentType: 'image/png' })
        .field('chatId', chatId)
        .field('filenameUTF8', JSON.stringify('report.pdf'))
        .expect(200);
      expect(Object.keys(response.body).sort()).toEqual(
        ['uploadId', 'chatId', 'filename', 'mimeType', 'byteLength', 'sha256', 'expiresAt'].sort(),
      );
      expect(response.body).toMatchObject({
        chatId,
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        byteLength: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
      expect(Date.parse(response.body.expiresAt) - Date.now()).toBeGreaterThan(
        23.99 * 60 * 60 * 1000,
      );
      expect(JSON.stringify(response.body)).not.toContain(root);
      expect(await readFile(join(root, response.body.uploadId, 'payload'))).toEqual(bytes);
      expect(send).not.toHaveBeenCalled();
    });
    test('assigned company holder uploads and sends only their image once across handover', async () => {
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7V8AAAAASUVORK5CYII=',
        'base64',
      );
      uploads = new WhatsAppUploads(pool, root, async (path) => {
        const content = await readFile(path);
        if (content.equals(png)) return { mime: 'image/png' };
        if (content.equals(bytes)) return { mime: 'application/pdf' };
        return undefined;
      });
      await pool.query(
        'DELETE FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [tenantId, context.riverUserId, binding.accountId],
      );
      let holder = 'holder-a';
      let generation = 1;
      const lineId = randomUUID();
      const instance = app({
        context: async (req) => ({ tenantId, riverUserId: req.get('x-test-user')! }),
        authorizeWrite: async () => {},
        resolveOperation: async (actor) => {
          if (actor.riverUserId !== holder) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return {
            binding,
            access: {
              actor,
              lineId,
              identityGeneration: generation,
              gui: true,
              assertAccount: async () => {
                if (actor.riverUserId !== holder)
                  throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
              },
              assertChat: async (_client, id) => {
                if (id !== chatId || actor.riverUserId !== holder)
                  throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
              },
              messageSender: async () => null,
            },
          };
        },
      });
      const upload = (actor: string, data: Buffer = png, filename = 'photo.png') =>
        request(instance)
          .post(`/accounts/${binding.accountId}/uploads`)
          .set({ ...headers(), 'x-test-user': actor })
          .attach('file', data, { filename: 'payload' })
          .field('chatId', chatId)
          .field('filenameUTF8', JSON.stringify(filename));
      await upload('stranger').expect(404);
      const original = await upload('holder-a');
      expect([original.status, original.body.error_code]).toEqual([200, undefined]);
      expect(original.body.mimeType).toBe('image/png');
      holder = 'holder-b';
      const sendPath = `/accounts/${binding.accountId}/send`;
      const originalRequest = input({ attachment: { uploadId: original.body.uploadId } });
      await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send(originalRequest)
        .expect(404);
      expect(send).not.toHaveBeenCalled();
      const deniedPdf = await upload(holder, bytes, 'report.pdf').expect(400);
      expect(deniedPdf.body.error_code).toBe('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
      await pool.query(
        "UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND upload_id=$2",
        [tenantId, original.body.uploadId],
      );
      const next = await upload(holder).expect(200);
      await expect(readFile(join(root, original.body.uploadId, 'payload'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      generation = 2;
      await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send(input({ attachment: { uploadId: next.body.uploadId } }))
        .expect(404);
      expect(send).not.toHaveBeenCalled();
      await pool.query(
        "UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND upload_id=$2",
        [tenantId, next.body.uploadId],
      );
      const current = await upload(holder).expect(200);
      await expect(readFile(join(root, next.body.uploadId, 'payload'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      const command = input({ attachment: { uploadId: current.body.uploadId } });
      const first = await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send(command)
        .expect(200);
      expect(first.body.status).toBe('sent');
      const replay = await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send(command)
        .expect(200);
      expect(replay.body.status).toBe('sent');
      expect(send).toHaveBeenCalledTimes(1);
      await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send({ ...command, text: 'Different caption' })
        .expect(409);
      expect(send).toHaveBeenCalledTimes(1);
      const uncertainUpload = await upload(holder).expect(200);
      const uncertainCommand = input({ attachment: { uploadId: uncertainUpload.body.uploadId } });
      send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
        await beforeSpawn();
        throw new Error('SYNTHETIC_PROVIDER_UNKNOWN');
      });
      const uncertainResponse = await request(instance)
        .post(sendPath)
        .set({ ...headers(), 'x-test-user': holder })
        .send(uncertainCommand)
        .expect(409);
      expect(uncertainResponse.body.error_code).toBe('WHATSAPP_SEND_UNCERTAIN');
      const interruptedDeletion = await upload(holder).expect(200);
      await pool.query(
        "UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND upload_id=ANY($2::uuid[])",
        [tenantId, [uncertainUpload.body.uploadId, interruptedDeletion.body.uploadId]],
      );
      await pool.query(
        "UPDATE leaf_whatsapp.uploads SET state='deleting' WHERE tenant_id=$1 AND upload_id=$2",
        [tenantId, interruptedDeletion.body.uploadId],
      );
      await upload(holder).expect(200);
      for (const uploadId of [uncertainUpload.body.uploadId, interruptedDeletion.body.uploadId]) {
        await expect(readFile(join(root, uploadId, 'payload'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      }
      const remaining = await pool.query(
        'SELECT upload_id FROM leaf_whatsapp.uploads WHERE tenant_id=$1 AND upload_id=ANY($2::uuid[])',
        [tenantId, [uncertainUpload.body.uploadId, interruptedDeletion.body.uploadId]],
      );
      expect(remaining.rowCount).toBe(0);
      await pool.query(
        'DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [tenantId, context.riverUserId, binding.accountId],
      );
      await upload(holder).expect(404);
      expect(send).toHaveBeenCalledTimes(2);
    });
    test('runtime company photo uses the direct holder and captured company chat', async () => {
      const lineId = randomUUID();
      const holder = 'company-photo-holder';
      const dwg = await readFile(join(__dirname, '__fixtures__', 'innerscene-flange-drawing.dwg'));
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7V8AAAAASUVORK5CYII=',
        'base64',
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.lines(tenant_id,line_id,display_name,created_by_user_id,number_type) VALUES($1,$2,'Synthetic','admin','company')`,
        [tenantId, lineId],
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.identity_generations (tenant_id,line_id,generation,lifecycle,e164_phone_number,provider_account_reference,evidence_source_kind,evidence_source_reference,identity_observed_at,verified_at,verified_by_user_id,verification_reference) VALUES($1,$2,1,'active','+12025550123',$3,'test','test',now(),now(),'admin','test')`,
        [tenantId, lineId, binding.accountId],
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.number_user_assignments(tenant_id,line_id,user_id,revision) VALUES($1,$2,$3,1)`,
        [tenantId, lineId, holder],
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.chats(tenant_id,line_id,identity_generation,chat_id,is_group) VALUES($1,$2,1,$3,false)`,
        [tenantId, lineId, chatId],
      );
      await pool.query(
        'DELETE FROM leaf_whatsapp.chats WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [tenantId, context.riverUserId, binding.accountId],
      );
      const executable = join(directory, 'external-cli.exe');
      await writeFile(executable, 'never executed');
      const ready = jest
        .spyOn(WhatsAppConnections.prototype, 'assertReady')
        .mockImplementation(async (_binding, client, access) => {
          if (!access) throw new Error('COMPANY_ACCESS_REQUIRED');
          if (client) await access.assertAccount(client);
          else {
            const c = await pool.connect();
            try {
              await access.assertAccount(c);
            } finally {
              c.release();
            }
          }
        });
      const runtime = createWhatsAppRuntime({
        pool,
        publicOrigin: origin,
        env: {
          LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
          LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
          LEAF_WHATSAPP_EXECUTABLE_PATH: executable,
          LEAF_WHATSAPP_EXECUTABLE_SHA256: createHash('sha256')
            .update('never executed')
            .digest('hex'),
          LEAF_WHATSAPP_STORE_ROOT: directory,
          LEAF_WHATSAPP_UPLOAD_ROOT: root,
          LEAF_WHATSAPP_MAX_RECEIVERS: '1',
          LEAF_WHATSAPP_BINDINGS: JSON.stringify([binding]),
        },
        findNativeUser: async () => null,
        requireAuth: (_req, _res, next) => next(),
        context: async (req) => ({ tenantId, riverUserId: req.get('x-test-user')! }),
        authorizeWrite: async () => {},
        reportFailure: () => {},
        sendProvider: provider,
        detectUploadType: async (path) =>
          (await readFile(path)).equals(png) ? { mime: 'image/png' } : undefined,
      });
      try {
        const instance = express().use(express.json()).use(runtime.router);
        const upload = (actor: string, data = png, filename = 'photo.png') =>
          request(instance)
            .post(`/accounts/${binding.accountId}/uploads`)
            .set({ origin, 'x-test-user': actor })
            .attach('file', data, { filename: 'payload' })
            .field('chatId', chatId)
            .field('filenameUTF8', JSON.stringify(filename));
        await upload('unassigned').expect(404);
        const receipt = await upload(holder);
        if (receipt.status !== 200) throw new Error(JSON.stringify(receipt.body));
        const command = input({ attachment: { uploadId: receipt.body.uploadId } });
        await request(instance)
          .post(`/accounts/${binding.accountId}/send`)
          .set({ origin, 'x-test-user': 'unassigned' })
          .send(command)
          .expect(404);
        await request(instance)
          .post(`/accounts/${binding.accountId}/send`)
          .set({ origin, 'x-test-user': holder })
          .send(command)
          .expect(200);
        expect(send).toHaveBeenCalledTimes(1);
        const drawing = await upload(holder, dwg, 'floor-plan.dwg').expect(200);
        expect(drawing.body).toMatchObject({
          filename: 'floor-plan.dwg',
          mimeType: WHATSAPP_DWG_MIME,
        });
        await request(instance)
          .post(`/accounts/${binding.accountId}/send`)
          .set({ origin, 'x-test-user': holder })
          .send(input({ attachment: { uploadId: drawing.body.uploadId } }))
          .expect(200);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][3]).toMatchObject({
          filename: 'floor-plan.dwg',
          mimeType: WHATSAPP_DWG_MIME,
          mediaType: 'document',
        });
        const pending = await upload(holder).expect(200);
        await pool.query(
          'DELETE FROM leaf_whatsapp_company.number_user_assignments WHERE tenant_id=$1 AND line_id=$2',
          [tenantId, lineId],
        );
        await request(instance)
          .post(`/accounts/${binding.accountId}/send`)
          .set({ origin, 'x-test-user': holder })
          .send(input({ attachment: { uploadId: pending.body.uploadId } }))
          .expect(404);
        await upload(holder).expect(404);
        expect(send).toHaveBeenCalledTimes(2);
      } finally {
        await runtime.stop();
        ready.mockRestore();
        for (const table of ['chats', 'number_user_assignments', 'identity_generations', 'lines'])
          await pool.query(
            `DELETE FROM leaf_whatsapp_company.${table} WHERE tenant_id=$1 AND line_id=$2`,
            [tenantId, lineId],
          );
      }
    });
    test('established file-type inspects real PNG and Office ZIP structure, never claimed browser extension', async () => {
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7V8AAAAASUVORK5CYII=',
        'base64',
      );
      const image = await stage(chatId, png);
      expect(image.mimeType).toBe('image/png');
      const zip = new JSZip();
      zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      );
      zip.file(
        'word/document.xml',
        '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
      );
      const document = await stage(chatId, await zip.generateAsync({ type: 'nodebuffer' }));
      expect(document.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      const plain = await stage(chatId, Buffer.from('Actual UTF-8 document, not a MIME header.'));
      expect(plain.mimeType).toBe('text/plain');
      expect(send).not.toHaveBeenCalled();
    });
    test('native FormData Unicode filename roundtrips through real Express/Multer and provider arguments', async () => {
      const server = app().listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const address = server.address() as AddressInfo;
        const endpoint = `http://127.0.0.1:${address.port}/accounts/${binding.accountId}/uploads`;
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            '-e',
            `const form = new FormData();
            form.append('file', new Blob(['報價內容'], { type: 'image/png' }), 'payload');
            form.append('chatId', process.argv[2]);
            form.append('filenameUTF8', JSON.stringify('報價.txt'));
            fetch(process.argv[1], {method:'POST',body:form,headers:JSON.parse(process.argv[3])})
              .then(async response => {
                if(response.status !== 200) throw new Error('UPLOAD_STATUS_' + response.status);
                process.stdout.write(await response.text());
              }).catch(error => {console.error(error.message);process.exitCode=1;});`,
            endpoint,
            chatId,
            JSON.stringify(headers()),
          ],
          { timeout: 10000, env: { SystemRoot: process.env.SystemRoot } },
        );
        const receipt = JSON.parse(stdout);
        expect(receipt).toMatchObject({ filename: '報價.txt', mimeType: 'text/plain', chatId });
        const command = input({ attachment: { uploadId: receipt.uploadId } });
        await request(app())
          .post(`/accounts/${binding.accountId}/send`)
          .set(headers())
          .send(command)
          .expect(200);
        const resolved = send.mock.calls[0][3];
        expect(resolved).toMatchObject({ filename: '報價.txt', mimeType: 'text/plain' });
        const args = whatsappSendArguments(binding.storePath, command, resolved);
        expect(args[args.indexOf('--filename') + 1]).toBe('報價.txt');
        expect(await readFile(join(root, receipt.uploadId, 'payload'), 'utf8')).toBe('報價內容');
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });
    test('origin, authentication and invalid owner reject before parsing or staging', async () => {
      const path = `/accounts/${binding.accountId}/uploads`;
      await request(app())
        .post(path)
        .set({ ...headers(), Origin: 'http://attacker.invalid' })
        .attach('file', bytes, 'file.pdf')
        .expect(403);
      await request(app())
        .post(path)
        .set('Origin', origin)
        .attach('file', bytes, 'file.pdf')
        .expect(401);
      await request(app())
        .post(path)
        .set({ ...headers(), 'x-test-user': randomUUID() })
        .attach('file', bytes, 'file.pdf')
        .expect(401);
      await request(app())
        .post(`/accounts/${randomUUID()}/uploads`)
        .set(headers())
        .attach('file', bytes, 'file.pdf')
        .expect(404);
      expect(await count()).toBe(0);
      expect(await readdir(root)).toEqual([]);
    });
    test.each([
      'missing-chat',
      'unknown-chat',
      'missing-file',
      'empty-file',
      'extra-field',
      'two-files',
      'wrong-field',
      'unsupported-bytes',
      'missing-filename',
      'malformed-filename-json',
      'nonstring-filename-json',
      'traversal-filename',
      'nonascii-wire-filename',
    ])('invalid multipart %s leaves no unbound file or success', async (kind) => {
      let call = request(app()).post(`/accounts/${binding.accountId}/uploads`).set(headers());
      let data = bytes;
      if (kind === 'empty-file') data = Buffer.alloc(0);
      if (kind === 'unsupported-bytes') data = Buffer.from([0, 1, 2, 3]);
      if (kind !== 'missing-file')
        call = call.attach(
          kind === 'wrong-field' ? 'other' : 'file',
          data,
          kind === 'nonascii-wire-filename' ? '報價.txt' : 'payload',
        );
      if (kind !== 'missing-chat')
        call = call.field('chatId', kind === 'unknown-chat' ? '60999@s.whatsapp.net' : chatId);
      if (kind !== 'missing-filename') {
        let filenameJSON = JSON.stringify(
          kind === 'traversal-filename' ? '../file.pdf' : 'file.pdf',
        );
        if (kind === 'malformed-filename-json') filenameJSON = '{';
        if (kind === 'nonstring-filename-json')
          filenameJSON = JSON.stringify({ filename: 'file.pdf' });
        call = call.field('filenameUTF8', filenameJSON);
      }
      if (kind === 'extra-field') call = call.field('path', 'untrusted');
      if (kind === 'two-files') call = call.attach('file', bytes, 'second.pdf');
      const response = await call;
      expect([400, 404]).toContain(response.status);
      expect(response.body.success).toBe(false);
      expect(await count()).toBe(0);
      expect(await readdir(root)).toEqual([]);
    });
    test('real session revoked after file transfer cannot issue receipt; server rolls back bytes', async () => {
      const actualReceive = uploads.receive.bind(uploads);
      // Real stream/ledger processing followed by real session revocation; no authorization mock.
      class RevokingUploads extends WhatsAppUploads {
        async receive(id: string, stream: Readable) {
          const size = await actualReceive(id, stream);
          await pool.query(
            'UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND session_hash=$2',
            [tenantId, hash(context.sessionId)],
          );
          return size;
        }
      }
      const response = await request(
        app({ uploads: new RevokingUploads(pool, root, fileTypeFromFile) }),
      )
        .post(`/accounts/${binding.accountId}/uploads`)
        .set(headers())
        .attach('file', bytes, 'payload')
        .field('chatId', chatId)
        .field('filenameUTF8', JSON.stringify('report.pdf'))
        .expect(401);
      expect(response.body.error_code).toBe('SESSION_INVALID');
      expect(await count()).toBe(0);
      expect(await readdir(root)).toEqual([]);
    });
    test('attachment receives server metadata, is bound atomically, and replay never redispatches', async () => {
      const receipt = await stage();
      const command = input({ attachment: { uploadId: receipt.uploadId } });
      const sent = await service.send(binding, command, authorize, async () => {});
      expect(sent.status).toBe('sent');
      expect(send.mock.calls[0][3]).toMatchObject({
        uploadId: receipt.uploadId,
        filename: 'document.pdf',
        mimeType: 'application/pdf',
        byteLength: bytes.length,
        sha256: receipt.sha256,
        path: join(root, receipt.uploadId, 'payload'),
      });
      expect(await service.send(binding, command, authorize, async () => {})).toEqual(sent);
      expect(send).toHaveBeenCalledTimes(1);
      await expect(uploads.cancel(binding, receipt.uploadId, authorize)).rejects.toThrow(
        'WHATSAPP_UPLOAD_BOUND',
      );
      await expect(
        service.send(
          binding,
          input({ attachment: { uploadId: receipt.uploadId } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
    });
    test('unknown file dispatch is durable, retains its bound receipt, and never retries across replicas', async () => {
      const receipt = await stage();
      const command = input({ attachment: { uploadId: receipt.uploadId } });
      send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
        await beforeSpawn();
        throw new Error('External provider response lost');
      });
      await expect(service.send(binding, command, authorize, async () => {})).rejects.toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
      expect(await service.status(binding, command.clientRequestId, authorize)).toMatchObject({
        status: 'uncertain',
      });
      await expect(
        new WhatsAppManualSend(pool, provider, uploads).send(
          binding,
          command,
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_SEND_UNCERTAIN');
      await expect(uploads.cancel(binding, receipt.uploadId, authorize)).rejects.toThrow(
        'WHATSAPP_UPLOAD_BOUND',
      );
      expect(send).toHaveBeenCalledTimes(1);
    });
    test('owner/account/chat/UUID/expiry scope fails closed before provider launch', async () => {
      const receipt = await stage();
      const forged = { ...binding, riverUserId: randomUUID() };
      await expect(uploads.cancel(forged, receipt.uploadId, authorize)).rejects.toThrow(
        'WHATSAPP_UPLOAD_NOT_FOUND',
      );
      await expect(
        uploads.cancel({ ...binding, accountId: randomUUID() }, receipt.uploadId, authorize),
      ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
      for (const command of [
        input({ chatId: groupId, attachment: { uploadId: receipt.uploadId } }),
        input({ attachment: { uploadId: randomUUID() } }),
        input({ attachment: { uploadId: '../payload' } }),
      ])
        await expect(
          service.send(binding, command, authorize, async () => {}),
        ).rejects.toBeInstanceOf(FoundationError);
      await pool.query(
        "UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND upload_id=$2",
        [tenantId, receipt.uploadId],
      );
      await expect(
        service.send(
          binding,
          input({ attachment: { uploadId: receipt.uploadId } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
      expect(send).not.toHaveBeenCalled();
    });
    test.each(['absent', 'expired', 'changed', 'unsafe', 'unsupported'])(
      'pre-ledger attachment validation %s supplies explicit retry proof and creates no send ledger',
      async (kind) => {
        const receipt = await stage();
        const payload = join(root, receipt.uploadId, 'payload');
        let uploadId = receipt.uploadId;
        let expectedCode = 'WHATSAPP_UPLOAD_NOT_FOUND';
        if (kind === 'absent') uploadId = randomUUID();
        if (kind === 'expired')
          await pool.query(
            "UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND upload_id=$2",
            [tenantId, uploadId],
          );
        if (kind === 'changed') {
          await writeFile(payload, '%PDF-1.7\nchanged');
          expectedCode = 'WHATSAPP_UPLOAD_CHANGED';
        }
        if (kind === 'unsafe') {
          await rename(payload, join(directory, 'original.pdf'));
          await link(join(directory, 'original.pdf'), payload);
          expectedCode = 'WHATSAPP_UPLOAD_PATH_UNSAFE';
        }
        if (kind === 'unsupported') {
          await writeFile(payload, Buffer.from([0, 1, 2, 3]));
          expectedCode = 'WHATSAPP_UPLOAD_TYPE_UNSUPPORTED';
        }
        const command = input({ attachment: { uploadId } });
        const response = await request(app())
          .post(`/accounts/${binding.accountId}/send`)
          .set(headers())
          .send(command);
        expect(response.body).toMatchObject({
          success: false,
          error_code: expectedCode,
          write_allowed: false,
          retry_allowed: true,
        });
        const ledger = await pool.query(
          'SELECT client_request_id FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND client_request_id=$2',
          [tenantId, command.clientRequestId],
        );
        expect(ledger.rowCount).toBe(0);
        expect(send).not.toHaveBeenCalled();
      },
    );
    test('the same upload validation after the committed fence never supplies retry proof', async () => {
      const receipt = await stage();
      const command = input({ attachment: { uploadId: receipt.uploadId } });
      send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
        await writeFile(join(root, receipt.uploadId, 'payload'), '%PDF-1.7\nchanged');
        await beforeSpawn();
        throw new Error('unreachable');
      });
      const response = await request(app())
        .post(`/accounts/${binding.accountId}/send`)
        .set(headers())
        .send(command)
        .expect(409);
      expect(response.body.error_code).toBe('WHATSAPP_UPLOAD_CHANGED');
      expect(response.body).not.toHaveProperty('retry_allowed');
      expect(await service.status(binding, command.clientRequestId, authorize)).toMatchObject({
        status: 'rejected',
      });
      expect(send).toHaveBeenCalledTimes(1);
    });
    test('changed bytes and hardlink substitution cannot dispatch', async () => {
      const receipt = await stage();
      const payload = join(root, receipt.uploadId, 'payload');
      await writeFile(payload, Buffer.from('%PDF-1.7\nchanged private bytes'));
      await expect(
        service.send(
          binding,
          input({ attachment: { uploadId: receipt.uploadId } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_UPLOAD_CHANGED');
      const receipt2 = await stage();
      const path2 = join(root, receipt2.uploadId, 'payload');
      await rename(path2, join(directory, 'original.pdf'));
      await link(join(directory, 'original.pdf'), path2);
      await expect(
        service.send(
          binding,
          input({ attachment: { uploadId: receipt2.uploadId } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_UPLOAD_PATH_UNSAFE');
      expect(send).not.toHaveBeenCalled();
    });
    test('junction outside staging is rejected on inspect and cleanup; original survives', async () => {
      const receipt = await stage();
      const original = join(directory, 'original-message-files');
      await mkdir(original);
      await writeFile(join(original, 'payload'), bytes);
      await rename(join(root, receipt.uploadId), join(root, `${receipt.uploadId}-held`));
      await symlink(
        original,
        join(root, receipt.uploadId),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      await expect(inspectWhatsAppUpload(root, receipt.uploadId, fileTypeFromFile)).rejects.toThrow(
        'WHATSAPP_UPLOAD_PATH_UNSAFE',
      );
      await expect(uploads.cancel(binding, receipt.uploadId, authorize)).rejects.toThrow(
        'WHATSAPP_UPLOAD_PATH_UNSAFE',
      );
      expect(await readFile(join(original, 'payload'))).toEqual(bytes);
    });
    test('explicit DELETE cancels only scoped unbound receipt', async () => {
      const receipt = await stage();
      await request(app())
        .delete(`/accounts/${binding.accountId}/uploads/${receipt.uploadId}`)
        .set(headers())
        .expect(204);
      expect(await count()).toBe(0);
      expect(await readdir(root)).toEqual([]);
      await request(app())
        .delete(`/accounts/${binding.accountId}/uploads/${receipt.uploadId}`)
        .set(headers())
        .expect(404);
    });
    test('expiry cleanup removes owned unbound and terminal bound staging, but retains active dispatches', async () => {
      const expired = await stage();
      const active = await stage();
      const sent = await stage();
      const dispatching = await stage();
      await service.send(
        binding,
        input({ attachment: { uploadId: sent.uploadId } }),
        authorize,
        async () => {},
      );
      const dispatchingRequestId = randomUUID();
      await service.send(
        binding,
        input({
          clientRequestId: dispatchingRequestId,
          attachment: { uploadId: dispatching.uploadId },
        }),
        authorize,
        async () => {},
      );
      await pool.query(
        `UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second'
      WHERE tenant_id=$1 AND upload_id=ANY($2::uuid[])`,
        [tenantId, [expired.uploadId, sent.uploadId, dispatching.uploadId]],
      );
      await pool.query(
        `UPDATE leaf_whatsapp.manual_sends SET state='dispatching',error_code=NULL,
          provider_message_id=NULL,acknowledged_at=NULL,provider_history=NULL
        WHERE tenant_id=$1 AND account_id=$2 AND client_request_id=$3`,
        [tenantId, binding.accountId, dispatchingRequestId],
      );
      await writeFile(join(binding.storePath, 'original.pdf'), bytes);
      const unowned = randomUUID();
      await mkdir(join(root, unowned));
      await writeFile(join(root, unowned, 'payload'), bytes);
      expect(await uploads.cleanupExpired(binding, authorize)).toBe(2);
      expect(await readdir(root)).toEqual(
        expect.arrayContaining([active.uploadId, dispatching.uploadId, unowned]),
      );
      expect(await readdir(root)).not.toContain(expired.uploadId);
      expect(await readdir(root)).not.toContain(sent.uploadId);
      expect(await count()).toBe(2);
      expect(await readFile(join(binding.storePath, 'original.pdf'))).toEqual(bytes);
    });
    test('concurrent repeated expiry cleanup removes one owned upload and preserves unrelated files', async () => {
      const expired = await stage();
      const retained = await stage();
      const unowned = randomUUID();
      await pool.query(
        `UPDATE leaf_whatsapp.uploads SET expires_at=clock_timestamp()-interval '1 second'
         WHERE tenant_id=$1 AND upload_id=$2`,
        [tenantId, expired.uploadId],
      );
      await mkdir(join(root, unowned));
      await writeFile(join(root, unowned, 'payload'), bytes);

      const overlap = createOverlapBarrier(2);
      let authorizationCalls = 0;
      const authorizeAtOverlap = async (client: PoolClient) => {
        if (authorizationCalls < 2) {
          authorizationCalls++;
          await overlap.wait();
        }
        await authorize(client);
      };
      const cleanupCounts = await Promise.all([
        uploads.cleanupExpired(binding, authorizeAtOverlap),
        uploads.cleanupExpired(binding, authorizeAtOverlap),
      ]);

      expect(overlap.arrivals).toBe(2);
      expect(cleanupCounts.reduce((total, count) => total + count, 0)).toBe(1);
      expect(await uploads.cleanupExpired(binding, authorize)).toBe(0);
      expect(await count()).toBe(1);
      expect(await readdir(root)).toEqual(expect.arrayContaining([retained.uploadId, unowned]));
      expect(await readdir(root)).not.toContain(expired.uploadId);
      expect(await readFile(join(root, retained.uploadId, 'payload'))).toEqual(bytes);
      expect(await readFile(join(root, unowned, 'payload'))).toEqual(bytes);
    });
    test('parallel cancellation removes only the two requested upload receipts', async () => {
      const first = await stage();
      const second = await stage();
      const retained = await stage();
      const unowned = randomUUID();
      await mkdir(join(root, unowned));
      await writeFile(join(root, unowned, 'payload'), bytes);
      await writeFile(join(binding.storePath, 'original.pdf'), bytes);

      const overlap = createOverlapBarrier(2);
      let authorizationCalls = 0;
      const authorizeAtOverlap = async (client: PoolClient) => {
        if (authorizationCalls < 2) {
          authorizationCalls++;
          await overlap.wait();
        }
        await authorize(client);
      };
      await Promise.all([
        uploads.cancel(binding, first.uploadId, authorizeAtOverlap),
        uploads.cancel(binding, second.uploadId, authorizeAtOverlap),
      ]);

      expect(overlap.arrivals).toBe(2);
      expect(await count()).toBe(1);
      expect(await readdir(root)).toEqual(expect.arrayContaining([retained.uploadId, unowned]));
      expect(await readdir(root)).not.toContain(first.uploadId);
      expect(await readdir(root)).not.toContain(second.uploadId);
      expect(await readFile(join(root, retained.uploadId, 'payload'))).toEqual(bytes);
      expect(await readFile(join(root, unowned, 'payload'))).toEqual(bytes);
      expect(await readFile(join(binding.storePath, 'original.pdf'))).toEqual(bytes);
    });
    test('streaming capacity limit rejects 100 MiB plus one byte and permits explicit rollback', async () => {
      const id = await uploads.begin(binding, authorize);
      const chunk = Buffer.alloc(1024 * 1024, 65);
      const stream = Readable.from(
        (function* () {
          for (let index = 0; index < WHATSAPP_UPLOAD_MAX_BYTES / chunk.length; index++)
            yield chunk;
          yield Buffer.from([65]);
        })(),
      );
      await expect(uploads.receive(id, stream)).rejects.toThrow('WHATSAPP_UPLOAD_TOO_LARGE');
      await uploads.cancel(binding, id, authorize);
      expect(await readdir(root)).toEqual([]);
    });
    test('reply validates exact account/chat message and actual sender; optional sender is server resolved', async () => {
      const command = input({ replyTo: { messageId: 'quote' } });
      await service.send(binding, command, authorize, async () => {});
      expect(send.mock.calls[0][1].replyTo).toEqual({ messageId: 'quote', senderId });
      expect(await service.send(binding, command, authorize, async () => {})).toMatchObject({
        status: 'sent',
      });
      for (const bad of [
        input({ replyTo: { messageId: 'missing' } }),
        input({ replyTo: { messageId: 'quote', senderId: '60999@lid' } }),
        input({ chatId: groupId, replyTo: { messageId: 'quote' } }),
      ])
        await expect(service.send(binding, bad, authorize, async () => {})).rejects.toBeInstanceOf(
          FoundationError,
        );
      sourceUpdate('UPDATE messages SET sender_jid=NULL WHERE msg_id=?', 'quote');
      await expect(
        service.send(
          binding,
          input({ replyTo: { messageId: 'quote' } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_REPLY_SOURCE_INVALID');
      expect(send).toHaveBeenCalledTimes(1);
    });
    test('quote deletion/purge and group removal before spawn block external dispatch', async () => {
      const call = input({
        chatId: groupId,
        text: 'Hello @60111111111',
        replyTo: { messageId: 'group-quote', senderId },
        mentions: [senderId],
      });
      send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
        sourceUpdate('DELETE FROM group_participants WHERE user_jid=?', senderId);
        await beforeSpawn();
        throw new Error('unreachable');
      });
      await expect(service.send(binding, call, authorize, async () => {})).rejects.toThrow(
        'WHATSAPP_MENTION_NOT_MEMBER',
      );
      expect(await service.status(binding, call.clientRequestId, authorize)).toMatchObject({
        status: 'rejected',
      });
      sourceUpdate('INSERT INTO message_payload_purges VALUES (?,?)', chatId, 'quote');
      await expect(
        service.send(
          binding,
          input({ replyTo: { messageId: 'quote' } }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_REPLY_SOURCE_INVALID');
    });
    test.each([
      ['DELETE FROM groups', 'WHATSAPP_GROUP_NOT_FOUND'],
      ['DROP TABLE group_participants', 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED'],
      ["UPDATE groups SET owner_jid='not-a-source-JID'", 'WHATSAPP_GROUP_SOURCE_INVALID'],
    ])(
      'group source validation %s gives retry proof only before the ledger',
      async (mutation, code) => {
        sourceUpdate(mutation);
        const command = input({
          chatId: groupId,
          text: 'Hello @60111111111',
          mentions: [senderId],
        });
        const response = await request(app())
          .post(`/accounts/${binding.accountId}/send`)
          .set(headers())
          .send(command)
          .expect(400);
        expect(response.body).toMatchObject({
          success: false,
          write_allowed: false,
          retry_allowed: true,
          error_code: code,
        });
        expect(send).not.toHaveBeenCalled();
        const ledger = await pool.query(
          'SELECT 1 FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND client_request_id=$2',
          [tenantId, command.clientRequestId],
        );
        expect(ledger.rowCount).toBe(0);
      },
    );
    test('group disappearance after the ledger never gives predispatch retry proof', async () => {
      send.mockImplementationOnce(async (_account, _command, beforeSpawn) => {
        sourceUpdate('DELETE FROM groups');
        await beforeSpawn();
        throw new Error('MUST_NOT_DISPATCH');
      });
      const command = input({ chatId: groupId, text: 'Hello @60111111111', mentions: [senderId] });
      const response = await request(app())
        .post(`/accounts/${binding.accountId}/send`)
        .set(headers())
        .send(command)
        .expect(400);
      expect(response.body.error_code).toBe('WHATSAPP_GROUP_NOT_FOUND');
      expect(response.body).not.toHaveProperty('retry_allowed');
      const ledger = await pool.query(
        'SELECT state FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND client_request_id=$2',
        [tenantId, command.clientRequestId],
      );
      expect(ledger.rows).toEqual([{ state: 'rejected' }]);
    });
    test('mentions accept older legitimate snapshot metadata and reject absent members or guessed names', async () => {
      await service.send(
        binding,
        input({ chatId: groupId, text: 'Hello @60111111111', mentions: [senderId] }),
        authorize,
        async () => {},
      );
      await expect(
        service.send(
          binding,
          input({ chatId: groupId, mentions: ['60999@lid'] }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_MENTION_NOT_MEMBER');
      await expect(
        service.send(
          binding,
          input({ chatId: groupId, mentions: ['Someone'] }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_SEND_INPUT_INVALID');
      sourceUpdate('UPDATE group_participants SET updated_at=?', 1577836800);
      await expect(
        service.send(
          binding,
          input({ chatId: groupId, text: 'Hello @60111111111', mentions: [senderId] }),
          authorize,
          async () => {},
        ),
      ).resolves.toMatchObject({ status: 'sent' });
      await expect(
        service.send(
          binding,
          input({ chatId: groupId, mentions: ['60999@lid'] }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_MENTION_NOT_MEMBER');
      expect(send).toHaveBeenCalledTimes(2);
    });
    test('all options participate in durable idempotency and unsupported attachment mentions fail before binding', async () => {
      const receipt = await stage(groupId);
      const call = input({
        chatId: groupId,
        text: 'Hello @60111111111',
        replyTo: { messageId: 'group-quote', senderId },
        mentions: [senderId],
      });
      await service.send(binding, call, authorize, async () => {});
      for (const changed of [
        { ...call, replyTo: { messageId: 'other', senderId } },
        { ...call, replyTo: { messageId: 'group-quote', senderId: '60999@lid' } },
        { ...call, mentions: [] },
        { ...call, mentions: undefined },
        { ...call, attachment: { uploadId: receipt.uploadId }, mentions: undefined },
      ])
        await expect(service.send(binding, changed, authorize, async () => {})).rejects.toThrow(
          'WHATSAPP_SEND_IDEMPOTENCY_CONFLICT',
        );
      await expect(
        service.send(
          binding,
          input({
            chatId: groupId,
            mentions: [senderId],
            attachment: { uploadId: receipt.uploadId },
          }),
          authorize,
          async () => {},
        ),
      ).rejects.toThrow('WHATSAPP_SEND_INPUT_INVALID');
      expect(send).toHaveBeenCalledTimes(1);
      await uploads.cancel(binding, receipt.uploadId, authorize);
    });
    test('mention chips without matching visible tokens cannot dispatch; numeric prefix is not a match', async () => {
      for (const text of [
        'Hello member',
        'Hello @601111111110',
        'email@60111111111',
        '@60111111111abc',
      ])
        await expect(
          service.send(
            binding,
            input({ chatId: groupId, text, mentions: [senderId] }),
            authorize,
            async () => {},
          ),
        ).rejects.toThrow('WHATSAPP_MENTION_TEXT_MISSING');
      expect(send).not.toHaveBeenCalled();
      const text = 'Hello (@60111111111), please reply.';
      await service.send(
        binding,
        input({ chatId: groupId, text, mentions: [senderId] }),
        authorize,
        async () => {},
      );
      expect(send.mock.calls[0][1]).toMatchObject({ text, mentions: [senderId] });
    });
  },
);
