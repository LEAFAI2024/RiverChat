import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { createPrivateDraftJournal, tenantStorage } from '@librechat/data-schemas';
import { InMemoryEventTransport } from '../../stream/implementations/InMemoryEventTransport';
import { InMemoryJobStore } from '../../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import { createPrivateDraftGenerationVerifier } from './draftInvocation';
import { createPrivateEmailDraftRequestPort } from './draftRequest';
import { createPrivateEmailAssistantDraftTool } from './draftMcp';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateEmailDraftService } from './draftService';
import { sealPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailDraftHost } from './draftHost';
import { createPrivateDraftBridge } from './draftBridge';
import { createDraftFileResolver } from './draftFiles';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const input = {
  operation: 'create',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  to: [],
  cc: [],
  subject: '中文',
  text: 'Synthetic content',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

it('composes the journal, mailbox credentials, session and transport without retrying a lost response', async () => {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  try {
    const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
    const owner = { tenantId: scope.tenantId, userId: scope.userId, mailboxId: scope.mailboxId };
    const sealedCredential = sealPrivateEmailBundle(
      vault,
      owner,
      identity.username,
      'synthetic-secret',
      identity,
    );
    const mailbox = {
      id: scope.mailboxId,
      tenantId: scope.tenantId,
      ownerUserId: scope.userId,
      emailAddress: identity.username,
      active: true,
      revision: 1,
    };
    let writes = 0;
    let bridgeStatus: number | undefined;
    let bridgeFailure: string | undefined;
    let lastBindings: Awaited<ReturnType<typeof journal.readPendingFileBindings>> = null;
    let lastMime = '';
    let rejectResponse = true;
    let allowed = true;
    let revokeOnToken = false;
    let revokeOnBridge = false;
    let abortOnToken: AbortController | undefined;
    let abortAfterWrite: AbortController | undefined;
    let abortDuringLogin:
      | { controller: AbortController; step: 'GET' | 'POST' | 'identity' }
      | undefined;
    let blockedReplays = 0;
    const journal = createPrivateDraftJournal(mongoose.connection);
    const grantOptions: Parameters<typeof createPrivateEmailDraftHost>[0]['grant'] = {
      key: Buffer.alloc(32, 9),
      lifetimeMs: 30_000,
      arm: journal.armDispatch,
      // Synthetic test only: the production authorization fence is not implemented yet.
      readFileBindings: journal.readPendingFileBindings,
      authorizeAndConsume: async (reservation, grant, bindings) => {
        lastBindings = bindings;
        return allowed && journal.consumeDispatch(reservation, grant, bindings);
      },
      runAsOwner: async (reservation, fn) =>
        tenantStorage.run({ tenantId: reservation.tenantId, userId: reservation.userId }, fn),
    };
    const bridgeKey = Buffer.alloc(32, 9);
    const bridgePath = '/api/auth/leaf/email/private/drafts/redeem';
    const bridge = express();
    bridge.use(
      bridgePath,
      createPrivateDraftBridge({
        bridgeKey,
        maxBodyBytes: 4096,
        consume: async (...args) => {
          try {
            return await grants.consumeHashes(...args);
          } catch (error) {
            bridgeFailure = error instanceof Error ? error.message : 'unknown';
            throw error;
          }
        },
      }),
    );
    const fetch = jest.fn(async (url: URL, init: RequestInit) => {
      if (
        abortDuringLogin &&
        ((url.searchParams.get('_task') === 'login' && init.method === abortDuringLogin.step) ||
          (url.searchParams.get('_action') === 'plugin.riverchat_identity' &&
            abortDuringLogin.step === 'identity'))
      ) {
        expect(init.signal).toBe(abortDuringLogin.controller.signal);
        abortDuringLogin.controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }
      if (url.searchParams.get('_task') === 'login' && init.method === 'GET') {
        return new Response(
          '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
          {
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
            },
          },
        );
      }
      if (url.searchParams.get('_task') === 'login' && init.method === 'POST') {
        return new Response(null, {
          status: 302,
          headers: {
            location: '/?_task=mail',
            'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
          },
        });
      }
      if (url.searchParams.get('_action') === 'plugin.riverchat_read_token') {
        if (revokeOnToken) allowed = false;
        if (abortOnToken) {
          expect(init.signal).toBe(abortOnToken.signal);
          abortOnToken.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        return json({ token: 'syntheticToken123456789' });
      }
      const draftAction = url.searchParams.get('_action');
      if (draftAction === 'plugin.riverchat_draft_update') {
        return json({ code: 'EMAIL_DRAFT_CONFLICT' }, 409);
      }
      if (draftAction === 'plugin.riverchat_draft_create') {
        const headers = new Headers(init.headers);
        const payload = JSON.parse(String(init.body));
        lastMime = Buffer.from(payload.mime, 'base64').toString('utf8');
        const grant = headers.get('x-riverchat-draft-grant') ?? '';
        const mimeHash = createHash('sha256')
          .update(Buffer.from(payload.mime, 'base64'))
          .digest('hex');
        const sessionHash = createHash('sha256')
          .update(headers.get('cookie') ?? '')
          .digest('hex');
        const timestamp = String(Math.floor(Date.now() / 1000));
        const key = Buffer.from(
          hkdfSync('sha256', bridgeKey, '', 'leaf-email-draft-bridge-v1/hmac', 32),
        );
        const signature = createHmac('sha256', key)
          .update(
            `POST\n${bridgePath}\n${timestamp}\n${grant}\n${mimeHash}\n${sessionHash}\ncreate\n-`,
          )
          .digest('hex');
        if (revokeOnBridge) allowed = false;
        const callBridge = () =>
          tenantStorage.run(
            { tenantId: 'other-tenant', userId: 'other-user' },
            async () =>
              await request(bridge)
                .post(bridgePath)
                .set('X-Roundcube-Bridge-Timestamp', timestamp)
                .set('X-Roundcube-Bridge-Signature', signature)
                .send({ grant, mimeHash, sessionHash, operation: 'create' }),
          );
        const responses = await Promise.all([callBridge(), callBridge()]);
        const statuses = responses.map((response) => response.status).sort();
        bridgeStatus = statuses[0];
        if (!statuses.includes(204)) return json({ code: 'EMAIL_ACCESS_DENIED' }, 403);
        if (statuses[0] !== 204 || statuses[1] !== 403)
          throw new Error('Synthetic bridge accepted a concurrent replay');
        blockedReplays++;
        writes++;
        if (abortAfterWrite) {
          expect(init.signal).toBe(abortAfterWrite.signal);
          abortAfterWrite.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        if (rejectResponse) throw new Error('Synthetic response lost after dispatch');
        return json({ uid: 7, uidValidity: 42 });
      }
      if (url.searchParams.get('_action') === 'plugin.riverchat_identity') return json(identity);
      throw new Error('Unexpected request');
    });
    const limits = {
      baseUrl: 'https://roundcube.example.test/',
      fetch,
      maxBodyBytes: 4096,
      maxCookieHeaderBytes: 1024,
      maxIdentityAttempts: 2,
    };
    expect(() =>
      createPrivateEmailDraftHost({
        grant: {
          ...grantOptions,
          authorizeAndConsume: undefined as unknown as typeof grantOptions.authorizeAndConsume,
        },
        roundcube: limits,
      }),
    ).toThrow('EMAIL_DRAFT_AUTHORIZATION_UNAVAILABLE');
    const { draftGrant: grants, saveProvider } = createPrivateEmailDraftHost({
      grant: grantOptions,
      roundcube: limits,
    });
    const service = (options: Partial<Parameters<typeof createPrivateEmailDraftService>[0]> = {}) =>
      createPrivateEmailDraftService({
        journal,
        vault,
        authorize: async () => (allowed ? scope : null),
        findMailbox: async () => mailbox,
        readCredential: async () => ({
          emailAddress: identity.username,
          authMode: 'password',
          sealedCredential,
          revision: 1,
        }),
        saveProvider,
        ...options,
      });
    await tenantStorage.run(scope, async () => {
      const edit = {
        ...input,
        operation: 'update',
        operationId: '19e310b0-5b24-4152-8e34-8d565c887414',
        previous: { uid: 7, uidValidity: 42 },
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(service()(edit)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_DRAFT_CONFLICT',
        });
        expect(writes).toBe(0);
        expect(
          await mongoose.connection.db
            ?.collection('private_email_draft_journal')
            .findOne({ operationId: edit.operationId }),
        ).toBeNull();
      }
      const uncertain = { ok: false, code: 'EMAIL_DRAFT_OUTCOME_UNCERTAIN' };
      await expect(service()(input)).resolves.toEqual(uncertain);
      await expect(service()(input)).resolves.toEqual(uncertain);
      expect(fetch.mock.calls.map(([url]) => url.searchParams.get('_action') ?? 'login')).toContain(
        'plugin.riverchat_draft_create',
      );
      expect({ bridgeStatus, bridgeFailure }).toEqual({
        bridgeStatus: 204,
        bridgeFailure: undefined,
      });
      expect(writes).toBe(1);
      rejectResponse = false;
      const second = { ...input, operationId: 'b63eddac-25cd-4246-8752-28617b02eff9' };
      await expect(service()(second)).resolves.toEqual({
        ok: true,
        draft: { uid: 7, uidValidity: 42 },
      });
      await expect(service()(second)).resolves.toEqual({
        ok: true,
        draft: { uid: 7, uidValidity: 42 },
      });
      expect(writes).toBe(2);
      allowed = false;
      await expect(service()(second)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_DRAFT_ACCESS_DENIED',
      });
      expect(writes).toBe(2);
      allowed = true;
      revokeOnToken = true;
      const third = { ...input, operationId: '36baec44-1bee-460c-806b-31fc7be0bf11' };
      await expect(service()(third)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_DRAFT_ACCESS_DENIED',
      });
      expect(writes).toBe(2);
      allowed = true;
      revokeOnToken = false;
      await expect(service()(third)).resolves.toEqual({
        ok: true,
        draft: { uid: 7, uidValidity: 42 },
      });
      expect(writes).toBe(3);
      expect(blockedReplays).toBe(3);
      revokeOnBridge = true;
      const fourth = { ...input, operationId: 'bb43d55f-28ce-4895-b8d9-4ddd277088e1' };
      await expect(service()(fourth)).resolves.toEqual(uncertain);
      expect(writes).toBe(3);
      revokeOnBridge = false;
      allowed = true;
      const fifth = { ...input, operationId: '7902013a-92d4-4d66-8933-2231140655b8' };
      abortOnToken = new AbortController();
      await expect(service()(fifth, abortOnToken.signal)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_DRAFT_CANCELLED',
      });
      abortOnToken = undefined;
      await expect(service()(fifth)).resolves.toEqual({
        ok: true,
        draft: { uid: 7, uidValidity: 42 },
      });
      expect(writes).toBe(4);
      const sixth = { ...input, operationId: 'c9fc896b-77d6-4d7b-a471-f0d60b18005b' };
      abortAfterWrite = new AbortController();
      await expect(service()(sixth, abortAfterWrite.signal)).resolves.toEqual(uncertain);
      abortAfterWrite = undefined;
      await expect(service()(sixth)).resolves.toEqual(uncertain);
      expect(writes).toBe(5);
      for (const [index, step] of (['GET', 'POST', 'identity'] as const).entries()) {
        const operationId = `d9fc896b-77d6-4d7b-a471-f0d60b1800${10 + index}`;
        const draft = { ...input, operationId };
        abortDuringLogin = { controller: new AbortController(), step };
        await expect(service()(draft, abortDuringLogin.controller.signal)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_DRAFT_CANCELLED',
        });
        abortDuringLogin = undefined;
        await expect(service()(draft)).resolves.toEqual({
          ok: true,
          draft: { uid: 7, uidValidity: 42 },
        });
      }
      expect(writes).toBe(8);
      let attachmentBytes = Buffer.from('first attachment');
      const resolver = createDraftFileResolver({
        readAuthorized: async (_scope, ref) => ({
          ...ref,
          filename: 'x.txt',
          contentType: 'text/plain',
          content: attachmentBytes,
        }),
        isAuthorized: async () => true,
      });
      const resolveFiles: NonNullable<
        Parameters<typeof createPrivateEmailDraftService>[0]['resolveFiles']
      > = (actor, refs) =>
        resolver(
          {
            tenantId: actor.tenantId,
            userId: actor.userId,
            projectId: actor.projectId,
            conversationId: actor.conversationId,
          },
          refs,
        );
      const withAttachment = {
        ...input,
        operationId: 'b1851778-22f0-46ed-9f92-f5bd8cf546a6',
        attachments: [{ fileId: 'file', version: 'v1' }],
      };
      const serviceWithFiles = service({ resolveFiles, verifyFiles: async () => true });
      await expect(serviceWithFiles(withAttachment)).resolves.toEqual({
        ok: true,
        draft: { uid: 7, uidValidity: 42 },
      });
      expect(lastMime).toContain("filename*=UTF-8''x.txt");
      expect(lastMime).toContain(Buffer.from('first attachment').toString('base64'));
      expect(writes).toBe(9);
      expect(lastBindings).toEqual([
        expect.objectContaining({
          fileId: 'file',
          version: 'v1',
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          size: 16,
        }),
      ]);
      attachmentBytes = Buffer.from('changed attachment');
      await expect(serviceWithFiles(withAttachment)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_DRAFT_CONFLICT',
      });
      expect(writes).toBe(9);
      const manager = new GenerationJobManagerClass();
      manager.configure({
        jobStore: new InMemoryJobStore(),
        eventTransport: new InMemoryEventTransport(),
        isRedis: false,
      });
      manager.initialize();
      try {
        const job = await manager.createJob(
          scope.conversationId,
          scope.userId,
          scope.conversationId,
          {
            initialMetadata: { responseMessageId: 'response' },
          },
        );
        const actor = { ...scope, surface: 'ai' as const };
        const context = { actor, mailboxId: scope.mailboxId };
        const readPort = {
          authorizeRead: async () => {},
          canUseContext: async () => true,
          protectConversation: async () => true,
          resolveContext: async () => context,
        };
        const port = createPrivateEmailDraftRequestPort({
          readPort,
          authorizeCreate: async () => {},
          resolveScope: async () => (allowed ? scope : null),
          operationKey: Buffer.alloc(32, 1),
          verifyGeneration: createPrivateDraftGenerationVerifier(manager),
          service: {
            journal,
            vault,
            findMailbox: async () => mailbox,
            readCredential: async () => ({
              emailAddress: identity.username,
              authMode: 'password',
              sealedCredential,
              revision: 1,
            }),
            saveProvider,
          },
        });
        const tool = createPrivateEmailAssistantDraftTool(
          { ...readPort, ...port },
          scope.projectId,
          scope.conversationId,
          port.authorizeCreate,
        );
        const call = (id: string) =>
          tool.invoke(
            {
              type: 'tool_call',
              id,
              name: tool.name,
              args: {
                operation: 'create',
                to: [],
                cc: [],
                subject: 'Synthetic',
                text: 'Synthetic content',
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
        expect((await call('sdk-call')).content).toBe('{"uid":7,"uidValidity":42}');
        expect((await call('sdk-call')).content).toBe('{"uid":7,"uidValidity":42}');
        expect(writes).toBe(10);
        job.abortController.abort();
        expect((await call('cancelled-call')).content).not.toContain('uidValidity');
        expect(writes).toBe(10);
      } finally {
        await manager.destroy();
      }
    });
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
  }
});
