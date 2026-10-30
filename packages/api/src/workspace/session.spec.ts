import { Pool } from 'pg';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import {
  createModels,
  createWorkspaceMethods,
  runAsSystem,
  tenantStorage,
  workspaceMasterConversationId,
} from '@librechat/data-schemas';
import type { Request } from 'express';
import type { WorkspaceSessionConversation, WorkspaceSessionDependencies } from './session';
import {
  bindNativeDataScope,
  nativePrincipalGuard,
  resolveNativeRequestTenantId,
} from '../middleware/tenant';
import { getLeafRequestSessionId, prepareLeafRequestSession } from '../leaf/login/session';
import { getIsolatedPostgresTestDatabaseURL } from '../leaf/login/postgres-test-guard';
import { LeafConversationStore } from '../leaf/login/conversations';
import { LeafFoundation, hash } from '../leaf/foundation/service';
import { accessFixture } from '../leaf/foundation/fixtures';
import { createWorkspaceSessionResolver } from './session';
import { LeafLoginBridge } from '../leaf/login/bridge';
import { LeafLoginClient } from '../leaf/login/client';

const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = databaseURL ? describe : describe.skip;

// Requires the data worker's exact claimed-admission + workspaceAdmission CAS proof contract.
integration(
  'workspace original-session admission with real MongoDB and isolated PostgreSQL',
  () => {
    const pool = new Pool({ connectionString: databaseURL });
    let mongo: MongoMemoryServer;
    let req: Request;
    let bridge: LeafLoginBridge;
    let foundation: LeafFoundation;
    let conversations: LeafConversationStore;
    let deps: WorkspaceSessionDependencies;
    let sessionId: string;
    let tenantId: string;
    let userId: string;
    let sourceId: string;
    let targetId: string;
    let queuedId: mongoose.Types.ObjectId;
    const agentId = 'agent_test_saved_target';
    const masterAgentId = 'agent_test_saved_master';
    const identity = {
      leafUserId: '51',
      email: 'workspace@example.invalid',
      name: 'Test owner',
      memberships: [
        { groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] },
        { groupId: '2', name: 'Two', roles: ['ROLE_COMMUNITY_MANAGER'] },
      ],
    };
    const context = () => ({ tenantId, riverUserId: userId, leafUserId: '51', sessionId });
    const resolve = () =>
      tenantStorage.run(
        {
          userId,
          tenantId: 'business-tenant',
          nativeDataScope: { kind: 'absent' },
        },
        () =>
          prepareLeafRequestSession(
            req,
            () =>
              createWorkspaceSessionResolver(deps)(
                req,
                bridge,
                conversations,
                async (_req, _session, operation) => operation(),
              ),
            {
              capturePrincipal: () => nativePrincipalGuard(req),
              readNativeTenant: () => resolveNativeRequestTenantId(req),
            },
          ),
      );
    const setTarget = (fields: object) =>
      runAsSystem(async () => {
        await mongoose.models.Conversation.updateOne(
          { conversationId: targetId },
          { $set: fields },
        );
      });

    beforeAll(async () => {
      mongo = await MongoMemoryServer.create();
      createModels(mongoose);
      await mongoose.connect(mongo.getUri());
    });
    afterAll(async () => {
      await mongoose.disconnect();
      await mongo?.stop();
      await pool.end();
    });
    beforeEach(async () => {
      await runAsSystem(async () => {
        for (const collection of Object.values(mongoose.connection.collections))
          await collection.deleteMany({});
      });
      userId = new mongoose.Types.ObjectId().toString();
      tenantId = `workspace-session-${randomUUID()}`;
      sessionId = randomBytes(32).toString('hex');
      const encryptionKey = randomBytes(32);
      foundation = new LeafFoundation({
        pool,
        accessClient: { getUserAccess: async (user, group) => accessFixture(user, group) },
      });
      bridge = new LeafLoginBridge({
        pool,
        foundation,
        tenantId,
        encryptionKey,
        sessionTtlMs: 60000,
        loginClient: new LeafLoginClient({
          baseUrl: 'https://example.invalid/api/',
          getAppSecret: () => 'test-only',
        }),
        provisionUser: async () => {
          throw new Error('Session restoration must never provision an identity');
        },
      });
      conversations = new LeafConversationStore(pool, foundation);
      await bridge.bootstrap();
      await conversations.bootstrap();
      const expiresAt = new Date(Date.now() + 60000);
      await foundation.bindSession(context(), identity, expiresAt);
      await foundation.refresh(context(), 'login', { requestId: randomUUID() });
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify({ sessionId, leafToken: 'test-only-token' })),
        cipher.final(),
      ]);
      const protectedSession = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
        'base64',
      );
      await pool.query(
        'INSERT INTO leaf_foundation.login_bindings(tenant_id,leaf_user_id,river_user_id) VALUES($1,$2,$3)',
        [tenantId, identity.leafUserId, userId],
      );
      await pool.query(
        `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,expires_at,last_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())`,
        [tenantId, userId, identity.leafUserId, hash(sessionId), protectedSession, expiresAt],
      );
      sourceId = workspaceMasterConversationId({ userId });
      targetId = randomUUID();
      queuedId = new mongoose.Types.ObjectId();
      await conversations.capture(context(), sourceId, true, { type: 'single', groupIds: ['1'] });
      await conversations.capture(context(), targetId, true, { type: 'single', groupIds: ['2'] });
      await runAsSystem(async () => {
        await mongoose.models.Conversation.create({
          user: userId,
          conversationId: sourceId,
          title: 'Master',
          endpoint: 'agents',
          agent_id: masterAgentId,
          workspaceRole: 'master',
        });
        await mongoose.models.Conversation.create({
          user: userId,
          conversationId: targetId,
          title: 'Ordinary target',
          endpoint: 'agents',
          agent_id: agentId,
          workspaceDescriptionRevision: 3,
          workspaceAdmission: {
            queuedTurnId: queuedId.toString(),
            claimId: 'claim',
            descriptionRevision: 3,
          },
        });
        await mongoose.models.AgentQueuedTurn.create({
          _id: queuedId,
          user: new mongoose.Types.ObjectId(userId),
          conversationId: targetId,
          agentId,
          parentMessageId: randomUUID(),
          clientRequestId: 'original-dispatch',
          fingerprint: 'a'.repeat(64),
          laneId: 'lane',
          sequence: 1,
          status: 'claimed',
          text: 'Test instruction',
          availableAt: new Date(),
          activeSlot: 0,
          claimId: 'claim',
          claimBy: 'worker',
          claimUntil: new Date(Date.now() + 60000),
          admissionId: 'admission',
          admissionStartedAt: new Date(),
          admissionSlot: true,
          workspaceHandoff: {
            sourceConversationId: sourceId,
            sourceAgentId: masterAgentId,
            descriptionRevision: 3,
            leafSessionHash: hash(sessionId),
          },
        });
      });
      req = Object.create(express.request);
      Object.assign(req, {
        _isAgentTrigger: true,
        user: {
          id: userId,
          provider: 'leaf',
          idOnTheSource: identity.leafUserId,
          role: 'USER',
          tenantId: 'business-tenant',
        },
        cookies: {},
        body: {
          conversationId: targetId,
          agent_id: agentId,
          clientRequestId: 'admission',
          agentContinuationAdmission: {
            source: 'agent-queued-turn',
            sourceId: queuedId.toString(),
            claimId: 'claim',
            claimBy: 'worker',
          },
        },
      });
      bindNativeDataScope(req, { kind: 'absent' });
      deps = {
        store: createWorkspaceMethods(mongoose),
        getConversation: async (owner, id) =>
          mongoose.models.Conversation.findOne({
            user: owner,
            conversationId: id,
          }).lean<WorkspaceSessionConversation>(),
        canUseAgent: async () => true,
        getWorkspaceConfig: () => ({ enabled: true, masterAgentId }),
      };
    });

    it('uses native absent namespace, proves the exact admission and preserves the ordinary target Group', async () => {
      expect(await resolve()).toBe(sessionId);
      expect(getLeafRequestSessionId(req)).toBe(sessionId);
      expect(req.cookies).toEqual({});
      expect(await conversations.capture(context(), targetId, false)).toMatchObject({
        type: 'single',
        groupIds: ['2'],
      });
      const target = await runAsSystem(async () =>
        mongoose.models.Conversation.findOne({ conversationId: targetId }).lean(),
      );
      expect(target).not.toHaveProperty('agentEventBinding');
      expect(target).not.toHaveProperty('subagentThread');
    });

    it.each(['target', 'queued', 'claim', 'worker', 'admission', 'status', 'workspace-admission'])(
      'does not restore from a mismatched %s fence',
      async (field) => {
        if (field === 'target') req.body.conversationId = randomUUID();
        if (field === 'queued')
          req.body.agentContinuationAdmission.sourceId = new mongoose.Types.ObjectId().toString();
        if (field === 'claim') req.body.agentContinuationAdmission.claimId = 'forged';
        if (field === 'worker') req.body.agentContinuationAdmission.claimBy = 'forged';
        if (field === 'admission') req.body.clientRequestId = 'forged';
        if (field === 'status')
          await runAsSystem(async () => {
            await mongoose.models.AgentQueuedTurn.updateOne(
              { _id: queuedId },
              { $set: { status: 'queued' } },
            );
          });
        if (field === 'workspace-admission')
          await setTarget({ 'workspaceAdmission.claimId': 'forged' });
        expect(await resolve()).toBeUndefined();
        expect(getLeafRequestSessionId(req)).toBeUndefined();
      },
    );

    it('does not accept body handoff/hash for an ordinary queued turn', async () => {
      await runAsSystem(async () => {
        await mongoose.models.AgentQueuedTurn.updateOne(
          { _id: queuedId },
          { $unset: { workspaceHandoff: 1 } },
        );
      });
      req.body.workspaceHandoff = {
        sourceConversationId: sourceId,
        sourceAgentId: masterAgentId,
        descriptionRevision: 3,
        leafSessionHash: hash(sessionId),
      };
      expect(await resolve()).toBeUndefined();
    });

    it('does not replace a missing persisted reference with a body hash', async () => {
      await runAsSystem(async () => {
        await mongoose.models.AgentQueuedTurn.updateOne(
          { _id: queuedId },
          { $unset: { 'workspaceHandoff.leafSessionHash': 1 } },
        );
      });
      req.body.leafSessionHash = hash(sessionId);
      await expect(resolve()).rejects.toThrow('SESSION_INVALID');
      expect(getLeafRequestSessionId(req)).toBeUndefined();
    });

    it('does not resolve an ordinary request even when its body copies a valid admission', async () => {
      Object.assign(req, { _isAgentTrigger: false });
      expect(await resolve()).toBeUndefined();
      expect(getLeafRequestSessionId(req)).toBeUndefined();
    });

    it('does not resurrect a revoked original session', async () => {
      await bridge.logout(context());
      await expect(resolve()).rejects.toThrow('SESSION_INVALID');
      expect(getLeafRequestSessionId(req)).toBeUndefined();
    });

    it.each(['1', '2'])('rejects revoked current Group access on %s', async (revokedGroup) => {
      await foundation.bindSession(
        context(),
        {
          ...identity,
          memberships: identity.memberships.filter((group) => group.groupId !== revokedGroup),
        },
        new Date(Date.now() + 60000),
      );
      await expect(resolve()).rejects.toThrow('WORKSPACE_TARGET_CHANGED');
    });

    it.each(['source', 'target'])('rejects a current %s Agent ACL denial', async (window) => {
      deps.canUseAgent = async (_req, id) => id !== (window === 'source' ? masterAgentId : agentId);
      await expect(resolve()).rejects.toThrow('WORKSPACE_AGENT_FORBIDDEN');
    });

    it.each([
      { enabled: false, masterAgentId },
      { enabled: true, masterAgentId: 'another-saved-agent' },
    ])('rejects disabled workspace or a mismatched operator pin %j', async (config) => {
      deps.getWorkspaceConfig = () => config;
      await expect(resolve()).rejects.toThrow('WORKSPACE_TARGET_CHANGED');
    });

    it('uses the persisted saved Master Agent when no operator pin is configured', async () => {
      deps.getWorkspaceConfig = () => ({ enabled: true });
      expect(await resolve()).toBe(sessionId);
    });

    it('keeps a CAS-accepted instruction valid after a later purpose edit', async () => {
      await setTarget({ workspaceDescriptionRevision: 4 });
      expect(await resolve()).toBe(sessionId);
    });

    it.each(['source-role', 'source-agent', 'target-agent', 'source-archived', 'target-archived'])(
      'rejects %s changes despite a valid admission proof',
      async (change) => {
        await runAsSystem(async () => {
          if (change === 'source-role')
            await mongoose.models.Conversation.updateOne(
              { conversationId: sourceId },
              { $unset: { workspaceRole: 1 } },
            );
          if (change === 'source-agent')
            await mongoose.models.Conversation.updateOne(
              { conversationId: sourceId },
              { $set: { agent_id: 'changed' } },
            );
          if (change === 'target-agent') await setTarget({ agent_id: 'changed' });
          if (change === 'source-archived')
            await mongoose.models.Conversation.updateOne(
              { conversationId: sourceId },
              { $set: { isArchived: true } },
            );
          if (change === 'target-archived') await setTarget({ isArchived: true });
        });
        await expect(resolve()).rejects.toThrow('WORKSPACE_TARGET_CHANGED');
      },
    );
  },
);
