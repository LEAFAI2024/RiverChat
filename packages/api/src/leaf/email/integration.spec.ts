import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { createHmac, hkdfSync } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import {
  createGuardedPrivateMailboxMethods,
  createMailboxAddressClaimModel,
  createMailboxWriteFenceModel,
  createPrivateMailboxModel,
  tenantStorage,
} from '@librechat/data-schemas';
import type { Request } from 'express';
import {
  createPrivateEmailAiProjectCheck,
  createPrivateEmailSelectedGroupCheck,
} from './aiProject';
import { sealPrivateEmailBundle, openPrivateEmailBundle } from './credentialBundle';
import { bindPrivateEmailConversationPersistence } from './persistence';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateMailboxConnector } from './connect';
import { createLeafPrivateEmailRuntime } from './runtime';
import { createPrivateEmailReadRouter } from './http';
import { createPrivateEmailService } from './service';
import { FoundationError } from '../foundation/types';
import { registerPrivateEmailReadTool } from './mcp';
import { createPrivateEmailAssistantSendTool } from './sendMcp';
import { LEAF_SESSION_COOKIE } from '../login/http';

describe('private mailbox isolation across the database, HTTP and MCP', () => {
  let mongo: MongoMemoryServer;
  let database: typeof mongoose;
  let model: ReturnType<typeof createPrivateMailboxModel>;
  let methods: ReturnType<typeof createGuardedPrivateMailboxMethods>;
  let claims: ReturnType<typeof createMailboxAddressClaimModel>;
  let fence: ReturnType<typeof createMailboxWriteFenceModel>;
  let mailboxId: string;
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const providerIdentity = {
    username: 'owner@example.test',
    storageHost: 'mail.example.test',
    storagePort: 993,
    storageSecurity: 'ssl' as const,
  };
  const owner = { tenantId: 'tenant-a', userId: 'user-a' };
  const ownerActor = {
    ...owner,
    sessionId: 'session-a',
    surface: 'human' as const,
    projectId: null,
  };
  const provider = jest.fn();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    database = new mongoose.Mongoose();
    await database.connect(mongo.getUri());
    model = createPrivateMailboxModel(database);
    claims = createMailboxAddressClaimModel(database);
    fence = createMailboxWriteFenceModel(database);
    await Promise.all([model.init(), claims.init(), fence.init()]);
    methods = createGuardedPrivateMailboxMethods(database, async (binding, id, sealed) => {
      try {
        vault.open({ tenantId: binding.tenantId, userId: binding.userId, mailboxId: id }, sealed);
        return true;
      } catch {
        return false;
      }
    });
  }, 120_000);

  afterAll(async () => {
    await database.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    await tenantStorage.run(owner, async () => {
      await Promise.all([model.deleteMany({}), claims.deleteMany({}), fence.deleteMany({})]);
      await fence.create({ tenantId: owner.tenantId, state: 'ready' });
    });
    mailboxId = new database.Types.ObjectId().toString();
    const sealedCredential = sealPrivateEmailBundle(
      vault,
      { ...owner, mailboxId },
      'owner@example.test',
      'synthetic-secret',
      providerIdentity,
    );
    await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
      methods.create(owner, {
        id: mailboxId,
        emailAddress: 'owner@example.test',
        authMode: 'password',
        sealedCredential,
      }),
    );
    provider.mockReset().mockResolvedValue({ folders: ['INBOX'] });
  });

  function createService(options: { privateContext?: boolean; projectAccess?: boolean } = {}) {
    return createPrivateEmailService({
      vault,
      findMailbox: (actor, id) =>
        tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
          methods.find(actor, id),
        ),
      readCredential: (actor, id, revision) =>
        tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
          methods.readCredential(actor, id, revision),
        ),
      isSessionValid: async (actor) => actor.sessionId === 'session-a',
      canReadEmail: async () => true,
      isProjectAllowed: async () => options.projectAccess ?? true,
      isPrivateContext: async () => options.privateContext ?? true,
      readProvider: provider,
    });
  }

  it('serves only the owner through HTTP and never returns saved credentials', async () => {
    const service = createService();
    const app = express();
    let userId = 'user-a';
    app.use(
      '/email',
      createPrivateEmailReadRouter({
        authorizeResponse: async () => {},
        requireAuth: (_req, _res, next) => next(),
        resolveContext: async () => ({ actor: { ...ownerActor, userId }, mailboxId }),
        read: service,
        maxBodyBytes: 1024,
        maxResponseBytes: 4096,
      }),
    );
    const allowed = await request(app)
      .post('/email/read')
      .send({ operation: 'folders' })
      .expect(200);
    expect(allowed.body.source.classification).toBe('private_personal');
    expect(JSON.stringify(allowed.body)).not.toContain('synthetic-secret');
    userId = 'user-b';
    await request(app).post('/email/read').send({ operation: 'folders' }).expect(403);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('denies a foreign tenant before contacting the provider', async () => {
    const service = createService();
    const foreign = { ...ownerActor, tenantId: 'tenant-b' };
    expect((await service(foreign, mailboxId, { operation: 'folders' })).ok).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it('binds AI reads to the request owner and rechecks the request permission before returning mail', async () => {
    const sessionId = 'a'.repeat(64);
    let sessionActive = true;
    const authorizeResponse = jest.fn().mockResolvedValue(undefined);
    const isOwnerPrivateConversation = jest.fn(
      async ({ projectId }: { projectId: string | null }) => projectId === 'project',
    );
    let protectedConversation = false;
    const isOwnerEmailConversation = jest.fn(
      async ({ projectId }: { projectId: string | null }) => projectId === 'project',
    );
    const protectConversation = jest.fn(async () => {
      protectedConversation = true;
      return true;
    });
    const sendRequestPort = {
      authorize: jest.fn().mockResolvedValue(undefined),
      canUseContext: jest.fn().mockResolvedValue(true),
      bindCapabilityAuthorization: jest.fn(),
      send: jest.fn().mockResolvedValue({ ok: true, status: 'sent' }),
    };
    const sendRequest = jest.fn(() => sendRequestPort);
    let selectedMailboxId = mailboxId;
    const findMailbox = jest.fn((actor: { tenantId: string; userId: string }, id: string) =>
      tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
        methods.find(actor, id),
      ),
    );
    const draftKey = Buffer.alloc(32, 9);
    const consume = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const authorizeDraft = jest.fn().mockResolvedValue(undefined);
    const runtime = createLeafPrivateEmailRuntime({
      draftBridge: { bridgeKey: draftKey, consume },
      draftRequest: {
        operationKey: Buffer.alloc(32, 3),
        verifyGeneration: async () => false,
        authorizeCreate: authorizeDraft,
        resolveScope: async () => null,
        service: {
          vault,
          journal: {
            reserve: async () => ({ status: 'acquired' }),
            complete: async () => {},
            releaseBeforeDispatch: async () => {},
          },
          findMailbox: async () => null,
          readCredential: async () => null,
          saveProvider: async () => {
            throw new Error('NOT_USED');
          },
        },
      },
      authorizeResponse,
      sendRequest,
      reportConnectFailure: jest.fn(),
      sourceReferenceKey: Buffer.alloc(32, 18),
      vault,
      bridge: {
        context: async (userId, session) => {
          if (!sessionActive) throw new FoundationError('SESSION_INVALID');
          return {
            tenantId: owner.tenantId,
            riverUserId: userId,
            leafUserId: 'leaf-user',
            sessionId: session,
          };
        },
      },
      requireAuth: (_req, _res, next) => next(),
      requireCsrf: (_req, _res, next) => next(),
      maxBodyBytes: 4096,
      maxResponseBytes: 4096,
      maxPasswordBytes: 128,
      canConnect: async () => true,
      canReadEmail: async () => true,
      isProjectAllowed: async () => true,
      isPrivateContext: async (actor) => actor.surface !== 'ai' || protectedConversation,
      isOwnerPrivateConversation,
      isOwnerEmailConversation,
      protectConversation,
      verifyCredentials: async (emailAddress) => ({
        ok: true,
        identity: { ...providerIdentity, username: emailAddress },
      }),
      newMailboxId: () => mailboxId,
      createMailbox: (actor, input) => tenantStorage.run(actor, () => methods.create(actor, input)),
      findMailbox,
      listMailboxes: (actor) => tenantStorage.run(actor, () => methods.list(actor)),
      readCredential: (actor, id, revision) =>
        tenantStorage.run(actor, () => methods.readCredential(actor, id, revision)),
      readProvider: provider,
      selectMailbox: async () => selectedMailboxId,
      signInBridgeKey: Buffer.alloc(32, 8),
      issueSignInTicket: async () => ({ ticket: `${mailboxId}.${'a'.repeat(43)}` }),
      redeemSignInTicket: async () => null,
    });
    if (!runtime.draftRedeemRouter) throw new Error('Draft bridge unavailable');
    const app = express();
    const path = '/api/auth/leaf/email/private/drafts/redeem';
    app.use(path, runtime.draftRedeemRouter);
    const payload = {
      grant: 'a'.repeat(50),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      operation: 'create',
    };
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signingKey = Buffer.from(
      hkdfSync('sha256', draftKey, '', 'leaf-email-draft-bridge-v1/hmac', 32),
    );
    const signature = createHmac('sha256', signingKey)
      .update(
        `POST\n${path}\n${timestamp}\n${payload.grant}\n${payload.mimeHash}\n${payload.sessionHash}\n${payload.operation}\n-`,
      )
      .digest('hex');
    const headers = {
      'X-Roundcube-Bridge-Timestamp': timestamp,
      'X-Roundcube-Bridge-Signature': signature,
    };
    await request(app).post(path).send(payload).expect(403);
    expect(consume).not.toHaveBeenCalled();
    await request(app).post(path).set(headers).send(payload).expect(204);
    await request(app).post(path).set(headers).send(payload).expect(403);
    const req = {
      user: {
        _id: owner.userId,
        tenantId: owner.tenantId,
        provider: 'leaf',
        idOnTheSource: 'leaf-user',
      },
      cookies: { [LEAF_SESSION_COOKIE]: sessionId },
    } as unknown as Request;
    expect(runtime.createAssistantPort(req)).toBeUndefined();
    const port = runtime.createAssistantPort(req, async () => true);
    if (!port) throw new Error('Assistant port unavailable');
    const sendPort = runtime.createSendAssistantPort(req, port, {
      projectId: 'project',
      conversationId: 'conversation',
      response: {},
      assessContent: async () => ({}),
    });
    if (!sendPort?.authorizeDiscovery) throw new Error('Send discovery authorization unavailable');
    let finishPersistence!: () => void;
    const pendingPersistence = new Promise<void>((resolve) => {
      finishPersistence = resolve;
    });
    bindPrivateEmailConversationPersistence(req, 'conversation', pendingPersistence);
    const findMailboxCalls = findMailbox.mock.calls.length;
    await expect(sendPort.authorizeDiscovery()).resolves.toBeUndefined();
    expect(findMailbox).toHaveBeenCalledTimes(findMailboxCalls + 1);
    expect(isOwnerEmailConversation).not.toHaveBeenCalled();
    expect(protectConversation).not.toHaveBeenCalled();
    expect(sendRequestPort.authorize).not.toHaveBeenCalled();
    const sendAssistant = createPrivateEmailAssistantSendTool(sendPort, 'project', 'conversation');
    sendRequestPort.authorize.mockRejectedValueOnce(new Error('send grant revoked'));
    const revokedSend = await sendAssistant.invoke(
      {
        type: 'tool_call',
        id: 'call-1',
        name: sendAssistant.name,
        args: {
          action: 'send',
          to: ['recipient@example.test'],
          cc: [],
          bcc: [],
          subject: 'Synthetic message',
          text: 'Test only',
          attachments: [],
        },
      },
      {
        configurable: {
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', 5]),
        },
      },
    );
    expect(String(revokedSend.content)).toContain('EMAIL_SEND_ACCESS_DENIED');
    expect(sendRequestPort.authorize).toHaveBeenCalledTimes(1);
    expect(sendRequestPort.send).not.toHaveBeenCalled();
    authorizeResponse.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
    await expect(sendPort.authorizeDiscovery()).rejects.toMatchObject({
      code: 'LEAF_FEATURE_DENIED',
    });
    expect(findMailbox).toHaveBeenCalledTimes(findMailboxCalls + 1);
    selectedMailboxId = 'f'.repeat(24);
    await expect(sendPort.authorizeDiscovery()).rejects.toThrow('EMAIL_ACCESS_DENIED');
    selectedMailboxId = mailboxId;
    const currentMailbox = await findMailbox(owner, mailboxId);
    if (!currentMailbox) throw new Error('Synthetic owner mailbox unavailable');
    findMailbox.mockResolvedValueOnce({ ...currentMailbox, revision: 0 });
    await expect(sendPort.authorizeDiscovery()).rejects.toThrow('EMAIL_ACCESS_DENIED');
    const pendingAdmission = port.canUseContext('project', 'conversation');
    await Promise.resolve();
    expect(isOwnerEmailConversation).not.toHaveBeenCalled();
    finishPersistence();
    await expect(pendingAdmission).resolves.toBe(true);
    const draftPort = runtime.createDraftAssistantPort(req, port);
    if (!draftPort) throw new Error('Draft assistant port unavailable');
    await draftPort.authorizeCreate();
    expect(authorizeDraft).toHaveBeenCalledWith(req);
    await expect(port.authorizeRead()).resolves.toBeUndefined();
    authorizeResponse.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
    await expect(port.authorizeRead()).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
    isOwnerEmailConversation.mockRejectedValueOnce(new Error('store unavailable'));
    await expect(port.canUseContext('project', 'conversation')).rejects.toThrow(
      'store unavailable',
    );
    await expect(port.canUseContext('project', 'conversation')).resolves.toBe(true);
    expect(protectedConversation).toBe(false);
    expect(protectConversation).not.toHaveBeenCalled();
    const { actor } = await port.resolveContext('project', 'conversation');
    const input = { operation: 'folders' as const };
    await expect(port.read({ ...actor, userId: 'other' }, mailboxId, input)).resolves.toEqual({
      ok: false,
      error: { code: 'EMAIL_ACCESS_DENIED' },
    });
    expect(provider).not.toHaveBeenCalled();
    expect((await port.read(actor, mailboxId, input)).ok).toBe(true);
    expect(protectedConversation).toBe(true);
    expect((req as Request & { privateEmailContentRead?: boolean }).privateEmailContentRead).toBe(
      true,
    );
    expect(protectConversation.mock.invocationCallOrder[0]).toBeLessThan(
      provider.mock.invocationCallOrder[0],
    );
    provider.mockImplementationOnce(async () => {
      authorizeResponse.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
      return { folders: ['INBOX'] };
    });
    await expect(port.read(actor, mailboxId, input)).rejects.toMatchObject({
      code: 'LEAF_FEATURE_DENIED',
    });
    const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
    let selectedGroupId = '764';
    const checkProject = createPrivateEmailAiProjectCheck({
      bridge: {
        context: async (userId, session) => ({
          tenantId: owner.tenantId,
          riverUserId: userId,
          leafUserId: 'leaf-user',
          sessionId: session,
        }),
      },
      conversations: {
        get: async () => ({
          type: 'single',
          state: 'READY',
          groupIds: ['764'],
          updatedAt: new Date().toISOString(),
        }),
      },
      foundation: { verifyUserGroupAccess },
      isOwnerPrivateConversation: async () => true,
      isEmailGroupAllowed: createPrivateEmailSelectedGroupCheck({
        foundation: {
          getSavedRoom: async () => ({
            type: 'single',
            state: 'READY',
            groupIds: [selectedGroupId],
            updatedAt: new Date().toISOString(),
          }),
        },
      }),
    });
    const scopedPort = runtime.createAssistantPort(req, checkProject);
    if (!scopedPort) throw new Error('Scoped assistant port unavailable');
    expect(await scopedPort.canUseContext('project', 'conversation')).toBe(true);
    selectedGroupId = '765';
    expect(await scopedPort.canUseContext('project', 'conversation')).toBe(false);
    selectedGroupId = '764';
    const priorProviderCalls = provider.mock.calls.length;
    expect(await scopedPort.canUseContext('other-project', 'conversation')).toBe(false);
    verifyUserGroupAccess.mockResolvedValueOnce(false);
    expect(await scopedPort.canUseContext('project', 'conversation')).toBe(false);
    expect(provider).toHaveBeenCalledTimes(priorProviderCalls);
    protectConversation.mockClear();
    verifyUserGroupAccess.mockResolvedValueOnce(false);
    expect(await scopedPort.protectConversation('project', 'conversation')).toBe(false);
    expect(protectConversation).not.toHaveBeenCalled();
    authorizeResponse.mockRejectedValueOnce(new FoundationError('LEAF_FEATURE_DENIED'));
    await expect(scopedPort.protectConversation('project', 'conversation')).rejects.toMatchObject({
      code: 'LEAF_FEATURE_DENIED',
    });
    expect(protectConversation).not.toHaveBeenCalled();
    expect((await scopedPort.read(actor, mailboxId, input)).ok).toBe(true);
    provider.mockImplementationOnce(async () => {
      selectedGroupId = '765';
      return { folders: ['INBOX'] };
    });
    await expect(scopedPort.read(actor, mailboxId, input)).resolves.toEqual({
      ok: false,
      error: { code: 'EMAIL_ACCESS_DENIED' },
    });
    selectedGroupId = '764';
    provider.mockImplementationOnce(async () => {
      verifyUserGroupAccess.mockResolvedValue(false);
      return { folders: ['INBOX'] };
    });
    await expect(scopedPort.read(actor, mailboxId, input)).resolves.toEqual({
      ok: false,
      error: { code: 'EMAIL_ACCESS_DENIED' },
    });
    provider.mockImplementationOnce(async () => {
      sessionActive = false;
      return { folders: ['INBOX'] };
    });
    await expect(port.read(actor, mailboxId, input)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
  });

  it('refuses to store ciphertext bound to a different owner', async () => {
    const id = new database.Types.ObjectId().toString();
    const sealedCredential = vault.seal(
      { tenantId: 'tenant-a', userId: 'user-b', mailboxId: id },
      'synthetic-secret',
    );
    await expect(
      tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.create(owner, {
          id,
          emailAddress: 'other@example.test',
          authMode: 'password',
          sealedCredential,
        }),
      ),
    ).rejects.toThrow('PRIVATE_MAILBOX_CREDENTIAL_INVALID');
  });

  it('persists a verified private mailbox through the real owner-scoped repository', async () => {
    const id = new database.Types.ObjectId().toString();
    const verifyCredentials = jest.fn().mockResolvedValue({ ok: true, identity: providerIdentity });
    const connect = createPrivateMailboxConnector({
      vault,
      maxPasswordBytes: 4096,
      isSessionValid: async () => true,
      canConnect: async () => true,
      verifyCredentials,
      newMailboxId: () => id,
      createMailbox: (actor, input) =>
        tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
          methods.create(actor, input),
        ),
    });
    await expect(
      connect(ownerActor, { emailAddress: 'new@example.test', password: 'synthetic-password' }),
    ).resolves.toEqual({ id });
    expect(verifyCredentials).toHaveBeenCalledTimes(1);
    const credential = await tenantStorage.run(
      { tenantId: owner.tenantId, userId: owner.userId },
      () => methods.readCredential(owner, id, 1),
    );
    expect(credential).not.toBeNull();
    if (!credential) throw new Error('Synthetic credential missing');
    expect(credential.sealedCredential).not.toContain('synthetic-password');
    expect(
      openPrivateEmailBundle(vault, { ...owner, mailboxId: id }, credential.sealedCredential),
    ).toEqual({
      emailAddress: 'new@example.test',
      password: 'synthetic-password',
      identity: providerIdentity,
    });
    const foreign = { tenantId: owner.tenantId, userId: 'user-b' };
    expect(
      await tenantStorage.run({ tenantId: foreign.tenantId, userId: foreign.userId }, () =>
        methods.readCredential(foreign, id, 1),
      ),
    ).toBeNull();
  });

  it('rejects company address collisions and blocked cutover through the mailbox connector', async () => {
    const id = new database.Types.ObjectId().toString();
    const connect = createPrivateMailboxConnector({
      vault,
      maxPasswordBytes: 4096,
      isSessionValid: async () => true,
      canConnect: async () => true,
      verifyCredentials: async (emailAddress) => ({
        ok: true,
        identity: { ...providerIdentity, username: emailAddress },
      }),
      newMailboxId: () => id,
      createMailbox: (actor, data) => tenantStorage.run(actor, () => methods.create(actor, data)),
    });
    await tenantStorage.run(owner, () =>
      claims.create({
        tenantId: owner.tenantId,
        canonicalAddress: 'company@example.test',
        mailboxType: 'company',
        mailboxId: new database.Types.ObjectId().toString(),
        state: 'active',
      }),
    );
    await expect(
      connect(ownerActor, { emailAddress: 'company@example.test', password: 'synthetic-password' }),
    ).rejects.toThrow('PRIVATE_MAILBOX_ADDRESS_CONFLICT');
    await tenantStorage.run(owner, () =>
      fence.updateOne({ tenantId: owner.tenantId }, { $set: { state: 'blocked' } }),
    );
    await expect(
      connect(ownerActor, { emailAddress: 'fresh@example.test', password: 'synthetic-password' }),
    ).rejects.toThrow('MAILBOX_WRITE_FENCE_UNAVAILABLE');
    expect(await tenantStorage.run(owner, () => model.countDocuments({}))).toBe(1);
  });

  it('connects and reads a private mailbox through the composed LEAF runtime and guarded repository', async () => {
    const sessionId = 'a'.repeat(64);
    const id = new database.Types.ObjectId().toString();
    let revoked = false;
    const runtime = createLeafPrivateEmailRuntime({
      authorizeResponse: async () => {},
      sourceReferenceKey: Buffer.alloc(32, 18),
      vault,
      bridge: {
        context: async (userId, session) => {
          if (revoked) throw new FoundationError('SESSION_INVALID');
          return {
            tenantId: owner.tenantId,
            riverUserId: userId,
            leafUserId: 'leaf-user',
            sessionId: session,
          };
        },
      },
      requireAuth: (req, _res, next) => {
        Object.assign(req, {
          user: {
            _id: owner.userId,
            tenantId: owner.tenantId,
            provider: 'leaf',
            idOnTheSource: 'leaf-user',
          },
          cookies: { [LEAF_SESSION_COOKIE]: sessionId },
        });
        next();
      },
      requireCsrf: (_req, _res, next) => next(),
      mailboxAddressForOwner: (actor) =>
        actor.userId === owner.userId ? 'new@example.test' : undefined,
      reportConnectFailure: jest.fn(),
      maxBodyBytes: 4096,
      maxResponseBytes: 4096,
      maxPasswordBytes: 128,
      canConnect: async () => true,
      canReadEmail: async () => true,
      isProjectAllowed: async () => false,
      isPrivateContext: async () => false,
      verifyCredentials: async (emailAddress) => ({
        ok: true,
        identity: { ...providerIdentity, username: emailAddress },
      }),
      newMailboxId: () => id,
      createMailbox: (actor, input) => tenantStorage.run(actor, () => methods.create(actor, input)),
      findMailbox: (actor, mailbox) => tenantStorage.run(actor, () => methods.find(actor, mailbox)),
      listMailboxes: (actor: { tenantId: string; userId: string }) =>
        tenantStorage.run(actor, () => methods.list(actor)),
      readCredential: (actor, mailbox, revision) =>
        tenantStorage.run(actor, () => methods.readCredential(actor, mailbox, revision)),
      readProvider: provider,
      selectMailbox: async (req) => req.get('X-Fixture-Mailbox') ?? id,
      signInBridgeKey: Buffer.alloc(32, 8),
      issueSignInTicket: async () => ({ ticket: `${id}.${'a'.repeat(43)}` }),
      redeemSignInTicket: async () => null,
    });
    expect(runtime.draftRedeemRouter).toBeUndefined();
    const app = express();
    app.use('/mailboxes', runtime.mailboxesRouter);
    app.use('/connect', runtime.connectRouter);
    app.use('/email', runtime.readRouter);
    for (const scope of [
      { emailAddress: 'other@example.test' },
      { emailAddress: 'new@example.test', authUsername: 'other@example.test' },
    ]) {
      await request(app)
        .post('/connect')
        .send({ ...scope, password: 'synthetic-password' })
        .expect(403, { code: 'EMAIL_ACCESS_DENIED' });
    }
    await request(app)
      .post('/connect')
      .send({ emailAddress: 'new@example.test', password: 'synthetic-password' })
      .expect(201, { id });
    const repositoryMailboxes = await tenantStorage.run(owner, () => methods.list(owner));
    expect(repositoryMailboxes.some((mailbox) => mailbox.id === id)).toBe(true);
    const listed = await request(app).get('/mailboxes').expect(200);
    expect(listed.body.mailboxes).toEqual([
      expect.objectContaining({ id, emailAddress: 'new@example.test', active: true }),
    ]);
    expect(listed.text).not.toContain('synthetic-password');
    await request(app).post('/email/read').send({ operation: 'folders' }).expect(200);
    await request(app)
      .post('/email/read')
      .set('X-Fixture-Mailbox', mailboxId)
      .send({ operation: 'folders' })
      .expect(403, { code: 'EMAIL_ACCESS_DENIED' });
    const sourceResponse = {
      message: {
        uid: '42',
        subject: '會議通知',
        from: 'sender@example.test',
        to: 'new@example.test',
        cc: '',
        date: '',
        size: 10,
        flags: [],
      },
      body: 'Private test body',
      bodyUnavailable: false,
      bodyTruncated: false,
      attachments: [],
      attachmentsTruncated: false,
      uidValidity: '14',
    };
    provider.mockResolvedValueOnce(sourceResponse).mockResolvedValueOnce(sourceResponse);
    const reference = await request(app)
      .post('/email/source-references')
      .send({ folder: 'INBOX', uid: '42', uidValidity: '14', mailboxRevision: 1 })
      .expect(200);
    expect(reference.headers['cache-control']).toBe('no-store');
    expect(reference.body).toEqual({
      handle: expect.stringMatching(/^v1\./),
      sourceId: expect.stringMatching(/^email:v1:/),
      sourceRevision: expect.stringMatching(/^email-rev:v1:/),
    });
    expect(reference.text).not.toContain('Private test body');
    await request(app)
      .post('/email/source-references')
      .send({ folder: 'INBOX', uid: '42', uidValidity: '14', mailboxRevision: 99 })
      .expect(409, { code: 'EMAIL_SOURCE_STALE' });
    await request(app)
      .post('/email/source-references')
      .set('X-Fixture-Mailbox', mailboxId)
      .send({ folder: 'INBOX', uid: '42', uidValidity: '14' })
      .expect(403, { code: 'EMAIL_SOURCE_DENIED' });
    revoked = true;
    await request(app)
      .post('/email/source-references')
      .send({ folder: 'INBOX', uid: '42', uidValidity: '14' })
      .expect(401, { code: 'EMAIL_SESSION_REQUIRED' });
    await request(app)
      .post('/email/read')
      .send({ operation: 'folders' })
      .expect(401, { code: 'EMAIL_SESSION_REQUIRED' });
    expect(provider).toHaveBeenCalledTimes(3);
  });

  it('discards mail if the owner revokes the mailbox while the provider is reading', async () => {
    const service = createService();
    provider.mockImplementation(async () => {
      await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, () =>
        methods.revoke(owner, mailboxId, 1),
      );
      return { folders: ['INBOX'] };
    });
    const result = await service(ownerActor, mailboxId, { operation: 'folders' });
    expect(result).toEqual({ ok: false, error: { code: 'EMAIL_ACCESS_DENIED' } });
  });

  it('checks private conversation and project context through real MCP', async () => {
    const service = createService({ privateContext: false });
    const server = new McpServer({ name: 'private-email-test', version: '1.0.0' });
    registerPrivateEmailReadTool(server, {
      maxResponseBytes: 4096,
      resolveContext: async () => ({
        actor: {
          ...ownerActor,
          surface: 'ai',
          projectId: 'project-a',
          conversationId: 'conversation-a',
        },
        mailboxId,
      }),
      read: service,
    });
    const client = new Client({ name: 'private-email-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({
        name: 'private_email_read',
        arguments: { operation: 'folders' },
      });
      expect(result.isError).toBe(true);
      expect(provider).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('uses the database-bound owner when reading through real MCP', async () => {
    const service = createService();
    const server = new McpServer({ name: 'private-email-test', version: '1.0.0' });
    let userId = 'user-a';
    registerPrivateEmailReadTool(server, {
      maxResponseBytes: 4096,
      resolveContext: async () => ({
        actor: {
          ...ownerActor,
          userId,
          surface: 'ai',
          projectId: 'project-a',
          conversationId: 'conversation-a',
        },
        mailboxId,
      }),
      read: service,
    });
    const client = new Client({ name: 'private-email-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const allowed = await client.callTool({
        name: 'private_email_read',
        arguments: { operation: 'folders' },
      });
      expect(allowed.isError).not.toBe(true);
      expect(JSON.stringify(allowed)).not.toContain('synthetic-secret');
      userId = 'user-b';
      const denied = await client.callTool({
        name: 'private_email_read',
        arguments: { operation: 'folders' },
      });
      expect(denied.isError).toBe(true);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
