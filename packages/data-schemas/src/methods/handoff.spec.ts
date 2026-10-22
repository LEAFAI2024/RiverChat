import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkHandoffMethods, WorkHandoffConflictError } from './handoff';
import { createWorkHandoffModel } from '~/models/handoff';
import { createWorkHandoffDraftModel } from '~/models/handoffDraft';
import { tenantStorage } from '~/config/tenantContext';

let server: MongoMemoryServer;
const WorkHandoff = createWorkHandoffModel(mongoose);
const WorkHandoffDraft = createWorkHandoffDraftModel(mongoose);
const methods = createWorkHandoffMethods(mongoose);
const senderUserId = new mongoose.Types.ObjectId().toString();
const recipientUserId = new mongoose.Types.ObjectId().toString();
const otherUserId = new mongoose.Types.ObjectId().toString();
const sender = { tenantId: 'team-one', userId: senderUserId };
const recipient = { tenantId: 'team-one', userId: recipientUserId };
const input = {
  id: 'handoff-test-1',
  recipientUserId,
  senderAgentId: 'work-agent',
  recipientAgentId: 'service-agent',
  groupId: '764',
  workOrderId: '1164',
  sourceVersion: 'work-order:1164:v7',
  instruction: 'Prepare a supervisor report; do not contact residents.',
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await WorkHandoff.init();
  await WorkHandoffDraft.init();
});

afterEach(async () => {
  await WorkHandoff.deleteMany({});
  await WorkHandoffDraft.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('persists one exact handoff across retries and refuses changed input under the same ID', async () => {
  const first = await methods.createWorkHandoff({ sender, input });
  expect(first).toMatchObject({ id: input.id, status: 'pending', revision: 0 });
  expect(await methods.createWorkHandoff({ sender, input })).toEqual(first);
  await expect(
    methods.createWorkHandoff({ sender, input: { ...input, instruction: 'Different work' } }),
  ).rejects.toBeInstanceOf(WorkHandoffConflictError);
  await expect(
    methods.createWorkHandoff({ sender: { ...sender, userId: otherUserId }, input }),
  ).rejects.toBeInstanceOf(WorkHandoffConflictError);
  expect(await WorkHandoff.countDocuments({})).toBe(1);
});

it('pauses only unclaimed work, fences stale revisions, and resumes under the same owner', async () => {
  await methods.createWorkHandoff({ sender, input });
  await expect(
    methods.pauseWorkHandoff({
      sender: { ...sender, userId: otherUserId },
      id: input.id,
      revision: 0,
    }),
  ).resolves.toMatchObject({ status: 'not_found' });
  await expect(
    methods.pauseWorkHandoff({ sender, id: input.id, revision: 0 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'paused', revision: 1 },
  });
  await expect(
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 1, leaseMs: 60_000 }),
  ).resolves.toMatchObject({ status: 'conflict' });
  await expect(
    methods.resumeWorkHandoff({ sender, id: input.id, revision: 0 }),
  ).resolves.toMatchObject({ status: 'conflict' });
  await expect(
    methods.resumeWorkHandoff({ sender, id: input.id, revision: 1 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'pending', revision: 2 },
  });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 2,
    leaseMs: 60_000,
  });
  expect(claim).toMatchObject({ status: 'updated', record: { status: 'running', revision: 3 } });
  await expect(
    methods.pauseWorkHandoff({ sender, id: input.id, revision: 3 }),
  ).resolves.toMatchObject({ status: 'conflict' });
});

it('allows cancellation of paused work but never resumes cancelled work', async () => {
  await methods.createWorkHandoff({ sender, input });
  await methods.pauseWorkHandoff({ sender, id: input.id, revision: 0 });
  await expect(
    methods.cancelWorkHandoff({ sender, id: input.id, revision: 1 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'cancelled', revision: 2 },
  });
  await expect(
    methods.resumeWorkHandoff({ sender, id: input.id, revision: 2 }),
  ).resolves.toMatchObject({ status: 'conflict' });
});

it('does not turn a waiting approval into claimable work through pause and resume', async () => {
  await methods.createWorkHandoff({ sender, input });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (claim.status !== 'updated') throw new Error('Expected claim');
  await methods.updateWorkHandoff({
    recipient,
    id: input.id,
    revision: 1,
    claimToken: claim.claimToken,
    to: 'waiting',
    waitingReason: 'approval',
    waitingRef: 'approval:supervisor:1',
  });
  await expect(
    methods.pauseWorkHandoff({ sender, id: input.id, revision: 2 }),
  ).resolves.toMatchObject({ status: 'conflict' });
  await expect(
    methods.resumeWorkHandoff({ sender, id: input.id, revision: 2 }),
  ).resolves.toMatchObject({ status: 'conflict' });
  await expect(methods.getReceivedWorkHandoff({ recipient, id: input.id })).resolves.toMatchObject({
    status: 'waiting',
    waitingReason: 'approval',
    waitingRef: 'approval:supervisor:1',
  });
});

it('shows the work only to its exact recipient and tenant', async () => {
  await methods.createWorkHandoff({ sender, input });
  await expect(methods.getSentWorkHandoff({ sender, id: input.id })).resolves.toMatchObject({
    id: input.id,
  });
  await expect(
    methods.getSentWorkHandoff({ sender: { ...sender, userId: otherUserId }, id: input.id }),
  ).resolves.toBeNull();
  await expect(
    methods.getSentWorkHandoff({ sender: { ...sender, tenantId: 'team-two' }, id: input.id }),
  ).resolves.toBeNull();
  await expect(methods.getReceivedWorkHandoff({ recipient, id: input.id })).resolves.toMatchObject({
    id: input.id,
    instruction: input.instruction,
  });
  await expect(
    methods.getReceivedWorkHandoff({
      recipient: { ...recipient, userId: otherUserId },
      id: input.id,
    }),
  ).resolves.toBeNull();
  await expect(
    methods.getReceivedWorkHandoff({
      recipient: { ...recipient, tenantId: 'team-two' },
      id: input.id,
    }),
  ).resolves.toBeNull();
  await expect(methods.listReceivedWorkHandoffs({ recipient })).resolves.toMatchObject({
    records: [expect.objectContaining({ id: input.id })],
  });
  await expect(
    methods.listReceivedWorkHandoffs({ recipient: { ...recipient, userId: otherUserId } }),
  ).resolves.toEqual({ records: [] });
  await expect(
    methods.listReceivedWorkHandoffs({ recipient: { ...recipient, tenantId: 'team-two' } }),
  ).resolves.toEqual({ records: [] });
});

it('requires the exact tenant, Group and Work Order for an administrative storage lookup', async () => {
  await methods.createWorkHandoff({ sender, input });
  const actor = { tenantId: sender.tenantId, userId: otherUserId };
  const scope = {
    actor,
    id: input.id,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
  };
  await expect(methods.getScopedWorkHandoff(scope)).resolves.toMatchObject({
    id: input.id,
    instruction: input.instruction,
  });
  await expect(
    methods.getScopedWorkHandoff({ ...scope, actor: { ...actor, tenantId: 'team-two' } }),
  ).resolves.toBeNull();
  await expect(methods.getScopedWorkHandoff({ ...scope, groupId: '772' })).resolves.toBeNull();
  await expect(methods.getScopedWorkHandoff({ ...scope, workOrderId: '1165' })).resolves.toBeNull();
  await expect(methods.getScopedWorkHandoff({ ...scope, groupId: '' })).rejects.toThrow(
    'INVALID_WORK_HANDOFF_SCOPE',
  );
});

it('pages past 50 completed records to find older pending work', async () => {
  await methods.createWorkHandoff({ sender, input });
  await WorkHandoff.insertMany(
    Array.from({ length: 50 }, (_, index) => ({
      id: `handoff-completed-${index}`,
      tenantId: sender.tenantId,
      senderUser: sender.userId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      workOrderId: input.workOrderId,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'completed',
      resultRef: `receipt:${index}`,
    })),
  );
  const first = await methods.listReceivedWorkHandoffs({ recipient });
  expect(first.records).toHaveLength(50);
  expect(first.nextCursor).toMatch(/^[a-f\d]{24}$/);
  const second = await methods.listReceivedWorkHandoffs({ recipient, cursor: first.nextCursor });
  expect(second.records).toMatchObject([{ id: input.id, status: 'pending' }]);
  expect(second.nextCursor).toBeUndefined();
  await expect(methods.listReceivedWorkHandoffs({ recipient, cursor: 'invalid' })).rejects.toThrow(
    'INVALID_WORK_HANDOFF_CURSOR',
  );
});

it('pages only exact sender, tenant, Group and Work Order handoffs', async () => {
  await methods.createWorkHandoff({ sender, input });
  await WorkHandoff.insertMany(
    Array.from({ length: 50 }, (_, index) => ({
      id: `sent-${index}`,
      tenantId: sender.tenantId,
      senderUser: sender.userId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      workOrderId: input.workOrderId,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    })),
  );
  const page = await methods.listSentWorkHandoffs({ sender, groupId: '764', workOrderOnly: true });
  expect(page.records).toHaveLength(50);
  expect(page.nextCursor).toMatch(/^[a-f\d]{24}$/);
  const older = await methods.listSentWorkHandoffs({
    sender,
    groupId: '764',
    cursor: page.nextCursor,
    workOrderOnly: true,
  });
  expect(older.records).toMatchObject([{ id: input.id, status: 'pending' }]);
  expect(older.nextCursor).toBeUndefined();
  for (const other of [
    { ...sender, userId: otherUserId },
    { ...sender, tenantId: 'team-two' },
  ]) {
    await expect(
      methods.listSentWorkHandoffs({ sender: other, groupId: '764', workOrderOnly: true }),
    ).resolves.toEqual({ records: [] });
  }
  await expect(
    methods.listSentWorkHandoffs({ sender, groupId: '765', workOrderOnly: true }),
  ).resolves.toEqual({ records: [] });
  await expect(
    methods.listSentWorkHandoffs({ sender, groupId: '764', cursor: 'bad', workOrderOnly: true }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_CURSOR');
});

it('pages tenant-wide administrator discovery without returning another tenant or task-only rows', async () => {
  await methods.createWorkHandoff({ sender, input });
  await WorkHandoff.insertMany([
    ...Array.from({ length: 50 }, (_, index) => ({
      id: `admin-${index}`,
      tenantId: sender.tenantId,
      senderUser: index % 2 ? sender.userId : otherUserId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      workOrderId: input.workOrderId,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    })),
    {
      id: 'foreign-tenant',
      tenantId: 'team-two',
      senderUser: otherUserId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      workOrderId: input.workOrderId,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    },
    {
      id: 'task-only',
      tenantId: sender.tenantId,
      senderUser: otherUserId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      taskId: '42',
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    },
  ]);
  const admin = { tenantId: sender.tenantId, userId: otherUserId };
  const first = await methods.listAdministrativeWorkHandoffs({ actor: admin, groupId: '764' });
  expect(first.records).toHaveLength(50);
  expect(first.records[0]).not.toHaveProperty('instruction');
  expect(first.records[0]).not.toHaveProperty('sourceVersion');
  expect(first.nextCursor).toMatch(/^[a-f\d]{24}$/);
  const second = await methods.listAdministrativeWorkHandoffs({
    actor: admin,
    groupId: '764',
    cursor: first.nextCursor,
  });
  expect(second.records.map(({ id }) => id)).toEqual([input.id]);
  expect(second.nextCursor).toBeUndefined();
  expect(first.records.some(({ senderUserId }) => senderUserId === sender.userId)).toBe(true);
  expect(first.records.some(({ id }) => id === 'foreign-tenant' || id === 'task-only')).toBe(false);
  await expect(
    methods.listAdministrativeWorkHandoffs({ actor: admin, cursor: 'bad' }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_CURSOR');
  await expect(
    methods.listAdministrativeWorkHandoffs({ actor: admin, groupId: 'bad' }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_GROUP');
});

it('filters the requested Group before pagination, even when newer Groups fill a page', async () => {
  await methods.createWorkHandoff({ sender, input });
  await WorkHandoff.insertMany(
    Array.from({ length: 50 }, (_, index) => ({
      id: `other-group-${index}`,
      tenantId: sender.tenantId,
      senderUser: sender.userId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: '765',
      workOrderId: input.workOrderId,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    })),
  );
  await expect(
    methods.listReceivedWorkHandoffs({ recipient, groupId: '764' }),
  ).resolves.toMatchObject({
    records: [expect.objectContaining({ id: input.id })],
  });
  await expect(
    methods.listReceivedWorkHandoffs({ recipient, groupId: '765' }),
  ).resolves.toMatchObject({
    records: expect.arrayContaining([expect.objectContaining({ id: 'other-group-0' })]),
  });
});

it('filters Task-only handoffs before a Work Order page is limited', async () => {
  await methods.createWorkHandoff({ sender, input });
  await WorkHandoff.insertMany(
    Array.from({ length: 50 }, (_, index) => ({
      id: `task-only-${index}`,
      tenantId: sender.tenantId,
      senderUser: sender.userId,
      recipientUser: recipient.userId,
      senderAgentId: input.senderAgentId,
      recipientAgentId: input.recipientAgentId,
      groupId: input.groupId,
      taskId: `task-${index}`,
      sourceVersion: input.sourceVersion,
      instruction: input.instruction,
      status: 'pending',
    })),
  );
  await expect(
    methods.listReceivedWorkHandoffs({ recipient, groupId: '764', workOrderOnly: true }),
  ).resolves.toMatchObject({
    records: [expect.objectContaining({ id: input.id })],
  });
});

it('rejects a handoff whose explicit tenant conflicts with the active tenant context', async () => {
  await expect(
    tenantStorage.run({ tenantId: 'team-two' }, async () =>
      methods.createWorkHandoff({ sender, input }),
    ),
  ).rejects.toThrow('WORK_HANDOFF_TENANT_MISMATCH');
  expect(await WorkHandoff.countDocuments({})).toBe(0);
});

it('claims once atomically, rejects stale retries and keeps pending cancellation separate', async () => {
  const created = await methods.createWorkHandoff({ sender, input });
  await expect(
    methods.claimWorkHandoff({
      recipient: { ...recipient, userId: otherUserId },
      id: input.id,
      revision: 0,
      leaseMs: 60_000,
    }),
  ).resolves.toEqual({ status: 'not_found' });
  const claimed = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  expect(claimed).toMatchObject({ status: 'updated', record: { status: 'running', revision: 1 } });
  await expect(
    methods.claimWorkHandoff({
      recipient,
      id: input.id,
      revision: created.revision,
      leaseMs: 60_000,
    }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.cancelWorkHandoff({ sender, id: input.id, revision: created.revision }),
  ).resolves.toEqual({ status: 'conflict' });
});

it('allows sender cancellation before a recipient claim but never a later claim', async () => {
  await methods.createWorkHandoff({ sender, input });
  await expect(
    methods.cancelWorkHandoff({ sender, id: input.id, revision: 0 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'cancelled', revision: 1 },
  });
  await expect(
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 0, leaseMs: 60_000 }),
  ).resolves.toEqual({
    status: 'conflict',
  });
});

it('revises a pending instruction once, fences old claims, and rejects other senders', async () => {
  await methods.createWorkHandoff({ sender, input });
  const revised = await methods.revisePendingWorkHandoff({
    sender,
    id: input.id,
    revision: 0,
    instruction: 'Supervisor only; no resident notification.',
  });
  expect(revised).toMatchObject({
    status: 'updated',
    record: { instruction: 'Supervisor only; no resident notification.', revision: 1 },
  });
  await expect(
    methods.revisePendingWorkHandoff({ sender, id: input.id, revision: 0, instruction: 'Stale' }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.revisePendingWorkHandoff({
      sender: { ...sender, userId: otherUserId },
      id: input.id,
      revision: 1,
      instruction: 'Unauthorized',
    }),
  ).resolves.toEqual({ status: 'not_found' });
  await expect(
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 0, leaseMs: 60_000 }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 1, leaseMs: 60_000 }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'running', revision: 2 } });
  await expect(
    methods.revisePendingWorkHandoff({
      sender,
      id: input.id,
      revision: 2,
      instruction: 'Too late',
    }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(methods.getReceivedWorkHandoff({ recipient, id: input.id })).resolves.toMatchObject({
    instruction: 'Supervisor only; no resident notification.',
  });
});

it('lets only one concurrent pending instruction revision win', async () => {
  await methods.createWorkHandoff({ sender, input });
  const outcomes = await Promise.all([
    methods.revisePendingWorkHandoff({ sender, id: input.id, revision: 0, instruction: 'First' }),
    methods.revisePendingWorkHandoff({ sender, id: input.id, revision: 0, instruction: 'Second' }),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === 'updated')).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === 'conflict')).toHaveLength(1);
});

it('atomically changes only an unclaimed pending recipient and revokes the old recipient lookup', async () => {
  await methods.createWorkHandoff({ sender, input });
  const change = {
    sender,
    id: input.id,
    revision: 0,
    currentRecipientUserId: recipientUserId,
    recipientUserId: otherUserId,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
  };
  await expect(methods.reassignPendingWorkHandoff(change)).resolves.toMatchObject({
    status: 'updated',
    record: { recipientUserId: otherUserId, revision: 1, status: 'pending' },
  });
  await expect(methods.getReceivedWorkHandoff({ recipient, id: input.id })).resolves.toBeNull();
  await expect(
    methods.getReceivedWorkHandoff({
      recipient: { ...recipient, userId: otherUserId },
      id: input.id,
    }),
  ).resolves.toMatchObject({ recipientUserId: otherUserId });
  await expect(methods.reassignPendingWorkHandoff(change)).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.reassignPendingWorkHandoff({
      ...change,
      sender: { ...sender, userId: new mongoose.Types.ObjectId().toString() },
      revision: 1,
    }),
  ).resolves.toEqual({ status: 'not_found' });
});

it('fences recipient reassignment against concurrent claim, mismatched scope and existing drafts', async () => {
  await methods.createWorkHandoff({ sender, input });
  const change = {
    sender,
    id: input.id,
    revision: 0,
    currentRecipientUserId: recipientUserId,
    recipientUserId: otherUserId,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
  };
  await expect(methods.reassignPendingWorkHandoff({ ...change, groupId: '772' })).resolves.toEqual({
    status: 'conflict',
  });
  const outcomes = await Promise.all([
    methods.reassignPendingWorkHandoff(change),
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 0, leaseMs: 60_000 }),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === 'updated')).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === 'conflict')).toHaveLength(1);
  const current = await methods.getSentWorkHandoff({ sender, id: input.id });
  expect(current?.status === 'running' || current?.recipientUserId === otherUserId).toBe(true);

  await WorkHandoff.deleteMany({});
  const draftHandoff = { ...input, id: '66c4cf37-985b-49f9-97e6-55d02eaf53c8' };
  await methods.createWorkHandoff({ sender, input: draftHandoff });
  await WorkHandoffDraft.create({
    id: 'e2ef7357-5452-4011-8e9b-975905cc3224',
    tenantId: sender.tenantId,
    handoffId: draftHandoff.id,
    recipientUser: recipientUserId,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
    sourceVersion: input.sourceVersion,
    content: 'Existing draft',
  });
  await expect(
    methods.reassignPendingWorkHandoff({ ...change, id: draftHandoff.id }),
  ).resolves.toEqual({
    status: 'conflict',
  });
});

it('lets only one concurrent sender cancellation win the same revision', async () => {
  await methods.createWorkHandoff({ sender, input });
  const outcomes = await Promise.all([
    methods.cancelWorkHandoff({ sender, id: input.id, revision: 0 }),
    methods.cancelWorkHandoff({ sender, id: input.id, revision: 0 }),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === 'updated')).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === 'conflict')).toHaveLength(1);
  await expect(methods.getSentWorkHandoff({ sender, id: input.id })).resolves.toMatchObject({
    status: 'cancelled',
    revision: 1,
  });
});

it('reclaims expired work with a new fence and rejects the former worker result', async () => {
  await methods.createWorkHandoff({ sender, input });
  const first = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (first.status !== 'updated') throw new Error('Expected first claim');
  await WorkHandoff.updateOne({ id: input.id }, { $set: { claimExpiresAt: new Date(0) } });
  const second = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 1,
    leaseMs: 60_000,
  });
  if (second.status !== 'updated') throw new Error('Expected reclaimed work');
  expect(second.claimToken).not.toBe(first.claimToken);
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: second.record.revision,
      claimToken: first.claimToken,
      to: 'completed',
      resultRef: 'receipt:old',
    }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: second.record.revision,
      claimToken: second.claimToken,
      to: 'completed',
      resultRef: 'receipt:new',
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'completed' } });
});

it('records cancellation requested during active work and fences out completion', async () => {
  await methods.createWorkHandoff({ sender, input });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (claim.status !== 'updated') throw new Error('Expected claim');
  const cancelled = await methods.cancelWorkHandoff({ sender, id: input.id, revision: 1 });
  expect(cancelled).toMatchObject({
    status: 'updated',
    record: { status: 'cancel_requested', revision: 2 },
  });
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: 2,
      claimToken: claim.claimToken,
      to: 'completed',
      resultRef: 'receipt:too-late',
    }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.acknowledgeWorkHandoffCancellation({
      recipient,
      id: input.id,
      revision: 2,
      claimToken: claim.claimToken,
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'cancelled', revision: 3 } });
});

it('escalates an unacknowledged expired cancellation without pretending it was undone', async () => {
  await methods.createWorkHandoff({ sender, input });
  await methods.claimWorkHandoff({ recipient, id: input.id, revision: 0, leaseMs: 60_000 });
  await methods.cancelWorkHandoff({ sender, id: input.id, revision: 1 });
  await expect(
    methods.escalateWorkHandoffCancellation({ sender, id: input.id, revision: 2 }),
  ).resolves.toEqual({ status: 'conflict' });
  await WorkHandoff.updateOne({ id: input.id }, { $set: { claimExpiresAt: new Date(0) } });
  await expect(
    methods.escalateWorkHandoffCancellation({ sender, id: input.id, revision: 2 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'needs_attention', revision: 3 },
  });
});

it('requires a waiting reason and blocks re-claim without release evidence', async () => {
  await methods.createWorkHandoff({ sender, input });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (claim.status !== 'updated') throw new Error('Expected claim');
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      to: 'waiting',
    }),
  ).rejects.toThrow('WORK_HANDOFF_WAITING_REASON_REQUIRED');
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      to: 'waiting',
      waitingReason: 'approval',
      waitingRef: 'approval:supervisor-draft:1',
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'waiting', revision: 2 } });
  await expect(
    methods.claimWorkHandoff({ recipient, id: input.id, revision: 2, leaseMs: 60_000 }),
  ).resolves.toEqual({ status: 'conflict' });
  await expect(
    methods.cancelWorkHandoff({ sender, id: input.id, revision: 2 }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'cancelled', revision: 3 },
  });
});

it('renews only a live fenced claim and rejects old revisions', async () => {
  await methods.createWorkHandoff({ sender, input });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (claim.status !== 'updated') throw new Error('Expected claim');
  await expect(
    methods.renewWorkHandoffClaim({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      leaseMs: 60_000,
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'running', revision: 2 } });
  await expect(
    methods.renewWorkHandoffClaim({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      leaseMs: 60_000,
    }),
  ).resolves.toEqual({ status: 'conflict' });
});

it('requires a source work ID, version, tenant and completion reference before writing', async () => {
  await expect(
    methods.createWorkHandoff({ sender, input: { ...input, workOrderId: undefined } }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_INPUT');
  await expect(
    methods.createWorkHandoff({ sender, input: { ...input, sourceVersion: '' } }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_INPUT');
  await expect(
    methods.createWorkHandoff({ sender: { ...sender, tenantId: '' }, input }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_ACTOR');
  expect(await WorkHandoff.countDocuments({})).toBe(0);

  await methods.createWorkHandoff({ sender, input });
  const claim = await methods.claimWorkHandoff({
    recipient,
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
  if (claim.status !== 'updated') throw new Error('Expected a claimed handoff');
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      to: 'completed',
    }),
  ).rejects.toThrow('WORK_HANDOFF_RESULT_REQUIRED');
  expect((await methods.listReceivedWorkHandoffs({ recipient })).records[0].status).toBe('running');
  await expect(
    methods.updateWorkHandoff({
      recipient,
      id: input.id,
      revision: 1,
      claimToken: claim.claimToken,
      to: 'completed',
      resultRef: 'work-order:1164:supervisor-report:1',
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'completed', revision: 2 } });
});
