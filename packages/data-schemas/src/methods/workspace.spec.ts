import mongoose from 'mongoose';
import { RetentionMode } from 'librechat-data-provider';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { WorkspaceMethods, WorkspaceScope } from './workspace';
import type { ConversationMethods } from './conversation';
import type { IConversation } from '~/types';
import { createWorkspaceMethods, workspaceMasterConversationId } from './workspace';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createAgentQueuedTurnMethods } from './queuedTurn';
import { createConversationMethods } from './conversation';
import { createConversationImportMethods } from './import';
import { createTodoWakeMethods } from './todoWake';
import { createMessageMethods } from './message';
import { createModels } from '~/models';

let server: MongoMemoryServer;
let Conversation: mongoose.Model<IConversation>;
let workspace: WorkspaceMethods;
let conversations: ConversationMethods;
const scope: WorkspaceScope = { userId: 'workspace-owner' };
const masterInput = { agentId: 'agent-master', title: 'Master' };

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  createModels(mongoose);
  Conversation = mongoose.models.Conversation as mongoose.Model<IConversation>;
  await mongoose.connect(server.getUri());
  await Promise.all([
    Conversation.init(),
    mongoose.models.AgentQueuedTurn.init(),
    mongoose.models.AgentQueuedTurnSequence.init(),
  ]);
  workspace = createWorkspaceMethods(mongoose);
  conversations = createConversationMethods(mongoose, createMessageMethods(mongoose));
});

beforeEach(async () => {
  await runAsSystem(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) {
      await collection.deleteMany({});
    }
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await server?.stop();
});

// System context lets the tests seed several tenants; every workspace query still scopes explicitly.
async function seed(conversationId: string, fields: Partial<IConversation> = {}): Promise<void> {
  await runAsSystem(async () => {
    await Conversation.create({
      user: scope.userId,
      conversationId,
      title: conversationId,
      endpoint: 'agents',
      ...fields,
    });
  });
}

async function queuedWorkspace(tenantId?: string) {
  const user = new mongoose.Types.ObjectId();
  const owner = { userId: user.toString(), ...(tenantId !== undefined && { tenantId }) };
  const target = `target-${user.toString()}`;
  const handoff = {
    sourceConversationId: workspaceMasterConversationId(owner),
    sourceAgentId: 'master-agent',
    descriptionRevision: 0,
    leafSessionHash: 'a'.repeat(64),
  };
  const queue = createAgentQueuedTurnMethods(mongoose);
  const now = new Date();
  const turn = await runAsSystem(async () => {
    await Conversation.create({
      user: owner.userId,
      tenantId,
      conversationId: target,
      title: 'Target',
      endpoint: 'agents',
    });
    return (
      await queue.enqueueAgentQueuedTurn({
        user,
        tenantId,
        conversationId: target,
        agentId: 'target-agent',
        parentMessageId: 'target-parent',
        clientRequestId: 'dispatch-request',
        text: 'immutable instruction',
        workspaceHandoff: handoff,
        availableAt: now,
      })
    ).turn;
  });
  const claim = {
    user,
    tenantId,
    conversationId: target,
    queuedTurnId: turn.queuedTurnId,
    claimId: 'claim',
    claimBy: 'worker',
    now,
    leaseUntil: new Date(now.getTime() + 60000),
  };
  const lookup = {
    queuedTurnId: turn.queuedTurnId,
    conversationId: target,
    claimId: claim.claimId,
    claimBy: claim.claimBy,
    admissionId: 'admission',
  };
  await runAsSystem(async () => {
    await queue.reserveAgentQueuedTurnDelivery({ ...claim, deliveryKey: lookup.admissionId });
    await queue.markQueuedTurnScheduled({
      ...claim,
      deliveryKey: lookup.admissionId,
      scheduledAt: now,
    });
  });
  const proof = {
    conversationId: target,
    queuedTurnId: turn.queuedTurnId,
    claimId: claim.claimId,
    descriptionRevision: 0,
  };
  return { owner, target, handoff, queue, turn, claim, lookup, proof };
}

describe('trusted workspace dispatch storage', () => {
  it('durably settles an exact To-Do generation before queue acknowledgement and tolerates host retries', async () => {
    const fixture = await queuedWorkspace('native-tenant');
    const proof = { id: 'terminal-todo', occurrenceId: 'b'.repeat(64) };
    const wakes = createTodoWakeMethods(mongoose);
    await runAsSystem(async () => {
      await mongoose.models.AgentQueuedTurn.updateOne(
        { _id: fixture.turn.queuedTurnId },
        {
          $set: {
            admissionId: 'terminal-delivery',
            status: 'admitted',
            'workspaceHandoff.todo': proof,
            terminalReceipt: {
              outcome: 'admitted',
              settledAt: fixture.claim.now,
              generationId: 'generation-1',
              generationCreatedAt: 1234,
            },
          },
        },
      );
      await mongoose.models.Todo.create({
        id: proof.id,
        user: fixture.owner.userId,
        tenantId: fixture.owner.tenantId,
        title: 'Wake',
        purpose: 'Say hello',
        status: 'running',
        action: 'prepare_content',
        source: { kind: 'instruction', reference: 'todo:terminal-todo', instruction: 'Say hello' },
        wakeMode: 'time',
        nextWakeAt: fixture.claim.now,
        timezone: 'Asia/Singapore',
        execution: { channel: 'chat', identityTenantId: 'business-tenant' },
        wakeOccurrence: {
          id: proof.occurrenceId,
          sourceRevision: 0,
          dueAt: fixture.claim.now,
          phase: 'reserved',
          conversationId: fixture.target,
          agentId: fixture.turn.agentId,
          descriptionRevision: 0,
          parentMessageId: fixture.turn.parentMessageId,
          clientRequestId: fixture.turn.clientRequestId,
        },
      });
      const terminal = {
        streamId: 'generation-1',
        generationCreatedAt: 1234,
        userId: fixture.owner.userId,
        identityTenantId: 'business-tenant',
        conversationId: fixture.target,
        deliveryKey: 'terminal-delivery',
        status: 'complete' as const,
        now: fixture.claim.now,
      };
      await expect(
        wakes.recordTodoWakeTerminal({ ...terminal, generationCreatedAt: 9999 }),
      ).rejects.toThrow('TODO_WAKE_TERMINAL_RECEIPT_MISMATCH');
      await wakes.recordTodoWakeTerminal(terminal);
      const first = await mongoose.models.Todo.findOne({ id: proof.id }).lean<{
        completedAt?: Date;
        __v?: number;
      }>();
      await wakes.recordTodoWakeTerminal({
        ...terminal,
        now: new Date(terminal.now.getTime() + 60000),
      });
      const repeated = await mongoose.models.Todo.findOne({ id: proof.id }).lean<{
        completedAt?: Date;
        __v?: number;
      }>();
      expect(repeated?.completedAt).toEqual(first?.completedAt);
      expect(repeated?.__v).toBe(first?.__v);
      expect(
        await wakes.recordTodoWakeQueue({
          scope: fixture.owner,
          id: proof.id,
          occurrenceId: proof.occurrenceId,
          queuedTurnId: fixture.turn.queuedTurnId,
        }),
      ).toBe(true);
      const saved = await mongoose.models.Todo.findOne({ id: proof.id }).lean();
      expect(saved).toMatchObject({
        status: 'completed',
        wakeOccurrence: {
          phase: 'completed',
          queuedTurnId: fixture.turn.queuedTurnId,
        },
      });
    });
  });
  it.each(['reserved-parent', 'wrong-parent'])(
    'requires the exact To-Do outbox parent at admission: %s',
    async (parent) => {
      const fixture = await queuedWorkspace('native-tenant');
      const todo = { id: 'todo-proof', occurrenceId: 'b'.repeat(64) };
      await runAsSystem(async () => {
        await mongoose.models.Todo.create({
          id: todo.id,
          user: fixture.owner.userId,
          tenantId: fixture.owner.tenantId,
          title: 'Wake',
          purpose: 'Say hello',
          status: 'running',
          action: 'prepare_content',
          source: { kind: 'instruction', reference: 'todo:todo-proof', instruction: 'Say hello' },
          wakeMode: 'time',
          nextWakeAt: fixture.claim.now,
          timezone: 'Asia/Singapore',
          execution: { channel: 'chat', leafSessionHash: fixture.handoff.leafSessionHash },
          wakeOccurrence: {
            id: todo.occurrenceId,
            sourceRevision: 0,
            dueAt: fixture.claim.now,
            phase: 'reserved',
            conversationId: fixture.target,
            agentId: fixture.turn.agentId,
            descriptionRevision: 0,
            parentMessageId: 'reserved-parent',
            clientRequestId: fixture.turn.clientRequestId,
          },
        });
        await mongoose.models.AgentQueuedTurn.updateOne(
          { _id: fixture.turn.queuedTurnId },
          {
            $set: { 'workspaceHandoff.todo': todo, parentMessageId: parent },
          },
        );
        await fixture.queue.claimNextAgentQueuedTurn(fixture.claim);
        expect(await workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof)).toBe(
          parent === 'reserved-parent',
        );
      });
    },
  );
  it('returns immutable public receipt and separate internal metadata in the exact native namespace', async () => {
    const fixture = await queuedWorkspace('native-tenant');
    await runAsSystem(async () => {
      await Conversation.updateOne(
        { conversationId: fixture.target, user: fixture.owner.userId },
        {
          $set: {
            agent_id: 'changed-agent',
            workspaceDescription: 'new purpose',
            workspaceDescriptionRevision: 1,
          },
        },
      );
    });
    const result = await tenantStorage.run({ tenantId: 'different-identity-tenant' }, async () =>
      workspace.getWorkspaceDispatchReceipt(fixture.owner, fixture.target, 'dispatch-request'),
    );
    expect(result).toMatchObject({
      receipt: {
        queuedTurnId: fixture.turn.queuedTurnId,
        parentMessageId: 'target-parent',
        text: 'immutable instruction',
        revision: fixture.turn.sequence,
        status: 'queued',
      },
      workspaceHandoff: fixture.handoff,
    });
    expect(result?.receipt).not.toHaveProperty('workspaceHandoff');
    expect(result?.receipt).not.toHaveProperty('leafSessionHash');
    expect(result?.receipt).not.toHaveProperty('fingerprint');
    expect(JSON.stringify(result?.receipt)).not.toContain(fixture.handoff.leafSessionHash);
    expect(
      await workspace.getWorkspaceDispatchReceipt(
        { userId: new mongoose.Types.ObjectId().toString(), tenantId: 'native-tenant' },
        fixture.target,
        'dispatch-request',
      ),
    ).toBeNull();
    expect(
      await workspace.getWorkspaceDispatchReceipt(
        { ...fixture.owner, tenantId: 'wrong-tenant' },
        fixture.target,
        'dispatch-request',
      ),
    ).toBeNull();
    expect(
      await workspace.getWorkspaceDispatchReceipt(
        { userId: fixture.owner.userId },
        fixture.target,
        'dispatch-request',
      ),
    ).toBeNull();
    expect(
      await workspace.getWorkspaceDispatchReceipt(fixture.owner, fixture.target, 'wrong-request'),
    ).toBeNull();
  });

  it('requires exact active claim, started admission and matching target proof before returning stored handoff', async () => {
    const fixture = await queuedWorkspace('native-tenant');
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toBeNull();
    await runAsSystem(async () => {
      expect(await fixture.queue.claimNextAgentQueuedTurn(fixture.claim)).toMatchObject({
        outcome: 'acquired',
      });
      expect(await workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof)).toBe(true);
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toBeNull();
    await runAsSystem(async () => {
      expect(
        await fixture.queue.beginAgentQueuedTurnAdmission({
          ...fixture.claim,
          admissionId: fixture.lookup.admissionId,
          startedAt: fixture.claim.now,
        }),
      ).toMatchObject({ outcome: 'started' });
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toEqual(
      fixture.handoff,
    );
    Reflect.set(fixture.lookup, 'workspaceHandoff', {
      ...fixture.handoff,
      sourceAgentId: 'forged-agent',
      leafSessionHash: 'b'.repeat(64),
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toEqual(
      fixture.handoff,
    );
    const failure = new Error('target proof storage unavailable');
    jest.spyOn(Conversation.collection, 'findOne').mockRejectedValueOnce(failure);
    await expect(workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).rejects.toThrow(
      failure,
    );
    for (const changed of [
      { ...fixture.lookup, claimId: 'wrong' },
      { ...fixture.lookup, claimBy: 'wrong' },
      { ...fixture.lookup, admissionId: 'wrong' },
      { ...fixture.lookup, conversationId: 'wrong' },
      { ...fixture.lookup, queuedTurnId: new mongoose.Types.ObjectId().toString() },
    ])
      expect(await workspace.getWorkspaceHandoff(fixture.owner, changed)).toBeNull();
    expect(
      await workspace.getWorkspaceHandoff({ ...fixture.owner, tenantId: 'wrong' }, fixture.lookup),
    ).toBeNull();
    expect(
      await workspace.getWorkspaceHandoff(
        { userId: new mongoose.Types.ObjectId().toString(), tenantId: 'native-tenant' },
        fixture.lookup,
      ),
    ).toBeNull();
    await runAsSystem(async () => {
      await Conversation.updateOne(
        { user: fixture.owner.userId, conversationId: fixture.target },
        { $set: { 'workspaceAdmission.claimId': 'another-claim' } },
      );
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toBeNull();
    await runAsSystem(async () => {
      await workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof);
      const current = await fixture.queue.getAgentQueuedTurnByClientRequestId({
        ...fixture.claim,
        clientRequestId: 'dispatch-request',
      });
      if (current?.admissionLineagePredecessorId == null)
        throw new Error('Missing persisted admission lineage');
      expect(
        await fixture.queue.markAgentQueuedTurnAdmitted({
          ...fixture.claim,
          admissionId: fixture.lookup.admissionId,
          admissionMode: 'ordinary',
          lineagePredecessorId: current.admissionLineagePredecessorId,
          settledAt: new Date(),
        }),
      ).toMatchObject({ outcome: 'admitted' });
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toBeNull();
    expect(
      (
        await workspace.getWorkspaceDispatchReceipt(
          fixture.owner,
          fixture.target,
          'dispatch-request',
        )
      )?.receipt,
    ).toMatchObject({ status: 'admitted', rootPredecessor: true });
  });

  it('linearizes purpose edits against the admission CAS and keeps the accepted proof after later edits', async () => {
    const fixture = await queuedWorkspace();
    await runAsSystem(async () => {
      expect(await fixture.queue.claimNextAgentQueuedTurn(fixture.claim)).toMatchObject({
        outcome: 'acquired',
      });
    });
    expect(
      await Promise.all([
        workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof),
        workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof),
      ]),
    ).toEqual([true, true]);
    expect(
      await workspace.updateWorkspaceDescription(
        fixture.owner,
        fixture.target,
        'changed after fence',
        0,
      ),
    ).toMatchObject({ status: 'updated' });
    expect(await workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof)).toBe(true);
    expect(
      await workspace.reserveWorkspaceAdmission(fixture.owner, {
        ...fixture.proof,
        claimId: 'new-claim',
      }),
    ).toBe(false);
    await runAsSystem(async () => {
      await fixture.queue.claimNextAgentQueuedTurn(fixture.claim);
      await fixture.queue.beginAgentQueuedTurnAdmission({
        ...fixture.claim,
        admissionId: fixture.lookup.admissionId,
        startedAt: fixture.claim.now,
      });
    });
    expect(await workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).toEqual(
      fixture.handoff,
    );
    expect(
      (await workspace.getWorkspaceConversation(fixture.owner, fixture.target))
        ?.descriptionRevision,
    ).toBe(1);
    const other = await queuedWorkspace();
    await workspace.updateWorkspaceDescription(
      other.owner,
      other.target,
      'changed before fence',
      0,
    );
    expect(await workspace.reserveWorkspaceAdmission(other.owner, other.proof)).toBe(false);
    expect(
      await workspace.reserveWorkspaceAdmission({ ...other.owner, tenantId: 'wrong' }, other.proof),
    ).toBe(false);
    const failure = new Error('admission proof write unavailable');
    const fault = await queuedWorkspace();
    await runAsSystem(async () => {
      await fault.queue.claimNextAgentQueuedTurn(fault.claim);
    });
    jest.spyOn(Conversation.collection, 'findOneAndUpdate').mockRejectedValueOnce(failure);
    await expect(workspace.reserveWorkspaceAdmission(fault.owner, fault.proof)).rejects.toThrow(
      failure,
    );
  });

  it('does not let an expired worker overwrite a newer accepted proof after its earlier claim read', async () => {
    const fixture = await queuedWorkspace();
    const Turn = mongoose.models.AgentQueuedTurn;
    await runAsSystem(async () => {
      await fixture.queue.claimNextAgentQueuedTurn(fixture.claim);
    });
    expect(await workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof)).toBe(true);
    let signalRead!: () => void;
    let resumeRead!: () => void;
    const readReached = new Promise<void>((resolve) => {
      signalRead = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      resumeRead = resolve;
    });
    const originalFindOne = Turn.collection.findOne.bind(Turn.collection);
    const spy = jest.spyOn(Turn.collection, 'findOne').mockImplementationOnce(async (...args) => {
      const current = await originalFindOne(...args);
      signalRead();
      await resume;
      return current;
    });
    const staleReservation = workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof);
    try {
      await readReached;
      spy.mockRestore();
      const nextClaim = { ...fixture.claim, claimId: 'next-claim' };
      const nextProof = { ...fixture.proof, claimId: nextClaim.claimId };
      await runAsSystem(async () => {
        expect(
          await fixture.queue.releaseAgentQueuedTurn({
            ...fixture.claim,
            disposition: 'retry',
            availableAt: fixture.claim.now,
          }),
        ).toMatchObject({ outcome: 'released' });
        expect(await fixture.queue.claimNextAgentQueuedTurn(nextClaim)).toMatchObject({
          outcome: 'acquired',
        });
      });
      expect(await workspace.reserveWorkspaceAdmission(fixture.owner, nextProof)).toBe(true);
      await runAsSystem(async () => {
        expect(
          await fixture.queue.beginAgentQueuedTurnAdmission({
            ...nextClaim,
            admissionId: fixture.lookup.admissionId,
            startedAt: nextClaim.now,
          }),
        ).toMatchObject({ outcome: 'started' });
      });
      resumeRead();
      expect(await staleReservation).toBe(false);
      expect(
        await workspace.getWorkspaceHandoff(fixture.owner, {
          ...fixture.lookup,
          claimId: nextClaim.claimId,
        }),
      ).toEqual(fixture.handoff);
      expect(
        (
          await Conversation.findOne({ conversationId: fixture.target })
            .select('+workspaceAdmission')
            .lean()
        )?.workspaceAdmission,
      ).toEqual({
        queuedTurnId: fixture.turn.queuedTurnId,
        claimId: nextClaim.claimId,
        descriptionRevision: 0,
      });
    } finally {
      resumeRead();
      spy.mockRestore();
      await staleReservation;
    }
  });

  it('does not write a target proof when checking the current queue claim fails', async () => {
    const fixture = await queuedWorkspace();
    await runAsSystem(async () => {
      await fixture.queue.claimNextAgentQueuedTurn(fixture.claim);
    });
    const failure = new Error('claim storage unavailable');
    jest
      .spyOn(mongoose.models.AgentQueuedTurn.collection, 'findOne')
      .mockRejectedValueOnce(failure);
    await expect(workspace.reserveWorkspaceAdmission(fixture.owner, fixture.proof)).rejects.toThrow(
      failure,
    );
    expect(
      (
        await Conversation.findOne({ conversationId: fixture.target })
          .select('+workspaceAdmission')
          .lean()
      )?.workspaceAdmission,
    ).toBeUndefined();
  });

  it('does not fabricate receipt from reserving or legacy rows and propagates lookup failures', async () => {
    const fixture = await queuedWorkspace();
    const Turn = mongoose.models.AgentQueuedTurn;
    await runAsSystem(async () => {
      await Turn.updateOne({ _id: fixture.turn.queuedTurnId }, { $set: { status: 'reserving' } });
    });
    await expect(
      workspace.getWorkspaceDispatchReceipt(fixture.owner, fixture.target, 'dispatch-request'),
    ).rejects.toThrow('WORKSPACE_DISPATCH_NOT_READY');
    await runAsSystem(async () => {
      await Turn.updateOne(
        { _id: fixture.turn.queuedTurnId },
        { $unset: { workspaceHandoff: '' }, $set: { status: 'queued' } },
      );
    });
    expect(
      await workspace.getWorkspaceDispatchReceipt(
        fixture.owner,
        fixture.target,
        'dispatch-request',
      ),
    ).toBeNull();
    const failure = new Error('queue database unavailable');
    jest.spyOn(Turn.collection, 'findOne').mockRejectedValueOnce(failure);
    await expect(
      workspace.getWorkspaceDispatchReceipt(fixture.owner, fixture.target, 'dispatch-request'),
    ).rejects.toThrow(failure);
    jest.spyOn(Turn.collection, 'findOne').mockRejectedValueOnce(failure);
    await expect(workspace.getWorkspaceHandoff(fixture.owner, fixture.lookup)).rejects.toThrow(
      failure,
    );
  });
});

describe('workspace conversation storage', () => {
  it('canonicalizes ObjectId hex principals for derive, upsert, read and CAS without folding synthetic ids', async () => {
    const lower = { userId: '507f191e810c19729de860ea' };
    const upper = { userId: lower.userId.toUpperCase() };
    expect(workspaceMasterConversationId(upper)).toBe(workspaceMasterConversationId(lower));
    expect(workspaceMasterConversationId({ userId: 'Synthetic' })).not.toBe(
      workspaceMasterConversationId({ userId: 'synthetic' }),
    );
    const [first, second] = await Promise.all([
      workspace.ensureMasterConversation(upper, masterInput),
      workspace.ensureMasterConversation(lower, masterInput),
    ]);
    expect(first).toEqual(second);
    expect(await Conversation.countDocuments({})).toBe(1);
    expect(
      (await Conversation.findOne({ conversationId: first.conversationId }).lean())?.user,
    ).toBe(lower.userId);
    expect(await workspace.getWorkspaceConversation(upper, first.conversationId)).toEqual(first);
    expect((await workspace.listWorkspaceConversations(upper)).items).toEqual([first]);
    expect(
      await workspace.updateWorkspaceDescription(upper, first.conversationId, 'purpose', 0),
    ).toMatchObject({ status: 'updated', conversation: { descriptionRevision: 1 } });
    expect(
      await conversations.saveConvo(
        { userId: upper.userId, isTemporary: true },
        {
          conversationId: first.conversationId,
        },
      ),
    ).not.toHaveProperty('message');
    expect(await workspace.getWorkspaceConversation(lower, first.conversationId)).not.toBeNull();
  });

  it('computes the same reserved identity without storage and distinguishes tenant/user tuple boundaries', () => {
    const lookup = jest.spyOn(Conversation, 'exists');
    const write = jest.spyOn(Conversation, 'findOneAndUpdate');
    const id = workspaceMasterConversationId(scope);
    expect(workspaceMasterConversationId({ ...scope })).toBe(id);
    expect(
      new Set([
        id,
        workspaceMasterConversationId({ ...scope, tenantId: 'tenant-a' }),
        workspaceMasterConversationId({ userId: 'other' }),
        workspaceMasterConversationId({ tenantId: 'a:b', userId: 'c' }),
        workspaceMasterConversationId({ tenantId: 'a', userId: 'b:c' }),
      ]).size,
    ).toBe(5);
    expect(() => workspaceMasterConversationId({ userId: '' })).toThrow('WORKSPACE_SCOPE_INVALID');
    expect(() => workspaceMasterConversationId({ ...scope, tenantId: '' })).toThrow(
      'WORKSPACE_SCOPE_INVALID',
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('atomically creates a single root Master, preserving its initial agent and title', async () => {
    const results = await runAsSystem(async () =>
      Promise.all(
        Array.from({ length: 16 }, () => workspace.ensureMasterConversation(scope, masterInput)),
      ),
    );
    expect(new Set(results.map((result) => result.conversationId)).size).toBe(1);
    const master = results[0];
    expect(master.conversationId).toBe(workspaceMasterConversationId(scope));
    expect(master.conversationId).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
    expect(master).toEqual({
      conversationId: master.conversationId,
      title: 'Master',
      description: '',
      descriptionRevision: 0,
      agentId: 'agent-master',
      isMaster: true,
    });
    await runAsSystem(async () => {
      expect(await Conversation.countDocuments({})).toBe(1);
      const stored = await Conversation.findOne({ conversationId: master.conversationId }).lean();
      expect(stored).toMatchObject({ endpoint: 'agents', workspaceRole: 'master', messages: [] });
      expect(stored?.subagentThread).toBeUndefined();
      expect(stored?.expiredAt).toBeFalsy();
      expect(stored?.createdAt).toBeInstanceOf(Date);
      expect(
        await workspace.ensureMasterConversation(scope, { agentId: 'changed', title: 'changed' }),
      ).toEqual(master);
    });
  });

  it('separates users and exact tenant scopes, including absent versus null tenants', async () => {
    await runAsSystem(async () => {
      const masters = await Promise.all([
        workspace.ensureMasterConversation(scope, masterInput),
        workspace.ensureMasterConversation({ ...scope, tenantId: 'tenant-a' }, masterInput),
        workspace.ensureMasterConversation({ userId: 'other' }, masterInput),
      ]);
      expect(new Set(masters.map((master) => master.conversationId)).size).toBe(3);
      expect(await workspace.getWorkspaceConversation(scope, masters[1].conversationId)).toBeNull();
      expect(
        await workspace.getWorkspaceConversation(
          { ...scope, tenantId: 'tenant-b' },
          masters[1].conversationId,
        ),
      ).toBeNull();
    });
    await seed('null-tenant');
    await Conversation.collection.updateOne(
      { conversationId: 'null-tenant' },
      { $set: { tenantId: null } },
    );
    expect(await workspace.getWorkspaceConversation(scope, 'null-tenant')).toBeNull();
  });

  it('retries duplicate-key races at the same identity and refuses an occupied non-Master identity', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    const duplicate = new mongoose.mongo.MongoServerError({
      code: 11000,
      message: 'duplicate key',
    });
    const spy = jest
      .spyOn(Conversation.collection, 'findOneAndUpdate')
      .mockRejectedValueOnce(duplicate);
    expect(await workspace.ensureMasterConversation(scope, masterInput)).toEqual(master);
    spy.mockRestore();
    await Conversation.collection.updateOne(
      { conversationId: master.conversationId },
      { $unset: { workspaceRole: '' } },
    );
    await expect(workspace.ensureMasterConversation(scope, masterInput)).rejects.toMatchObject({
      code: 11000,
    });
    expect(await Conversation.countDocuments({})).toBe(1);
  });

  it('excludes temporary, child, actor, expired, archived and non-owner conversations', async () => {
    await seed('visible', { lastResponseMessageId: 'reply' });
    await seed('temporary', { isTemporary: true });
    await seed('temporary-future', { isTemporary: true, expiredAt: new Date(Date.now() + 60000) });
    await seed('expired', { expiredAt: new Date(Date.now() - 60000) });
    await seed('archived', { isArchived: true });
    await seed('other', { user: 'other' });
    // Raw writes isolate visibility from unrelated actor/subagent required-field validation.
    for (const field of ['subagentThread', 'agentEventActor', 'agentEventBinding']) {
      await seed(field);
      await Conversation.collection.updateOne({ conversationId: field }, { $set: { [field]: {} } });
    }
    const page = await workspace.listWorkspaceConversations(scope);
    expect(page.items.map((item) => item.conversationId)).toEqual(['visible']);
    expect(page.items[0]).not.toHaveProperty('lastResponseMessageId');
    expect(await workspace.getWorkspaceConversation(scope, 'visible')).toMatchObject({
      lastResponseMessageId: 'reply',
      descriptionRevision: 0,
    });
    for (const id of [
      'temporary',
      'temporary-future',
      'expired',
      'archived',
      'other',
      'subagentThread',
      'agentEventActor',
      'agentEventBinding',
    ]) {
      expect(await workspace.getWorkspaceConversation(scope, id)).toBeNull();
      expect(await workspace.updateWorkspaceDescription(scope, id, 'blocked', 0)).toEqual({
        status: 'not_found',
      });
    }
  });

  it('applies allowlists before keyset paging, returns metadata only and treats search literally', async () => {
    for (const id of ['a', 'b', 'c', 'd'])
      await seed(id, { messages: [new mongoose.Types.ObjectId()] });
    await workspace.updateWorkspaceDescription(scope, 'd', 'contains [literal]', 0);
    const first = await workspace.listWorkspaceConversations(scope, {
      allowedConversationIds: ['b', 'd'],
      limit: 1,
    });
    expect(first.items.map((item) => item.conversationId)).toEqual(['b']);
    expect(first.nextCursor).toBe('b');
    const second = await workspace.listWorkspaceConversations(scope, {
      allowedConversationIds: ['b', 'd'],
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.conversationId)).toEqual(['d']);
    expect(second.nextCursor).toBeUndefined();
    expect(Object.keys(second.items[0]).sort()).toEqual([
      'conversationId',
      'description',
      'descriptionRevision',
      'isMaster',
      'title',
    ]);
    expect(
      await workspace.listWorkspaceConversations(scope, { allowedConversationIds: [] }),
    ).toEqual({ items: [] });
    const search = await workspace.listWorkspaceConversations(scope, { search: '[literal]' });
    expect(search.items.map((item) => item.conversationId)).toEqual(['d']);
  });

  it('caps page sizes and rejects malformed pagination and scope inputs', async () => {
    await runAsSystem(async () => {
      await Conversation.insertMany(
        Array.from({ length: 102 }, (_, index) => ({
          user: scope.userId,
          conversationId: `room-${String(index).padStart(3, '0')}`,
          title: 'Room',
          endpoint: 'agents',
        })),
      );
    });
    expect((await workspace.listWorkspaceConversations(scope, { limit: 1000 })).items).toHaveLength(
      100,
    );
    for (const limit of [0, -1, 1.5, NaN]) {
      await expect(workspace.listWorkspaceConversations(scope, { limit })).rejects.toThrow(
        'WORKSPACE_LIMIT_INVALID',
      );
    }
    await expect(workspace.listWorkspaceConversations(scope, { cursor: '' })).rejects.toThrow(
      'WORKSPACE_CURSOR_INVALID',
    );
    await expect(
      workspace.listWorkspaceConversations(scope, { search: 'x'.repeat(257) }),
    ).rejects.toThrow('WORKSPACE_SEARCH_INVALID');
    await expect(workspace.ensureMasterConversation({ userId: '' }, masterInput)).rejects.toThrow(
      'WORKSPACE_SCOPE_INVALID',
    );
    await expect(
      workspace.ensureMasterConversation(scope, { agentId: '', title: 'Master' }),
    ).rejects.toThrow('WORKSPACE_MASTER_INPUT_INVALID');
  });

  it('allows exactly one CAS winner from missing revision zero and preserves empty descriptions', async () => {
    await seed('cas');
    const results = await Promise.all([
      workspace.updateWorkspaceDescription(scope, 'cas', 'first', 0),
      workspace.updateWorkspaceDescription(scope, 'cas', 'second', 0),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['conflict', 'updated']);
    expect(await workspace.updateWorkspaceDescription(scope, 'cas', '', 1)).toMatchObject({
      status: 'updated',
      conversation: { description: '', descriptionRevision: 2 },
    });
    expect(await workspace.updateWorkspaceDescription(scope, 'missing', 'value', 0)).toEqual({
      status: 'not_found',
    });
    await expect(workspace.updateWorkspaceDescription(scope, 'cas', 'value', -1)).rejects.toThrow(
      'WORKSPACE_DESCRIPTION_INPUT_INVALID',
    );
  });

  it('CAS matches explicit and null revision zero and cannot update a same-id tenant neighbor', async () => {
    await seed('shared', { workspaceDescriptionRevision: 0 });
    await seed('shared', { tenantId: 'tenant-a', workspaceDescription: 'tenant text' });
    expect(
      await workspace.updateWorkspaceDescription(scope, 'shared', 'legacy text', 0),
    ).toMatchObject({ status: 'updated', conversation: { descriptionRevision: 1 } });
    await runAsSystem(async () => {
      expect(
        await workspace.getWorkspaceConversation({ ...scope, tenantId: 'tenant-a' }, 'shared'),
      ).toMatchObject({ description: 'tenant text', descriptionRevision: 0 });
      expect(
        await workspace.updateWorkspaceDescription(
          { ...scope, tenantId: 'tenant-b' },
          'shared',
          'blocked',
          0,
        ),
      ).toEqual({ status: 'not_found' });
    });
    await seed('null-revision');
    await Conversation.collection.updateOne(
      { conversationId: 'null-revision' },
      {
        $set: { workspaceDescriptionRevision: null },
      },
    );
    expect(
      await workspace.updateWorkspaceDescription(scope, 'null-revision', 'text', 0),
    ).toMatchObject({ status: 'updated', conversation: { descriptionRevision: 1 } });
  });

  it('propagates database failures instead of returning absence or successful metadata', async () => {
    await seed('failure');
    const failure = new Error('storage unavailable');
    const spy = jest
      .spyOn(Conversation.collection, 'findOneAndUpdate')
      .mockRejectedValueOnce(failure);
    await expect(
      workspace.updateWorkspaceDescription(scope, 'failure', 'value', 0),
    ).rejects.toThrow(failure);
    spy.mockRestore();
    const readSpy = jest.spyOn(Conversation.collection, 'findOne').mockRejectedValueOnce(failure);
    await expect(workspace.getWorkspaceConversation(scope, 'failure')).rejects.toThrow(failure);
    readSpy.mockRestore();
  });

  it('strips forged fields and dotted paths on save, unset and import while retaining server metadata', async () => {
    await seed('owned');
    await workspace.updateWorkspaceDescription(scope, 'owned', 'server text', 0);
    const admission = {
      queuedTurnId: new mongoose.Types.ObjectId().toString(),
      claimId: 'server-claim',
      descriptionRevision: 1,
    };
    // Seed an existing server proof: this case tests generic save/import stripping only.
    await Conversation.updateOne(
      { conversationId: 'owned', user: scope.userId },
      { $set: { workspaceAdmission: admission } },
    );
    const forged = {
      workspaceRole: 'master',
      workspaceDescription: 'forged',
      workspaceDescriptionRevision: 99,
      workspaceAdmission: { queuedTurnId: 'forged', claimId: 'forged', descriptionRevision: 99 },
      'workspaceAdmission.claimId': 'forged',
      'workspaceDescription.child': 'forged',
      'workspaceRole.child': 'forged',
      'workspaceDescriptionRevision.child': 99,
    };
    await conversations.saveConvo(
      { userId: scope.userId },
      { conversationId: 'owned', ...forged },
      {
        unsetFields: Object.fromEntries(Object.keys(forged).map((key) => [key, 1])),
      },
    );
    await conversations.bulkSaveConvos([
      { user: scope.userId, conversationId: 'owned', ...forged },
    ]);
    expect(await workspace.getWorkspaceConversation(scope, 'owned')).toMatchObject({
      description: 'server text',
      descriptionRevision: 1,
      isMaster: false,
    });
    expect(
      (await Conversation.findOne({ conversationId: 'owned' }).select('+workspaceAdmission').lean())
        ?.workspaceAdmission,
    ).toEqual(admission);
    await conversations.saveConvo(
      { userId: scope.userId },
      { conversationId: 'forged-save', ...forged },
    );
    await conversations.bulkSaveConvos([
      { user: scope.userId, conversationId: 'forged-import', ...forged },
    ]);
    for (const id of ['forged-save', 'forged-import']) {
      const stored = await Conversation.findOne({ conversationId: id })
        .select('+workspaceAdmission')
        .lean();
      expect(stored?.workspaceRole).toBeUndefined();
      expect(stored?.workspaceDescription).toBeUndefined();
      expect(stored?.workspaceDescriptionRevision).toBeUndefined();
      expect(stored?.workspaceAdmission).toBeUndefined();
    }
  });

  it('protects Master from direct and bulk delete, archive and import overwrites', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    await seed('ordinary');
    await expect(
      conversations.deleteConvos(scope.userId, { conversationId: master.conversationId }),
    ).rejects.toThrow('WORKSPACE_MASTER_PROTECTED');
    await expect(
      conversations.saveConvo(
        { userId: scope.userId },
        {
          conversationId: master.conversationId,
          isArchived: true,
        },
      ),
    ).resolves.toEqual({ message: 'WORKSPACE_MASTER_PROTECTED' });
    await expect(
      conversations.bulkSaveConvos([
        {
          user: scope.userId,
          conversationId: master.conversationId,
          isArchived: true,
        },
      ]),
    ).rejects.toThrow();
    expect(await workspace.getWorkspaceConversation(scope, master.conversationId)).toEqual(master);
    expect(await conversations.archiveAllConvos(scope.userId)).toEqual({ archivedCount: 1 });
    await conversations.deleteConvos(scope.userId, {});
    expect(await workspace.getWorkspaceConversation(scope, master.conversationId)).toEqual(master);
    expect(await Conversation.countDocuments({})).toBe(1);
  });

  it('retains Master and its messages through forced and ordinary retention while saving normal turns', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    const messages = createMessageMethods(mongoose);
    await mongoose.models.Message.create({
      user: scope.userId,
      conversationId: master.conversationId,
      messageId: 'master-message',
      text: 'persisted',
    });
    const configs = [
      { retentionMode: RetentionMode.EPHEMERAL, temporaryChatRetention: 1 },
      { retentionMode: RetentionMode.ALL, generalChatRetention: 1, temporaryChatRetention: 1 },
      { retentionMode: RetentionMode.TEMPORARY, temporaryChatRetention: 1 },
    ];
    for (const interfaceConfig of configs) {
      await messages.saveMessage(
        {
          userId: scope.userId,
          isTemporary: true,
          expiredAt: new Date(Date.now() + 60000),
          interfaceConfig,
        },
        { conversationId: master.conversationId, messageId: 'master-message', text: 'persisted' },
      );
      await conversations.saveConvo(
        {
          userId: scope.userId,
          isTemporary: true,
          expiredAt: new Date(Date.now() + 60000),
          interfaceConfig,
        },
        {
          conversationId: master.conversationId,
          title: 'Updated Master',
          agent_id: 'forged-agent',
          endpoint: 'openAI',
          subagentThread: { rootConversationId: 'forged' },
        },
      );
      await conversations.stampForcedRetention(
        { userId: scope.userId, interfaceConfig },
        {
          conversationId: master.conversationId,
          messageIds: ['master-message'],
        },
      );
    }
    await conversations.saveConvo(
      {
        userId: scope.userId,
        interfaceConfig: { retentionMode: RetentionMode.ALL, generalChatRetention: 1 },
      },
      { conversationId: master.conversationId },
      {
        unsetFields: { conversationId: 1, agent_id: 1, endpoint: 1, tenantId: 1 },
      },
    );
    await messages.saveMessage(
      {
        userId: scope.userId,
        interfaceConfig: { retentionMode: RetentionMode.ALL, generalChatRetention: 1 },
      },
      { conversationId: master.conversationId, messageId: 'master-message', text: 'persisted' },
    );
    const stored = await Conversation.findOne({ conversationId: master.conversationId }).lean();
    expect(stored).toMatchObject({
      workspaceRole: 'master',
      isTemporary: false,
      title: 'Updated Master',
      agent_id: masterInput.agentId,
      endpoint: 'agents',
    });
    expect(stored?.expiredAt).toBeFalsy();
    expect(stored?.subagentThread).toBeUndefined();
    const message = await mongoose.models.Message.findOne({ messageId: 'master-message' }).lean<{
      expiredAt?: Date;
      isTemporary?: boolean;
    }>();
    expect(message?.expiredAt).toBeFalsy();
    expect(message?.isTemporary).not.toBe(true);
    await expect(
      conversations.saveConvo(
        { userId: scope.userId },
        {
          conversationId: master.conversationId,
          newConversationId: 'moved-master',
        },
      ),
    ).resolves.toEqual({ message: 'WORKSPACE_MASTER_PROTECTED' });
    expect(await Conversation.exists({ conversationId: 'moved-master' })).toBeNull();
    expect(await workspace.getWorkspaceConversation(scope, master.conversationId)).not.toBeNull();
    expect(
      await conversations.saveConvo(
        { userId: scope.userId },
        {
          conversationId: master.conversationId,
          isArchived: 'true',
        },
      ),
    ).toEqual({ message: 'WORKSPACE_MASTER_PROTECTED' });
  });

  it('protects a tenant Master using verified native scope rather than the identity tenant', async () => {
    const nativeScope = { ...scope, tenantId: 'native-tenant' };
    await tenantStorage.run(
      {
        tenantId: 'identity-tenant',
        nativeDataScope: { kind: 'tenant', tenantId: nativeScope.tenantId },
      },
      async () => {
        const master = await workspace.ensureMasterConversation(nativeScope, masterInput);
        await conversations.saveConvo(
          {
            userId: scope.userId,
            isTemporary: true,
            interfaceConfig: { retentionMode: RetentionMode.EPHEMERAL, temporaryChatRetention: 1 },
          },
          { conversationId: master.conversationId },
        );
        expect(
          await workspace.getWorkspaceConversation(nativeScope, master.conversationId),
        ).toEqual(master);
        await expect(
          conversations.deleteConvos(scope.userId, { conversationId: master.conversationId }),
        ).rejects.toThrow('WORKSPACE_MASTER_PROTECTED');
        expect(await conversations.archiveAllConvos(scope.userId)).toEqual({ archivedCount: 0 });
      },
    );
  });

  it('keeps ordinary retention behavior without a Master lookup', async () => {
    await seed('ordinary-retention');
    const lookup = jest.spyOn(Conversation, 'exists');
    await conversations.saveConvo(
      {
        userId: scope.userId,
        isTemporary: true,
        interfaceConfig: { retentionMode: RetentionMode.EPHEMERAL, temporaryChatRetention: 1 },
      },
      { conversationId: 'ordinary-retention' },
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(
      await Conversation.findOne({ conversationId: 'ordinary-retention' }).lean(),
    ).toMatchObject({ isTemporary: true, expiredAt: expect.any(Date) });
  });

  it('import failure cleanup preserves Master messages and root in the exact owner/tenant scope', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    await seed('cleanup');
    // Also protect stored roles independently of the canonical-id shortcut.
    await seed('noncanonical-master', { workspaceRole: 'master' });
    await runAsSystem(async () => {
      await mongoose.models.Message.insertMany(
        [master.conversationId, 'cleanup', 'noncanonical-master'].map((conversationId) => ({
          user: scope.userId,
          conversationId,
          messageId: `msg-${conversationId}`,
          text: 'history',
        })),
      );
    });
    const imports = createConversationImportMethods(mongoose);
    const cleanup = {
      user: scope.userId,
      conversationIds: [master.conversationId, 'cleanup', 'noncanonical-master'],
    };
    await imports.deleteImportedMessages(cleanup);
    await imports.deleteImportedConversations(cleanup);
    expect(await workspace.getWorkspaceConversation(scope, master.conversationId)).toEqual(master);
    expect(await Conversation.exists({ conversationId: 'noncanonical-master' })).not.toBeNull();
    expect(await Conversation.exists({ conversationId: 'cleanup' })).toBeNull();
    expect(await mongoose.models.Message.countDocuments({})).toBe(2);
  });

  it('only explicit account/legal erasure can delete Master and its history', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    await mongoose.models.Message.create({
      user: scope.userId,
      conversationId: master.conversationId,
      messageId: 'erase-master-message',
      text: 'history',
    });
    await expect(
      conversations.deleteConvos(
        scope.userId,
        { conversationId: master.conversationId },
        { allowEmpty: true },
      ),
    ).rejects.toThrow('WORKSPACE_MASTER_PROTECTED');
    const result = await conversations.deleteConvos(
      scope.userId,
      {},
      { allowEmpty: true, purpose: 'user_erasure' },
    );
    expect(result.conversationIds).toContain(master.conversationId);
    expect(await workspace.getWorkspaceConversation(scope, master.conversationId)).toBeNull();
    expect(await mongoose.models.Message.countDocuments({})).toBe(0);
  });

  it('protects Master history from the ordinary delete-all message sweep without preserving unrelated scopes', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    await runAsSystem(async () => {
      await mongoose.models.Message.insertMany([
        { user: scope.userId, conversationId: master.conversationId, messageId: 'protected' },
        {
          user: scope.userId,
          tenantId: 'another-tenant',
          conversationId: master.conversationId,
          messageId: 'tenant-neighbor',
        },
        { user: scope.userId, conversationId: 'ordinary', messageId: 'ordinary' },
        { user: 'other-owner', conversationId: master.conversationId, messageId: 'other-owner' },
      ]);
      const result = await createMessageMethods(mongoose).deleteMessages({ user: scope.userId });
      expect(result.deletedCount).toBe(2);
      const remaining = await mongoose.models.Message.find({}).lean();
      expect(remaining.map((message) => message.messageId).sort()).toEqual([
        'other-owner',
        'protected',
      ]);
    });
  });

  it('fails closed when Master history protection cannot read its storage scope', async () => {
    const master = await workspace.ensureMasterConversation(scope, masterInput);
    await mongoose.models.Message.create({
      user: scope.userId,
      conversationId: master.conversationId,
      messageId: 'protected',
    });
    const failure = new Error('conversation storage unavailable');
    jest.spyOn(Conversation, 'find').mockImplementationOnce(() => {
      throw failure;
    });
    await expect(
      createMessageMethods(mongoose).deleteMessages({ user: scope.userId }),
    ).rejects.toThrow(failure);
    expect(await mongoose.models.Message.countDocuments({})).toBe(1);
  });
});
