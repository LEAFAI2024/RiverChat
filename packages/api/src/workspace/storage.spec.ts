import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  createWorkspaceMethods,
  getTenantId,
  runAsSystem,
  tenantStorage,
  workspaceMasterConversationId,
} from '@librechat/data-schemas';
import { encodeWorkspaceInstruction } from './instruction';
import { createWorkspaceQueue } from './queue';

describe('Workspace queue native storage under a LEAF identity tenant', () => {
  let server: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    createModels(mongoose);
    await mongoose.connect(server.getUri());
    methods = createMethods(mongoose);
    await runAsSystem(async () => await methods.ensureAgentQueuedTurnIndexes());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  it('persists and replays one native-absent turn while ACL and scheduling keep the identity context', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const scope = { userId };
    const targetId = randomUUID();
    const sourceId = workspaceMasterConversationId(scope);
    await runAsSystem(async () => {
      await mongoose.models.Conversation.create({
        user: userId,
        conversationId: targetId,
        title: 'Target',
        endpoint: 'agents',
        agent_id: 'agent_work',
      });
    });
    const acl = jest.fn(async () => {
      expect(getTenantId()).toBe('business-tenant');
      return true;
    });
    const schedule = jest.fn(async () => {
      expect(getTenantId()).toBe('business-tenant');
      return 'test-delivery';
    });
    const workspace = createWorkspaceMethods(mongoose);
    const queue = createWorkspaceQueue(
      { id: userId },
      { methods, checkAgentAccess: acl, lifecycle: { schedule, cancel: jest.fn() } },
      (conversationId, clientRequestId) =>
        workspace.getWorkspaceDispatchReceipt(scope, conversationId, clientRequestId),
      runAsSystem,
    );
    const handoff = {
      sourceConversationId: sourceId,
      sourceAgentId: 'agent_master',
      descriptionRevision: 3,
    };
    const instruction = 'Review this request without sending external messages.';
    const input = {
      conversationId: targetId,
      parentMessageId: randomUUID(),
      clientRequestId: 'test-workspace-native-dispatch',
      text: encodeWorkspaceInstruction({ ...handoff, targetConversationId: targetId }, instruction),
      workspaceHandoff: handoff,
    };
    const result = await tenantStorage.run(
      { tenantId: 'business-tenant', userId, nativeDataScope: { kind: 'absent' } },
      async () => {
        const first = await queue.enqueue(input);
        const replay = await queue.replay({
          conversationId: targetId,
          sourceConversationId: sourceId,
          descriptionRevision: 3,
          instruction,
          clientRequestId: input.clientRequestId,
        });
        return { first, replay };
      },
    );
    expect(result.first.receipt.queuedTurnId).toBe(result.replay?.receipt.queuedTurnId);
    expect(acl).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledTimes(2);
    await runAsSystem(async () => {
      expect(await mongoose.models.AgentQueuedTurn.countDocuments({ user: userId })).toBe(1);
      expect(
        await mongoose.models.AgentQueuedTurn.countDocuments({
          user: userId,
          tenantId: { $exists: false },
        }),
      ).toBe(1);
      expect(
        await mongoose.models.AgentQueuedTurnSequence.countDocuments({
          user: userId,
          tenantId: { $exists: false },
        }),
      ).toBe(1);
    });
  });
});
