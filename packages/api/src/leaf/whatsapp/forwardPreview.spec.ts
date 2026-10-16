import { Client, Pool } from 'pg';
import express from 'express';
import { Socket } from 'node:net';
import { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { QueryResult, QueryResultRow } from 'pg';
import type { Request, Response } from 'express';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { WhatsAppSendRequest, WhatsAppForwardPreview } from 'librechat-data-provider';
import type { WhatsAppBinding } from './types';
import type { WhatsAppSendProvider } from './sendProvider';
import { canonicalWhatsAppSource } from './bindings';
import { readWhatsAppForwardSource, validateWhatsAppForward } from './forward';
import { WhatsAppManualSend } from './send';
import { FoundationError } from '../foundation/types';
import { createWhatsAppSendRouter } from './sendHttp';

const chatId = '60111@s.whatsapp.net';
const messageId = 'original';
let directory: string;
let binding: WhatsAppBinding;
let captured: WhatsAppMessage;
let sourceOwned: boolean;
let inserts: number;
let missingCaptured: boolean;
let missingCapturedTables: boolean;
let afterCaptureRead: (() => void) | undefined;
interface SyntheticReceipt {
  account_id: string;
  client_request_id: string;
  chat_id: string;
  input_hash: string;
  source_account_ref: string;
  state: string;
  started_at: Date;
  provider_message_id: string | null;
  acknowledged_at: Date | null;
  provider_history: string | null;
  error_code: string | null;
}
let receipt: SyntheticReceipt | undefined;
const source = { chatId, messageId };
const pool = new Pool();
const client = Object.assign(new Client(), { release: jest.fn() });
const response = (rows: QueryResultRow[] = []): QueryResult => ({
  command: 'SYNTHETIC',
  rowCount: rows.length,
  oid: 0,
  fields: [],
  rows,
});
const query = jest.fn(async (sql: string, values?: readonly (string | null)[]) => {
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) || sql.includes('pg_advisory_xact_lock'))
    return response();
  if (sql.includes('SELECT * FROM leaf_whatsapp.manual_sends'))
    return response(receipt ? [receipt] : []);
  if (sql.includes('SELECT c.chat_id')) return response([{ chat_id: '60122@s.whatsapp.net' }]);
  if (sql.includes('SELECT account_id FROM leaf_whatsapp.accounts')) {
    if (missingCapturedTables) throw new Error('relation leaf_whatsapp.accounts does not exist');
    return response(
      sourceOwned &&
        JSON.stringify(values) ===
          JSON.stringify([
            binding.tenantId,
            binding.riverUserId,
            binding.accountId,
            binding.storePath,
            canonicalWhatsAppSource(binding),
          ])
        ? [{ account_id: binding.accountId }]
        : [],
    );
  }
  if (sql.includes('SELECT source_account_ref FROM leaf_whatsapp.accounts'))
    return response([{ source_account_ref: binding.storePath }]);
  if (sql.includes('SELECT payload FROM leaf_whatsapp.messages')) {
    const matches =
      JSON.stringify(values) ===
      JSON.stringify([binding.tenantId, binding.riverUserId, binding.accountId, chatId, messageId]);
    afterCaptureRead?.();
    return response(matches && !missingCaptured ? [{ payload: captured }] : []);
  }
  if (sql.includes('INSERT INTO leaf_whatsapp.manual_sends')) {
    inserts++;
    if (!values || values.slice(2, 7).some((value) => typeof value !== 'string'))
      throw new Error('SYNTHETIC_RECEIPT_REQUIRES_ACTUAL_INSERT_VALUES');
    receipt = {
      account_id: values[2] as string,
      client_request_id: values[3] as string,
      chat_id: values[4] as string,
      input_hash: values[5] as string,
      source_account_ref: values[6] as string,
      state: 'dispatching',
      started_at: new Date(),
      provider_message_id: null,
      acknowledged_at: null,
      provider_history: null,
      error_code: null,
    };
    return response([{ inserted: true }]);
  }
  if (sql.includes('UPDATE leaf_whatsapp.manual_sends')) {
    if (!receipt || !values) throw new Error('SYNTHETIC_RECEIPT_REQUIRED');
    if (sql.includes("SET state='sent'")) {
      receipt.state = 'sent';
      receipt.provider_message_id = values[4];
      receipt.provider_history = values[5];
      receipt.acknowledged_at = new Date();
    } else {
      receipt.state = values[4] as string;
      receipt.error_code = values[5];
    }
    return response([receipt]);
  }
  throw new Error(`UNEXPECTED_SYNTHETIC_SQL: ${sql}`);
});
const send = jest.fn<
  ReturnType<WhatsAppSendProvider['send']>,
  Parameters<WhatsAppSendProvider['send']>
>(async () => {
  throw new Error('PROVIDER_MUST_NOT_DISPATCH');
});
const provider: WhatsAppSendProvider = { prepare: jest.fn(), send };
const service = new WhatsAppManualSend(pool, provider);
function update(sql: string) {
  const db = new DatabaseSync(join(directory, 'wacli.db'));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'whatsapp-preview-isolated-'));
  binding = {
    tenantId: 'synthetic-tenant',
    riverUserId: 'synthetic-owner',
    accountId: randomUUID(),
    label: 'Synthetic account',
    storePath: directory,
    timeZone: 'Asia/Singapore',
  };
  captured = {
    id: messageId,
    chatId,
    senderId: chatId,
    fromMe: false,
    timestamp: '2026-10-08T00:00:00Z',
    text: 'Preview A',
  };
  sourceOwned = true;
  missingCaptured = false;
  missingCapturedTables = false;
  afterCaptureRead = undefined;
  receipt = undefined;
  inserts = 0;
  query.mockClear();
  send.mockReset();
  send.mockImplementation(async () => {
    throw new Error('PROVIDER_MUST_NOT_DISPATCH');
  });
  jest.spyOn(pool, 'connect').mockImplementation(async () => client);
  jest.spyOn(client, 'query').mockImplementation(query);
  jest.spyOn(pool, 'query').mockImplementation(query);
  update(`CREATE TABLE messages (
    chat_jid TEXT,msg_id TEXT,sender_jid TEXT,from_me INTEGER,text TEXT,display_text TEXT,
    media_type TEXT,media_caption TEXT,filename TEXT,mime_type TEXT,direct_path TEXT,
    media_key BLOB,file_sha256 BLOB,file_enc_sha256 BLOB,file_length INTEGER,
    reaction_to_id TEXT,forwarding_score INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,payload_purged_at INTEGER,revoked INTEGER NOT NULL DEFAULT 0,
    deleted_for_me INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE message_payload_purges (chat_jid TEXT,msg_id TEXT);
    INSERT INTO messages (chat_jid,msg_id,sender_jid,from_me,text,display_text)
    VALUES ('${chatId}','${messageId}','${chatId}',0,'Preview A','Preview A');`);
});

const command = (previewFingerprint: string): WhatsAppSendRequest => ({
  chatId: '60122@s.whatsapp.net',
  text: '',
  clientRequestId: randomUUID(),
  forward: { ...source, confirmed: true, previewFingerprint },
});
const assertNoWritesOrDispatch = () => {
  expect(
    query.mock.calls.filter(([sql]) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(sql)),
  ).toEqual([]);
  expect(inserts).toBe(0);
  expect(send).not.toHaveBeenCalled();
};

test('unchanged preview dispatches once and exact replay remains valid after source disappears', async () => {
  const authorize = jest.fn(async () => {});
  const preview = await service.preview(binding, source, authorize);
  expect(preview).toEqual({
    accountId: binding.accountId,
    message: captured,
    previewFingerprint: readWhatsAppForwardSource(binding, source, captured).fingerprint,
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  assertNoWritesOrDispatch();
  const input = command(preview.previewFingerprint);
  send.mockImplementation(async (_binding, message, beforeDispatch) => {
    await beforeDispatch();
    return { id: 'synthetic-provider-ack', to: message.chatId, providerHistory: 'stored' };
  });
  const sent = await service.send(binding, input, authorize, async () => {});
  expect(sent.status).toBe('sent');
  expect(inserts).toBe(1);
  update('DELETE FROM messages');
  await expect(service.send(binding, input, authorize, async () => {})).resolves.toEqual(sent);
  expect(send).toHaveBeenCalledTimes(1);
  await expect(
    service.send(
      binding,
      {
        ...input,
        forward: { ...input.forward!, previewFingerprint: 'a'.repeat(64) },
      },
      authorize,
      async () => {},
    ),
  ).rejects.toThrow('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(['media_key', 'file_sha256', 'file_enc_sha256'])(
  'metadata-identical image change of raw %s rejects before INSERT/provider',
  async (field) => {
    captured = {
      ...captured,
      media: { type: 'image', caption: 'Caption', mimeType: 'image/jpeg' },
    };
    update(`UPDATE messages SET media_type='image',media_caption='Caption',mime_type='image/jpeg',
      direct_path='/private/encrypted',media_key=zeroblob(32),file_sha256=zeroblob(32),
      file_enc_sha256=zeroblob(32),file_length=1024`);
    const preview = await service.preview(binding, source, async () => {});
    update(`UPDATE messages SET ${field}=X'${'ab'.repeat(32)}'`);
    const current = await service.preview(binding, source, async () => {});
    expect(current.message).toEqual(preview.message);
    expect(current.previewFingerprint).not.toBe(preview.previewFingerprint);
    await expect(
      service.send(
        binding,
        command(preview.previewFingerprint),
        async () => {},
        async () => {},
      ),
    ).rejects.toThrow('WHATSAPP_FORWARD_SOURCE_CHANGED');
    assertNoWritesOrDispatch();
  },
);

test.each(['senderName', 'timestamp'])(
  'preview version binds displayed captured %s',
  async (field) => {
    const preview = await service.preview(binding, source, async () => {});
    captured = {
      ...captured,
      [field]: field === 'senderName' ? 'Changed name' : '2026-10-08T00:00:01Z',
    };
    await expect(
      service.send(
        binding,
        command(preview.previewFingerprint),
        async () => {},
        async () => {},
      ),
    ).rejects.toThrow('WHATSAPP_FORWARD_SOURCE_CHANGED');
    assertNoWritesOrDispatch();
  },
);

test('same message ID in a different chat/account/owner/tenant cannot supply preview evidence', async () => {
  await expect(
    service.preview(binding, { ...source, chatId: '60999@s.whatsapp.net' }, async () => {}),
  ).rejects.toThrow('WHATSAPP_FORWARD_NOT_FOUND');
  for (const other of [
    { ...binding, accountId: randomUUID() },
    { ...binding, riverUserId: 'other-owner' },
    { ...binding, tenantId: 'other-tenant' },
  ]) {
    await expect(service.preview(other, source, async () => {})).rejects.toThrow(
      'WHATSAPP_SOURCE_OWNERSHIP_INVALID',
    );
  }
  assertNoWritesOrDispatch();
});

test.each([1, 2])(
  'session revoked on preview authorization %s returns no evidence',
  async (denyOn) => {
    let calls = 0;
    await expect(
      service.preview(binding, source, async () => {
        if (++calls === denyOn) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(calls).toBe(denyOn);
    assertNoWritesOrDispatch();
    expect(query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
  },
);

test('missing captured evidence and invalid captured timestamp fail closed', async () => {
  missingCaptured = true;
  await expect(service.preview(binding, source, async () => {})).rejects.toThrow(
    'WHATSAPP_FORWARD_NOT_FOUND',
  );
  missingCaptured = false;
  captured = { ...captured, timestamp: '' };
  await expect(service.preview(binding, source, async () => {})).rejects.toThrow(
    'WHATSAPP_INVALID_SOURCE_BATCH',
  );
  assertNoWritesOrDispatch();
});

test('session revoked after source validation blocks send before ledger/provider', async () => {
  const preview = await service.preview(binding, source, async () => {});
  let valid = true;
  afterCaptureRead = () => {
    valid = false;
  };
  await expect(
    service.send(
      binding,
      command(preview.previewFingerprint),
      async () => {
        if (!valid) throw new FoundationError('SESSION_INVALID');
      },
      async () => {},
    ),
  ).rejects.toThrow('SESSION_INVALID');
  assertNoWritesOrDispatch();
});

test('captured property order does not change a source version', async () => {
  const preview = await service.preview(binding, source, async () => {});
  const { id, chatId: capturedChatId, senderId, timestamp, fromMe, text } = captured;
  captured = { text, fromMe, timestamp, senderId, chatId: capturedChatId, id };
  await expect(service.preview(binding, source, async () => {})).resolves.toEqual(preview);
  assertNoWritesOrDispatch();
});

test.each(['', 'A'.repeat(64), 'abc', null, undefined])(
  'missing/invalid preview version %p blocks writes and provider',
  async (previewFingerprint) => {
    const input = command('a'.repeat(64));
    Object.assign(input.forward!, { previewFingerprint });
    await expect(
      service.send(
        binding,
        input,
        async () => {},
        async () => {},
      ),
    ).rejects.toThrow('WHATSAPP_SEND_INPUT_INVALID');
    assertNoWritesOrDispatch();
    expect(query).not.toHaveBeenCalled();
  },
);

test('source change after committed fence prevents native acceptance and locks same UUID', async () => {
  const preview = await service.preview(binding, source, async () => {});
  const input = command(preview.previewFingerprint);
  let accepted = 0;
  send.mockImplementation(async (_binding, message, beforeDispatch) => {
    captured = { ...captured, text: 'After fence' };
    update("UPDATE messages SET text='After fence',display_text='After fence'");
    await beforeDispatch();
    accepted++;
    return { id: 'unreachable', to: message.chatId, providerHistory: 'stored' };
  });
  await expect(
    service.send(
      binding,
      input,
      async () => {},
      async () => {},
    ),
  ).rejects.toThrow('WHATSAPP_FORWARD_SOURCE_CHANGED');
  expect(inserts).toBe(1);
  expect(accepted).toBe(0);
  expect(receipt?.state).toBe('rejected');
  await expect(
    service.send(
      binding,
      input,
      async () => {},
      async () => {},
    ),
  ).rejects.toThrow('WHATSAPP_SEND_REJECTED');
  expect(send).toHaveBeenCalledTimes(1);
});

/** Express requests are invoked in memory; no HTTP listener, socket connection, or network call. */
async function http(
  method: 'GET' | 'POST',
  url: string,
  body?: WhatsAppSendRequest,
  settings: { revokedAfterRead?: boolean; wrongBinding?: boolean; unknownFailure?: boolean } = {},
) {
  let valid = true;
  const context = jest.fn(async () => {
    if (!valid) throw new FoundationError('SESSION_INVALID');
    return binding;
  });
  const authorizeWrite = jest.fn(async () => {});
  const withForward = jest.fn<
    ReturnType<NonNullable<Parameters<typeof createWhatsAppSendRouter>[0]['withForward']>>,
    Parameters<NonNullable<Parameters<typeof createWhatsAppSendRouter>[0]['withForward']>>
  >(async (_binding, _authorize, run) => run(async () => {}));
  const requireAuth = jest.fn((_req: Request, _res: Response, next: () => void) => next());
  const assertReady = jest.fn(async () => {});
  const failures: string[] = [];
  const bootstrap = jest.spyOn(WhatsAppManualSend.prototype, 'bootstrap');
  if (method === 'POST') bootstrap.mockResolvedValue();
  afterCaptureRead = () => {
    if (settings.revokedAfterRead) valid = false;
    if (settings.unknownFailure) throw new Error('private store path and key must never escape');
  };
  const app = express().use(
    createWhatsAppSendRouter({
      pool,
      provider,
      publicOrigin: 'http://synthetic.invalid',
      requireAuth,
      context,
      authorizeWrite,
      resolveBinding: async () =>
        settings.wrongBinding ? { ...binding, riverUserId: 'other' } : binding,
      assertReady,
      withForward,
      reportFailure: (code) => failures.push(code),
    }),
  );
  const socket = new Socket();
  const req = Object.assign(new IncomingMessage(socket), {
    method,
    url,
    headers: { origin: 'http://synthetic.invalid' },
    body,
  });
  const res = new ServerResponse(req);
  try {
    const result = await new Promise<{
      status: number;
      body: object;
      cache: ReturnType<typeof res.getHeader>;
    }>((resolve, reject) => {
      Object.assign(res, {
        json: (value: object) => {
          resolve({ status: res.statusCode, body: value, cache: res.getHeader('Cache-Control') });
          return res;
        },
      });
      app(req as Request, res as Response, (error?: Error | string) =>
        reject(error ?? new Error('HTTP_ROUTE_NOT_HANDLED')),
      );
    });
    return {
      ...result,
      context,
      authorizeWrite,
      withForward,
      assertReady,
      requireAuth,
      bootstrap,
      failures,
    };
  } finally {
    socket.destroy();
  }
}
const previewUrl = () =>
  `/accounts/${binding.accountId}/forward-preview?chatId=${chatId}&messageId=${messageId}`;

test('GET preview is authenticated, no-store, read-only, and exposes no raw key/store path', async () => {
  captured = {
    ...captured,
    media: { type: 'image', caption: 'Caption', mimeType: 'image/jpeg' },
  };
  update(`UPDATE messages SET media_type='image',media_caption='Caption',mime_type='image/jpeg',
    direct_path='/private/encrypted',media_key=X'${'ab'.repeat(32)}',file_sha256=zeroblob(32),
    file_enc_sha256=zeroblob(32),file_length=1024`);
  const sqliteHash = () =>
    readFile(join(directory, 'wacli.db')).then((bytes) =>
      createHash('sha256').update(bytes).digest('hex'),
    );
  const before = await sqliteHash();
  const result = await http('GET', previewUrl());
  expect(result.status).toBe(200);
  expect(result.body).toEqual(await service.preview(binding, source, async () => {}));
  expect(result.cache).toBe('no-store');
  expect(result.requireAuth).toHaveBeenCalledTimes(1);
  expect(result.context).toHaveBeenCalledTimes(3);
  expect(result.bootstrap).not.toHaveBeenCalled();
  expect(result.authorizeWrite).not.toHaveBeenCalled();
  expect(result.withForward).not.toHaveBeenCalled();
  expect(result.assertReady).not.toHaveBeenCalled();
  expect(JSON.stringify(result.body)).not.toMatch(
    /media_key|file_sha256|direct_path|storePath|wacli\.db/,
  );
  expect(JSON.stringify(result.body)).not.toContain(directory);
  expect(JSON.stringify(result.body)).not.toContain('ab'.repeat(32));
  expect(JSON.stringify(result.body)).not.toContain('/private/encrypted');
  expect(await sqliteHash()).toBe(before);
  assertNoWritesOrDispatch();
});

test.each(['', '&chatId=60122@s.whatsapp.net', '&messageId=other'])(
  'GET invalid or duplicate IDs %p return bounded input error with zero writes',
  async (suffix) => {
    const url = suffix ? previewUrl() + suffix : `/accounts/${binding.accountId}/forward-preview`;
    const result = await http('GET', url);
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_SEND_INPUT_INVALID',
      write_allowed: false,
    });
    expect(result.bootstrap).not.toHaveBeenCalled();
    assertNoWritesOrDispatch();
  },
);

test('GET binding mismatch is 404 and revocation after source read is 401 without evidence', async () => {
  const wrong = await http('GET', previewUrl(), undefined, { wrongBinding: true });
  expect(wrong.status).toBe(404);
  expect(wrong.body).toMatchObject({ error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
  const revoked = await http('GET', previewUrl(), undefined, { revokedAfterRead: true });
  expect(revoked.status).toBe(401);
  expect(revoked.body).toMatchObject({ error_code: 'SESSION_INVALID' });
  expect(revoked.body).not.toHaveProperty('previewFingerprint');
  assertNoWritesOrDispatch();
});

test('GET source-not-ready and unknown read errors fail without DDL or internal error leakage', async () => {
  const failed = await http('GET', previewUrl(), undefined, { unknownFailure: true });
  expect(failed.status).toBe(500);
  expect(failed.body).toMatchObject({
    error_code: 'WHATSAPP_SEND_REQUEST_FAILED',
    write_allowed: false,
  });
  expect(JSON.stringify(failed.body)).not.toMatch(/private|store path|key/);
  afterCaptureRead = undefined;
  update('DROP TABLE message_payload_purges');
  const notReady = await http('GET', previewUrl());
  expect(notReady.status).toBe(400);
  expect(notReady.body).toMatchObject({ error_code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED' });
  assertNoWritesOrDispatch();
});

test('GET captured tables not ready fails without invoking bootstrap or attempting DDL', async () => {
  missingCapturedTables = true;
  const result = await http('GET', previewUrl());
  expect(result.status).toBe(500);
  expect(result.body).toMatchObject({
    error_code: 'WHATSAPP_SEND_REQUEST_FAILED',
    write_allowed: false,
  });
  expect(result.bootstrap).not.toHaveBeenCalled();
  expect(JSON.stringify(result.body)).not.toContain('relation');
  assertNoWritesOrDispatch();
});

test('GET preview A then captured and SQLite B before POST returns retryable 409 with no ledger/provider', async () => {
  const preview = await http('GET', previewUrl());
  expect(preview.status).toBe(200);
  const input = command((preview.body as WhatsAppForwardPreview).previewFingerprint);
  captured = { ...captured, text: 'Updated B' };
  update("UPDATE messages SET text='Updated B',display_text='Updated B'");
  const result = await http('POST', `/accounts/${binding.accountId}/send`, input);
  expect(result.status).toBe(409);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_FORWARD_SOURCE_CHANGED',
    write_allowed: false,
    retry_allowed: true,
  });
  assertNoWritesOrDispatch();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

test('preview A then both captured and SQLite update B rejects before INSERT/provider', async () => {
  const previewFingerprint = readWhatsAppForwardSource(binding, source, captured).fingerprint;
  captured = { ...captured, text: 'Updated B' };
  update("UPDATE messages SET text='Updated B',display_text='Updated B'");
  const forward = { ...source, confirmed: true as const, previewFingerprint };
  const outcome = await validateWhatsAppForward(client, binding, forward).then(
    () => 'accepted-current-B',
    (error: Error) => error.message,
  );
  const input: WhatsAppSendRequest = {
    chatId: '60122@s.whatsapp.net',
    text: '',
    clientRequestId: randomUUID(),
    forward,
  };
  const sendOutcome = await service
    .send(
      binding,
      input,
      async () => {},
      async () => {},
    )
    .then(
      () => 'accepted-current-B',
      (error: Error) => error.message,
    );
  expect({ outcome, sendOutcome, inserts, dispatches: send.mock.calls.length }).toEqual({
    outcome: 'WHATSAPP_FORWARD_SOURCE_CHANGED',
    sendOutcome: 'WHATSAPP_FORWARD_SOURCE_CHANGED',
    inserts: 0,
    dispatches: 0,
  });
  expect(inserts).toBe(0);
  expect(send).not.toHaveBeenCalled();
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  expect(canonicalWhatsAppSource(binding)).toBe(
    process.platform === 'win32'
      ? join(directory, 'wacli.db').toLowerCase()
      : join(directory, 'wacli.db'),
  );
});
