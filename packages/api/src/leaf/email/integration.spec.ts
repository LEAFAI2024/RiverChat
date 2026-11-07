import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createGuardedPrivateMailboxMethods,
  createMailboxAddressClaimModel,
  createMailboxWriteFenceModel,
  createPrivateMailboxModel,
  tenantStorage,
} from '@librechat/data-schemas';
import { sealPrivateEmailBundle, openPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailCredentialVault } from './credential';
import { createPrivateMailboxConnector } from './connect';
import { createLeafPrivateEmailRuntime } from './runtime';
import { createPrivateEmailReadRouter } from './http';
import { createPrivateEmailService } from './service';
import { FoundationError } from '../foundation/types';
import { registerPrivateEmailReadTool } from './mcp';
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
    revoked = true;
    await request(app)
      .post('/email/read')
      .send({ operation: 'folders' })
      .expect(401, { code: 'EMAIL_SESSION_REQUIRED' });
    expect(provider).toHaveBeenCalledTimes(1);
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
        actor: { ...ownerActor, surface: 'ai', projectId: 'project-a' },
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
        actor: { ...ownerActor, userId, surface: 'ai', projectId: 'project-a' },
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
