import { createHash } from 'node:crypto';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppUploads } from './uploads';
import type { WhatsAppBinding } from './types';
import { WhatsAppManualSend, WhatsAppSendNotDispatchedError } from './send';
import { FoundationError } from '../foundation/types';

jest.mock('@librechat/data-schemas', () => ({
  bootstrapWhatsAppSendActor: jest.fn(),
  recordWhatsAppSendActor: jest.fn(),
  matchesWhatsAppSendActor: jest.fn(),
}));

const accountId = '12345678-1234-4234-a234-123456789012';
const clientRequestId = '87654321-4321-4321-a321-210987654321';
const uploadId = '11111111-1111-4111-8111-111111111111';
const chatId = '15551234567@s.whatsapp.net';
const text = 'Please see this photo';
const stableAttachmentIdentity = 'b'.repeat(64);
const binding: WhatsAppBinding = {
  tenantId: 'tenant',
  riverUserId: 'storage-owner',
  accountId,
  label: 'Company line',
  storePath: 'C:\\whatsapp\\account',
  timeZone: 'UTC',
};

function setup(cancelError?: Error) {
  const input: WhatsAppSendRequest = {
    clientRequestId,
    chatId,
    text,
    attachment: { uploadId },
  };
  const inputHash = createHash('sha256')
    .update(JSON.stringify([input.chatId, input.text, null, null, null, stableAttachmentIdentity]))
    .digest('hex');
  const row = {
    account_id: accountId,
    client_request_id: clientRequestId,
    chat_id: chatId,
    input_hash: inputHash,
    source_account_ref: binding.storePath,
    state: 'sent' as const,
    started_at: new Date('2026-11-02T00:00:00.000Z'),
    provider_message_id: 'provider-message',
    acknowledged_at: new Date('2026-11-02T00:00:01.000Z'),
    provider_history: 'stored' as const,
    error_code: null,
  };
  const client = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('SELECT * FROM leaf_whatsapp.manual_sends'))
        return { rows: [row], rowCount: 1 };
      if (sql.includes('SELECT source_account_ref FROM leaf_whatsapp.accounts'))
        return { rows: [{ source_account_ref: binding.storePath }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  const cancel = jest.fn(async () => {
    if (cancelError) throw cancelError;
  });
  const uploads = { cancel } as unknown as WhatsAppUploads;
  const providerSend = jest.fn();
  const provider = {
    prepare: jest.fn(async () => undefined),
    send: providerSend,
  } as unknown as WhatsAppSendProvider;
  const service = new WhatsAppManualSend(pool, provider, uploads);
  const authorize = jest.fn(async () => undefined);
  const send = () =>
    service.send(
      binding,
      input,
      authorize,
      async () => undefined,
      undefined,
      undefined,
      stableAttachmentIdentity,
    );
  const replay = () =>
    service.replay(
      binding,
      { ...input, attachment: { uploadId: clientRequestId } },
      authorize,
      undefined,
      stableAttachmentIdentity,
    );
  return { send, replay, cancel, authorize, providerSend };
}

test('cancels a fresh unbound photo receipt when the send ledger returns a prior result', async () => {
  const state = setup();

  await expect(state.send()).resolves.toMatchObject({ status: 'sent' });
  expect(state.cancel).toHaveBeenCalledWith(binding, uploadId, state.authorize, false, undefined);
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('reads a completed photo result by stable evidence without resolving an expired upload', async () => {
  const state = setup();

  await expect(state.replay()).resolves.toMatchObject({ status: 'sent' });
  expect(state.cancel).not.toHaveBeenCalled();
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('retains a photo receipt already bound to the prior send', async () => {
  const state = setup(new FoundationError('WHATSAPP_UPLOAD_BOUND'));

  await expect(state.send()).resolves.toMatchObject({ status: 'sent' });
  expect(state.cancel).toHaveBeenCalledTimes(1);
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('returns the durable replay result when TTL cleanup already removed the fresh upload', async () => {
  const state = setup(new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND'));

  await expect(state.send()).resolves.toMatchObject({ status: 'sent' });
  expect(state.cancel).toHaveBeenCalledTimes(1);
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('propagates unexpected replay receipt cleanup failures', async () => {
  const state = setup(new Error('upload cleanup failed'));

  await expect(state.send()).rejects.toThrow('upload cleanup failed');
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('does not mark authorization failure retryable before reading the prior request', async () => {
  const state = setup();
  state.authorize.mockRejectedValueOnce(new FoundationError('WHATSAPP_SEND_NOT_FOUND'));
  const error = await state.send().catch((cause: unknown) => cause);

  expect(error).toBeInstanceOf(FoundationError);
  expect(error).not.toBeInstanceOf(WhatsAppSendNotDispatchedError);
  expect(error).toMatchObject({ code: 'WHATSAPP_SEND_NOT_FOUND' });
  expect(state.providerSend).not.toHaveBeenCalled();
});

test('does not mark a lost database commit acknowledgement as safe to retry', async () => {
  const query = jest.fn(async (sql: string) => {
    if (sql === 'COMMIT') throw new Error('commit acknowledgement lost');
    if (sql.includes('SELECT * FROM leaf_whatsapp.manual_sends')) return { rows: [], rowCount: 0 };
    if (sql.includes('SELECT source_account_ref FROM leaf_whatsapp.accounts'))
      return { rows: [{ source_account_ref: binding.storePath }], rowCount: 1 };
    if (sql.includes('SELECT c.chat_id FROM leaf_whatsapp.chats'))
      return { rows: [{ chat_id: chatId }], rowCount: 1 };
    if (sql.includes('INSERT INTO leaf_whatsapp.manual_sends'))
      return { rows: [{ started_at: new Date() }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const client = { query, release: jest.fn() } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  const providerSend = jest.fn();
  const service = new WhatsAppManualSend(pool, {
    prepare: jest.fn(),
    send: providerSend,
  } as unknown as WhatsAppSendProvider);
  const error = await service
    .send(
      binding,
      { clientRequestId, chatId, text },
      async () => undefined,
      async () => undefined,
    )
    .catch((cause: unknown) => cause);

  expect(error).toMatchObject({ code: 'WHATSAPP_SEND_LEDGER_FAILED' });
  expect(error).not.toBeInstanceOf(WhatsAppSendNotDispatchedError);
  expect(
    query.mock.calls.some(([sql]) => sql.includes('INSERT INTO leaf_whatsapp.manual_sends')),
  ).toBe(true);
  expect(query).toHaveBeenCalledWith('COMMIT');
  expect(providerSend).not.toHaveBeenCalled();
});
