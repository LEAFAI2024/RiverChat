import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { parsePrivateEmailSentResult, privateEmailSentPreviewUrl } from 'librechat-data-provider';
import {
  tenantStorage,
  createPrivateMailboxMethods,
  createPrivateEmailSendJournal,
  createPrivateDraftJournal,
  createPrivateDraftReadGrantStore,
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
import { installRequestCapabilityScope } from '../capabilities/request';
import { createPrivateEmailDraftPreviewRouter } from './draftPreview';
import { createPrivateEmailDraftRequestPort } from './draftRequest';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateDraftReadBridge } from './draftReadBridge';
import { createPrivateEmailHostOptions } from './hostOptions';
import { sealPrivateEmailBundle } from './credentialBundle';
import { buildPrivateDraftMime } from './draftMime';
import { createPrivateEmailSender } from './sender';

const db = new mongoose.Mongoose();
const owner = { tenantId: 'synthetic-email-tenant', userId: '111111111111111111111111' };
const mailboxId = '0123456789abcdef01234567';
const sessionId = 'a'.repeat(64);
const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const key = Buffer.alloc(32, 8);
const previewMime = buildPrivateDraftMime({
  from: identity.username,
  to: ['test@example.test'],
  cc: [],
  subject: '測試草稿與附件',
  text: '合成測試草稿',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attachments: [
    {
      filename: 'test.txt',
      contentType: 'text/plain',
      content: Buffer.from('PRIVATE_ATTACHMENT_BYTES'),
    },
  ],
});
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
  sentCopy?: { folder: string; uid: string; uidValidity: string },
  afterApproval?: () => Promise<void>,
  manual = false,
  background = true,
  assessmentGate?: Promise<void>,
) {
  let delivered = 0;
  let switchModeBeforeRedeem = false;
  const assessedRecipients: string[][] = [];
  let drafted = 0;
  let draftReads = 0;
  let groupAllowed = true;
  const journal = createPrivateEmailSendJournal(db.connection);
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
      if (action === 'plugin.riverchat_draft_read') {
        if (revokeBeforeRedeem) groupAllowed = false;
        const headers = new Headers(init.headers);
        const cookie = headers.get('cookie');
        const grant = headers.get('x-riverchat-draft-read-grant');
        if (!cookie || !grant || !sender.draftReadBridge)
          throw new Error('Draft read binding missing');
        const path = '/api/auth/leaf/email/private/drafts/read/redeem';
        const raw = JSON.stringify({
          grant,
          sessionHash: createHash('sha256').update(cookie).digest('hex'),
          identity: JSON.parse(String(init.body)),
        });
        const time = String(Math.floor(Date.now() / 1000));
        const key = Buffer.from(
          hkdfSync(
            'sha256',
            sender.draftReadBridge.bridgeKey,
            '',
            'leaf-email-draft-read-bridge-v1/hmac',
            32,
          ),
        );
        const signature = createHmac('sha256', key)
          .update(`POST\n${path}\n${time}\n${createHash('sha256').update(raw).digest('hex')}`)
          .digest('hex');
        const callback = express().use(path, createPrivateDraftReadBridge(sender.draftReadBridge));
        const redeem = () =>
          request(callback)
            .post(path)
            .type('json')
            .set('X-Roundcube-Bridge-Timestamp', time)
            .set('X-Roundcube-Bridge-Signature', signature)
            .send(raw);
        if ((await redeem()).status !== 204) return new Response('{}', { status: 403 });
        expect((await redeem()).status).toBe(403);
        draftReads += 1;
        const mime = previewMime;
        return Response.json({
          mime: mime.toString('base64'),
          sha256: createHash('sha256').update(mime).digest('hex'),
        });
      }
      if (action === 'plugin.riverchat_send') {
        if (revokeBeforeRedeem) groupAllowed = false;
        if (switchModeBeforeRedeem) {
          await runAsOwner(owner, () =>
            mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'),
          );
        }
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
          JSON.stringify({ accepted: true, ...(sentCopy && { sent: sentCopy }) }),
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
        return new Response(
          JSON.stringify({ uid: 40 + drafted, uidValidity: 20, folder: 'Drafts' }),
          {
            headers: { 'content-type': 'application/json' },
          },
        );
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
    privateMailboxes: { ...mailboxes, withReviewFence: async (_owner, operation) => operation() },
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
    journal,
    drafts: createPrivateDraftJournal(db.connection),
    draftReadGrants: createPrivateDraftReadGrantStore(db.connection),
    approvals: createPrivateEmailApprovalStore(db.connection),
    policies,
    generation: manager,
    sources,
    ...(manual && {
      authorizeManualDraftActor: async (scope) =>
        scope.userId === owner.userId &&
        scope.tenantId === owner.tenantId &&
        scope.sessionId === sessionId,
      manualDraft: { reviewLifetimeMs: 60_000 },
    }),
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
      initialMetadata: {
        responseMessageId: 'response',
        ...(background && { scheduleId: 'synthetic-schedule' }),
      },
    }),
  );
  const app = express();
  app.use(
    '/preview',
    createPrivateEmailDraftPreviewRouter({
      requireAuth: (_req, _res, next) => next(),
      requireCsrf: (_req, _res, next) => next(),
      resolveActor: async (req) => ({
        ...owner,
        userId: req.get('x-test-user') ?? owner.userId,
        sessionId,
        projectId: null,
        surface: 'human',
      }),
      authorize: async () => undefined,
      source: sender.draftSource!,
    }),
  );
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
        resolveAuthContext: async () => ({
          tenantId,
          riverUserId: userId,
          leafUserId: 'synthetic-leaf-user',
          sessionId,
        }),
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
        const draftScope = installRequestCapabilityScope({}, () => undefined);
        const capabilities = createPrivateEmailCapabilities({
          port: readPort,
          draftPort,
          projectId,
          conversationId: 'conversation',
          groupId: '764',
          maxResultChars: 4096,
          resolvers: draftScope.resolvers,
          outbound: draftScope.outbound,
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
        assessContent: async (candidate) => {
          assessedRecipients.push([...candidate.to]);
          await assessmentGate;
          if (req.body.unscorable === true) throw new Error('Synthetic classifier unavailable');
          return {
            factors: {
              risk: req.body.highRisk === true ? 20 : 0,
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
          };
        },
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
        if (req.body.approve === true || req.body.prepareReview === true) {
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
          if (req.body.prepareReview === true && req.body.dispatch !== true) {
            res.json(review);
            return;
          }
          if (req.body.prepareReview === true && review.decision !== 'allow') {
            res.json(review);
            return;
          }
          if (req.body.approve === true) {
            expect(review).toMatchObject({ decision: 'ask' });
            if (req.body.reviewReason) {
              expect(review.reason).toContain(req.body.reviewReason);
            }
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
                decisions: {
                  [req.body.callId]: req.body.editRecipient
                    ? { type: 'edit', updatedInput: { ...toolInput, to: [req.body.editRecipient] } }
                    : { type: 'approve' },
                },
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
            await afterApproval?.();
          }
        }
      }
      const execution = {
        configurable: {
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', job.createdAt]),
        },
      };
      const capabilityScope = installRequestCapabilityScope({}, () => undefined);
      const capabilities = createPrivateEmailCapabilities({
        port: readPort,
        sendPort: port,
        projectId,
        conversationId: 'conversation',
        groupId: '123',
        maxResultChars: 4096,
        isGroupAllowed: async ({ groupId }) => groupId === '123' && (await allowed()),
        resolvers: capabilityScope.resolvers,
        outbound: capabilityScope.outbound,
      });
      if (req.body.viaMcp === true) {
        if (await allowed()) {
          const descriptor = await capabilities.resolvers.get(privateEmailSendCapabilityId)?.(
            '123',
          );
          expect(descriptor).toMatchObject({
            id: privateEmailSendCapabilityId,
            source: 'private-email:mcp',
          });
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
        req.body.editRecipient ? { ...toolInput, to: [req.body.editRecipient] } : toolInput,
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
    sender,
    fetchProvider,
    revokeDuringEvidenceRead: () => {
      const readEvidence = journal.readSentEvidence;
      jest.spyOn(journal, 'readSentEvidence').mockImplementationOnce(async (reservation) => {
        const evidence = await readEvidence(reservation);
        groupAllowed = false;
        return evidence;
      });
    },
    count: () => delivered,
    requireReviewBeforeRedeem: () => {
      switchModeBeforeRedeem = true;
    },
    assessedRecipients,
    draftCount: () => drafted,
    draftReadCount: () => draftReads,
    draftSource: sender.draftSource!,
    error: () => failure,
  };
}

it('issues and consumes a draft read grant for the owner, rejecting replay and a different owner', async () => {
  const f = await setup();
  const actor = {
    ...owner,
    sessionId,
    projectId: 'project',
    conversationId: 'conversation',
    surface: 'ai' as const,
  };
  const draft = { mailboxId, mailboxRevision: 1, folder: 'Drafts', uid: 41, uidValidity: 20 };
  await expect(
    f.draftSource.read({ ...actor, userId: '222222222222222222222222' }, draft),
  ).resolves.toMatchObject({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
  expect(f.fetchProvider).not.toHaveBeenCalled();
  await expect(f.draftSource.read(actor, draft)).resolves.toMatchObject({
    ok: true,
    source: { ...draft, tenantId: owner.tenantId, ownerUserId: owner.userId },
    mime: previewMime,
  });
  expect(f.draftReadCount()).toBe(1);
});

it('previews only the owner’s Roundcube draft text without exposing attachment bytes', async () => {
  const f = await setup();
  const input = {
    mailboxId,
    mailboxRevision: 1,
    folder: 'Drafts',
    uid: 41,
    uidValidity: 20,
    projectId: 'project',
    conversationId: 'conversation',
  };
  await request(f.app)
    .post('/preview')
    .set('x-test-user', '222222222222222222222222')
    .send(input)
    .expect(403);
  expect(f.fetchProvider).not.toHaveBeenCalled();
  const preview = await request(f.app).post('/preview').send(input).expect(200);
  expect(preview.body).toEqual({
    subject: '測試草稿與附件',
    text: '合成測試草稿',
    to: 'test@example.test',
    cc: '',
    revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    attachments: [
      {
        filename: 'test.txt',
        contentType: 'text/plain',
        size: Buffer.byteLength('PRIVATE_ATTACHMENT_BYTES'),
      },
    ],
  });
  expect(f.draftReadCount()).toBe(1);
});

it('refuses to return draft bytes if Project access is revoked between issue and redeem', async () => {
  const f = await setup(true);
  const actor = {
    ...owner,
    sessionId,
    projectId: 'project',
    conversationId: 'conversation',
    surface: 'ai' as const,
  };
  const draft = { mailboxId, mailboxRevision: 1, folder: 'Drafts', uid: 41, uidValidity: 20 };
  await expect(f.draftSource.read(actor, draft)).rejects.toThrow('EMAIL_DRAFT_READ_UNAVAILABLE');
  expect(f.draftReadCount()).toBe(0);
});

it('creates and modifies owner drafts through real MCP and durable grants without duplicate APPEND', async () => {
  const f = await setup();
  const create = { callId: 'draft-create' };
  const first = await request(f.app).post('/draft').send(create).expect(200);
  expect(JSON.stringify(first.body)).toContain('41');
  expect(JSON.stringify(first.body)).toContain('mailboxRevision');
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

it('returns the same authorized Sent reference after acceptance and on retry without dispatching again', async () => {
  const sent = { folder: 'Sent', uid: '42', uidValidity: '12' };
  const f = await setup(false, false, 'project', sent);
  const first = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'first' });
  if (f.error()) throw f.error();
  expect(first.body).toEqual({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
    sent: { ...sent, mailboxId, mailboxRevision: 1 },
  });
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'retry' });
  expect(retry.body).toEqual({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
    sent: { ...sent, mailboxId, mailboxRevision: 1 },
  });
  const other = await request(f.app)
    .post('/send')
    .set('x-test-user', 'another-user')
    .send({ subject: 'Merry Christmas', callId: 'other' });
  expect(other.body).toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
  expect(f.count()).toBe(1);
});

it('scores and automatically sends a low-risk message explicitly requested in the current chat', async () => {
  const f = await setup(false, false, 'project', undefined, undefined, false, false);
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Thanks for visiting', callId: 'chat-authorized' });
  if (f.error()) throw f.error();
  expect(result.body).toMatchObject({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
  });
  expect(f.assessedRecipients).toEqual([['customer@example.test']]);
  expect(f.count()).toBe(1);
});

it('holds an explicitly requested high-risk email for user review', async () => {
  const f = await setup(false, false, 'project', undefined, undefined, false, false);
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Sensitive terms', callId: 'chat-high-risk', highRisk: true });
  if (f.error()) throw f.error();
  expect(result.body).toMatchObject({ ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' });
  expect(f.assessedRecipients).toEqual([['customer@example.test']]);
  expect(f.count()).toBe(0);
});

it.each([undefined, 'edited@example.test'])(
  'dispatches a high-risk proposal once after native approval (edited recipient: %s)',
  async (editRecipient) => {
    const f = await setup(false, false, 'project', undefined, undefined, false, false);
    const result = await request(f.app).post('/send').send({
      subject: 'Synthetic sensitive terms',
      callId: 'high-risk-native-review',
      highRisk: true,
      approve: true,
      editRecipient,
      reviewReason: 'CRS_SCORE_ABOVE_THRESHOLD',
    });
    if (f.error()) throw f.error();
    expect(result.body).toMatchObject({ ok: true, status: 'sent' });
    expect(f.assessedRecipients).toEqual([['customer@example.test']]);
    expect(f.count()).toBe(1);
  },
);

it.each([false, true])(
  'reuses a persisted CRS assessment across separate requests (high risk: %s)',
  async (highRisk) => {
    const f = await setup(false, false, 'project', undefined, undefined, false, false);
    const input = {
      subject: 'Synthetic follow-up',
      callId: 'persisted-assessment-retry',
      prepareReview: true,
      highRisk,
    };
    const first = await request(f.app).post('/send').send(input);
    if (f.error()) throw f.error();
    expect(first.body).toMatchObject({ decision: highRisk ? 'ask' : 'allow' });
    if (highRisk) expect(first.body.reason).toContain('review threshold 16');
    expect(f.count()).toBe(0);

    const replay = await request(f.app).post('/send').send(input);
    if (f.error()) throw f.error();
    expect(replay.body).toEqual(first.body);
    expect(f.assessedRecipients).toHaveLength(1);
    expect(f.count()).toBe(0);

    const changed = await request(f.app)
      .post('/send')
      .send({ ...input, subject: 'A changed proposal' });
    if (f.error()) throw f.error();
    expect(changed.body).toMatchObject({
      decision: 'deny',
      reason: 'EMAIL_APPROVAL_REVIEW_CONFLICT',
    });
    expect(f.assessedRecipients).toHaveLength(1);

    if (highRisk) {
      const approved = await request(f.app)
        .post('/send')
        .send({ ...input, prepareReview: false, approve: true });
      if (f.error()) throw f.error();
      expect(approved.body).toMatchObject({
        status: 'sent',
        report: { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', threshold: 16 },
      });
    } else {
      for (let attempt = 0; attempt < 2; attempt++) {
        const sent = await request(f.app)
          .post('/send')
          .send({ ...input, dispatch: true });
        if (f.error()) throw f.error();
        expect(sent.body).toMatchObject({
          status: 'sent',
          report: { score: 0, threshold: 16 },
        });
      }
    }
    expect(f.count()).toBe(1);
    expect(f.assessedRecipients).toHaveLength(1);
  },
);

it.each([false, true])(
  'scores concurrent cross-request retries once and returns the same %s-risk result',
  async (highRisk) => {
    let releaseAssessment!: () => void;
    const assessmentGate = new Promise<void>((resolve) => {
      releaseAssessment = resolve;
    });
    const f = await setup(
      false,
      false,
      'project',
      undefined,
      undefined,
      false,
      false,
      assessmentGate,
    );
    const input = {
      subject: 'Synthetic concurrent proposal',
      callId: `concurrent-score-${highRisk}`,
      prepareReview: true,
      highRisk,
    };
    const firstRequest = request(f.app)
      .post('/send')
      .send(input)
      .then((response) => response);
    try {
      const deadline = Date.now() + 5_000;
      while (f.assessedRecipients.length === 0 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(f.assessedRecipients).toHaveLength(1);
      const secondRequest = request(f.app)
        .post('/send')
        .send(input)
        .then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(f.assessedRecipients).toHaveLength(1);
      releaseAssessment();
      const [first, second] = await Promise.all([firstRequest, secondRequest]);
      if (f.error()) throw f.error();
      expect(second.body).toEqual(first.body);
      expect(first.body.decision).toBe(highRisk ? 'ask' : 'allow');
      if (highRisk) expect(first.body.reason).toContain('review threshold 16');
      expect(f.assessedRecipients).toHaveLength(1);
      expect(f.count()).toBe(0);
    } finally {
      releaseAssessment();
    }
  },
);

it('does not automatically send a low-risk message when the mailbox owner requires review', async () => {
  const f = await setup();
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'review-mode' });
  if (f.error()) throw f.error();
  expect(result.body).toMatchObject({ ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' });
  expect(f.count()).toBe(0);
});

it('refuses an automatic send when the owner switches to review before grant redemption', async () => {
  const f = await setup();
  f.requireReviewBeforeRedeem();
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Merry Christmas', callId: 'change-mode' });
  if (f.error()) throw f.error();
  expect(result.body.ok).toBe(false);
  expect(f.count()).toBe(0);
});

it.each(['legacy', 'tampered'])(
  'keeps accepted %s sends without inventing CRS evidence',
  async (kind) => {
    const f = await setup();
    const subject = 'Merry Christmas';
    const first = await request(f.app).post('/send').send({ subject, callId: 'initial' });
    expect(first.body.report).toMatchObject({ score: 0, threshold: 16 });
    const journal = db.connection.db?.collection('private_email_send_journal');
    if (!journal) throw new Error('Test database unavailable');
    const update = await journal.updateOne(
      { state: 'sent' },
      kind === 'legacy'
        ? { $unset: { sealedIntent: '' } }
        : { $set: { attemptId: 'wrong-attempt' } },
    );
    expect(update.modifiedCount).toBe(1);
    const retry = await request(f.app)
      .post('/send')
      .send({ subject, callId: 'retry', viaMcp: true });
    expect(retry.body).toEqual({
      content: 'EMAIL_SEND_ACCEPTED\nCRS result unavailable',
      status: 'success',
    });
    expect(f.count()).toBe(1);
  },
);

it('does not disclose persisted CRS or Sent evidence if access is revoked during its read', async () => {
  const f = await setup(false, false, 'project', { folder: 'Sent', uid: '42', uidValidity: '12' });
  const subject = 'Merry Christmas';
  const first = await request(f.app).post('/send').send({ subject, callId: 'initial' });
  expect(first.body).toMatchObject({ status: 'sent', report: { score: 0 }, sent: { uid: '42' } });
  f.revokeDuringEvidenceRead();
  const retry = await request(f.app).post('/send').send({ subject, callId: 'retry' });
  expect(retry.body).toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
  expect(f.count()).toBe(1);
});

it('denies another account or tenant and respects the mailbox review preference', async () => {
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
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const quote = await request(f.app).post('/send').send({ subject: 'Quotation', callId: 'quote' });
  if (f.error()) throw f.error();
  expect(quote.body).toEqual({
    ok: false,
    code: 'EMAIL_SEND_APPROVAL_REQUIRED',
    report: { reasonCode: 'CRS_USER_APPROVAL_REQUIRED', score: 0, threshold: 16 },
  });
  expect(f.count()).toBe(0);
  expect(f.fetchProvider).not.toHaveBeenCalled();
});

it('automatically sends a low-risk quotation under the Project CRS threshold', async () => {
  const f = await setup();
  const result = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'quote-auto' });
  if (f.error()) throw f.error();
  expect(result.body).toEqual({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
  });
  expect(f.count()).toBe(1);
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
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'quote-approved', approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_USER_APPROVAL_REQUIRED', score: 0, threshold: 16 },
  });
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'quote-retry' });
  if (f.error()) throw f.error();
  expect(retry.body).toEqual(approved.body);
  expect(f.count()).toBe(1);
  const receipt = await db.connection.db?.collection('private_email_send_approvals').findOne({});
  expect(receipt?.consumed).toBe(true);
});

it.each([
  { missingPolicy: true, reasonCode: 'CRS_POLICY_REQUIRED' },
  { missingPolicy: false, reasonCode: 'CRS_SCORE_REQUIRED' },
])(
  'sends an unscored email only after native approval and preserves its evidence on retry: %j',
  async ({ missingPolicy, reasonCode }) => {
    if (missingPolicy)
      await db.connection.db?.collection('actionpolicies').deleteMany({
        tenantId: owner.tenantId,
        scopeId: '764',
      });
    const f = await setup(false, false, 'project', {
      folder: 'Sent',
      uid: '42',
      uidValidity: '20',
    });
    const subject = 'Synthetic unscored greeting';
    const pending = await request(f.app).post('/send').send({
      subject,
      callId: 'unscored-pending',
      unscorable: true,
    });
    expect(pending.body).toEqual({
      ok: false,
      code: 'EMAIL_SEND_APPROVAL_REQUIRED',
      report: { reasonCode, ...(!missingPolicy && { threshold: 16 }) },
    });
    expect(f.fetchProvider).not.toHaveBeenCalled();
    const approved = await request(f.app)
      .post('/send')
      .send({
        subject,
        callId: 'unscored-approved',
        approve: true,
        unscorable: true,
        reviewReason: 'CRS could not score this email · ' + reasonCode,
      });
    if (f.error()) throw f.error();
    expect(approved.body).toMatchObject({
      ok: true,
      status: 'sent',
      report: { reasonCode },
      sent: { folder: 'Sent', uid: '42', uidValidity: '20' },
    });
    expect(approved.body.report).not.toHaveProperty('score');
    if (missingPolicy) expect(approved.body.report).not.toHaveProperty('threshold');
    const retry = await request(f.app).post('/send').send({
      subject,
      callId: 'unscored-retry',
      unscorable: true,
    });
    expect(retry.body).toEqual(approved.body);
    expect(f.count()).toBe(1);
    const storedReview = await db.connection.db
      ?.collection('private_email_send_reviews')
      .findOne({ toolCallId: 'unscored-approved' });
    expect(storedReview?.crsAssessment?.report).toEqual({
      reasonCode,
      ...(reasonCode === 'CRS_SCORE_REQUIRED' && { threshold: 16 }),
    });
    expect(storedReview?.crsAssessment?.report).not.toHaveProperty('score');
    const receipt = await db.connection.db?.collection('private_email_send_approvals').findOne({});
    expect(receipt?.consumed).toBe(true);
    expect(receipt?.policyVersion).toBe(missingPolicy ? null : 1);
  },
);

it('does not dispatch an unscored approval under a newly saved policy', async () => {
  const collection = db.connection.db!.collection('actionpolicies');
  const policyFilter = { tenantId: owner.tenantId, scopeId: '764' };
  const original = await collection.findOneAndDelete(policyFilter);
  if (!original) throw new Error('Synthetic project policy missing');

  const f = await setup(false, false, 'project', undefined, async () => {
    await collection.insertOne(original);
  });
  const result = await request(f.app).post('/send').send({
    subject: 'Synthetic greeting',
    callId: 'changed-policy',
    approve: true,
    reviewReason: 'CRS could not score this email · CRS_POLICY_REQUIRED',
  });
  if (f.error()) throw f.error();
  expect(result.body).toEqual({
    ok: false,
    code: 'EMAIL_SEND_APPROVAL_REQUIRED',
    report: { reasonCode: 'CRS_POLICY_REQUIRED' },
  });
  expect(f.fetchProvider).not.toHaveBeenCalled();
  expect(f.count()).toBe(0);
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
  expect(other.body).toEqual({
    content: 'EMAIL_SEND_ACCESS_DENIED\nCRS result unavailable',
    status: 'error',
  });
  expect(f.count()).toBe(0);
  for (const callId of ['mcp-greeting', 'mcp-greeting-retry']) {
    const result = await request(f.app)
      .post('/send')
      .send({ subject: 'Merry Christmas', callId, viaMcp: true });
    if (f.error()) throw f.error();
    expect(result.body).toEqual({
      content: 'EMAIL_SEND_ACCEPTED\nCRS result: automatic · score 0 · review threshold 16',
      status: 'success',
    });
    expect(result.body.content).not.toContain('CRS_AUTO_EXECUTION_ALLOWED');
  }
  expect(f.count()).toBe(1);
});

it('keeps native quotation approval and durable no-resend through Hub-discovered MCP', async () => {
  const f = await setup();
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const pending = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote', viaMcp: true });
  if (f.error()) throw f.error();
  expect(pending.body).toEqual({
    content:
      'EMAIL_SEND_APPROVAL_REQUIRED\nCRS result: approval required · score 0 · review threshold 16',
    status: 'error',
  });
  expect(f.count()).toBe(0);
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote-approved', viaMcp: true, approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual({
    content: 'EMAIL_SEND_ACCEPTED\nCRS result: approval required · score 0 · review threshold 16',
    status: 'success',
  });
  expect(approved.body.content).not.toContain('EMAIL_SEND_APPROVAL_REQUIRED');
  expect(approved.body.content).not.toContain('EMAIL_SEND_CONFLICT');
  expect(approved.body.content).not.toContain('approval is still required');
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'mcp-quote-retry', viaMcp: true });
  if (f.error()) throw f.error();
  expect(retry.body).toEqual(approved.body);
  expect(f.count()).toBe(1);
  const receipt = await db.connection.db?.collection('private_email_send_approvals').findOne({});
  expect(receipt?.consumed).toBe(true);
});

it('carries a reviewed quotation through Hub send to a private sent preview without resending', async () => {
  const sent = { folder: 'Sent', uid: '42', uidValidity: '12' };
  const f = await setup(false, false, 'project', sent);
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const pending = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'preview-pending', viaMcp: true });
  if (f.error()) throw f.error();
  expect(pending.body).toEqual({
    content:
      'EMAIL_SEND_APPROVAL_REQUIRED\nCRS result: approval required · score 0 · review threshold 16',
    status: 'error',
  });
  expect(f.count()).toBe(0);

  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'preview-approved', viaMcp: true, approve: true });
  if (f.error()) throw f.error();
  expect(approved.body.status).toBe('success');
  expect(approved.body.content).toContain(
    'EMAIL_SEND_ACCEPTED\nCRS result: approval required · score 0 · review threshold 16',
  );
  expect(approved.body.content).not.toContain('EMAIL_SEND_APPROVAL_REQUIRED');
  expect(approved.body.content).not.toContain('approval is still required');
  const preview = parsePrivateEmailSentResult(approved.body.content);
  expect(preview).toEqual({ ...sent, mailboxId, mailboxRevision: 1 });
  expect(privateEmailSentPreviewUrl(preview!)).toMatch(/^\/email#sent=/);

  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'preview-retry', viaMcp: true });
  expect(retry.body).toEqual(approved.body);
  expect(f.count()).toBe(1);
  const other = await request(f.app)
    .post('/send')
    .set('x-test-user', 'another-user')
    .send({ subject: 'Quotation', callId: 'preview-other', viaMcp: true });
  expect(other.body).toEqual({
    content: 'EMAIL_SEND_ACCESS_DENIED\nCRS result unavailable',
    status: 'error',
  });
  expect(f.count()).toBe(1);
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
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const unapproved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-quote' });
  if (f.error()) throw f.error();
  expect(unapproved.body).toEqual({
    ok: false,
    code: 'EMAIL_SEND_APPROVAL_REQUIRED',
    report: { reasonCode: 'CRS_USER_APPROVAL_REQUIRED', score: 0, threshold: 16 },
  });
  expect(f.count()).toBe(0);
  const approved = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-approved', approve: true });
  if (f.error()) throw f.error();
  expect(approved.body).toEqual({
    ok: true,
    status: 'sent',
    report: { reasonCode: 'CRS_USER_APPROVAL_REQUIRED', score: 0, threshold: 16 },
  });
  const retry = await request(f.app)
    .post('/send')
    .send({ subject: 'Quotation', callId: 'no-folder-retry' });
  expect(retry.body).toEqual(approved.body);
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

it('does not rescore a user-edited message after explicit native approval', async () => {
  const f = await setup();
  await runAsOwner(owner, () => mailboxes.writeReviewMode(owner, mailboxId, 'manual_review'));
  const result = await request(f.app).post('/send').send({
    subject: 'Quotation',
    callId: 'edited-recipient',
    approve: true,
    editRecipient: 'edited@example.test',
  });
  if (f.error()) throw f.error();
  expect(result.body).toMatchObject({ ok: true, status: 'sent' });
  expect(f.assessedRecipients).toEqual([['customer@example.test']]);
  expect(f.count()).toBe(1);
});

it('allows a human-reviewed saved draft to send once through the real grant and preserves attachments', async () => {
  const sent = { folder: 'Sent', uid: '91', uidValidity: '20' };
  const f = await setup(false, false, 'project', sent, undefined, true);
  const service = f.sender.manualDraftService;
  expect(service).toBeDefined();
  if (!service) throw new Error('Manual draft service unavailable');
  const draft = {
    mailboxId,
    mailboxRevision: 1,
    folder: 'Drafts',
    uid: 41,
    uidValidity: 20,
    projectId: 'project',
    conversationId: 'conversation',
  };
  const scope = { ...owner, sessionId };
  const revision = createHash('sha256').update(previewMime).digest('hex');
  const review = await service.review(scope, draft, revision, {
    to: ['test@example.test'],
    cc: [],
    subject: '測試草稿與附件',
    text: '合成測試草稿',
  });
  expect(review.ok).toBe(true);
  expect(f.count()).toBe(0);
  if (!review.ok) return;
  expect(await service.send(scope, review.ticket)).toEqual({
    ok: true,
    status: 'accepted',
    sent: { ...sent, mailboxId, mailboxRevision: 1 },
  });
  expect(f.count()).toBe(1);
  expect(await f.sender.manualDraftReceipts?.(scope, draft)).toEqual([
    { ...sent, mailboxId, mailboxRevision: 1 },
  ]);
  await expect(
    f.sender.manualDraftReceipts?.({ ...scope, userId: 'another' }, draft),
  ).rejects.toThrow('EMAIL_DRAFT_DENIED');
  expect(await service.send(scope, review.ticket)).toEqual({
    ok: true,
    status: 'accepted',
    sent: { ...sent, mailboxId, mailboxRevision: 1 },
  });
  expect(f.count()).toBe(1);
});
