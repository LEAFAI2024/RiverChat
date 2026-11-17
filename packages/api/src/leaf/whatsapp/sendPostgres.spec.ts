import { z } from 'zod';
import { Pool } from 'pg';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { WhatsAppSendAcknowledgement } from './sendProvider';
import type { WhatsAppSendHttpOptions } from './sendHttp';
import type { WhatsAppBinding } from './types';
import { WhatsAppManualSend, WhatsAppSendNotDispatchedError } from './send';
import { FoundationError } from '../foundation/types';
import { createWhatsAppSendRouter } from './sendHttp';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('manual-send durable fencing in real isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 2000,
  });
  let mongo: MongoMemoryServer;
  const tenantId = `whatsapp-send-test-${randomUUID()}`;
  const source = new WhatsAppStore(pool);
  let account: WhatsAppBinding;
  let senderCalls = 0;
  const chatId = '60123456789@s.whatsapp.net';
  const authorize = async (client: PoolClient) => {
    await client.query('SELECT 1');
  };
  const ready = async () => {};
  const sendCall = jest.fn(
    async (
      _binding: WhatsAppBinding,
      input: WhatsAppSendRequest,
      beforeSpawn: () => Promise<void>,
    ): Promise<WhatsAppSendAcknowledgement> => {
      await beforeSpawn();
      senderCalls++;
      return {
        id: `external-provider-fixture-${senderCalls}`,
        to: input.chatId,
        providerHistory: 'stored',
      };
    },
  );
  const provider = { prepare: async () => {}, send: sendCall };
  const service = new WhatsAppManualSend(pool, provider);
  const input = (): WhatsAppSendRequest => ({
    clientRequestId: randomUUID(),
    chatId,
    text: 'Synthetic manual message',
  });
  const addAssistantSource = async (draft: {
    conversationId: string;
    assistantMessageId: string;
  }) => {
    await mongoose.connection.db!.collection('messages').insertOne({
      tenantId: account.tenantId,
      user: account.riverUserId,
      conversationId: draft.conversationId,
      messageId: draft.assistantMessageId,
      isCreatedByUser: false,
      text: 'Assistant draft source',
      error: false,
      unfinished: false,
    });
  };
  const httpApp = (overrides: Partial<WhatsAppSendHttpOptions> = {}) =>
    express()
      .use(express.json())
      .use(
        createWhatsAppSendRouter({
          pool,
          provider,
          publicOrigin: 'http://localhost:33090',
          requireAuth: (_req, _res, next) => next(),
          context: async () => account,
          resolveBinding: async (owner, id) => {
            if (
              owner.tenantId !== account.tenantId ||
              owner.riverUserId !== account.riverUserId ||
              id !== account.accountId
            )
              throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return account;
          },
          authorizeWrite: async (_req, _owner, client) => authorize(client),
          assertReady: ready,
          reportFailure: () => {},
          ...overrides,
        }),
      );
  const ledgerCount = async () => {
    const rows = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND account_id=$2',
      [tenantId, account.accountId],
    );
    return rows.rows[0].count;
  };
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database, current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('WHATSAPP_SEND_TEST_REQUIRES_ISOLATED_DATABASE');
    await service.bootstrap();
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });
  beforeEach(async () => {
    senderCalls = 0;
    sendCall.mockClear();
    account = {
      tenantId,
      riverUserId: `synthetic-owner-${randomUUID()}`,
      accountId: randomUUID(),
      label: 'Synthetic account',
      storePath: join(tmpdir(), `synthetic-source-${randomUUID()}`),
      timeZone: 'Asia/Singapore',
    };
    await source.ensureAccount(account, 'off');
    await source.capture(account, account.accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [
        {
          id: 'source-fixture',
          chatId,
          timestamp: '2026-10-06T01:00:00Z',
          fromMe: false,
          text: 'Synthetic source',
        },
      ],
    });
  });
  afterAll(async () => {
    try {
      if (!/^whatsapp-send-test-[0-9a-f-]{36}$/.test(tenantId))
        throw new Error('TEST_CLEANUP_SCOPE_INVALID');
      await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [tenantId]);
    } finally {
      await pool.end();
      await mongoose.disconnect();
      await mongo?.stop();
    }
  });
  test('real acknowledgement persists and exact replay across replica never resends', async () => {
    const command = input();
    const first = await service.send(account, command, authorize, ready);
    expect(first).toMatchObject({
      accountId: account.accountId,
      clientRequestId: command.clientRequestId,
      chatId,
      status: 'sent',
      providerMessageId: 'external-provider-fixture-1',
      providerHistory: 'stored',
    });
    expect(first).not.toHaveProperty('delivered');
    const replica = new WhatsAppManualSend(pool, provider);
    const second = await replica.send(account, command, authorize, async () => {
      throw new Error('offline replay does not send');
    });
    expect(second).toEqual(first);
    expect(senderCalls).toBe(1);
    expect(await replica.status(account, command.clientRequestId, authorize)).toEqual(first);
  });
  test('quarantined legacy account is rejected before provider dispatch or send-ledger writes', async () => {
    const command = input();
    const result = await request(
      httpApp({
        assertLegacySourceWritable: async () => {
          throw new FoundationError('WHATSAPP_ACCOUNT_QUARANTINED');
        },
      }),
    )
      .post(`/accounts/${account.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send(command);

    expect(result.status).toBe(423);
    expect(result.body).toMatchObject({
      error_code: 'WHATSAPP_ACCOUNT_QUARANTINED',
      write_allowed: false,
    });
    expect(senderCalls).toBe(0);
    expect(await ledgerCount()).toBe(0);
  });
  test('concurrent same-key requests cannot dispatch twice', async () => {
    const command = input();
    const results = await Promise.allSettled([
      service.send(account, command, authorize, ready),
      new WhatsAppManualSend(pool, provider).send(account, command, authorize, ready),
    ]);
    expect(results.some((value) => value.status === 'fulfilled')).toBe(true);
    expect(senderCalls).toBe(1);
  });
  test('two concurrent tab requests with different UUIDs claim one logical approved reply', async () => {
    const draft = {
      conversationId: 'conversation-one',
      assistantMessageId: 'answer-one',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await addAssistantSource(draft);
    const approval = await service.registerApproval(account, draft, authorize);
    const approvedReply = {
      approvalId: approval.approvalId,
      conversationId: approval.conversationId,
      assistantMessageId: approval.assistantMessageId,
    };
    const first = { ...input(), approvedReply };
    const second = { ...input(), approvedReply };
    const app = httpApp();
    const responses = await Promise.all([
      request(app)
        .post(`/accounts/${account.accountId}/send`)
        .set('Origin', 'http://localhost:33090')
        .send(first),
      request(app)
        .post(`/accounts/${account.accountId}/send`)
        .set('Origin', 'http://localhost:33090')
        .send(second),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)?.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED',
      write_allowed: false,
    });
    expect(responses.find((response) => response.status === 409)?.body).not.toHaveProperty(
      'retry_allowed',
    );
    expect(senderCalls).toBe(1);
    expect(await ledgerCount()).toBe(1);
    await expect(
      service.send(account, { ...input(), approvedReply }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED');
    expect(senderCalls).toBe(1);
  });
  test('approval snapshot survives service recreation and reports exact per-recipient send', async () => {
    const draft = {
      conversationId: 'conversation-recovery',
      assistantMessageId: 'answer-recovery',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [
        {
          kind: 'task' as const,
          groupId: '764',
          id: 2032,
          sourceId: 'capture-2032',
          label: 'Work Permit Application - A-4-2',
        },
      ],
    };
    await addAssistantSource(draft);
    const approval = await service.registerApproval(account, draft, authorize);
    expect(approval).toMatchObject({ ...draft, approvalId: expect.any(String), sends: [] });
    const command = {
      ...input(),
      approvedReply: {
        approvalId: approval.approvalId,
        conversationId: draft.conversationId,
        assistantMessageId: draft.assistantMessageId,
      },
    };
    await service.send(account, command, authorize, ready);
    const recovered = await new WhatsAppManualSend(pool, provider).approval(
      account,
      draft,
      authorize,
    );
    expect(recovered).toMatchObject({
      ...draft,
      approvalId: approval.approvalId,
      sends: [{ chatId, clientRequestId: command.clientRequestId, status: 'sent' }],
    });
    const response = await request(httpApp())
      .get(`/accounts/${account.accountId}/approved-replies`)
      .query({
        conversationId: draft.conversationId,
        assistantMessageId: draft.assistantMessageId,
      });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(recovered);
  });
  test('approved reply history is owner-scoped, paginated, and read-only', async () => {
    const conversationId = `conversation-history-${randomUUID()}`;
    for (let index = 0; index < 27; index++) {
      await pool.query(
        `INSERT INTO leaf_whatsapp.approved_replies
         (tenant_id,river_user_id,account_id,approval_id,conversation_id,
          assistant_message_id,text,recipients,work_references,source_account_ref,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],'[]'::jsonb,$9,
                 clock_timestamp()-($10::int * interval '1 second'))`,
        [
          account.tenantId,
          account.riverUserId,
          account.accountId,
          randomUUID(),
          conversationId,
          `answer-${index}`,
          'Fixture approval',
          [chatId],
          account.storePath,
          index,
        ],
      );
    }
    const app = httpApp();
    const first = await request(app).get('/approved-replies').query({ conversationId });
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(25);
    expect(first.body.items[0]).toMatchObject({
      accountId: account.accountId,
      assistantMessageId: 'answer-0',
      recipients: [chatId],
    });
    expect(first.body.items[0]).not.toHaveProperty('text');
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await request(app).get('/approved-replies').query({
      conversationId,
      cursor: first.body.nextCursor,
    });
    expect(second.status).toBe(200);
    expect(
      second.body.items.map((item: { assistantMessageId: string }) => item.assistantMessageId),
    ).toEqual(['answer-25', 'answer-26']);
    expect(second.body.nextCursor).toBeNull();
    const invalid = await request(app)
      .get('/approved-replies')
      .query({ conversationId, cursor: 'bad' });
    expect(invalid.status).toBe(400);
    const other = await request(
      httpApp({
        context: async () => ({ tenantId: account.tenantId, riverUserId: 'different-owner' }),
      }),
    )
      .get('/approved-replies')
      .query({ conversationId });
    expect(other.status).toBe(200);
    expect(other.body).toEqual({ items: [], nextCursor: null });
    const secondConversationId = `conversation-history-${randomUUID()}`;
    await pool.query(
      `INSERT INTO leaf_whatsapp.approved_replies
       (tenant_id,river_user_id,account_id,approval_id,conversation_id,
        assistant_message_id,text,recipients,work_references,source_account_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],'[]'::jsonb,$9)`,
      [
        account.tenantId,
        account.riverUserId,
        account.accountId,
        randomUUID(),
        secondConversationId,
        'answer-other-conversation',
        'Fixture approval',
        [chatId],
        account.storePath,
      ],
    );
    const globalFirst = await request(app).get('/approved-replies');
    expect(globalFirst.status).toBe(200);
    expect(globalFirst.body.items).toHaveLength(25);
    expect(globalFirst.body.items[0].conversationId).toBe(secondConversationId);
    expect(globalFirst.body.nextCursor).toEqual(expect.any(String));
    const globalSecond = await request(app)
      .get('/approved-replies')
      .query({ cursor: globalFirst.body.nextCursor });
    expect(globalSecond.status).toBe(200);
    expect(globalSecond.body.items).toHaveLength(3);
    expect(globalSecond.body.nextCursor).toBeNull();
    const otherGlobal = await request(
      httpApp({
        context: async () => ({ tenantId: account.tenantId, riverUserId: 'different-owner' }),
      }),
    ).get('/approved-replies');
    expect(otherGlobal.status).toBe(200);
    expect(otherGlobal.body).toEqual({ items: [], nextCursor: null });
    expect(senderCalls).toBe(0);
  });
  test('recovered approval marks an aged dispatch fence uncertain without resending', async () => {
    const draft = {
      conversationId: 'conversation-stale',
      assistantMessageId: 'answer-stale',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await addAssistantSource(draft);
    const approval = await service.registerApproval(account, draft, authorize);
    const requestId = randomUUID();
    await pool.query(
      `INSERT INTO leaf_whatsapp.manual_sends
       (tenant_id,river_user_id,account_id,client_request_id,chat_id,input_hash,
        source_account_ref,approved_reply_id,approved_reply_conversation_id,
        approved_reply_assistant_message_id,state,started_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'dispatching',clock_timestamp()-interval '200 seconds')`,
      [
        account.tenantId,
        account.riverUserId,
        account.accountId,
        requestId,
        chatId,
        'synthetic-fence',
        account.storePath,
        approval.approvalId,
        draft.conversationId,
        draft.assistantMessageId,
      ],
    );
    expect(await service.approval(account, draft, authorize)).toMatchObject({
      sends: [{ chatId, clientRequestId: requestId, status: 'uncertain' }],
    });
    expect(senderCalls).toBe(0);
  });
  test('unverified or duplicate assistant source cannot create another approval', async () => {
    const draft = {
      conversationId: 'conversation-proof',
      assistantMessageId: 'answer-proof',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await expect(service.registerApproval(account, draft, authorize)).rejects.toThrow(
      'WHATSAPP_APPROVAL_SOURCE_NOT_FOUND',
    );
    await expect(service.approval(account, draft, authorize)).rejects.toThrow(
      'WHATSAPP_APPROVAL_NOT_FOUND',
    );
    await addAssistantSource(draft);
    await service.registerApproval(account, draft, authorize);
    await expect(
      service.registerApproval(account, { ...draft, text: 'changed' }, authorize),
    ).rejects.toThrow('WHATSAPP_APPROVAL_ALREADY_EXISTS');
  });
  test('HTTP approval requires an owned completed Mongo assistant message', async () => {
    const draft = {
      conversationId: 'conversation-mongo-proof',
      assistantMessageId: 'answer-mongo-proof',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    const endpoint = `/accounts/${account.accountId}/approved-replies`;
    const submit = () =>
      request(httpApp()).post(endpoint).set('Origin', 'http://localhost:33090').send(draft);
    const missing = await submit();
    expect(missing.status).toBe(404);
    expect(missing.body.error_code).toBe('WHATSAPP_APPROVAL_SOURCE_NOT_FOUND');
    await mongoose.connection.db!.collection('messages').insertOne({
      tenantId: account.tenantId,
      user: 'other-owner',
      conversationId: draft.conversationId,
      messageId: draft.assistantMessageId,
      isCreatedByUser: false,
      text: 'Assistant draft source',
    });
    expect((await submit()).body.error_code).toBe('WHATSAPP_APPROVAL_SOURCE_NOT_FOUND');
    await mongoose.connection.db!.collection('messages').insertOne({
      tenantId: account.tenantId,
      user: account.riverUserId,
      conversationId: draft.conversationId,
      messageId: draft.assistantMessageId,
      isCreatedByUser: true,
      text: 'User-authored message',
    });
    expect((await submit()).body.error_code).toBe('WHATSAPP_APPROVAL_SOURCE_NOT_FOUND');
    await mongoose.connection.db!.collection('messages').insertOne({
      tenantId: account.tenantId,
      user: account.riverUserId,
      conversationId: draft.conversationId,
      messageId: draft.assistantMessageId,
      isCreatedByUser: false,
      text: 'Assistant draft source',
      error: false,
      unfinished: false,
    });
    const saved = await submit();
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ ...draft, approvalId: expect.any(String), sends: [] });
    expect((await submit()).body.error_code).toBe('WHATSAPP_APPROVAL_ALREADY_EXISTS');
    const read = await request(httpApp()).get(endpoint).query({
      conversationId: draft.conversationId,
      assistantMessageId: draft.assistantMessageId,
    });
    expect(read.status).toBe(200);
    expect(read.body).toEqual(saved.body);
  });
  test('Mongo outage blocks registration without persisting a misleading approval', async () => {
    const draft = {
      conversationId: 'conversation-mongo-outage',
      assistantMessageId: 'answer-mongo-outage',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await addAssistantSource(draft);
    await mongoose.disconnect();
    try {
      const response = await request(httpApp())
        .post(`/accounts/${account.accountId}/approved-replies`)
        .set('Origin', 'http://localhost:33090')
        .send(draft);
      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        error_code: 'WHATSAPP_APPROVAL_SOURCE_UNAVAILABLE',
        write_allowed: false,
      });
      await expect(service.approval(account, draft, authorize)).rejects.toThrow(
        'WHATSAPP_APPROVAL_NOT_FOUND',
      );
    } finally {
      await mongoose.connect(mongo.getUri());
    }
  });
  test('forged approval, changed recipient or text, and other owner cannot dispatch', async () => {
    const draft = {
      conversationId: 'conversation-bound',
      assistantMessageId: 'answer-bound',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await addAssistantSource(draft);
    const approval = await service.registerApproval(account, draft, authorize);
    const approvedReply = {
      approvalId: approval.approvalId,
      conversationId: draft.conversationId,
      assistantMessageId: draft.assistantMessageId,
    };
    const foreignChat = '60999999999@s.whatsapp.net';
    for (const changed of [
      { ...input(), approvedReply: { ...approvedReply, approvalId: randomUUID() } },
      { ...input(), approvedReply: { ...approvedReply, assistantMessageId: 'other-answer' } },
      { ...input(), approvedReply, text: 'changed' },
      { ...input(), approvedReply, chatId: foreignChat },
    ])
      await expect(service.send(account, changed, authorize, ready)).rejects.toThrow(
        'WHATSAPP_APPROVAL_MISMATCH',
      );
    await expect(
      service.approval({ ...account, riverUserId: 'other' }, draft, authorize),
    ).rejects.toThrow('WHATSAPP_APPROVAL_NOT_FOUND');
    const otherAccount = {
      ...account,
      accountId: randomUUID(),
      storePath: join(tmpdir(), `synthetic-source-${randomUUID()}`),
    };
    await source.ensureAccount(otherAccount, 'off');
    await source.capture(otherAccount, otherAccount.accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [
        {
          id: 'other-source',
          chatId,
          timestamp: '2026-10-06T01:00:00Z',
          fromMe: false,
          text: 'Other account source',
        },
      ],
    });
    await expect(
      service.send(otherAccount, { ...input(), approvedReply }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_APPROVAL_MISMATCH');
    await expect(service.approval(otherAccount, draft, authorize)).rejects.toThrow(
      'WHATSAPP_APPROVAL_NOT_FOUND',
    );
    expect(senderCalls).toBe(0);
    expect(await ledgerCount()).toBe(0);
  });
  test('different-content manual sends retain independent request-ID behavior', async () => {
    const [first, second] = await Promise.all([
      service.send(account, input(), authorize, ready),
      new WhatsAppManualSend(pool, provider).send(
        account,
        { ...input(), text: 'Separate content' },
        authorize,
        ready,
      ),
    ]);
    expect(first.status).toBe('sent');
    expect(second.status).toBe('sent');
    expect(senderCalls).toBe(2);
    expect(await ledgerCount()).toBe(2);
  });
  test('a fresh request ID cannot dispatch the exact content of an uncertain send', async () => {
    const original = input();
    sendCall.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      throw new Error('synthetic unknown provider outcome');
    });
    await expect(service.send(account, original, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    await expect(
      service.send(account, { ...original, clientRequestId: randomUUID() }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_SEND_DUPLICATE_UNCERTAIN');
    const duplicate = await request(httpApp())
      .post(`/accounts/${account.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send({ ...original, clientRequestId: randomUUID() })
      .expect(409);
    const legacyDuplicateProof = z
      .object({
        success: z.literal(false),
        write_allowed: z.literal(false),
        error_code: z.literal('WHATSAPP_SEND_DUPLICATE_UNCERTAIN'),
        manual_review_required: z.literal(true),
      })
      .strict();
    expect(legacyDuplicateProof.safeParse(duplicate.body).success).toBe(true);
    expect(duplicate.body).not.toHaveProperty('client_request_id');
    const capableDuplicate = await request(httpApp())
      .post(`/accounts/${account.accountId}/send?sendRecovery=prior-request-id-v1`)
      .set('Origin', 'http://localhost:33090')
      .send({ ...original, clientRequestId: randomUUID() })
      .expect(409);
    expect(capableDuplicate.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
      client_request_id: original.clientRequestId,
      write_allowed: false,
      manual_review_required: true,
    });
    expect(capableDuplicate.body).not.toHaveProperty('retry_allowed');
    expect(senderCalls).toBe(1);
    const different = { ...input(), text: 'A genuinely different test message' };
    await expect(service.send(account, different, authorize, ready)).resolves.toMatchObject({
      status: 'sent',
    });
    expect(senderCalls).toBe(2);
    expect(await service.status(account, original.clientRequestId, authorize)).toMatchObject({
      status: 'uncertain',
    });
  });
  test('a fresh request ID cannot dispatch while identical content is still in flight', async () => {
    const original = input();
    let releaseSend: (() => void) | undefined;
    const sending = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    sendCall.mockImplementationOnce(async (_binding, sent, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      signalStarted?.();
      await sending;
      return { id: 'external-inflight', to: sent.chatId, providerHistory: 'stored' };
    });
    const first = service.send(account, original, authorize, ready);
    await started;
    try {
      await expect(
        new WhatsAppManualSend(pool, provider).send(
          account,
          { ...original, clientRequestId: randomUUID() },
          authorize,
          ready,
        ),
      ).rejects.toThrow('WHATSAPP_SEND_DUPLICATE_UNCERTAIN');
      expect(senderCalls).toBe(1);
    } finally {
      releaseSend?.();
      await first;
    }
  });
  test('uncertain approved reply cannot be resent with a fresh request ID', async () => {
    const draft = {
      conversationId: 'conversation-two',
      assistantMessageId: 'answer-two',
      text: 'Synthetic manual message',
      recipients: [chatId],
      references: [],
    };
    await addAssistantSource(draft);
    const approval = await service.registerApproval(account, draft, authorize);
    const command = {
      ...input(),
      approvedReply: {
        approvalId: approval.approvalId,
        conversationId: 'conversation-two',
        assistantMessageId: 'answer-two',
      },
    };
    sendCall.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      throw new Error('synthetic unknown provider outcome');
    });
    await expect(service.send(account, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(await service.approval(account, draft, authorize)).toMatchObject({
      sends: [
        {
          chatId,
          clientRequestId: command.clientRequestId,
          status: 'uncertain',
          errorCode: 'WHATSAPP_SEND_UNCERTAIN',
        },
      ],
    });
    await expect(
      service.send(account, { ...command, clientRequestId: randomUUID() }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED');
    expect(senderCalls).toBe(1);
  });
  test('same key with changed message or recipient is a conflict', async () => {
    const command = input();
    await service.send(account, command, authorize, ready);
    for (const changed of [
      { ...command, text: 'changed' },
      { ...command, chatId: '60999999999@s.whatsapp.net' },
    ])
      await expect(service.send(account, changed, authorize, ready)).rejects.toThrow(
        'WHATSAPP_SEND_IDEMPOTENCY_CONFLICT',
      );
    expect(senderCalls).toBe(1);
  });
  test('another owner and wrong account source cannot dispatch', async () => {
    for (const changed of [
      { ...account, riverUserId: 'other' },
      { ...account, storePath: join(tmpdir(), 'another-source') },
    ])
      await expect(service.send(changed, input(), authorize, ready)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
    expect(senderCalls).toBe(0);
  });
  test('sends to a new number that is absent from the captured chat directory', async () => {
    const newRecipient = '60987654321@s.whatsapp.net';
    const command = { ...input(), chatId: newRecipient };

    await expect(service.send(account, command, authorize, ready)).resolves.toMatchObject({
      status: 'sent',
      chatId: newRecipient,
    });
    expect(senderCalls).toBe(1);
    expect(sendCall).toHaveBeenCalledWith(
      account,
      expect.objectContaining({ chatId: newRecipient }),
      expect.any(Function),
      undefined,
    );
  });
  test('registers a human-reviewed reply for a new number without a captured chat', async () => {
    const newRecipient = '60987654321@s.whatsapp.net';
    const draft = {
      conversationId: 'conversation-new-recipient',
      assistantMessageId: 'answer-new-recipient',
      text: 'Synthetic reviewed message',
      recipients: [newRecipient],
      references: [],
    };
    await addAssistantSource(draft);

    await expect(service.registerApproval(account, draft, authorize)).resolves.toMatchObject({
      recipients: [newRecipient],
      sends: [],
    });
    expect(senderCalls).toBe(0);
  });
  test('unknown exit is durable and never automatically dispatched again', async () => {
    const command = input();
    sendCall.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      throw new Error('private provider error containing message body');
    });
    await expect(service.send(account, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'uncertain',
      errorCode: 'WHATSAPP_SEND_UNCERTAIN',
    });
    await expect(
      new WhatsAppManualSend(pool, provider).send(account, command, authorize, ready),
    ).rejects.toThrow('WHATSAPP_SEND_UNCERTAIN');
    expect(senderCalls).toBe(1);
  });
  test('crash dispatch fence without acknowledgement stays non-successful across restart', async () => {
    const command = input();
    sendCall.mockImplementationOnce(async () => {
      throw new FoundationError('WHATSAPP_SEND_PIN_INVALID');
    });
    await expect(service.send(account, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_PIN_INVALID',
    );
    await pool.query(
      `UPDATE leaf_whatsapp.manual_sends SET state='dispatching',error_code=NULL,
      started_at=clock_timestamp()-interval '3 minutes' WHERE tenant_id=$1 AND account_id=$2 AND client_request_id=$3`,
      [tenantId, account.accountId, command.clientRequestId],
    );
    await expect(service.send(account, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'uncertain',
    });
    expect(senderCalls).toBe(0);
  });
  test('not-connected blocks send independently of AI mode Off', async () => {
    const command = input();
    await expect(
      service.send(account, command, authorize, async () => {
        throw new FoundationError('WHATSAPP_CONNECTION_NOT_READY');
      }),
    ).rejects.toThrow('WHATSAPP_CONNECTION_NOT_READY');
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'rejected',
    });
    expect(senderCalls).toBe(0);
    await expect(service.send(account, input(), authorize, ready)).resolves.toMatchObject({
      status: 'sent',
    });
  });
  test('authorization revoked immediately before spawn prevents external dispatch', async () => {
    let grants = 0;
    const check = async (client: PoolClient) => {
      await authorize(client);
      if (++grants === 3) throw new FoundationError('SESSION_INVALID');
    };
    const command = input();
    await expect(service.send(account, command, check, ready)).rejects.toThrow('SESSION_INVALID');
    expect(senderCalls).toBe(0);
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'rejected',
    });
  });
  test('logout after actual acknowledgement preserves audit but hides response until authorized', async () => {
    const command = input();
    let revoked = false;
    sendCall.mockImplementationOnce(async (_binding, sent, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      revoked = true;
      return { id: 'actual-external-fixture', to: sent.chatId, providerHistory: 'stored' };
    });
    const check = async (client: PoolClient) => {
      await authorize(client);
      if (revoked) throw new FoundationError('SESSION_INVALID');
    };
    await expect(service.send(account, command, check, ready)).rejects.toThrow('SESSION_INVALID');
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'sent',
      providerMessageId: 'actual-external-fixture',
    });
    expect(senderCalls).toBe(1);
  });
  test('mirror-storage failure remains explicit alongside actual sent acknowledgement', async () => {
    sendCall.mockImplementationOnce(async (_binding, sent, beforeSpawn) => {
      await beforeSpawn();
      return { id: 'actual-ack-with-mirror-failure', to: sent.chatId, providerHistory: 'failed' };
    });
    await expect(service.send(account, input(), authorize, ready)).resolves.toMatchObject({
      status: 'sent',
      providerHistory: 'failed',
    });
  });
  test('malformed injected provider acknowledgement is uncertain, not fabricated', async () => {
    sendCall.mockImplementationOnce(async (_binding, _sent, beforeSpawn) => {
      await beforeSpawn();
      return { id: '', to: '60999999999@s.whatsapp.net', providerHistory: 'stored' };
    });
    await expect(service.send(account, input(), authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
  });
  test('provider cannot claim sent without invoking the immediate authorization fence', async () => {
    sendCall.mockImplementationOnce(async (_binding, sent) => ({
      id: 'unfenced-provider-claim',
      to: sent.chatId,
      providerHistory: 'stored',
    }));
    const command = input();
    await expect(service.send(account, command, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_AUTHORIZATION_FAILED',
    );
    expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
      status: 'rejected',
    });
  });
  test('HTTP origin/auth/owner/body safeguards use real router and database', async () => {
    const context = jest.fn(async () => account);
    const reported: string[] = [];
    const app = express()
      .use(express.json())
      .use(
        createWhatsAppSendRouter({
          pool,
          provider,
          publicOrigin: 'http://localhost:33090',
          requireAuth: (_req, _res, next) => next(),
          context,
          resolveBinding: async (owner, id) => {
            if (owner.riverUserId !== account.riverUserId || id !== account.accountId)
              throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return account;
          },
          authorizeWrite: async (_req, _owner, client) => authorize(client),
          assertReady: ready,
          reportFailure: (code) => reported.push(code),
        }),
      );
    const url = `/accounts/${account.accountId}/send`;
    await request(app).post(url).send(input()).expect(403);
    expect(context).not.toHaveBeenCalled();
    await request(app)
      .post(url)
      .set('Origin', 'http://localhost:33090')
      .send({ ...input(), storePath: 'attacker' })
      .expect(400);
    const command = input();
    const sent = await request(app)
      .post(url)
      .set('Origin', 'http://localhost:33090')
      .send(command)
      .expect(200);
    expect(sent.headers['cache-control']).toBe('no-store');
    expect(sent.body.status).toBe('sent');
    await request(app)
      .get(`/accounts/${account.accountId}/sends/${command.clientRequestId}`)
      .expect(200);
    context.mockImplementationOnce(async () => ({ ...account, riverUserId: 'other' }));
    await request(app)
      .get(`/accounts/${account.accountId}/sends/${command.clientRequestId}`)
      .expect(404);
    context.mockImplementationOnce(async () => {
      throw new FoundationError('SESSION_INVALID');
    });
    await request(app).post(url).set('Origin', 'http://localhost:33090').send(input()).expect(401);
    expect(senderCalls).toBe(1);
    expect(reported).not.toContain('private provider error containing message body');
  });
  test('only proved origin or malformed input rejection permits a manual new attempt', async () => {
    const app = httpApp();
    const url = `/accounts/${account.accountId}/send`;
    const cases = [
      { origin: 'http://wrong.invalid', command: input(), status: 403, code: 'ORIGIN_REJECTED' },
      {
        origin: 'http://localhost:33090',
        command: { ...input(), text: '   ' },
        status: 400,
        code: 'WHATSAPP_SEND_INPUT_INVALID',
      },
      {
        origin: 'http://localhost:33090',
        command: { ...input(), chatId: 'vendor@example.org' },
        status: 400,
        code: 'WHATSAPP_SEND_INPUT_INVALID',
      },
    ];
    for (const rejection of cases) {
      const response = await request(app)
        .post(url)
        .set('Origin', rejection.origin)
        .send(rejection.command)
        .expect(rejection.status);
      expect(response.body).toMatchObject({
        success: false,
        write_allowed: false,
        retry_allowed: true,
        error_code: rejection.code,
      });
      expect(await ledgerCount()).toBe(0);
      expect(sendCall).not.toHaveBeenCalled();
      expect(senderCalls).toBe(0);
    }
    // A separate explicit request is allowed; the backend never initiates a retry itself.
    await request(app).post(url).set('Origin', 'http://localhost:33090').send(input()).expect(200);
    expect(senderCalls).toBe(1);
    expect(await ledgerCount()).toBe(1);
  });
  test('service rejects malformed recipient input before creating a dispatch fence', async () => {
    await expect(
      service.send(account, { ...input(), text: '' }, authorize, ready),
    ).rejects.toBeInstanceOf(WhatsAppSendNotDispatchedError);
    await expect(
      service.send(account, { ...input(), chatId: 'vendor@example.org' }, authorize, ready),
    ).rejects.toBeInstanceOf(WhatsAppSendNotDispatchedError);
    expect(await ledgerCount()).toBe(0);
    expect(sendCall).not.toHaveBeenCalled();
  });
  test.each([
    ['WHATSAPP_CHAT_NOT_FOUND', 404],
    ['WHATSAPP_SEND_INPUT_INVALID', 400],
    ['WHATSAPP_ACCOUNT_NOT_FOUND', 404],
    ['WHATSAPP_SEND_LEDGER_FAILED', 500],
  ])(
    'generic %s is never inferred to be retryable from code or HTTP status',
    async (code, status) => {
      const app = httpApp({
        resolveBinding: async () => {
          throw new FoundationError(code);
        },
      });
      const response = await request(app)
        .post(`/accounts/${account.accountId}/send`)
        .set('Origin', 'http://localhost:33090')
        .send(input())
        .expect(status);
      expect(response.body).not.toHaveProperty('retry_allowed');
      expect(sendCall).not.toHaveBeenCalled();
      expect(await ledgerCount()).toBe(0);
    },
  );
  test.each(['WHATSAPP_CHAT_NOT_FOUND', 'WHATSAPP_SEND_INPUT_INVALID'])(
    'accepted ledger failure %s cannot gain retry permission, even from a typed provider error',
    async (code) => {
      const app = httpApp();
      const command = input();
      sendCall.mockImplementationOnce(async () => {
        throw new WhatsAppSendNotDispatchedError(
          code as 'WHATSAPP_CHAT_NOT_FOUND' | 'WHATSAPP_SEND_INPUT_INVALID',
        );
      });
      const response = await request(app)
        .post(`/accounts/${account.accountId}/send`)
        .set('Origin', 'http://localhost:33090')
        .send(command)
        .expect(code === 'WHATSAPP_CHAT_NOT_FOUND' ? 404 : 400);
      expect(response.body.error_code).toBe(code);
      expect(response.body).not.toHaveProperty('retry_allowed');
      expect(await ledgerCount()).toBe(1);
      expect(await service.status(account, command.clientRequestId, authorize)).toMatchObject({
        status: 'rejected',
      });
      await request(app)
        .post(`/accounts/${account.accountId}/send`)
        .set('Origin', 'http://localhost:33090')
        .send(command)
        .expect(409);
      expect(sendCall).toHaveBeenCalledTimes(1);
      expect(senderCalls).toBe(0);
    },
  );
  test('uncertain dispatched attempt, status misses, and generic errors never permit retry', async () => {
    const app = httpApp();
    const command = input();
    sendCall.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      senderCalls++;
      throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
    });
    const uncertain = await request(app)
      .post(`/accounts/${account.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send(command)
      .expect(409);
    expect(uncertain.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      manual_review_required: true,
    });
    expect(uncertain.body).not.toHaveProperty('retry_allowed');
    const replay = await request(app)
      .post(`/accounts/${account.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send(command)
      .expect(409);
    expect(replay.body).not.toHaveProperty('retry_allowed');
    for (const [id, status] of [
      [randomUUID(), 404],
      ['invalid', 400],
    ] as const) {
      const missing = await request(app)
        .get(`/accounts/${account.accountId}/sends/${id}`)
        .expect(status);
      expect(missing.body).not.toHaveProperty('retry_allowed');
    }
    const failed = await request(
      httpApp({
        context: async () => {
          throw new Error('private internal failure');
        },
      }),
    )
      .post(`/accounts/${account.accountId}/send`)
      .set('Origin', 'http://localhost:33090')
      .send(input())
      .expect(500);
    expect(failed.body.error_code).toBe('WHATSAPP_SEND_REQUEST_FAILED');
    expect(failed.body).not.toHaveProperty('retry_allowed');
    expect(JSON.stringify(failed.body)).not.toContain('private internal failure');
    expect(senderCalls).toBe(1);
    expect(sendCall).toHaveBeenCalledTimes(1);
  });
});
