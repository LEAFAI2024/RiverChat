import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import type { WhatsAppMessage, WhatsAppSendRequest } from 'librechat-data-provider';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppBinding } from './types';
import { readWhatsAppForwardSource } from './forward';
import { FoundationError } from '../foundation/types';
import { createWhatsAppSendRouter } from './sendHttp';
import { canonicalWhatsAppSource } from './bindings';
import { WhatsAppManualSend } from './send';
import { WhatsAppStore } from './store';

const sourceChat = '60111@s.whatsapp.net';
const targetChat = '120001@g.us';
let directory: string;
let binding: WhatsAppBinding;
const original = (): WhatsAppMessage => ({
  id: 'original',
  chatId: sourceChat,
  senderId: '60111@s.whatsapp.net',
  timestamp: '2026-10-07T00:00:00Z',
  fromMe: false,
  text: 'Original source text',
});
const source = { chatId: sourceChat, messageId: 'original', confirmed: true as const };
const updateSource = (sql: string) => {
  const database = new DatabaseSync(join(directory, 'wacli.db'));
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
};
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'whatsapp-forward-proof-'));
  binding = {
    tenantId: `forward-test-${randomUUID()}`,
    riverUserId: 'synthetic-owner',
    accountId: randomUUID(),
    label: 'Synthetic forward account',
    storePath: directory,
    timeZone: 'Asia/Singapore',
  };
  updateSource(`CREATE TABLE messages (
    chat_jid TEXT,msg_id TEXT,sender_jid TEXT,from_me INTEGER,text TEXT,display_text TEXT,
    media_type TEXT,media_caption TEXT,filename TEXT,mime_type TEXT,direct_path TEXT,
    media_key BLOB,file_sha256 BLOB,file_enc_sha256 BLOB,file_length INTEGER,
    reaction_to_id TEXT,forwarding_score INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,payload_purged_at INTEGER,revoked INTEGER NOT NULL DEFAULT 0,
    deleted_for_me INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE message_payload_purges (chat_jid TEXT,msg_id TEXT);
    INSERT INTO messages (chat_jid,msg_id,sender_jid,from_me,text,display_text)
    VALUES ('${sourceChat}','original','60111@s.whatsapp.net',0,'Original source text','Original source text');`);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('forward exact retained SQLite source evidence', () => {
  test('reads source fingerprint without modifying the source database', () => {
    const evidence = readWhatsAppForwardSource(binding, source, original());
    expect(evidence).toMatchObject({ chatId: sourceChat, messageId: 'original' });
    expect(evidence.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(readWhatsAppForwardSource(binding, source, original())).toEqual(evidence);
  });
  test.each(['image', 'document'])('requires complete original %s metadata', (type) => {
    updateSource(`UPDATE messages SET media_type='${type}',media_caption='Caption',
      filename='original.pdf',mime_type='${type === 'image' ? 'image/jpeg' : 'application/pdf'}',direct_path='/encrypted/source',
      media_key=zeroblob(32),file_sha256=zeroblob(32),file_enc_sha256=zeroblob(32),file_length=1024`);
    const captured = {
      ...original(),
      media: {
        type,
        caption: 'Caption',
        filename: 'original.pdf',
        mimeType: type === 'image' ? 'image/jpeg' : 'application/pdf',
      },
    };
    expect(readWhatsAppForwardSource(binding, source, captured).fingerprint).toMatch(
      /^[a-f0-9]{64}$/,
    );
    updateSource('UPDATE messages SET media_key=NULL');
    expect(() => readWhatsAppForwardSource(binding, source, captured)).toThrow(
      'WHATSAPP_FORWARD_MEDIA_INVALID',
    );
  });
  test.each([
    'UPDATE messages SET deleted_at=1',
    'UPDATE messages SET payload_purged_at=1',
    'UPDATE messages SET revoked=1',
    'UPDATE messages SET deleted_for_me=1',
    `INSERT INTO message_payload_purges VALUES ('${sourceChat}','original')`,
    'DELETE FROM messages',
  ])('rejects removed or unavailable originals: %s', (sql) => {
    updateSource(sql);
    expect(() => readWhatsAppForwardSource(binding, source, original())).toThrow(
      'WHATSAPP_FORWARD_SOURCE_INVALID',
    );
  });
  test.each([
    { ...original(), chatId: targetChat },
    { ...original(), id: 'other' },
    { ...original(), senderId: '90000000001@lid' },
    { ...original(), fromMe: true },
    { ...original(), text: 'edited' },
  ])('rejects captured/source mismatch %#', (captured) => {
    expect(() => readWhatsAppForwardSource(binding, source, captured)).toThrow(
      'WHATSAPP_FORWARD_SOURCE_CHANGED',
    );
  });
  test.each(['audio', 'video', 'location', 'poll', 'sticker'])(
    'does not flatten unsupported %s into text',
    (type) => {
      updateSource(`UPDATE messages SET media_type='${type}'`);
      expect(() => readWhatsAppForwardSource(binding, source, original())).toThrow(
        'WHATSAPP_FORWARD_TYPE_UNSUPPORTED',
      );
    },
  );
  test('requires exact schema and rejects reactions, missing text, and absent document filename', () => {
    updateSource("UPDATE messages SET reaction_to_id='target'");
    expect(() => readWhatsAppForwardSource(binding, source, original())).toThrow(
      'WHATSAPP_FORWARD_TYPE_UNSUPPORTED',
    );
    updateSource('UPDATE messages SET reaction_to_id=NULL,text=NULL');
    expect(() => readWhatsAppForwardSource(binding, source, original())).toThrow(
      'WHATSAPP_FORWARD_SOURCE_INVALID',
    );
    updateSource('DROP TABLE message_payload_purges');
    expect(() => readWhatsAppForwardSource(binding, source, original())).toThrow(
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    );
  });
});

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;
integration('forward durable ledger and HTTP using isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 2000,
  });
  const store = new WhatsAppStore(pool);
  const authorize = async () => {};
  const ready = async () => {};
  const send = jest.fn<
    ReturnType<WhatsAppSendProvider['send']>,
    Parameters<WhatsAppSendProvider['send']>
  >(async (_binding, input, beforeSpawn) => {
    await beforeSpawn();
    return { id: 'provider-boundary-ack', to: input.chatId, providerHistory: 'stored' };
  });
  const provider: WhatsAppSendProvider = { prepare: async () => {}, send };
  const service = new WhatsAppManualSend(pool, provider);
  let retainedCaptured: WhatsAppMessage;
  const input = (): WhatsAppSendRequest => ({
    chatId: targetChat,
    text: '',
    clientRequestId: randomUUID(),
    forward: {
      ...source,
      previewFingerprint: readWhatsAppForwardSource(binding, source, retainedCaptured).fingerprint,
    },
  });
  const capture = async (message = original()) => {
    retainedCaptured = message;
    return store.capture(binding, binding.accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [message, { ...original(), id: 'target-existing', chatId: targetChat }],
    });
  };
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('FORWARD_TEST_REQUIRES_ISOLATED_DATABASE');
    await service.bootstrap();
  });
  beforeEach(async () => {
    send.mockClear();
    await store.ensureAccount(binding, 'off');
    await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
    await capture();
  });
  afterEach(async () => {
    if (!/^forward-test-[0-9a-f-]{36}$/.test(binding.tenantId))
      throw new Error('TEST_CLEANUP_SCOPE_INVALID');
    await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [binding.tenantId]);
  });
  afterAll(async () => {
    await pool.end();
  });
  test('durably records source identity; replica replay does not forward again', async () => {
    const command = input();
    const sent = await service.send(binding, command, authorize, ready);
    const row = await pool.query<{
      forward_source: { chatId: string; messageId: string; fingerprint: string };
    }>(
      'SELECT forward_source FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND client_request_id=$2',
      [binding.tenantId, command.clientRequestId],
    );
    expect(row.rows[0].forward_source).toMatchObject({ chatId: sourceChat, messageId: 'original' });
    updateSource('DELETE FROM messages');
    await expect(
      new WhatsAppManualSend(pool, provider).send(binding, command, authorize, ready),
    ).resolves.toEqual(sent);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(
      service.send(
        binding,
        { ...command, forward: { ...command.forward!, messageId: 'other' } },
        authorize,
        ready,
      ),
    ).rejects.toThrow('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
  });
  test('a failed forward retains its source and retries only the unchanged approved preview', async () => {
    const command = input();
    await expect(
      service.send(binding, command, authorize, async () => {
        throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
      }),
    ).rejects.toThrow('WHATSAPP_CONNECTION_NOT_READY');
    expect((await service.failedSends(binding, targetChat, authorize)).items).toMatchObject([
      { clientRequestId: command.clientRequestId, forward: command.forward },
    ]);
    updateSource("UPDATE messages SET text='Changed',display_text='Changed'");
    await expect(
      service.send(
        binding,
        { ...command, clientRequestId: randomUUID(), retryOfRequestId: command.clientRequestId },
        authorize,
        ready,
      ),
    ).rejects.toThrow('WHATSAPP_FORWARD_SOURCE_CHANGED');
    expect(send).toHaveBeenCalledTimes(0);
    updateSource(
      "UPDATE messages SET text='Original source text',display_text='Original source text'",
    );
    await expect(
      service.send(
        binding,
        { ...command, clientRequestId: randomUUID(), retryOfRequestId: command.clientRequestId },
        authorize,
        ready,
      ),
    ).resolves.toMatchObject({ status: 'sent' });
    expect((await service.failedSends(binding, targetChat, authorize)).items).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });
  test('an uncertain forward blocks a changed preview of the same source', async () => {
    const originalAttempt = input();
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      throw new Error('provider acknowledgement unavailable');
    });
    await expect(service.send(binding, originalAttempt, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    updateSource("UPDATE messages SET text='Changed',display_text='Changed'");
    await capture({ ...original(), text: 'Changed' });
    const changedAttempt = input();
    expect(changedAttempt.forward?.previewFingerprint).not.toBe(
      originalAttempt.forward?.previewFingerprint,
    );
    await expect(service.send(binding, changedAttempt, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
  test.each(['image', 'document'])(
    'forwards the original %s source instead of reuploading or copying text',
    async (type) => {
      updateSource(`UPDATE messages SET media_type='${type}',media_caption='Caption',filename='source.pdf',
      mime_type='${type === 'image' ? 'image/jpeg' : 'application/pdf'}',direct_path='/encrypted/source',media_key=zeroblob(32),
      file_sha256=zeroblob(32),file_enc_sha256=zeroblob(32),file_length=1024`);
      await capture({
        ...original(),
        media: {
          type,
          caption: 'Caption',
          filename: 'source.pdf',
          mimeType: type === 'image' ? 'image/jpeg' : 'application/pdf',
        },
      });
      const command = input();
      await service.send(binding, command, authorize, ready);
      expect(send.mock.calls[0][1].forward).toEqual(command.forward);
      expect(send.mock.calls[0][1].text).toBe('');
      expect(send.mock.calls[0][3]).toBeUndefined();
    },
  );
  test('concurrent replicas dispatch at most once', async () => {
    const command = input();
    await Promise.allSettled([
      service.send(binding, command, authorize, ready),
      new WhatsAppManualSend(pool, provider).send(binding, command, authorize, ready),
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });
  test('rejects unknown captured target, wrong owner/account/store, and uncaptured source before dispatch', async () => {
    for (const modified of [
      { ...binding, riverUserId: 'other' },
      { ...binding, accountId: randomUUID() },
      { ...binding, tenantId: 'other' },
      { ...binding, storePath: join(tmpdir(), 'other') },
    ])
      await expect(service.send(modified, input(), authorize, ready)).rejects.toThrow(
        'WHATSAPP_CHAT_NOT_FOUND',
      );
    await expect(
      service.send(binding, { ...input(), chatId: '60999@s.whatsapp.net' }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_CHAT_NOT_FOUND');
    await expect(
      service.send(
        binding,
        { ...input(), forward: { ...input().forward!, messageId: 'missing' } },
        authorize,
        ready,
      ),
    ).rejects.toThrow('WHATSAPP_FORWARD_NOT_FOUND');
    expect(send).not.toHaveBeenCalled();
  });
  test('source changed after fence is rejected; same UUID remains locked', async () => {
    const command = input();
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      updateSource("UPDATE messages SET text='Changed'");
      await beforeSpawn();
      throw new Error('Unreachable');
    });
    await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_FORWARD_SOURCE_CHANGED',
    );
    expect((await service.status(binding, command.clientRequestId, authorize)).status).toBe(
      'rejected',
    );
    await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_REJECTED',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
  test('authorization revoked immediately before dispatch prevents provider acceptance', async () => {
    let valid = true;
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      valid = false;
      await beforeSpawn();
      throw new Error('Unreachable');
    });
    await expect(
      service.send(
        binding,
        input(),
        async () => {
          if (!valid) throw new FoundationError('SESSION_INVALID');
        },
        ready,
      ),
    ).rejects.toThrow('SESSION_INVALID');
  });
  test('timeout after authorization is uncertain and cannot replay', async () => {
    const command = input();
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      throw new Error('provider timeout');
    });
    await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect((await service.status(binding, command.clientRequestId, authorize)).status).toBe(
      'uncertain',
    );
    await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
  test('HTTP requires confirmation and same-origin; shared send status reports provider acknowledgement', async () => {
    const app = express()
      .use(express.json())
      .use(
        createWhatsAppSendRouter({
          pool,
          provider,
          publicOrigin: 'http://localhost:33090',
          requireAuth: (_req, _res, next) => next(),
          context: async () => binding,
          authorizeWrite: async () => {},
          resolveBinding: async (_owner, id) => {
            if (id !== binding.accountId) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return binding;
          },
          assertReady: ready,
          // Synthetic HTTP adapter only; independent forwardConnection QC exercises the actual gate.
          withForward: async (_binding, check, run) => {
            const client = await pool.connect();
            try {
              await check(client);
              return await run(ready);
            } finally {
              client.release();
            }
          },
          reportFailure: () => {},
        }),
      );
    const command = input();
    const route = `/accounts/${binding.accountId}/send`;
    await request(app).post(route).set('Origin', 'https://other.invalid').send(command).expect(403);
    const denied = await request(app)
      .post(route)
      .set('Origin', 'http://localhost:33090')
      .send({ ...command, forward: { chatId: sourceChat, messageId: 'original' } })
      .expect(400);
    expect(denied.body).toMatchObject({ success: false, retry_allowed: true });
    const accepted = await request(app)
      .post(route)
      .set('Origin', 'http://localhost:33090')
      .send(command)
      .expect(200);
    expect(accepted.body.status).toBe('sent');
    await request(app)
      .get(`/accounts/${binding.accountId}/sends/${command.clientRequestId}`)
      .expect(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
  test('missing forward gateway rejects with 503 before provider or durable dispatch ledger', async () => {
    const app = express()
      .use(express.json())
      .use(
        createWhatsAppSendRouter({
          pool,
          provider,
          publicOrigin: 'http://localhost:33090',
          requireAuth: (_req, _res, next) => next(),
          context: async () => binding,
          authorizeWrite: async () => {},
          resolveBinding: async (_owner, id) => {
            if (id !== binding.accountId) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return binding;
          },
          assertReady: ready,
          reportFailure: () => {},
        }),
      );
    const command = input();
    const rejected = await request(app)
      .post(`/accounts/${binding.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send(command)
      .expect(503);
    expect(rejected.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED',
      write_allowed: false,
      retry_allowed: true,
    });
    expect(send).not.toHaveBeenCalled();
    const ledger = await pool.query(
      `SELECT client_request_id FROM leaf_whatsapp.manual_sends
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4`,
      [binding.tenantId, binding.riverUserId, binding.accountId, command.clientRequestId],
    );
    expect(ledger.rowCount).toBe(0);
  });
});
