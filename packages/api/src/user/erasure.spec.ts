import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ResourceType, PrincipalType } from 'librechat-data-provider';
import {
  createModels,
  createMethods,
  getTenantId,
  getNativeDataScope,
  SYSTEM_TENANT_ID,
  tenantStorage,
  createSkillDeletionPersistenceAdapter,
  createAgentMessageFenceMethods,
} from '@librechat/data-schemas';
import type { AppConfig, IAgentQueuedTurnSequence, IMongoFile } from '@librechat/data-schemas';
import type { CheckpointDeletion } from '~/agents/checkpoints/deletion';
import type { UserErasureDeps, UserErasureParams } from './erasure';
import { deleteAllSharedLinksWithCleanup } from '~/shared-links/service';
import { createSkillDeletionService } from '../skills/deletionService';
import { eraseUserData } from './erasure';

const OWNER_BITS = 15;

let mongo: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  createModels(mongoose);
  await mongoose.connect(mongo.getUri());
  methods = createMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

afterEach(async () => {
  await mongoose.connection.db?.dropDatabase();
});

const model = (name: string) => mongoose.models[name].collection;
const count = (name: string, filter: Record<string, unknown>) => model(name).countDocuments(filter);
const queuedTurnSequenceCollection = () => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB test connection is unavailable');
  return db.collection<IAgentQueuedTurnSequence>(
    mongoose.models.AgentQueuedTurnSequence.collection.collectionName,
  );
};

async function seedUser(userId: mongoose.Types.ObjectId, tenantId?: string) {
  const user = userId.toString();
  const tenant = tenantId == null ? {} : { tenantId };
  const skillId = new mongoose.Types.ObjectId();
  const mcpServerId = new mongoose.Types.ObjectId();
  const legacyServerId = new mongoose.Types.ObjectId();

  await model('Skill').insertOne({
    _id: skillId,
    name: `skill-${user}`,
    author: userId,
    ...tenant,
  });
  await model('SkillFile').insertOne({
    ...tenant,
    skillId,
    relativePath: 'notes.md',
    file_id: `skill-file-${user}`,
    filepath: `/uploads/${user}/notes.md`,
    source: 'local',
    author: userId,
  });
  await methods.grantPermission(
    PrincipalType.USER,
    userId,
    ResourceType.SKILL,
    skillId,
    OWNER_BITS,
    userId,
  );
  await model('MCPServer').insertMany([
    { ...tenant, _id: mcpServerId, serverName: `acl-${user}`, author: userId },
    { ...tenant, _id: legacyServerId, serverName: `legacy-${user}`, author: userId },
  ]);
  await methods.grantPermission(
    PrincipalType.USER,
    userId,
    ResourceType.MCPSERVER,
    mcpServerId,
    OWNER_BITS,
    userId,
  );
  await model('SharedLink').insertOne({
    ...tenant,
    user,
    conversationId: `convo-${user}`,
    shareId: user,
  });
  await model('File').insertMany([
    { ...tenant, user: userId, file_id: `file-a-${user}`, filepath: '/uploads/a', source: 'local' },
    { ...tenant, user: userId, file_id: `file-b-${user}`, filepath: '/uploads/b', source: 's3' },
  ]);
  // Account erasure must remove server-owned Master rooms as well as ordinary chat data.
  await model('Conversation').insertOne({
    ...tenant,
    user,
    conversationId: `convo-${user}`,
    workspaceRole: 'master',
  });
  await model('Transaction').insertOne({
    ...tenant,
    user: userId,
    tokenType: 'prompt',
    rawAmount: -1,
  });
  await model('ToolFavorite').insertOne({
    ...tenant,
    user: userId,
    itemType: 'tool',
    itemId: 'web',
  });
  await model('ChatProject').insertOne({ ...tenant, user, name: `project-${user}` });
  await model('AgentQueuedTurn').insertOne({
    ...tenant,
    user: userId,
    conversationId: `convo-${user}`,
  });
  await model('AgentQueuedTurnSequence').insertOne({
    ...tenant,
    user: userId,
    conversationId: `convo-${user}`,
  });
  await model('RefreshTokenBridge').insertOne({
    ...tenant,
    userId: user,
    tenantId: tenantId ?? 'tenant-1',
    oldRefreshTokenHash: `hash-${user}`,
    encryptedNewRefreshToken: 'encrypted',
  });
  return { skillId, mcpServerId, legacyServerId };
}

function createDeps() {
  const order: string[] = [];
  const checkpointDeletion: CheckpointDeletion = {
    conversationIds: () => [],
    remember: jest.fn(async () => {
      order.push('remember');
    }),
    cleanup: jest.fn(async () => {
      order.push('cleanup');
    }),
    acknowledge: jest.fn(async () => {
      order.push('acknowledge');
    }),
  };
  const deps: UserErasureDeps = {
    ...methods,
    openCheckpointDeletion: jest.fn(async () => checkpointDeletion),
    deleteSharedLinks: deleteAllSharedLinksWithCleanup,
    deleteStoredFiles: jest.fn(async (files: IMongoFile[]) => {
      order.push('deleteStoredFiles');
      return { deletedFileIds: files.map((file) => file.file_id), failedFileIds: [] };
    }),
    invalidateMCPServerTools: jest.fn(async () => undefined),
    disconnectMCPServer: jest.fn(async () => undefined),
  };
  return { deps, checkpointDeletion, order };
}

async function finishSkillCleanup(skillId: mongoose.Types.ObjectId) {
  const deleteFile = jest.fn(async () => undefined);
  const worker = createSkillDeletionService({
    persistence: { ...methods, ...createSkillDeletionPersistenceAdapter(methods) },
    loadConfig: async () =>
      ({ skillDeletion: { finalizationEnabled: true } }) as unknown as AppConfig,
    getStrategyFunctions: () => ({ deleteFile }),
    runAsSystem: async (callback) => callback(),
    logger: { error: jest.fn(), warn: jest.fn() },
  });
  const sweep = worker.startSkillDeletionSweep({ sweepIntervalMs: 1_000 });
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await count('Skill', { _id: skillId })) === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await count('Skill', { _id: skillId })).toBe(0);
    expect(await count('SkillFile', { skillId })).toBe(0);
    expect(deleteFile).toHaveBeenCalledTimes(1);
  } finally {
    sweep.stop();
  }
}

describe('eraseUserData', () => {
  it('checks retention admission before any cascade or external cleanup', async () => {
    const { deps } = createDeps();
    const admission = jest
      .spyOn(deps, 'assertAccountErasureAllowed')
      .mockRejectedValue(new Error('ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN'));
    const conversations = jest.spyOn(deps, 'deleteConvos');
    const files = jest.spyOn(deps, 'getFiles');
    await expect(
      eraseUserData(
        { userId: new mongoose.Types.ObjectId().toString(), nativeDataScope: { kind: 'absent' } },
        deps,
      ),
    ).rejects.toThrow('ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN');
    expect(admission).toHaveBeenCalledTimes(1);
    expect(deps.openCheckpointDeletion).not.toHaveBeenCalled();
    expect(conversations).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
    expect(deps.deleteStoredFiles).not.toHaveBeenCalled();
  });

  it('rejects missing target authority before cleanup even when an admin native scope exists in ALS', async () => {
    const { deps } = createDeps();
    const params: UserErasureParams = {
      userId: new mongoose.Types.ObjectId().toString(),
      tenantId: 'target-identity',
      nativeDataScope: { kind: 'absent' },
    };
    Reflect.deleteProperty(params, 'nativeDataScope');
    const deleteConvos = jest.spyOn(deps, 'deleteConvos');
    const files = jest.spyOn(deps, 'getFiles');
    await expect(
      tenantStorage.run(
        {
          tenantId: 'admin-identity',
          userId: 'admin',
          nativeDataScope: { kind: 'tenant', tenantId: 'admin-native' },
        },
        async () => eraseUserData(params, deps),
      ),
    ).rejects.toThrow('USER_ERASURE_NATIVE_AUTHORITY_REQUIRED');
    expect(deps.openCheckpointDeletion).not.toHaveBeenCalled();
    expect(deleteConvos).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
    expect(deps.deleteStoredFiles).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { kind: 'system' },
    { kind: 'tenant', tenantId: '' },
    { kind: 'tenant', tenantId: ' native ' },
    { kind: 'tenant', tenantId: SYSTEM_TENANT_ID },
    { kind: 'absent', tenantId: 'ambiguous' },
  ])('rejects invalid native authority before destructive work: %p', async (invalid) => {
    const { deps } = createDeps();
    const params: UserErasureParams = {
      userId: new mongoose.Types.ObjectId().toString(),
      nativeDataScope: { kind: 'absent' },
    };
    Reflect.set(params, 'nativeDataScope', invalid);
    await expect(eraseUserData(params, deps)).rejects.toThrow(
      'USER_ERASURE_NATIVE_AUTHORITY_INVALID',
    );
    expect(deps.openCheckpointDeletion).not.toHaveBeenCalled();
    expect(deps.deleteStoredFiles).not.toHaveBeenCalled();
  });

  it.each([{ kind: 'absent' }, { kind: 'tenant', tenantId: 'native-target' }] as const)(
    'erases only the verified native namespace while retaining identity cleanup: %p',
    async (nativeDataScope) => {
      const userId = new mongoose.Types.ObjectId();
      const otherId = new mongoose.Types.ObjectId();
      const user = userId.toString();
      const nativeTenant = nativeDataScope.kind === 'tenant' ? nativeDataScope.tenantId : undefined;
      const targetTenantFilter =
        nativeTenant === undefined ? { tenantId: { $exists: false } } : { tenantId: nativeTenant };
      const namespaces = [undefined, 'identity-target', 'native-target', 'other-native'];
      const rows = namespaces.map((tenantId, index) => ({
        ...(tenantId !== undefined && { tenantId }),
        user,
        conversationId: 'master',
        title: 'Master',
        workspaceRole: 'master',
        index,
      }));
      await model('Conversation').insertMany(rows.map(({ index: _index, ...row }) => row));
      await model('AgentQueuedTurn').insertMany(
        rows.map(({ index, tenantId }) => ({
          user: userId,
          conversationId: 'master',
          queuedTurnId: `turn-${index}`,
          clientRequestId: `request-${index}`,
          status: 'dead',
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await queuedTurnSequenceCollection().insertMany(
        rows.map(({ index, tenantId }) => ({
          _id: `sequence-${index}`,
          user: userId,
          conversationId: 'master',
          laneId: `lane-${index}`,
          value: index,
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('Conversation').insertOne({
        user: otherId.toString(),
        conversationId: 'master',
        title: 'Other Master',
        workspaceRole: 'master',
      });
      await model('Message').insertMany(
        rows.map(({ index, tenantId }) => ({
          user,
          conversationId: 'master',
          messageId: `message-${index}`,
          text: 'history',
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('ChatProject').insertMany(
        rows.map(({ index, tenantId }) => ({
          user,
          name: `Project-${index}`,
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('Notebook').insertMany(
        rows.map(({ index, tenantId }) => ({
          id: `notebook-${index}`,
          user: userId,
          kind: 'note',
          title: `Note-${index}`,
          content: 'Synthetic note',
          source: { kind: 'manual', reference: `test:${index}` },
          archived: false,
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('Todo').insertMany(
        rows.map(({ index, tenantId }) => ({
          id: `todo-${index}`,
          user: userId,
          title: `Todo-${index}`,
          purpose: 'Synthetic reminder',
          status: 'pending',
          action: 'notify_user',
          source: {
            kind: 'instruction',
            reference: `todo:${index}`,
            instruction: 'Synthetic reminder',
          },
          wakeMode: 'time',
          timezone: 'UTC',
          nextWakeAt: new Date(Date.now() + 60_000),
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('File').insertMany(
        rows.map(({ index, tenantId }) => ({
          user: userId,
          file_id: `file-${index}`,
          filepath: `/uploads/file-${index}`,
          source: 'local',
          ...(tenantId !== undefined && { tenantId }),
        })),
      );
      await model('Session').insertMany(
        [userId, otherId].map((owner) => ({
          user: owner,
          tenantId: 'identity-target',
          refreshTokenHash: `hash-${owner.toString()}`,
          expiration: new Date(Date.now() + 60000),
        })),
      );
      const { deps } = createDeps();
      const storedFileDeletion = jest.spyOn(deps, 'deleteStoredFiles');
      await tenantStorage.run(
        {
          tenantId: 'admin-identity',
          nativeDataScope: { kind: 'tenant', tenantId: 'admin-native' },
        },
        async () =>
          eraseUserData({ userId: user, tenantId: 'identity-target', nativeDataScope }, deps),
      );
      await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () => {
        expect(deps.openCheckpointDeletion).toHaveBeenCalledWith(
          user,
          nativeTenant,
          undefined,
          undefined,
        );
        for (const name of ['Conversation', 'Message', 'ChatProject']) {
          expect(await count(name, { user, ...targetTenantFilter })).toBe(0);
          expect(await count(name, { user })).toBe(3);
        }
        expect(await count('Notebook', { user: userId, ...targetTenantFilter })).toBe(0);
        expect(await count('Notebook', { user: userId })).toBe(3);
        expect(await count('Todo', { user: userId, tenantId: 'identity-target' })).toBe(0);
        expect(await count('Todo', { user: userId })).toBe(3);
        expect(await count('File', { user: userId, ...targetTenantFilter })).toBe(0);
        expect(await count('File', { user: userId })).toBe(3);
        expect(await count('AgentQueuedTurn', { user: userId, ...targetTenantFilter })).toBe(0);
        expect(await count('AgentQueuedTurn', { user: userId, tenantId: 'identity-target' })).toBe(
          0,
        );
        expect(await count('AgentQueuedTurn', { user: userId })).toBe(2);
        expect(
          await count('AgentQueuedTurnSequence', { user: userId, ...targetTenantFilter }),
        ).toBe(0);
        expect(
          await count('AgentQueuedTurnSequence', { user: userId, tenantId: 'identity-target' }),
        ).toBe(0);
        expect(await count('AgentQueuedTurnSequence', { user: userId })).toBe(2);
        expect(await count('Conversation', { user: otherId.toString() })).toBe(1);
        expect(await count('Session', { user: userId })).toBe(0);
        expect(await count('Session', { user: otherId })).toBe(1);
        const deleted = storedFileDeletion.mock.calls[0][0];
        expect(deleted.map((file) => file.file_id)).toEqual([
          `file-${namespaces.indexOf(nativeTenant)}`,
        ]);
      });
    },
  );

  it('keeps target identity and verified native scope independent instead of inheriting the caller scopes', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const { deps, checkpointDeletion } = createDeps();
    const observedTenantIds: Array<string | undefined> = [];
    const observedNativeScopes: Array<ReturnType<typeof getNativeDataScope>> = [];
    const scopedDeps: UserErasureDeps = {
      ...deps,
      openCheckpointDeletion: jest.fn(async () => {
        observedTenantIds.push(getTenantId());
        return checkpointDeletion;
      }),
      deleteConvos: jest.fn(async () => {
        observedTenantIds.push(getTenantId());
        const deletion = { acknowledged: true, deletedCount: 0 };
        return { ...deletion, messages: deletion, conversationIds: [] };
      }),
      getFiles: jest.fn(async () => {
        observedTenantIds.push(getTenantId());
        observedNativeScopes.push(getNativeDataScope());
        return [];
      }),
      deleteStoredFiles: jest.fn(async (files: IMongoFile[]) => {
        observedTenantIds.push(getTenantId());
        return { deletedFileIds: files.map((file) => file.file_id), failedFileIds: [] };
      }),
      deleteAllUserSessions: jest.fn(async () => {
        observedTenantIds.push(getTenantId());
        return { deletedCount: 0 };
      }),
    };

    await tenantStorage.run(
      {
        tenantId: 'caller-tenant',
        userId: 'caller',
        nativeDataScope: { kind: 'tenant', tenantId: 'caller-native' },
      },
      async () =>
        eraseUserData(
          {
            nativeDataScope: { kind: 'tenant', tenantId: 'target-native' },
            userId,
            tenantId: 'target-tenant',
          },
          scopedDeps,
        ),
    );

    expect(observedTenantIds).toEqual(Array(5).fill('target-tenant'));
    expect(observedNativeScopes).toEqual([{ kind: 'tenant', tenantId: 'target-native' }]);
    expect(scopedDeps.openCheckpointDeletion).toHaveBeenCalledWith(
      userId,
      'target-native',
      undefined,
      undefined,
    );
  });

  it('uses explicit absent native scope for a tenantless user without entering system or caller scope', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const { deps } = createDeps();
    let observedTenantId: string | undefined = 'not-called';
    const scopedDeps: UserErasureDeps = {
      ...deps,
      getFiles: jest.fn(async () => {
        observedTenantId = getTenantId();
        return [];
      }),
    };

    await tenantStorage.run({ tenantId: 'caller-tenant' }, async () =>
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId }, scopedDeps),
    );

    expect(observedTenantId).toBeUndefined();
  });

  it('clears skills, MCP servers, shared links, file objects and checkpoints', async () => {
    const userId = new mongoose.Types.ObjectId();
    const otherId = new mongoose.Types.ObjectId();
    const user = userId.toString();
    const seeded = await tenantStorage.run({ tenantId: 'tenant-1' }, async () => ({
      user: await seedUser(userId, 'tenant-1'),
      other: await seedUser(otherId, 'tenant-1'),
    }));
    const { skillId } = seeded.user;
    const { other } = seeded;
    const { deps, checkpointDeletion, order } = createDeps();
    const fences = createAgentMessageFenceMethods(
      mongoose,
      async () => true,
      async () => true,
    );
    const fence = {
      tenantId: 'tenant-1',
      ownerUserId: user,
      conversationId: `convo-${user}`,
      turnId: 'turn',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      payloadHmac: 'a'.repeat(64),
    };
    await tenantStorage.run({ tenantId: 'tenant-1' }, () =>
      fences.reserve(fence, 'b'.repeat(64), 'client-1'),
    );
    await tenantStorage.run({ tenantId: 'tenant-1' }, () =>
      fences.reserve({ ...fence, ownerUserId: otherId.toString() }, 'b'.repeat(64), 'client-2'),
    );

    await eraseUserData(
      {
        nativeDataScope: { kind: 'tenant', tenantId: 'tenant-1' },
        userId: user,
        tenantId: 'tenant-1',
        checkpointer: { ttl: 60 },
      },
      deps,
    );

    expect(deps.openCheckpointDeletion).toHaveBeenCalledWith(user, 'tenant-1', undefined, {
      ttl: 60,
    });
    expect(checkpointDeletion.remember).toHaveBeenCalledWith([`convo-${user}`]);
    expect(order.slice(0, 3)).toEqual(['remember', 'cleanup', 'acknowledge']);
    expect(await count('Conversation', { user })).toBe(0);
    expect(await count('AgentMessageFence', { ownerUserId: user })).toBe(0);
    expect(await count('AgentMessageFenceEpoch', { ownerUserId: user })).toBe(0);
    expect(await count('AgentMessageFence', { ownerUserId: otherId.toString() })).toBe(1);
    expect(await count('AgentMessageFenceEpoch', { ownerUserId: otherId.toString() })).toBe(1);

    expect(deps.deleteStoredFiles).toHaveBeenCalledTimes(1);
    const storedFiles = (deps.deleteStoredFiles as jest.Mock).mock.calls[0][0];
    expect(storedFiles.map((file: { file_id: string }) => file.file_id).sort()).toEqual([
      `file-a-${user}`,
      `file-b-${user}`,
    ]);
    expect(await count('File', { user: userId })).toBe(0);

    expect(await methods.getSkillById(skillId)).toBeNull();
    expect(await count('Skill', { _id: skillId, deletionNeedsJournal: true })).toBe(1);
    expect(await count('SkillFile', { skillId })).toBe(1);
    expect(await count('MCPServer', { author: userId })).toBe(0);
    expect(deps.invalidateMCPServerTools).toHaveBeenCalledWith(`acl-${user}`);
    expect(deps.invalidateMCPServerTools).toHaveBeenCalledWith(`legacy-${user}`);
    expect(deps.disconnectMCPServer).toHaveBeenCalledWith(`acl-${user}`);
    expect(deps.disconnectMCPServer).toHaveBeenCalledWith(`legacy-${user}`);
    expect(await count('SharedLink', { user })).toBe(0);
    expect(await count('AclEntry', { principalId: userId })).toBe(0);
    await finishSkillCleanup(skillId);
    expect(await count('Transaction', { user: userId })).toBe(0);
    expect(await count('ToolFavorite', { user: userId })).toBe(0);
    expect(await count('ChatProject', { user })).toBe(0);
    expect(await count('AgentQueuedTurn', { user: userId })).toBe(0);
    expect(await count('AgentQueuedTurnSequence', { user: userId })).toBe(0);
    expect(await count('RefreshTokenBridge', { userId: user })).toBe(0);

    expect(await count('Skill', { _id: other.skillId })).toBe(1);
    expect(await count('MCPServer', { author: otherId })).toBe(2);
    expect(await count('SharedLink', { user: otherId.toString() })).toBe(1);
    expect(await count('File', { user: otherId })).toBe(2);
    expect(await count('Conversation', { user: otherId.toString() })).toBe(1);
    expect(await count('ToolFavorite', { user: otherId })).toBe(1);
    expect(await count('ChatProject', { user: otherId.toString() })).toBe(1);
    expect(await count('AgentQueuedTurn', { user: otherId })).toBe(1);
    expect(await count('AgentQueuedTurnSequence', { user: otherId })).toBe(1);
    expect(await count('RefreshTokenBridge', { userId: otherId.toString() })).toBe(1);
  });

  it('keeps the transaction ledger when the operator retains it', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps } = createDeps();

    await eraseUserData(
      { nativeDataScope: { kind: 'absent' }, userId: userId.toString(), keepTransactions: true },
      deps,
    );

    expect(await count('Transaction', { user: userId })).toBe(1);
    expect(await count('Conversation', { user: userId.toString() })).toBe(0);
  });

  it('deletes pre-tenancy refresh bridges while running in the active tenant context', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    await model('RefreshTokenBridge').insertOne({
      userId: userId.toString(),
      oldRefreshTokenHash: 'legacy-hash',
      encryptedNewRefreshToken: 'encrypted',
    });
    const { deps } = createDeps();

    await tenantStorage.run({ tenantId: 'tenant-1' }, async () =>
      eraseUserData(
        { nativeDataScope: { kind: 'absent' }, userId: userId.toString(), tenantId: 'tenant-1' },
        deps,
      ),
    );

    expect(await count('RefreshTokenBridge', { userId: userId.toString() })).toBe(0);
  });

  it('removes refresh bridges written before tenancy for a tenant user', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps } = createDeps();
    const calls: unknown[] = [];
    (deps as { deleteRefreshTokenBridges: unknown }).deleteRefreshTokenBridges = jest.fn(
      async (data: unknown) => {
        calls.push(data);
        return { acknowledged: true, deletedCount: 0 };
      },
    );

    await eraseUserData(
      { nativeDataScope: { kind: 'absent' }, userId: userId.toString(), tenantId: 'tenant-1' },
      deps,
    );

    expect(calls).toEqual([
      { userId: userId.toString(), tenantId: 'tenant-1' },
      { userId: userId.toString() },
    ]);
  });

  it('cleans OAuth state of users a removed MCP server was shared with', async () => {
    const userId = new mongoose.Types.ObjectId();
    const viewerId = new mongoose.Types.ObjectId();
    const strangerId = new mongoose.Types.ObjectId();
    const { mcpServerId } = await seedUser(userId);
    await methods.grantPermission(
      PrincipalType.USER,
      viewerId,
      ResourceType.MCPSERVER,
      mcpServerId,
      1,
      userId,
    );
    const serverName = `acl-${userId}`;
    await model('Token').insertMany(
      [viewerId, strangerId].map((tokenUser) => ({
        userId: tokenUser,
        type: 'mcp_oauth',
        identifier: `mcp:${serverName}`,
        token: 'encrypted',
        expiresAt: new Date(Date.now() + 60_000),
      })),
    );
    const { deps } = createDeps();
    const fenced: string[] = [];
    const uninstalled: Array<[string, string]> = [];
    deps.mcpOAuth = {
      getServerConfig: jest.fn(async () => undefined),
      getUserPrincipals: jest.fn(async (candidate: string) =>
        candidate === viewerId.toString()
          ? [{ principalType: PrincipalType.USER, principalId: candidate }]
          : [],
      ),
      resolveAllowlists: jest.fn(async () => ({})),
      invalidateUserTools: jest.fn(async (candidate: string, fencedServer: string) => {
        if (fencedServer === serverName) {
          fenced.push(candidate);
        }
      }),
      uninstallOAuthMCP: jest.fn(async (candidate: string, pluginKey: string) => {
        if (pluginKey === `mcp_${serverName}`) {
          uninstalled.push([candidate, pluginKey]);
        }
      }),
    };

    await eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps);

    const expected = [userId.toString(), viewerId.toString()].sort();
    expect([...fenced].sort()).toEqual(expected);
    expect(uninstalled.map(([candidate]) => candidate).sort()).toEqual(expected);
    expect(uninstalled.every(([, key]) => key === `mcp_${serverName}`)).toBe(true);
    expect(await count('MCPServer', { author: userId })).toBe(0);
  });

  it('never treats token holders of a same-named server in another tenant as shared users', async () => {
    const userId = new mongoose.Types.ObjectId();
    const foreignId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const serverName = `acl-${userId}`;
    await model('Token').insertOne({
      userId: foreignId,
      tenantId: 'tenant-2',
      type: 'mcp_oauth',
      identifier: `mcp:${serverName}`,
      token: 'encrypted',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const { deps } = createDeps();
    const touched: string[] = [];
    deps.mcpOAuth = {
      getUserPrincipals: jest.fn(async (candidate: string) => {
        touched.push(candidate);
        return [];
      }),
      resolveAllowlists: jest.fn(async () => ({})),
      uninstallOAuthMCP: jest.fn(async () => undefined),
    };

    await eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps);

    expect(touched).not.toContain(foreignId.toString());
    expect(await count('Token', { userId: foreignId })).toBe(1);
  });

  it('keeps the server and its ACLs when shared-user OAuth cleanup fails, so a retry finishes it', async () => {
    const userId = new mongoose.Types.ObjectId();
    const viewerId = new mongoose.Types.ObjectId();
    const { mcpServerId } = await seedUser(userId);
    await methods.grantPermission(
      PrincipalType.USER,
      viewerId,
      ResourceType.MCPSERVER,
      mcpServerId,
      1,
      userId,
    );
    const serverName = `acl-${userId}`;
    await model('Token').insertOne({
      userId: viewerId,
      type: 'mcp_oauth',
      identifier: `mcp:${serverName}`,
      token: 'encrypted',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const { deps } = createDeps();
    const uninstalled: string[] = [];
    let outage = true;
    deps.mcpOAuth = {
      getUserPrincipals: jest.fn(async (candidate: string) =>
        candidate === viewerId.toString()
          ? [{ principalType: PrincipalType.USER, principalId: candidate }]
          : [],
      ),
      resolveAllowlists: jest.fn(async () => ({})),
      uninstallOAuthMCP: jest.fn(async (candidate: string, pluginKey: string) => {
        if (outage) {
          throw new Error('redis down');
        }
        if (pluginKey === `mcp_${serverName}`) {
          uninstalled.push(candidate);
        }
      }),
    };

    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('MCP OAuth cleanup failed');
    expect(await count('MCPServer', { _id: mcpServerId })).toBe(1);
    expect(await count('AclEntry', { resourceId: mcpServerId })).toBe(2);

    outage = false;
    await eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps);

    expect(uninstalled).toContain(viewerId.toString());
    expect(await count('MCPServer', { _id: mcpServerId })).toBe(0);
  });

  it('signals session revocation even when a later step fails', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps } = createDeps();
    const onSessionsDeleted = jest.fn();
    (deps.deletePresets as jest.Mock) = jest.fn().mockRejectedValue(new Error('presets down'));

    await expect(
      eraseUserData(
        { nativeDataScope: { kind: 'absent' }, userId: userId.toString() },
        { ...deps, onSessionsDeleted },
      ),
    ).rejects.toThrow('presets down');

    expect(onSessionsDeleted).toHaveBeenCalledTimes(1);
  });

  it('erases nothing past conversations when checkpoint capture fails', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps, checkpointDeletion } = createDeps();
    (checkpointDeletion.cleanup as jest.Mock).mockRejectedValueOnce(new Error('store down'));

    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('store down');

    expect(checkpointDeletion.acknowledge).not.toHaveBeenCalled();
    expect(deps.deleteStoredFiles).not.toHaveBeenCalled();
    expect(await count('File', { user: userId })).toBe(2);
    expect(await count('Skill', { author: userId })).toBe(1);
  });

  it('stops before group and ACL cleanup when the MCP server lookup fails', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps } = createDeps();
    const failingDeps: UserErasureDeps = {
      ...deps,
      findUserErasableMCPServers: jest.fn().mockRejectedValue(new Error('mongo down')),
    };

    await expect(
      eraseUserData(
        { nativeDataScope: { kind: 'absent' }, userId: userId.toString() },
        failingDeps,
      ),
    ).rejects.toThrow('mongo down');

    expect(await count('MCPServer', { author: userId })).toBe(2);
    expect(await count('AclEntry', { principalId: userId })).toBeGreaterThan(0);
  });

  it('removes stored files while the user keys their provider clients need still exist', async () => {
    const userId = new mongoose.Types.ObjectId();
    await seedUser(userId);
    const { deps, order } = createDeps();
    const deleteUserKey = deps.deleteUserKey;
    const orderedDeps: UserErasureDeps = {
      ...deps,
      deleteUserKey: jest.fn(async (params) => {
        order.push('deleteUserKey');
        return deleteUserKey(params);
      }),
    };

    await eraseUserData(
      { nativeDataScope: { kind: 'absent' }, userId: userId.toString() },
      orderedDeps,
    );

    expect(order.indexOf('deleteStoredFiles')).toBeLessThan(order.indexOf('deleteUserKey'));
  });

  it('stops erasure when storage deletion throws or reports an incomplete result', async () => {
    const userId = new mongoose.Types.ObjectId();
    const storedFile = {
      user: userId,
      file_id: 'file-1',
      filename: 'evidence.txt',
      filepath: '/uploads/evidence.txt',
      object: 'file',
      type: 'text/plain',
      usage: 0,
      source: 'local',
      bytes: 10,
    } as IMongoFile;
    const { deps, checkpointDeletion } = createDeps();
    deps.openCheckpointDeletion = jest.fn().mockResolvedValue(checkpointDeletion);
    deps.deleteConvos = jest.fn().mockResolvedValue(undefined);
    deps.deleteUserChatProjects = jest.fn().mockResolvedValue(undefined);
    deps.deleteMessages = jest.fn().mockResolvedValue(undefined);
    deps.deleteAllAgentQueuedTurnsForUser = jest.fn().mockResolvedValue(undefined);
    deps.getFiles = jest.fn().mockResolvedValue([storedFile]);
    deps.deleteFiles = jest.fn().mockResolvedValue(undefined);
    deps.deleteUserKey = jest.fn().mockResolvedValue(undefined);
    deps.deleteAclEntries = jest.fn().mockResolvedValue(undefined);
    (deps.deleteStoredFiles as jest.Mock).mockRejectedValueOnce(new Error('provider down'));

    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('provider down');

    expect(deps.deleteStoredFiles).toHaveBeenCalledWith([storedFile]);
    expect(deps.deleteFiles).not.toHaveBeenCalled();
    expect(deps.deleteUserKey).not.toHaveBeenCalled();
    expect(deps.deleteAclEntries).not.toHaveBeenCalled();

    (deps.deleteStoredFiles as jest.Mock).mockResolvedValueOnce({
      deletedFileIds: [],
      failedFileIds: ['file-1'],
    });
    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('Stored-file deletion did not complete');

    (deps.deleteStoredFiles as jest.Mock).mockResolvedValueOnce({
      deletedFileIds: [],
      failedFileIds: [],
    });
    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('Stored-file deletion did not complete');
    expect(deps.deleteFiles).not.toHaveBeenCalled();
    expect(deps.deleteUserKey).not.toHaveBeenCalled();
    expect(deps.deleteAclEntries).not.toHaveBeenCalled();
  });

  it('stops erasure when the file lookup cannot confirm its result', async () => {
    const userId = new mongoose.Types.ObjectId();
    const { deps } = createDeps();
    deps.getFiles = jest.fn().mockResolvedValue(null);
    deps.deleteFiles = jest.fn();
    deps.deleteUserKey = jest.fn();

    await expect(
      eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
    ).rejects.toThrow('Could not load files for storage cleanup');

    expect(deps.deleteStoredFiles).not.toHaveBeenCalled();
    expect(deps.deleteFiles).not.toHaveBeenCalled();
    expect(deps.deleteUserKey).not.toHaveBeenCalled();
  });

  for (const modelName of ['Agent', 'PromptGroup']) {
    it(`keeps the account erasable when the ${modelName} lookup fails`, async () => {
      const userId = new mongoose.Types.ObjectId();
      await seedUser(userId);
      const { deps } = createDeps();
      const find = jest.spyOn(mongoose.models[modelName], 'find').mockImplementationOnce(() => {
        throw new Error(`${modelName} store down`);
      });

      try {
        await expect(
          eraseUserData({ nativeDataScope: { kind: 'absent' }, userId: userId.toString() }, deps),
        ).rejects.toThrow(`${modelName} store down`);
      } finally {
        find.mockRestore();
      }

      expect(await count('MCPServer', { author: userId })).toBe(2);
    });
  }
});
