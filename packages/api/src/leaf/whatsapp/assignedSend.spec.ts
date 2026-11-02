import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppCompanyLine } from '../whatsapp-company-lines/types';
import type { WhatsAppManualSend } from './send';
import type { WhatsAppUploads } from './uploads';
import type { WhatsAppBinding } from './types';
import { createAssignedCompanyLineSender } from './assignedSend';
import { WhatsAppSendNotDispatchedError } from './send';

const accountId = '12345678-1234-4234-a234-123456789012';
const uploadId = '87654321-4321-4321-a321-210987654321';
const retryUploadId = '11111111-1111-4111-8111-111111111111';
const bytes = Buffer.from('image');
const sha256 = 'b'.repeat(64);
const binding: WhatsAppBinding = {
  tenantId: 'tenant',
  riverUserId: 'storage-owner',
  accountId,
  label: 'Company line',
  storePath: 'C:\\whatsapp\\account',
  timeZone: 'UTC',
  companyLine: true,
};
const line = {
  lineId: 'line-1',
  tenantId: 'tenant',
  identityGeneration: 1,
  lifecycle: 'active',
  phoneIdentity: {
    e164PhoneNumber: '+15551234567',
    evidence: { providerAccountReference: accountId },
  },
} as WhatsAppCompanyLine;
const audit = { onFence: jest.fn(), onOutcome: jest.fn() };

function setup(mimeType = 'image/png') {
  const client = { release: jest.fn() } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  const serviceSend = jest.fn(
    async (
      _binding: WhatsAppBinding,
      _input: Parameters<WhatsAppManualSend['send']>[1],
      authorize: Parameters<WhatsAppManualSend['send']>[2],
      assertReady: Parameters<WhatsAppManualSend['send']>[3],
    ) => {
      await authorize(client);
      await assertReady(binding);
      return { status: 'sent' };
    },
  );
  const serviceReplay = jest.fn(async () => ({ status: 'sent' }));
  const service = { send: serviceSend, replay: serviceReplay } as unknown as WhatsAppManualSend;
  let beginCount = 0;
  const uploads = {
    begin: jest.fn(async (_binding, authorize) => {
      await authorize(client);
      const id = [uploadId, retryUploadId][beginCount];
      beginCount += 1;
      return id;
    }),
    receive: jest.fn(async (_id, stream) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks)).toEqual(bytes);
      return bytes.byteLength;
    }),
    finish: jest.fn(async (_binding, id, chatId, filename, authorize) => {
      await authorize(client);
      return {
        uploadId: id,
        chatId,
        filename,
        mimeType,
        byteLength: bytes.byteLength,
        sha256,
        expiresAt: '2026-11-03T00:00:00.000Z',
      };
    }),
    cancel: jest.fn(async () => undefined),
  } as unknown as WhatsAppUploads;
  const send = createAssignedCompanyLineSender({
    pool,
    service,
    uploads,
    initialize: async () => undefined,
    resolveBindings: async () => [binding],
    groupLineIds: async () => ['line-1'],
    assignedLines: async () => [{ line }],
    receivingEnabled: async () => true,
    assertReady: async () => undefined,
  });
  const input = {
    actor: { tenantId: 'tenant', riverUserId: 'operator' },
    groupId: '764',
    accountId,
    chatId: '15551234567@s.whatsapp.net',
    text: 'Please see this',
    clientRequestId: '12345678-1234-4234-a234-123456789012',
    audit,
    authorizeWrite: async () => undefined,
    photo: {
      bytes,
      filename: 'whatsapp-photo.png',
      mimeType: 'image/png',
      byteLength: bytes.byteLength,
      sha256,
    },
  };
  return { send, input, uploads, service, serviceSend, serviceReplay, client };
}

test('stages verified bytes in the exact chat upload ledger and reuses the send provider', async () => {
  const state = setup();
  await expect(state.send(state.input)).resolves.toMatchObject({ status: 'sent' });
  expect(state.uploads.begin).toHaveBeenCalledWith(binding, expect.any(Function));
  expect(state.uploads.receive).toHaveBeenCalledWith(uploadId, expect.any(Object));
  expect(state.uploads.finish).toHaveBeenCalledWith(
    binding,
    uploadId,
    state.input.chatId,
    'whatsapp-photo.png',
    expect.any(Function),
  );
  expect(state.service.send).toHaveBeenCalledWith(
    binding,
    {
      clientRequestId: state.input.clientRequestId,
      chatId: state.input.chatId,
      text: state.input.text,
      attachment: { uploadId },
    },
    expect.any(Function),
    expect.any(Function),
    audit,
    undefined,
    createHash('sha256')
      .update(JSON.stringify(['image/png', bytes.byteLength, sha256]))
      .digest('hex'),
  );
  expect(state.uploads.cancel).not.toHaveBeenCalled();
});

test('uses the same evidence identity when a photo send is retried with a fresh upload id', async () => {
  const state = setup();
  await state.send(state.input);
  await state.send(state.input);

  expect(state.serviceSend).toHaveBeenCalledTimes(2);
  const calls = state.serviceSend.mock.calls as unknown as Parameters<WhatsAppManualSend['send']>[];
  const first = calls[0];
  const retry = calls[1];
  expect(first[1].attachment?.uploadId).toBe(uploadId);
  expect(retry[1].attachment?.uploadId).toBe(retryUploadId);
  expect(first[6]).toBe(retry[6]);
});

test('replays a completed photo receipt from durable evidence without reopening or uploading bytes', async () => {
  const state = setup();
  const photoReplayEvidence = {
    fileId: 'photo-1',
    mimeType: 'image/png' as const,
    byteLength: bytes.byteLength,
    sha256,
  };

  await expect(
    state.send({ ...state.input, photo: undefined, photoReplayEvidence }),
  ).resolves.toMatchObject({ status: 'sent' });

  expect(state.uploads.begin).not.toHaveBeenCalled();
  expect(state.serviceSend).not.toHaveBeenCalled();
  expect(state.serviceReplay).toHaveBeenCalledWith(
    binding,
    {
      clientRequestId: state.input.clientRequestId,
      chatId: state.input.chatId,
      text: state.input.text,
      attachment: { uploadId: state.input.clientRequestId },
    },
    expect.any(Function),
    undefined,
    createHash('sha256')
      .update(JSON.stringify(['image/png', bytes.byteLength, sha256]))
      .digest('hex'),
  );
});

test('rejects a receipt that no longer matches approval evidence and cleans it up', async () => {
  const state = setup('image/jpeg');
  await expect(state.send(state.input)).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_CHANGED' });
  expect(state.service.send).not.toHaveBeenCalled();
  expect(state.uploads.cancel).toHaveBeenCalledWith(binding, uploadId, expect.any(Function));
});

test('classifies an upload-stage exception as a safe no-send and cleans its receipt', async () => {
  const state = setup();
  jest.spyOn(state.uploads, 'finish').mockRejectedValueOnce(new Error('private storage detail'));

  const error = await state.send(state.input).catch((cause: unknown) => cause);

  expect(error).toBeInstanceOf(WhatsAppSendNotDispatchedError);
  expect(error).toMatchObject({ code: 'WHATSAPP_PHOTO_UPLOAD_FAILED' });
  expect(error).not.toMatchObject({ message: 'private storage detail' });
  expect(state.service.send).not.toHaveBeenCalled();
  expect(state.uploads.cancel).toHaveBeenCalledWith(binding, uploadId, expect.any(Function));
});
