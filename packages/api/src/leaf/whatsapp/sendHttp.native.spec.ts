import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createWhatsAppSendRouter } from './sendHttp';
import { createWhatsAppRuntime } from './runtime';
import { WhatsAppManualSend } from './send';

const accountId = randomUUID();
const binding = {
  tenantId: 'synthetic-tenant',
  riverUserId: 'synthetic-owner',
  accountId,
  label: 'Synthetic',
  storePath: '/synthetic/not-opened',
  timeZone: 'UTC',
};
const input = {
  chatId: '60111111111@s.whatsapp.net',
  text: 'Synthetic text',
  clientRequestId: randomUUID(),
};
const approval = {
  conversationId: 'synthetic-conversation',
  assistantMessageId: 'synthetic-assistant',
  text: 'Synthetic text',
  recipients: [input.chatId],
  references: [],
};
const origin = 'http://localhost:33090';
const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
afterAll(async () => pool.end());
afterEach(() => jest.restoreAllMocks());
function setup(isGovernedAiEnabled?: () => Promise<boolean>) {
  const provider = {
    prepare: jest.fn(async () => undefined),
    send: jest.fn(async () => ({
      id: 'synthetic-receipt',
      to: input.chatId,
      providerHistory: 'stored' as const,
    })),
  };
  const service = new WhatsAppManualSend(pool, provider);
  const register = jest
    .spyOn(service, 'registerApproval')
    .mockResolvedValue({ approvalId: randomUUID(), ...approval, sends: [] });
  const send = jest.spyOn(service, 'send').mockResolvedValue({
    accountId,
    chatId: input.chatId,
    clientRequestId: input.clientRequestId,
    status: 'sent',
    providerMessageId: 'synthetic-receipt',
    acknowledgedAt: '2026-10-25T00:00:00.000Z',
    providerHistory: 'stored',
  });
  const history = jest
    .spyOn(service, 'approvalHistory')
    .mockResolvedValue({ items: [], nextCursor: null });
  const initialize = jest.fn(async () => undefined);
  const app = express()
    .use(express.json())
    .use(
      createWhatsAppSendRouter({
        pool,
        provider,
        service,
        initialize,
        publicOrigin: origin,
        requireAuth: (_req, _res, next) => next(),
        context: async () => binding,
        authorizeWrite: async () => undefined,
        resolveBinding: async () => binding,
        assertReady: async () => undefined,
        reportFailure: () => undefined,
        isGovernedAiEnabled,
      }),
    );
  return { app, register, send, history, provider, initialize };
}

test('native mode refuses legacy AI registration and approved sends before any ledger or provider action', async () => {
  const state = setup(async () => true);
  for (const [path, body] of [
    [`/accounts/${accountId}/approved-replies`, approval],
    [
      `/accounts/${accountId}/send`,
      {
        ...input,
        approvedReply: {
          approvalId: randomUUID(),
          conversationId: approval.conversationId,
          assistantMessageId: approval.assistantMessageId,
        },
      },
    ],
  ] as const) {
    const response = await request(state.app)
      .post(path)
      .set('origin', origin)
      .send(body)
      .expect(403);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_NATIVE_APPROVAL_REQUIRED',
      write_allowed: false,
    });
    expect(response.body).not.toHaveProperty('retry_allowed');
  }
  expect(state.initialize).not.toHaveBeenCalled();
  expect(state.register).not.toHaveBeenCalled();
  expect(state.send).not.toHaveBeenCalled();
  expect(state.provider.send).not.toHaveBeenCalled();
});

test('native mode preserves manual send and read-only approval history', async () => {
  const state = setup(async () => true);
  await request(state.app)
    .post(`/accounts/${accountId}/send`)
    .set('origin', origin)
    .send(input)
    .expect(200);
  await request(state.app).get('/approved-replies').expect(200);
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.history).toHaveBeenCalledTimes(1);
  expect(state.register).not.toHaveBeenCalled();
});

test.each([undefined, async () => false])(
  'legacy mode retains existing approval registration (%s)',
  async (mode) => {
    const state = setup(mode);
    await request(state.app)
      .post(`/accounts/${accountId}/approved-replies`)
      .set('origin', origin)
      .send(approval)
      .expect(200);
    expect(state.register).toHaveBeenCalledTimes(1);
  },
);

test('mode lookup failure blocks registration safely instead of falling back to legacy', async () => {
  const state = setup(async () => {
    throw new Error('SENSITIVE_DIAGNOSTIC');
  });
  const response = await request(state.app)
    .post(`/accounts/${accountId}/approved-replies`)
    .set('origin', origin)
    .send(approval)
    .expect(500);
  expect(response.body.error_code).toBe('WHATSAPP_SEND_REQUEST_FAILED');
  expect(JSON.stringify(response.body)).not.toContain('SENSITIVE');
  expect(state.register).not.toHaveBeenCalled();
});

test.each([undefined, async () => false, async () => true])(
  'runtime features advertise the server reply mode (%s) without opening a connection',
  async (isGovernedAiEnabled) => {
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: origin,
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => binding,
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
      isGovernedAiEnabled,
    });
    try {
      const response = await request(express().use(runtime.router)).get('/features').expect(200);
      expect(response.body.aiReplyMode).toBe(
        isGovernedAiEnabled && (await isGovernedAiEnabled()) ? 'native' : 'legacy',
      );
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await runtime.stop();
    }
  },
);
