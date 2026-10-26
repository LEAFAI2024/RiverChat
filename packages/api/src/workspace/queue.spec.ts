import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { workspaceConfigSchema } from 'librechat-data-provider';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import type { AgentQueuedTurnRecord } from '@librechat/data-schemas';
import type { AgentQueuedTurnHttpDeps } from '../agents/queuedTurnHttp';
import type { WorkspaceStore } from './service';
import { encodeWorkspaceInstruction } from './instruction';
import { createWorkspaceService } from './service';
import { createWorkspaceQueue } from './queue';

const scope = { userId: '507f191e810c19729de860ea', tenantId: 'native-tenant' };

const handoff = {
  sourceConversationId: workspaceMasterConversationId(scope),
  sourceAgentId: 'agent_master',
  descriptionRevision: 3,
  leafSessionHash: 'a'.repeat(64),
};
const intent = {
  sourceConversationId: handoff.sourceConversationId,
  sourceAgentId: handoff.sourceAgentId,
  targetConversationId: '9ca07e2b-c043-4217-b399-8aa91e717209',
  descriptionRevision: 3,
  instruction: 'Review the repair request.',
};
const text = encodeWorkspaceInstruction(intent, intent.instruction);
function setup(clientRequestId = 'master:request-1') {
  const row: AgentQueuedTurnRecord = {
    user: new Types.ObjectId('507f191e810c19729de860ea'),
    tenantId: 'native-tenant',
    queuedTurnId: 'queued-1',
    conversationId: intent.targetConversationId,
    agentId: 'agent_work',
    parentMessageId: 'original-parent',
    clientRequestId,
    fingerprint: 'test-fingerprint',
    sequence: 1,
    status: 'admitted',
    priority: false,
    attempts: 1,
    text,
    availableAt: new Date('2026-10-26T00:00:00Z'),
    createdAt: new Date('2026-10-26T00:00:00Z'),
    workspaceHandoff: handoff,
  };
  const getConvo = jest.fn();
  const methods = {
    getConvo,
    getAgentQueuedTurnByClientRequestId: jest.fn(async () => row),
  } as unknown as AgentQueuedTurnHttpDeps['methods'];
  const deps: AgentQueuedTurnHttpDeps = {
    methods,
    lifecycle: { schedule: jest.fn(), cancel: jest.fn() },
  };
  const read: WorkspaceStore['getWorkspaceDispatchReceipt'] = async () => ({
    workspaceHandoff: handoff,
    receipt: {
      queuedTurnId: 'queued-1',
      conversationId: intent.targetConversationId,
      parentMessageId: 'original-parent',
      clientRequestId,
      text,
      priority: false,
      status: 'admitted',
      revision: 1,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.createdAt.toISOString(),
    },
  });
  const queue = createWorkspaceQueue(
    { id: row.user.toString(), tenantId: 'native-tenant' },
    deps,
    (conversationId, clientRequestId) => read(scope, conversationId, clientRequestId),
    async (operation) => await operation(),
  );
  const replayInput = {
    conversationId: intent.targetConversationId,
    sourceConversationId: intent.sourceConversationId,
    descriptionRevision: 3,
    instruction: intent.instruction,
    clientRequestId,
  };
  return { row, getConvo, queue, replayInput };
}
describe('Workspace durable receipt replay', () => {
  it('replays through service and queue when active-window lookup would exclude an archived target', async () => {
    const requestId = `master:${createHash('sha256')
      .update(
        JSON.stringify([
          scope,
          intent.sourceConversationId,
          intent.targetConversationId,
          'request-1',
        ]),
      )
      .digest('hex')}`;
    const { queue, replayInput } = setup(requestId);
    const unavailable = jest.fn(async () => {
      throw new Error('Archived window is not executable');
    });
    const service = createWorkspaceService({
      scope,
      config: workspaceConfigSchema.parse({ enabled: true }),
      readableIds: async () => [intent.sourceConversationId, intent.targetConversationId],
      canUseAgent: async () => false,
      store: {
        getWorkspaceDispatchReceipt: unavailable,
        ensureMasterConversation: unavailable,
        getWorkspaceConversation: unavailable,
        listWorkspaceConversations: unavailable,
        updateWorkspaceDescription: unavailable,
      },
      ...queue,
    });
    const result = await service.dispatch({
      sourceConversationId: intent.sourceConversationId,
      targetConversationId: intent.targetConversationId,
      descriptionRevision: replayInput.descriptionRevision,
      instruction: replayInput.instruction,
      clientRequestId: 'request-1',
    });
    expect(result.receipt.status).toBe('admitted');
    expect(result.receipt.parentMessageId).toBe('original-parent');
    expect(unavailable).not.toHaveBeenCalled();
  });
  it('uses the original branch and exact host provenance without reauthorizing a new execution', async () => {
    const { queue, replayInput, getConvo } = setup();
    const result = await queue.replay(replayInput);
    expect(result?.receipt.parentMessageId).toBe('original-parent');
    expect(result?.receipt.status).toBe('admitted');
    expect(JSON.stringify(result)).not.toContain(handoff.leafSessionHash);
    expect(getConvo).not.toHaveBeenCalled();
  });
  it('rejects a changed instruction using the same accepted dispatch identity', async () => {
    const { queue, replayInput } = setup();
    await expect(
      queue.replay({ ...replayInput, instruction: 'Send a different message.' }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_DISPATCH_CONFLICT' });
  });
  it('retains execution failure status but omits raw stored diagnostics from the public receipt', async () => {
    const { queue, replayInput, row } = setup();
    row.status = 'dead';
    row.terminalReceipt = {
      outcome: 'dead',
      settledAt: new Date(),
      failure: { code: 'WORKSPACE_TARGET_CHANGED', message: 'secret provider detail' },
    };
    const result = await queue.replay(replayInput);
    expect(result?.receipt.status).toBe('dead');
    expect(result?.receipt.failure).toEqual({ code: 'WORKSPACE_TARGET_CHANGED' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
