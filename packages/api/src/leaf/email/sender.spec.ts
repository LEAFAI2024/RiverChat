import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import {
  tenantStorage,
  createPrivateMailboxMethods,
  createPrivateEmailSendJournal,
  createPrivateDraftJournal,
  createPrivateEmailApprovalStore,
  createActionGovernanceMethods,
  createOwnedNativeUserInstructionResolver,
} from '@librechat/data-schemas';
import {
  mergeActionApprovalHooks,
  bindConsumedActionApprovals,
  privateEmailSendActionToolName,
} from '../../actionGovernance/approval';
import { createPrivateEmailCapabilities, privateEmailSendCapabilityId } from './capabilities';
import { InMemoryEventTransport } from '../../stream/implementations/InMemoryEventTransport';
import { bindActionTurn, bindActionPersistence } from '../../actionGovernance/turn';
import { InMemoryJobStore } from '../../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import { createPrivateEmailDraftRequestPort } from './draftRequest';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateEmailHostOptions } from './hostOptions';
import { sealPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailSender } from './sender';

const db = new mongoose.Mongoose();
const owner = { tenantId: 'synthetic-email-tenant', userId: '111111111111111111111111' };
const mailboxId = '0123456789abcdef01234567';
const expectedSent = {
  ok: true,
  status: 'sent',
  sentReference: {
    folder: 'INBOX.Sent',
    uid: '64',
    uidValidity: '991',
    mailboxId,
    mailboxRevision: 1,
  },
};
const expectedMcpSuccess = `EMAIL_SEND_ACCEPTED\nEMAIL_SENT_REFERENCE ${JSON.stringify(expectedSent.sentReference)}`;
const sessionId = 'a'.repeat(64);
const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const key = Buffer.alloc(32, 8);
const vault = createPrivateEmailCredentialVault(key);
const sealed = sealPrivateEmailBundle(
  vault,
  { ...owner, mailboxId },
  identity.username,
  'synthetic-secret',
  identity,
);
const mailboxes = createPrivateMailboxMethods(db, async (scope, id, value) => {
  vault.open({ ...scope, mailboxId: id }, value);
  return true;
});
const policies = createActionGovernanceMethods(db);
const conversations = db.model(
  'SenderTestConversation',
  new Schema({ tenantId: String, user: String, conversationId: String }),
);
const messages = db.model(
  'SenderTestMessage',
  new Schema({
    tenantId: String,
    user: String,
    conversationId: String,
    messageId: String,
    text: String,
    isCreatedByUser: Boolean,
    unfinished: Boolean,
    error: Boolean,
    isTemporary: Boolean,
    createdAt: Date,
  }),
);
const sources = createOwnedNativeUserInstructionResolver({
  conversations,
  messages,
} as unknown as Parameters<typeof createOwnedNativeUserInstructionResolver>[0]);
const runAsOwner = <T>(scope: { tenantId: string; userId: string }, operation: () => Promise<T>) =>
  tenantStorage.run(scope, operation);
let mongo: MongoMemoryServer;
let manager: GenerationJobManagerClass;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await db.connect(mongo.getUri());
});
beforeEach(async () => {
  await db.connection.db?.dropDatabase();
  manager = new GenerationJobManagerClass();
  manager.configure({
    jobStore: new InMemoryJobStore(),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
  });
  manager.initialize();
  await runAsOwner(owner, async () => {
    await mailboxes.create(owner, {
      id: mailboxId,
      emailAddress: identity.username,
      authMode: 'password',
      sealedCredential: sealed,
    });
    await policies.saveActionPolicy({
      tenantId: owner.tenantId,
      updatedBy: owner.userId,
      expectedVersion: 0,
      input: {
        scopeType: 'project',
        scopeId: '764',
        automaticExecutionEnabled: true,
        humanReviewThreshold: 16,
        financialWeight: 3,
        factorWeights: {
          risk: 1,
          urgency: 1,
          importance: 1,
          sensitivity: 1,
          exposure: 1,
          contact: 1,
          delayImpact: 1,
          legalReputation: 1,
        },
        amountPoints: { A0: 0, A1: 2, A2: 4 },
        mandatoryApproval: false,
        mandatoryReporting: true,
      },
    });
  });
  await conversations.collection.insertOne({
    tenantId: owner.tenantId,
    user: owner.userId,
    conversationId: 'conversation',
  });
  await messages.collection.insertOne({
    tenantId: owner.tenantId,
    user: owner.userId,
    conversationId: 'conversation',
    messageId: 'human',
    text: 'Send the requested test greeting.',
    isCreatedByUser: true,
    unfinished: false,
    error: false,
    isTemporary: false,
    createdAt: new Date(),
  });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await manager.destroy();
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});

async function setup(
  revokeBeforeRedeem = false,
  sharedConversation = false,
  projectId: string | null = 'project',
) {
  let delivered = 0;
  let drafted = 0;
  let groupAllowed = true;
  let failure: unknown;
  const fetchProvider = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (target, init = {}) => {
      const url = new URL(String(target));
      const action = url.searchParams.get('_action');
      if (action === 'plugin.riverchat_identity')
        return new Response(JSON.stringify(identity), {
          headers: { 'content-type': 'application/json' },
        });
      if (action === 'plugin.riverchat_read_token')
        return new Response('{"token":"abcdefghijklmnop"}', {
          headers: { 'content-type': 'application/json' },
        });
      if (action === 'plugin.riverchat_send') {
        if (revokeBeforeRedeem) groupAllowed = false;
        const body = JSON.parse(String(init.body));
        const headers = new Headers(init.headers);
        const cookie = headers.get('cookie');
        const grant = headers.get('x-riverchat-send-grant');
        if (!cookie || !grant) throw new Error('Missing synthetic provider bindings');
        const consumed = await sender.sendBridge.consume(grant, {
          operationId: body.operationId,
          mimeHash: createHash('sha256').update(Buffer.from(body.mime, 'base64')).digest('hex'),
          sessionHash: createHash('sha256').update(cookie).digest('hex'),
          envelopeHash: createHash('sha256')
            .update(JSON.stringify([body.from, body.recipients]))
            .digest('hex'),
        });
        if (!consumed) return new Response('{}', { status: 403 });
        delivered += 1;
        return new Response(
          '{"accepted":true,"sent":{"folder":"INBOX.Sent","uid":"64","uidValidity":"991"}}',
          {
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      if (
        action === 'plugin.riverchat_draft_create' ||
        action === 'plugin.riverchat_draft_update'
      ) {
        if (revokeBeforeRedeem) groupAllowed = false;
        const body = JSON.parse(String(init.body));
        const headers = new Headers(init.headers);
        const cookie = headers.get('cookie');
        const grant = headers.get('x-riverchat-draft-grant');
        if (!cookie || !grant) throw new Error('Missing synthetic draft bindings');
        const consumed = await sender.draftBridge.consume(grant, {
          operation: action === 'plugin.riverchat_draft_create' ? 'create' : 'update',
          mimeHash: createHash('sha256').update(Buffer.from(body.mime, 'base64')).digest('hex'),
          sessionHash: createHash('sha256').update(cookie).digest('hex'),
          ...(body.previous && { previous: body.previous }),
        });
        if (!consumed) return new Response('{}', { status: 403 });
        drafted += 1;
        return new Response(JSON.stringify({ uid: 40 + drafted, uidValidity: 20 }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (init.method === 'POST')
        return new Response(null, {
          status: 302,
          headers: {
            location: '/?_task=mail',
            'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
          },
        });
      return new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
          },
        },
      );
    });
  const host = createPrivateEmailHostOptions({
    roundcubeUrl: 'https://roundcube.example.test/',
    credentialKey: key.toString('base64url'),
    signInBridgeKey: Buffer.alloc(32, 9).toString('base64url'),
    runAsOwner,
    privateMailboxes: mailboxes,
    getConversation: async () => ({
      ...owner,
      user: owner.userId,
      conversationId: 'conversation',
      chatProjectId: projectId,
      privateEmailProtected: true,
      workspaceRole: null,
    }),
    hasConversationShare: async () => sharedConversation,
    newMailboxId: () => mailboxId,
    requireCsrf: (_req, _res, next) => next(),
    reportConnectFailure: () => undefined,
  });
  if (!host) throw new Error('Synthetic host missing');
  const sender = createPrivateEmailSender({
    host,
    baseUrl: 'https://roundcube.example.test/',
    fetch: globalThis.fetch,
    journal: createPrivateEmailSendJournal(db.connection),
    drafts: createPrivateDraftJournal(db.connection),
    approvals: createPrivateEmailApprovalStore(db.connection),
    policies,
    generation: manager,
    sources,
    runAsOwner,
    fileLookup: async (scope, ref) => {
      if (
        scope.userId !== owner.userId ||
        scope.tenantId !== owner.tenantId ||
        ref.fileId !== 'file-a' ||
        ref.version !== 'v1'
      )
        return null;
      return {
        ...ref,
        filename: 'brief.txt',
        contentType: 'text/plain',
        bytes: 3,
        storage: { source: 'synthetic-storage', filepath: 'synthetic://brief' },
      };
    },
    openStorage: async () => Readable.from([Buffer.from('abc')]),
    loadConfig: async () => {
      throw new Error('No file was requested');
    },
    resolveGroup: async (scope) =>
      groupAllowed &&
      scope.userId === owner.userId &&
      scope.tenantId === owner.tenantId &&
      scope.sessionId === sessionId
        ? '764'
        : null,
  });
  const job = await runAsOwner(owner, () =>
    manager.createJob('conversation', owner.userId, 'conversation', {
      initialMetadata: { responseMessageId: 'response' },
    }),
  );
  const app = express();
  app.use(express.json());
  app.post(['/send', '/draft'], (req, res, next) => {
    void runAsOwner(owner, async () => {
      const userId = req.get('x-test-user') ?? owner.userId;
      const tenantId = req.get('x-test-tenant') ?? owner.tenantId;
      Object.assign(req, { user: { id: userId, tenantId } });
      const actor = {
        ...owner,
        tenantId,
        userId,
        sessionId,
        surface: 'ai' as const,
        projectId,
        conversationId: 'conversation',
      };
      const allowed = async () => userId === owner.userId && tenantId === owner.tenantId;
      const readPort = {
        maxResponseBytes: 4096,
        authorizeRead: async () => {
          if (!(await allowed())) throw new Error('Denied synthetic PMS identity');
        },
        canUseContext: allowed,
        protectConversation: allowed,
        read: async () => {
          throw new Error('Not read in this fixture');
        },
        resolveContext: async () => ({ actor, mailboxId }),
      };
      if (req.path === '/draft') {
        const { authorizeCreate, authorizeUpdate, resolveScope, ...draftService } =
          sender.draftRequest;
        const draftPort = createPrivateEmailDraftRequestPort({
          ...draftService,
          readPort,
          authorizeCreate: () => authorizeCreate(req),
          authorizeUpdate: authorizeUpdate ? () => authorizeUpdate(req) : undefined,
          resolveScope: (...args) => resolveScope(req, ...args),
        });
        const capabilities = createPrivateEmailCapabilities({
          port: readPort,
          draftPort,
          projectId,
          conversationId: 'conversation',
          groupId: '764',
          maxResultChars: 4096,
          isGroupAllowed: async ({ groupId }) => groupId === '764' && (await allowed()),
        });
        const tool = capabilities.tools.find((item) => item.name === 'leaf_private_email_draft');
        if (!tool) throw new Error('Draft MCP tool missing');
        const result = await tool.invoke(
          {
            type: 'tool_call',
            id: req.body.callId,
            name: tool.name,
            args: {
              operation: req.body.operation ?? 'create',
              to: ['customer@example.test'],
              cc: [],
              subject: 'Synthetic draft',
              text: req.body.text ?? 'Synthetic content only.',
              ...(req.body.attachments && { attachments: req.body.attachments }),
              ...(req.body.previous && { previous: req.body.previous }),
            },
          },
          {
            configurable: {
              [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify([
                'response',
                job.createdAt,
              ]),
            },
          },
        );
        res.json({ content: result.content, status: result.status });
        return;
      }
      bindActionTurn(res, {
        userId,
        conversationId: 'conversation',
        instructionMessageId: 'human',
        assistantMessageId: 'response',
      });
      bindActionPersistence(
        res,
        Promise.resolve({
          message: {
            user: userId,
            conversationId: 'conversation',
            messageId: 'human',
            isCreatedByUser: true,
          },
        }),
      );
      const port = sender.sendRequest(req, readPort, {
        projectId,
        conversationId: 'conversation',
        response: res,
        assessContent: async () => ({
          quotation: req.body.subject === 'Quotation' ? 'yes' : 'no',
          factors: {
            risk: 0,
            urgency: 0,
            importance: 0,
            sensitivity: 0,
            financialLevel: 0,
            exposure: 0,
            contact: 0,
            amount: 'A0',
            delayImpact: 0,
            legalReputation: 0,
          },
        }),
      });
      if (!port) throw new Error('Synthetic port missing');
      const baseInput = {
        action: 'send' as const,
        to: ['customer@example.test'],
        cc: [],
        bcc: [],
        subject: req.body.subject,
        text: 'Synthetic test only.',
        attachments: [],
      };
      const toolInput =
        req.body.action === 'forward'
          ? {
              ...baseInput,
              action: 'forward' as const,
              sourceMessage: { folder: 'INBOX', uid: 1, uidValidity: 2 },
            }
          : baseInput;
      if (await allowed()) {
        await port.authorize();
        const generation = {
          userId,
          tenantId: owner.tenantId,
          generationTenantId: owner.tenantId,
          conversationId: 'conversation',
          runEpoch: job.createdAt,
          assistantMessageId: 'response',
        };
        const hooks = mergeActionApprovalHooks(res, [], generation);
        if (req.body.approve === true) {
          if (!hooks?.[0]) throw new Error('Native review hook missing');
          const review = await hooks[0].hook(
            {
              hook_event_name: 'PreToolUse',
              runId: 'synthetic-native-run',
              toolName: privateEmailSendActionToolName,
              toolInput,
              toolUseId: req.body.callId,
            },
            new AbortController().signal,
          );
          expect(review).toMatchObject({ decision: 'ask' });
          await bindConsumedActionApprovals(
            res,
            {
              ...generation,
              claimWon: true,
              providerExecutionId: 'native-provider-run',
              pendingAction: {
                actionId: 'native-review',
                streamId: 'conversation',
                conversationId: 'conversation',
                responseMessageId: 'response',
                createdAt: job.createdAt,
                payload: {
                  type: 'tool_approval',
                  action_requests: [
                    {
                      tool_call_id: req.body.callId,
                      name: privateEmailSendActionToolName,
                      arguments: toolInput,
                    },
                  ],
                  review_configs: [
                    {
                      tool_call_id: req.body.callId,
                      action_name: privateEmailSendActionToolName,
                      allowed_decisions: ['approve', 'reject', 'edit'],
                    },
                  ],
                },
              },
              decisions: { [req.body.callId]: { type: 'approve' } },
            },
            async () => ({
              userId,
              tenantId: owner.tenantId,
              streamId: 'conversation',
              conversationId: 'conversation',
              status: 'running',
              createdAt: job.createdAt,
              lastActiveAt: job.createdAt,
              responseMessageId: 'response',
              providerExecutionId: 'native-provider-run',
            }),
          );
        }
      }
      const execution = {
        configurable: {
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', job.createdAt]),
        },
      };
      if (req.body.viaMcp === true) {
        const capabilities = createPrivateEmailCapabilities({
          port: readPort,
          sendPort: port,
          projectId,
          conversationId: 'conversation',
          groupId: '123',
          maxResultChars: 4096,
          isGroupAllowed: async ({ groupId }) => groupId === '123' && (await allowed()),
        });
        if (await allowed()) {
          const descriptor = await capabilities.resolvers.get(privateEmailSendCapabilityId)?.(
            '123',
          );
          expect(descriptor?.tool).toBe('leaf_private_email_send');
        }
        const tool = capabilities.tools.find((item) => item.name === 'leaf_private_email_send');
        if (!tool) throw new Error('MCP send tool missing');
        const result = await tool.invoke(
          {
            type: 'tool_call',
            id: req.body.callId,
            name: tool.name,
            args: toolInput,
          },
          execution,
        );
        res.json({ content: result.content, status: result.status });
        return;
      }
      const result = await port.send(
        toolInput,
        {
          toolCall: { id: req.body.callId },
          ...execution,
        },
        new AbortController().signal,
      );
      res.json(result);
    }).catch((error) => {
      failure = error;
      next(error);
    });
  });
  return {
    app,
    fetchProvider,
    count: () => delivered,
    draftCount: () => drafted,
    error: () => failure,
  };
}

it('creates and modifies owner drafts through real MCP and durable grants without duplicate APPEND', async () => {
  const f = await setup();
  const create = { callId: 'draft-create' };
  const first = await request(f.app).post('/draft').send(create).expect(200);
  expect(JSON.stringify(first.body)).toContain('41');
  await request(f.app).post('/draft').send(create).expect(200, first.body);
  expect(f.draftCount()).toBe(1);
  const update = {
    callId: 'draft-update',
    operation: 'update',
    previous: { uid: 41, uidValidity: 20 },
    text: 'Updated synthetic content.',
  };
  const changed = await request(f.app).post('/draft').send(update).expect(200);
  expect(JSON.stringify(changed.body)).toContain('42');
  await request(f.app).post('/draft').send(update).expect(200, changed.body);
  expect(f.draftCount()).toBe(2);
  expect(f.count()).toBe(0);
});

it('denies draft writes from another account or tenant before contacting Roundcube', async () => {
  const f = await setup();
  for (const header of ['x-test-user', 'x-test-tenant']) {
    const response = await request(f.app)
      .post('/draft')
      .set(header, 'another-identity')
      .send({ callId: 'foreign-draft' })
      .expect(200);
    expect(response.body.content).toBe('EMAIL_DRAFT_ACCESS_DENIED');
  }
  expect(f.draftCount()).toBe(0);
  expect(f.fetchProvider).not.toHaveBeenCalled();
});

it('rechecks revocation before consuming a draft grant and never repeats an uncertain APPEND', async () => {
  const f = await setup(true);
  const denied = await request(f.app).post('/draft').send({ callId: 'revoked-draft' }).expect(200);
  expect(JSON.stringify(denied.body)).toContain('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
  await request(f.app).post('/draft').send({ callId: 'revoked-draft' }).expect(200);
  expect(f.draftCount()).toBe(0);
  expect(f.count()).toBe(0);
});

it('rejects a shared conversation even when the mailbox owner and Project still match', async () => {
  const f = await setup(false, true);
  const denied = await request(f.app).post('/draft').send({ callId: 'shared-draft' }).expect(200);
  expect(denied.body.content).toBe('EMAIL_DRAFT_ACCESS_DENIED');
  expect(f.fetchProvider).not.toHaveBeenCalled();
  expect(f.draftCount()).toBe(0);
});

it('revalidates attachment manifests and consumes the bound grant through the real draft MCP', async () => {
  const f = await setup();
  const input = { callId: 'attached-draft', attachments: [{ fileId: 'file-a', version: 'v1' }] };
  const created = await request(f.app).post('/draft').send(input).expect(200);
  expect(JSON.stringify(created.body)).toContain('41');
  await request(f.app).post('/draft').send(input).expect(200, created.body);
  expect(f.draftCount()).toBe(1);
  const dispatch = f.fetchProvider.mock.calls.find(([target]) =>
    String(target).includes('plugin.riverchat_draft_create'),
  );
  const body = JSON.parse(String(dispatch?.[1]?.body));
  const mime = Buffer.from(body.mime, 'base64').toString('utf8');
  expect(mime).toContain('brief.txt');
  expect(mime).toContain('YWJj');
});

it('composes real journal, credentials, generation, grant and policy; a retry cannot send twice', async () => {
  const f = await setup();
  const first = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'first' });
  if (f.error()) throw f.error();
  expect(first.body).toEqual(expectedSent);
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'retry' });
  expect(retry.body).toEqual(expectedSent);
  expect(f.count()).toBe(1);
});

it('denies another account or tenant and does not dispatch a quotation without the native approval receipt', async () => {
  const f = await setup();
  const other = await request(f.app)
    .post('/send')
    .set('x-test-user', 'another-user')
    .send({ subject: 'Hello', callId: 'other' });
  expect(other.body).toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
  const otherTenant = await request(f.app)
    .post('/send')
    .set('x-test-tenant', 'another-tenant')
    .send({ subject: 'Hello', callId: 'other-tenant' });
  expect(otherTenant.body).toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
  const quote = await request(f.app).post('/send').send({ subject: 'Quotation', callId: 'quote' });
  if (f.error()) throw f.error();
  expect(quote.body).toEqual({ ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' });
  expect(f.count()).toBe(0);
  expect(f.fetchProvider).not.toHaveBeenCalled();
});

it('rejects unsupported forwarding before contacting the provider instead of omitting the source contents', async () => {
  const f = await setup();
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Forward', callId: 'forward', action: 'forward' });
  if (f.error()) throw f.error();
  expect(result.body).toEqual({ ok: false, code: 'EMAIL_SEND_FORWARD_UNAVAILABLE' });
  expect(f.count()).toBe(0);
  expect(f.fetchProvider).not.toHaveBeenCalled();
});

it('dispatches a quotation only after the native approval is persisted and consumed, and never resends it', async () => {
  const f = await setup();
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'quote-approved', approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual(expectedSent);
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'quote-retry' });
  if (f.error()) throw f.error();
  expect(retry.body).toEqual(expectedSent);
  expect(f.count()).toBe(1);
  const receipt = await db.connection.db?.collection('private_email_send_approvals').findOne({});
  expect(receipt?.consumed).toBe(true);
});

it('rechecks revocation at grant redemption before the synthetic SMTP side effect', async () => {
  const f = await setup(true);
  const first = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'revoked' });
  if (f.error()) throw f.error();
  expect(first.body).toEqual({ ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
  expect(f.count()).toBe(0);
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'revoked-retry' });
  expect(retry.body).toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
  expect(f.count()).toBe(0);
});

it('uses Hub-discovered MCP send for greetings and rejects another account without dispatch', async () => {
  const f = await setup();
  const other = await request(f.app)
    .post('/send')
    .set('x-test-user', 'another-user')
    .send({ subject: 'Hello', callId: 'mcp-other', viaMcp: true });
  expect(other.body).toEqual({ content: 'EMAIL_SEND_ACCESS_DENIED', status: 'error' });
  expect(f.count()).toBe(0);
  for (const callId of ['mcp-greeting', 'mcp-greeting-retry']) {
    const result = await request(f.app)
      .post('/send')
      .send({ subject: 'Merry Christmas', callId, viaMcp: true });
    if (f.error()) throw f.error();
    expect(result.body).toEqual({ content: expectedMcpSuccess, status: 'success' });
  }
  expect(f.count()).toBe(1);
});

it('keeps native quotation approval and durable no-resend through Hub-discovered MCP', async () => {
  const f = await setup();
  const pending = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote', viaMcp: true });
  if (f.error()) throw f.error();
  expect(pending.body).toEqual({ content: 'EMAIL_SEND_APPROVAL_REQUIRED', status: 'error' });
  expect(f.count()).toBe(0);
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote-approved', viaMcp: true, approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual({ content: expectedMcpSuccess, status: 'success' });
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote-retry', viaMcp: true });
  if (f.error()) throw f.error();
  expect(retry.body).toEqual({ content: expectedMcpSuccess, status: 'success' });
  expect(f.count()).toBe(1);
  const receipt = await db.connection.db?.collection('private_email_send_approvals').findOne({});
  expect(receipt?.consumed).toBe(true);
});

it('supports no-chat-folder draft create/update and approved send with durable single dispatch', async () => {
  const f = await setup(false, false, null);
  const first = await request(f.app)
    .post('/draft')
    .send({ callId: 'no-folder-create' })
    .expect(200);
  expect(JSON.stringify(first.body)).toContain('41');
  await request(f.app)
    .post('/draft')
    .send({
      callId: 'no-folder-update',
      operation: 'update',
      previous: { uid: 41, uidValidity: 20 },
      text: 'Updated synthetic private draft.',
    })
    .expect(200);
  expect(f.draftCount()).toBe(2);
  const unapproved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-quote' });
  if (f.error()) throw f.error();
  expect(unapproved.body).toEqual({ ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' });
  expect(f.count()).toBe(0);
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-approved', approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual(expectedSent);
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-retry' });
  expect(retry.body).toEqual(expectedSent);
  expect(f.count()).toBe(1);
});

it('denies no-chat-folder sends when the separately authorized Group is revoked before grant consumption', async () => {
  const f = await setup(true, false, null);
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'no-folder-revoke' });
  if (f.error()) throw f.error();
  expect(result.body.ok).toBe(false);
  expect(f.count()).toBe(0);
});
