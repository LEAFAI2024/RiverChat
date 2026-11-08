import express from 'express';
import request from 'supertest';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppBinding } from './types';
import { createWhatsAppSendRouter } from './sendHttp';
import { FoundationError } from '../foundation/types';

const binding: WhatsAppBinding = {
  tenantId: 'tenant',
  riverUserId: 'user',
  accountId: 'b149a738-e2a8-4b63-b294-d43562e942f1',
  label: 'Personal',
  storePath: '/test/store',
  timeZone: 'UTC',
};
const input = { chatId: '60123456789@s.whatsapp.net', messageId: 'message-1' };

function fixture(company = false) {
  const remove = jest.fn(
    async (
      _binding: WhatsAppBinding,
      _chat: string,
      _message: string,
      authorize: () => Promise<void>,
    ) => authorize(),
  );
  const authorizeWrite = jest.fn(async () => undefined);
  const client = {} as PoolClient;
  const provider = {
    prepare: jest.fn(),
    send: jest.fn(),
    deleteForEveryone: remove,
  } as WhatsAppSendProvider;
  const app = express()
    .use(express.json())
    .use(
      createWhatsAppSendRouter({
        pool: {} as Pool,
        publicOrigin: 'http://localhost:33090',
        provider,
        requireAuth: (_req, _res, next) => next(),
        context: async () => binding,
        resolveBinding: async () => (company ? { ...binding, companyLine: true } : binding),
        authorizeWrite,
        assertReady: async () => undefined,
        reportFailure: () => undefined,
        withDelete: async (_binding, authorize, run) => run(() => authorize(client)),
      }),
    );
  const post = (body: object) =>
    request(app)
      .post(`/accounts/${binding.accountId}/delete-message`)
      .set('Origin', 'http://localhost:33090')
      .send(body);
  return { post, remove, authorizeWrite };
}

test('deletion invokes the provider only after scoped write authorization', async () => {
  const { post, remove, authorizeWrite } = fixture();
  const response = await post(input);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ success: true });
  expect(authorizeWrite).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith(binding, input.chatId, input.messageId, expect.any(Function));
});

test('rejects invalid target and company scope without invoking provider', async () => {
  const personal = fixture();
  expect((await personal.post({ ...input, messageId: '' })).status).toBe(400);
  expect(personal.remove).not.toHaveBeenCalled();
  const company = fixture(true);
  expect((await company.post(input)).status).toBe(400);
  expect(company.remove).not.toHaveBeenCalled();
});

test('never reports success if provider outcome is uncertain', async () => {
  const { post, remove } = fixture();
  remove.mockRejectedValueOnce(new FoundationError('WHATSAPP_SEND_UNCERTAIN'));
  const response = await post(input);
  expect(response.status).toBe(409);
  expect(response.body.success).toBe(false);
});
