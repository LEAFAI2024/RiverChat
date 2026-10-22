import { createHash } from 'node:crypto';
import { WorkHandoffConflictError } from '@librechat/data-schemas';
import type { WorkOrderDetailResponse } from 'librechat-data-provider';
import type { WorkHandoffRecord } from '@librechat/data-schemas';
import type { WorkHandoffServiceDependencies } from './service';
import type { AuthContext } from '../foundation/types';
import { WorkHandoffService } from './service';

const sender: AuthContext = {
  tenantId: 'team-one',
  riverUserId: '507f1f77bcf86cd799439011',
  leafUserId: '11',
  sessionId: 'sender-session',
};
const recipient: AuthContext = {
  tenantId: 'team-one',
  riverUserId: '507f191e810c19729de860ea',
  leafUserId: '22',
  sessionId: 'recipient-session',
};
const input = {
  id: '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39',
  recipientUserId: recipient.riverUserId,
  senderAgentId: 'agent-a',
  recipientAgentId: 'agent-b',
  groupId: '764',
  workOrderId: '1164',
  instruction: 'Draft a supervisor update; do not contact residents.',
};
const detail: WorkOrderDetailResponse = {
  groupId: '764',
  sourceReadAt: '2026-10-22T00:00:00.000Z',
  completeness: 'full',
  order: {
    id: 1164,
    groupId: '764',
    title: 'Inspection',
    status: 'pending',
    priority: 'medium',
    createdBy: 'system',
  },
};

function fixture() {
  const createWorkHandoff = jest.fn();
  const getReceivedWorkHandoff = jest.fn();
  const listReceivedWorkHandoffs = jest.fn();
  const listSentWorkHandoffs = jest.fn();
  const listAdministrativeWorkHandoffs = jest.fn();
  const getSentWorkHandoff = jest.fn();
  const getScopedWorkHandoff = jest.fn();
  const claimWorkHandoff = jest.fn();
  const cancelWorkHandoff = jest.fn();
  const pauseWorkHandoff = jest.fn();
  const resumeWorkHandoff = jest.fn();
  const revisePendingWorkHandoff = jest.fn();
  const reassignPendingWorkHandoff = jest.fn();
  const updateWorkHandoff = jest.fn();
  const saveWorkHandoffDraft = jest.fn();
  const verifyWorkHandoffDraft = jest.fn(async () => true);
  const getSentWorkHandoffResult = jest.fn();
  const get = jest.fn(async () => detail);
  const users = jest.fn(async () => ({
    groupId: '764',
    sourceReadAt: '2026-10-22T00:00:00.000Z',
    completeness: 'source_limited' as const,
    limit: 200 as const,
    users: [{ id: 22, name: 'Source colleague', roles: [] }],
  }));
  const recipientBindings = jest.fn(async () => [
    { leafUserId: '22', riverUserId: recipient.riverUserId },
  ]);
  const findRecipient = jest.fn(
    async (): Promise<{
      tenantId: string;
      provider: string;
      leafUserId?: string;
    } | null> => ({
      tenantId: 'team-one',
      provider: 'leaf',
      leafUserId: '22',
    }),
  );
  const canUseAgent = jest.fn(
    async (_actor: { tenantId: string; userId: string }, _id: string) => true,
  );
  const canReceiveWork = jest.fn(async () => true);
  const service = new WorkHandoffService({
    store: {
      createWorkHandoff,
      getReceivedWorkHandoff,
      listReceivedWorkHandoffs,
      listSentWorkHandoffs,
      listAdministrativeWorkHandoffs,
      getSentWorkHandoff,
      getScopedWorkHandoff,
      claimWorkHandoff,
      cancelWorkHandoff,
      pauseWorkHandoff,
      resumeWorkHandoff,
      revisePendingWorkHandoff,
      reassignPendingWorkHandoff,
      updateWorkHandoff,
    },
    drafts: { saveWorkHandoffDraft, verifyWorkHandoffDraft, getSentWorkHandoffResult },
    workOrders: { get, users },
    recipientBindings,
    findRecipient,
    canUseAgent,
    canReceiveWork,
    leaseMs: 60_000,
  } as WorkHandoffServiceDependencies);
  return {
    service,
    createWorkHandoff,
    getReceivedWorkHandoff,
    listReceivedWorkHandoffs,
    listSentWorkHandoffs,
    listAdministrativeWorkHandoffs,
    getSentWorkHandoff,
    getScopedWorkHandoff,
    claimWorkHandoff,
    cancelWorkHandoff,
    pauseWorkHandoff,
    resumeWorkHandoff,
    revisePendingWorkHandoff,
    reassignPendingWorkHandoff,
    updateWorkHandoff,
    get,
    users,
    recipientBindings,
    findRecipient,
    canUseAgent,
    canReceiveWork,
    saveWorkHandoffDraft,
    verifyWorkHandoffDraft,
    getSentWorkHandoffResult,
  };
}

describe('eligible recipient discovery', () => {
  it('requires the exact sender record and an unchanged source before listing replacements', async () => {
    const f = fixture();
    f.getSentWorkHandoff.mockResolvedValueOnce(null);
    await expect(f.service.eligibleForSent(sender, input.id)).rejects.toThrow(
      'WORK_HANDOFF_NOT_FOUND',
    );
    expect(f.users).not.toHaveBeenCalled();
    f.getSentWorkHandoff.mockResolvedValueOnce({
      ...input,
      status: 'pending',
      sourceVersion: 'stale',
    });
    await expect(f.service.eligibleForSent(sender, input.id)).rejects.toThrow(
      'WORK_HANDOFF_SOURCE_CHANGED',
    );
    expect(f.users).not.toHaveBeenCalled();
  });
  it('returns only a source-listed, tenant-bound candidate with current Group and Agent access', async () => {
    const f = fixture();
    await expect(f.service.eligibleRecipients(sender, '764', '1164', 'agent-b')).resolves.toEqual({
      groupId: '764',
      workOrderId: '1164',
      recipientAgentId: 'agent-b',
      completeness: 'source_limited',
      limit: 200,
      recipients: [{ userId: recipient.riverUserId, leafUserId: '22', name: 'Source colleague' }],
    });
    expect(f.recipientBindings).toHaveBeenCalledWith('team-one', '764', ['22']);
    expect(f.canUseAgent).toHaveBeenCalledWith(
      { tenantId: 'team-one', userId: recipient.riverUserId },
      'agent-b',
    );
  });

  it('returns no cross-tenant, mismatched, revoked or unauthorized user', async () => {
    const f = fixture();
    f.findRecipient.mockResolvedValueOnce({
      tenantId: 'team-two',
      provider: 'leaf',
      leafUserId: '22',
    });
    await expect(
      f.service.eligibleRecipients(sender, '764', '1164', 'agent-b'),
    ).resolves.toMatchObject({ recipients: [] });
    f.findRecipient.mockResolvedValueOnce({
      tenantId: 'team-one',
      provider: 'leaf',
      leafUserId: '999',
    });
    await expect(
      f.service.eligibleRecipients(sender, '764', '1164', 'agent-b'),
    ).resolves.toMatchObject({ recipients: [] });
    f.canReceiveWork.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(
      f.service.eligibleRecipients(sender, '764', '1164', 'agent-b'),
    ).resolves.toMatchObject({ recipients: [] });
  });

  it('blocks sender revocation, invalid bindings and provider errors without disclosing candidates', async () => {
    const f = fixture();
    f.canReceiveWork.mockResolvedValueOnce(false);
    await expect(f.service.eligibleRecipients(sender, '764', '1164', 'agent-b')).rejects.toThrow(
      'WORK_HANDOFF_SENDER_NOT_AUTHORIZED',
    );
    expect(f.users).not.toHaveBeenCalled();
    f.recipientBindings.mockResolvedValueOnce([{ leafUserId: '22', riverUserId: '22' }]);
    await expect(f.service.eligibleRecipients(sender, '764', '1164', 'agent-b')).rejects.toThrow(
      'WORK_HANDOFF_RECIPIENT_BINDING_INVALID',
    );
    f.users.mockRejectedValueOnce(new Error('source outage'));
    await expect(f.service.eligibleRecipients(sender, '764', '1164', 'agent-b')).rejects.toThrow(
      'source outage',
    );
  });
});

it('lists only currently authorized recipient metadata, never instruction or source content', async () => {
  const f = fixture();
  const updatedAt = new Date('2026-10-22T01:00:00.000Z');
  f.listReceivedWorkHandoffs.mockResolvedValue({
    records: [
      {
        id: input.id,
        revision: 2,
        recipientAgentId: input.recipientAgentId,
        groupId: input.groupId,
        workOrderId: input.workOrderId,
        instruction: 'Private instruction',
        sourceVersion: 'Private source hash',
        status: 'waiting',
        updatedAt,
      },
      {
        id: 'a5766583-2149-4014-8f1a-a32d107d486a',
        recipientAgentId: 'revoked-agent',
        groupId: input.groupId,
        workOrderId: input.workOrderId,
        instruction: 'Revoked instruction',
        updatedAt,
      },
    ],
    nextCursor: '507f1f77bcf86cd799439012',
  });
  f.canUseAgent.mockImplementation(async (_actor, id) => id !== 'revoked-agent');

  await expect(f.service.listReceived(recipient, input.groupId)).resolves.toEqual({
    records: [
      {
        id: input.id,
        revision: 2,
        groupId: input.groupId,
        workOrderId: input.workOrderId,
        status: 'waiting',
        updatedAt: updatedAt.toISOString(),
      },
    ],
    nextCursor: '507f1f77bcf86cd799439012',
  });
  expect(f.listReceivedWorkHandoffs).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    groupId: input.groupId,
    cursor: undefined,
    workOrderOnly: true,
  });
  expect(f.get).not.toHaveBeenCalled();
});

it('lists sent metadata only for current sender Group and agent authority', async () => {
  const f = fixture();
  const updatedAt = new Date('2026-10-22T01:00:00.000Z');
  f.listSentWorkHandoffs.mockResolvedValue({
    records: [
      {
        ...input,
        revision: 2,
        status: 'running',
        updatedAt,
        sourceVersion: 'private-hash',
      },
    ],
    nextCursor: '507f1f77bcf86cd799439022',
  });
  await expect(f.service.listSent(sender, '764')).resolves.toEqual({
    records: [
      {
        id: input.id,
        revision: 2,
        groupId: '764',
        workOrderId: '1164',
        status: 'running',
        updatedAt: updatedAt.toISOString(),
      },
    ],
    nextCursor: '507f1f77bcf86cd799439022',
  });
  expect(f.listSentWorkHandoffs).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    groupId: '764',
    cursor: undefined,
    workOrderOnly: true,
  });
  expect(f.canReceiveWork).toHaveBeenCalledWith(
    { tenantId: sender.tenantId, userId: sender.riverUserId },
    '764',
    '1164',
  );
  f.canReceiveWork.mockResolvedValueOnce(false);
  await expect(f.service.listSent(sender, '764')).resolves.toEqual({
    records: [],
    nextCursor: '507f1f77bcf86cd799439022',
  });
  await expect(f.service.listSent(sender, '764', 'bad')).rejects.toThrow(
    'INVALID_WORK_HANDOFF_CURSOR',
  );
});

it('rechecks the sender Work Order and agent before cancellation and preserves requested status', async () => {
  const f = fixture();
  const record = { ...input, senderUserId: sender.riverUserId, status: 'running', revision: 1 };
  f.getSentWorkHandoff.mockResolvedValue(record);
  f.cancelWorkHandoff.mockResolvedValue({
    status: 'updated',
    record: {
      ...record,
      status: 'cancel_requested',
      revision: 2,
      resultRef: 'recipient-private-result',
    },
  });
  const cancellation = await f.service.cancel(sender, input.id, 1);
  expect(cancellation).toMatchObject({
    status: 'updated',
    record: { status: 'cancel_requested' },
  });
  expect(cancellation).not.toHaveProperty('record.resultRef');
  expect(cancellation).not.toHaveProperty('record.instruction');
  expect(f.get).toHaveBeenCalledWith(sender, '764', '1164');
  expect(f.cancelWorkHandoff).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    id: input.id,
    revision: 1,
  });
  f.cancelWorkHandoff.mockClear();
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(f.service.cancel(sender, input.id, 1)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  f.canReceiveWork.mockResolvedValueOnce(false);
  await expect(f.service.cancel(sender, input.id, 1)).rejects.toThrow(
    'WORK_HANDOFF_SENDER_NOT_AUTHORIZED',
  );
  f.get.mockRejectedValueOnce(new Error('source unavailable'));
  await expect(f.service.cancel(sender, input.id, 1)).rejects.toThrow('source unavailable');
  expect(f.cancelWorkHandoff).not.toHaveBeenCalled();
});

it('does not cancel an absent or differently owned handoff', async () => {
  const f = fixture();
  f.getSentWorkHandoff.mockResolvedValue(null);
  await expect(f.service.cancel(sender, input.id, 0)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  expect(f.canUseAgent).not.toHaveBeenCalled();
  expect(f.get).not.toHaveBeenCalled();
  expect(f.cancelWorkHandoff).not.toHaveBeenCalled();
});

it('checks sender authority before pause/resume and returns only sender-safe detail', async () => {
  const f = fixture();
  const current = { ...input, senderUserId: sender.riverUserId, status: 'pending', revision: 0 };
  f.getSentWorkHandoff.mockResolvedValue(current);
  f.pauseWorkHandoff.mockResolvedValue({
    status: 'updated',
    record: { ...current, status: 'paused', revision: 1, resultRef: 'private-result' },
  });
  await expect(f.service.pause(sender, input.id, 0)).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'paused', revision: 1 },
  });
  expect(await f.service.pause(sender, input.id, 0)).not.toHaveProperty('record.resultRef');
  f.resumeWorkHandoff.mockResolvedValue({ status: 'conflict' });
  await expect(f.service.resume(sender, input.id, 0)).resolves.toEqual({ status: 'conflict' });
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(f.service.pause(sender, input.id, 0)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  f.getSentWorkHandoff.mockResolvedValueOnce(null);
  await expect(f.service.resume(sender, input.id, 0)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  expect(f.pauseWorkHandoff).toHaveBeenCalledTimes(2);
  expect(f.resumeWorkHandoff).toHaveBeenCalledTimes(1);
});

it('rechecks sender authority and Work Order before revising only a pending instruction', async () => {
  const f = fixture();
  const record = {
    ...input,
    sourceVersion: createHash('sha256').update(JSON.stringify(detail.order)).digest('hex'),
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
    resultRef: 'recipient-private-result',
    waitingRef: 'recipient-private-wait',
  };
  f.getSentWorkHandoff.mockResolvedValue(record);
  f.revisePendingWorkHandoff.mockResolvedValue({
    status: 'updated',
    record: { ...record, revision: 1, instruction: 'Supervisor only' },
  });
  const read = await f.service.readSent(sender, input.id);
  expect(read.instruction).toBe(input.instruction);
  expect(read.recipientUserId).toBe(recipient.riverUserId);
  expect(read).not.toHaveProperty('resultRef');
  expect(read).not.toHaveProperty('waitingRef');
  const revised = await f.service.revisePending(sender, input.id, {
    revision: 0,
    instruction: 'Supervisor only',
  });
  expect(revised).toMatchObject({ status: 'updated', record: { instruction: 'Supervisor only' } });
  expect(revised).not.toHaveProperty('record.resultRef');
  expect(revised).not.toHaveProperty('record.waitingRef');
  expect(f.revisePendingWorkHandoff).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    id: input.id,
    revision: 0,
    instruction: 'Supervisor only',
  });
  f.revisePendingWorkHandoff.mockClear();
  f.getSentWorkHandoff.mockResolvedValueOnce({ ...record, status: 'running' });
  await expect(
    f.service.revisePending(sender, input.id, { revision: 0, instruction: 'Too late' }),
  ).rejects.toThrow('WORK_HANDOFF_CONFLICT');
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(
    f.service.revisePending(sender, input.id, { revision: 0, instruction: 'No access' }),
  ).rejects.toThrow('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
  f.get.mockRejectedValueOnce(new Error('source unavailable'));
  await expect(
    f.service.revisePending(sender, input.id, { revision: 0, instruction: 'Unavailable' }),
  ).rejects.toThrow('source unavailable');
  expect(f.revisePendingWorkHandoff).not.toHaveBeenCalled();
  f.get.mockResolvedValueOnce({ ...detail, order: { ...detail.order, status: 'completed' } });
  await expect(
    f.service.revisePending(sender, input.id, { revision: 0, instruction: 'Old source' }),
  ).rejects.toThrow('WORK_HANDOFF_SOURCE_CHANGED');
});

it('shows a sender the waiting gate without exposing its private reference', async () => {
  const f = fixture();
  f.getSentWorkHandoff.mockResolvedValue({
    ...input,
    senderUserId: sender.riverUserId,
    status: 'waiting',
    revision: 2,
    waitingReason: 'approval',
    waitingRef: 'private-approval-record',
  });
  await expect(f.service.readSent(sender, input.id)).resolves.toMatchObject({
    status: 'waiting',
    waitingReason: 'approval',
  });
  const read = await f.service.readSent(sender, input.id);
  expect(read).not.toHaveProperty('waitingRef');
  f.canUseAgent.mockResolvedValue(false);
  await expect(f.service.readSent(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
});

it('lets the current authorized sender read only the committed result draft', async () => {
  const f = fixture();
  const draftId = 'e2ef7357-5452-4011-8e9b-975905cc3224';
  const record = {
    ...input,
    senderUserId: sender.riverUserId,
    sourceVersion: 'source-hash',
    status: 'completed',
    resultRef: `draft:${draftId}`,
  };
  const savedAt = new Date('2026-10-22T01:00:00.000Z');
  f.getSentWorkHandoff.mockResolvedValue(record);
  f.getSentWorkHandoffResult.mockResolvedValue({
    id: draftId,
    content: 'Supervisor draft only. No residents contacted.',
    createdAt: savedAt,
  });
  await expect(f.service.readSentResult(sender, input.id)).resolves.toEqual({
    handoffId: input.id,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
    draftId,
    content: 'Supervisor draft only. No residents contacted.',
    createdAt: savedAt.toISOString(),
    deliveryState: 'unverified',
  });
  expect(f.getSentWorkHandoffResult).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    handoffId: input.id,
  });
  f.getSentWorkHandoffResult.mockClear();
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(f.service.readSentResult(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  f.canReceiveWork.mockResolvedValueOnce(false);
  await expect(f.service.readSentResult(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_SENDER_NOT_AUTHORIZED',
  );
  expect(f.getSentWorkHandoffResult).not.toHaveBeenCalled();
});

it('does not expose an incomplete or missing sender result', async () => {
  const f = fixture();
  const record = {
    ...input,
    senderUserId: sender.riverUserId,
    sourceVersion: 'source-hash',
    status: 'running',
    resultRef: 'draft:e2ef7357-5452-4011-8e9b-975905cc3224',
  };
  f.getSentWorkHandoff.mockResolvedValue(record);
  await expect(f.service.readSentResult(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNAVAILABLE',
  );
  expect(f.getSentWorkHandoffResult).not.toHaveBeenCalled();
  f.getSentWorkHandoff.mockResolvedValue({ ...record, status: 'completed' });
  f.getSentWorkHandoffResult.mockResolvedValue(null);
  await expect(f.service.readSentResult(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNAVAILABLE',
  );
  f.getSentWorkHandoffResult.mockResolvedValue({
    id: 'c28739ea-3a5e-4cf8-b2e6-c9c748514657',
    content: 'Wrong draft',
    createdAt: new Date(),
  });
  await expect(f.service.readSentResult(sender, input.id)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNAVAILABLE',
  );
});

it('fails closed when the store returns a record from another Group', async () => {
  const f = fixture();
  f.listReceivedWorkHandoffs.mockResolvedValue({
    records: [{ groupId: '765', workOrderId: '1164' }],
  });
  await expect(f.service.listReceived(recipient, '764')).rejects.toMatchObject({
    code: 'WORK_HANDOFF_RECORD_INVALID',
  });
  expect(f.canUseAgent).not.toHaveBeenCalled();
});

it('rejects invalid cursors and authorization outages without returning a partial queue', async () => {
  const f = fixture();
  await expect(
    f.service.listReceived(recipient, input.groupId, 'not-an-object-id'),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_CURSOR');
  expect(f.listReceivedWorkHandoffs).not.toHaveBeenCalled();
  f.listReceivedWorkHandoffs.mockResolvedValue({
    records: [
      {
        recipientAgentId: input.recipientAgentId,
        groupId: input.groupId,
        workOrderId: input.workOrderId,
      },
    ],
  });
  f.canUseAgent.mockRejectedValue(new Error('synthetic access outage'));
  await expect(f.service.listReceived(recipient, input.groupId)).rejects.toThrow(
    'synthetic access outage',
  );
});

it('derives source version from the authorized source read and authenticated sender', async () => {
  const f = fixture();
  const saved = { id: input.id, status: 'pending' } as WorkHandoffRecord;
  f.createWorkHandoff.mockResolvedValue(saved);
  await expect(f.service.create(sender, input)).resolves.toBe(saved);
  expect(f.findRecipient).toHaveBeenCalledWith(sender.tenantId, recipient.riverUserId);
  expect(f.get).toHaveBeenCalledWith(sender, '764', '1164');
  expect(f.createWorkHandoff).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    input: expect.objectContaining({
      id: input.id,
      sourceVersion: expect.stringMatching(/^[a-f\d]{64}$/),
    }),
  });
});

it('rejects unverified tenant or agent before writing', async () => {
  const f = fixture();
  f.findRecipient.mockResolvedValueOnce({ tenantId: 'team-two', provider: 'leaf' });
  await expect(f.service.create(sender, input)).rejects.toThrow(
    'WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE',
  );
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(f.service.create(sender, input)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  expect(f.createWorkHandoff).not.toHaveBeenCalled();
  expect(f.get).not.toHaveBeenCalled();
});

it('refuses a recipient without current shared-work authority before writing', async () => {
  const f = fixture();
  f.canReceiveWork.mockResolvedValueOnce(false);
  await expect(f.service.create(sender, input)).rejects.toThrow(
    'WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED',
  );
  expect(f.createWorkHandoff).not.toHaveBeenCalled();
  expect(f.get).not.toHaveBeenCalled();
});

it('recovers an exact retry after the source changed without rewriting the saved version', async () => {
  const f = fixture();
  const saved = {
    ...input,
    sourceVersion: 'original-source-hash',
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  } as WorkHandoffRecord;
  f.getSentWorkHandoff.mockResolvedValue(saved);
  await expect(f.service.create(sender, input)).resolves.toBe(saved);
  expect(f.get).toHaveBeenCalledWith(sender, '764', '1164');
  expect(f.createWorkHandoff).not.toHaveBeenCalled();
  await expect(f.service.create(sender, { ...input, instruction: 'Changed' })).rejects.toThrow(
    'WORK_HANDOFF_CONFLICT',
  );
});

it('denies both retry paths after sender work access is revoked', async () => {
  const f = fixture();
  const saved = {
    ...input,
    sourceVersion: 'original-source-hash',
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  } as WorkHandoffRecord;
  f.getSentWorkHandoff.mockResolvedValueOnce(saved);
  f.get.mockRejectedValueOnce(new Error('GROUP_NOT_AUTHORIZED'));
  await expect(f.service.create(sender, input)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
  f.getSentWorkHandoff.mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
  f.createWorkHandoff.mockRejectedValueOnce(new WorkHandoffConflictError());
  f.get.mockResolvedValueOnce(detail).mockRejectedValueOnce(new Error('GROUP_NOT_AUTHORIZED'));
  await expect(f.service.create(sender, input)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
});

it('recovers a concurrent exact-ID write only when the saved caller input matches', async () => {
  const f = fixture();
  f.createWorkHandoff.mockRejectedValue(new WorkHandoffConflictError());
  const saved = {
    ...input,
    sourceVersion: 'earlier-source-hash',
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  } as WorkHandoffRecord;
  f.getSentWorkHandoff.mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
  await expect(f.service.create(sender, input)).resolves.toBe(saved);
  f.getSentWorkHandoff.mockResolvedValueOnce(null).mockResolvedValueOnce({
    ...saved,
    instruction: 'Different request',
  });
  await expect(f.service.create(sender, input)).rejects.toThrow('WORK_HANDOFF_CONFLICT');
});

it('rejects caller-supplied source version and malformed fields without a write', async () => {
  const f = fixture();
  await expect(f.service.create(sender, { ...input, sourceVersion: 'forged' })).rejects.toThrow(
    'INVALID_WORK_HANDOFF_INPUT',
  );
  await expect(f.service.create(sender, { ...input, instruction: '' })).rejects.toThrow(
    'INVALID_WORK_HANDOFF_INPUT',
  );
  expect(f.createWorkHandoff).not.toHaveBeenCalled();
});

it('reads using the recipient session and blocks a changed source before claim', async () => {
  const f = fixture();
  f.createWorkHandoff.mockImplementation(async ({ input: data }) => ({
    ...data,
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  }));
  const created = await f.service.create(sender, input);
  f.getReceivedWorkHandoff.mockResolvedValue(created);
  f.get.mockResolvedValueOnce({ ...detail, order: { ...detail.order, status: 'completed' } });
  await expect(f.service.claim(recipient, input.id, 0)).rejects.toThrow(
    'WORK_HANDOFF_SOURCE_CHANGED',
  );
  expect(f.get).toHaveBeenLastCalledWith(recipient, '764', '1164');
  expect(f.claimWorkHandoff).not.toHaveBeenCalled();
});

it('claims only for the exact recipient after a fresh source and agent check', async () => {
  const f = fixture();
  f.createWorkHandoff.mockImplementation(async ({ input: data }) => ({
    ...data,
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  }));
  const created = await f.service.create(sender, input);
  f.getReceivedWorkHandoff.mockResolvedValue(created);
  f.claimWorkHandoff.mockResolvedValue({ status: 'conflict' });
  await expect(f.service.claim(recipient, input.id, 0)).resolves.toEqual({ status: 'conflict' });
  expect(f.getReceivedWorkHandoff).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    id: input.id,
  });
  expect(f.claimWorkHandoff).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    id: input.id,
    revision: 0,
    leaseMs: 60_000,
  });
});

it('does not expose an absent recipient record or claim it', async () => {
  const f = fixture();
  f.getReceivedWorkHandoff.mockResolvedValue(null);
  await expect(f.service.claim(recipient, input.id, 0)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  expect(f.get).not.toHaveBeenCalled();
  expect(f.claimWorkHandoff).not.toHaveBeenCalled();
});

const claimToken = 'ebeea6dc-2037-4110-b1b4-8b22b2073120';
const resultRef = 'draft:d98c5958-33e8-4498-8a3c-6f22ed95e88d';

async function runningFixture() {
  const f = fixture();
  f.createWorkHandoff.mockImplementation(async ({ input: data }) => ({
    ...data,
    senderUserId: sender.riverUserId,
    status: 'pending',
    revision: 0,
  }));
  const created = await f.service.create(sender, input);
  const running = { ...created, status: 'running', revision: 1 } as WorkHandoffRecord;
  f.getReceivedWorkHandoff.mockResolvedValue(running);
  f.updateWorkHandoff.mockResolvedValue({
    status: 'updated',
    record: { ...running, status: 'completed', revision: 2, resultRef },
  });
  return { ...f, running };
}

const draftInput = {
  id: 'd98c5958-33e8-4498-8a3c-6f22ed95e88d',
  handoffId: input.id,
  revision: 1,
  claimToken,
  content: 'Equipment replaced; testing pending. Supervisor draft only; do not notify residents.',
};

it('saves a draft only through the authorized recipient and current Work Order source', async () => {
  const f = await runningFixture();
  const saved = { ...draftInput, sourceVersion: f.running.sourceVersion, committed: true };
  f.saveWorkHandoffDraft.mockResolvedValue(saved);
  await expect(f.service.saveDraft(recipient, draftInput)).resolves.toBe(saved);
  expect(f.get).toHaveBeenLastCalledWith(recipient, '764', '1164');
  expect(f.saveWorkHandoffDraft).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    input: draftInput,
  });
});

it('blocks invalid, unauthorized and changed-source drafts before storage', async () => {
  const f = await runningFixture();
  await expect(f.service.saveDraft(recipient, { ...draftInput, content: '' })).rejects.toThrow(
    'INVALID_WORK_HANDOFF_DRAFT',
  );
  await expect(
    f.service.saveDraft(recipient, { ...draftInput, sourceVersion: 'forged' }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_DRAFT');
  f.canUseAgent.mockResolvedValueOnce(false);
  await expect(f.service.saveDraft(recipient, draftInput)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  f.get.mockResolvedValueOnce({ ...detail, order: { ...detail.order, status: 'completed' } });
  await expect(f.service.saveDraft(recipient, draftInput)).rejects.toThrow(
    'WORK_HANDOFF_SOURCE_CHANGED',
  );
  expect(f.saveWorkHandoffDraft).not.toHaveBeenCalled();
});

it('allows only the store to recover an exact draft retry after cancellation', async () => {
  const f = await runningFixture();
  const cancelled = { ...f.running, status: 'cancelled', revision: 2 } as WorkHandoffRecord;
  f.getReceivedWorkHandoff.mockResolvedValue(cancelled);
  const saved = { ...draftInput, sourceVersion: f.running.sourceVersion, committed: true };
  f.saveWorkHandoffDraft.mockResolvedValueOnce(saved);
  await expect(f.service.saveDraft(recipient, draftInput)).resolves.toBe(saved);
  f.saveWorkHandoffDraft.mockRejectedValueOnce(new Error('WORK_HANDOFF_CLAIM_NOT_CURRENT'));
  await expect(
    f.service.saveDraft(recipient, { ...draftInput, id: '1797c971-a43c-45f2-a274-3d486587af6e' }),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  expect(f.saveWorkHandoffDraft).toHaveBeenCalledTimes(2);
});

it('does not turn draft storage failure into a saved response', async () => {
  const f = await runningFixture();
  f.saveWorkHandoffDraft.mockRejectedValueOnce(new Error('WORK_HANDOFF_CLAIM_NOT_CURRENT'));
  await expect(f.service.saveDraft(recipient, draftInput)).rejects.toThrow(
    'WORK_HANDOFF_CLAIM_NOT_CURRENT',
  );
});

it('records completion only after verifying an owner-scoped saved result and current source', async () => {
  const f = await runningFixture();
  await expect(
    f.service.complete(recipient, input.id, 1, claimToken, resultRef),
  ).resolves.toMatchObject({
    status: 'updated',
  });
  expect(f.verifyWorkHandoffDraft).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    handoff: f.running,
    resultRef,
  });
  expect(f.get).toHaveBeenCalledTimes(3);
  expect(f.updateWorkHandoff).toHaveBeenCalledWith({
    recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
    id: input.id,
    revision: 1,
    claimToken,
    to: 'completed',
    resultRef,
  });
});

it('refuses missing result, unverified result, and verifier failure without writing completion', async () => {
  const f = await runningFixture();
  await expect(f.service.complete(recipient, input.id, 1, claimToken, '')).rejects.toThrow(
    'INVALID_WORK_HANDOFF_COMPLETION',
  );
  await expect(
    f.service.complete(recipient, input.id, 1, claimToken, 'unverified:result'),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_COMPLETION');
  await expect(f.service.complete(recipient, input.id, 1, claimToken, null)).rejects.toThrow(
    'INVALID_WORK_HANDOFF_COMPLETION',
  );
  await expect(f.service.complete(recipient, input.id, 1, claimToken, 42)).rejects.toThrow(
    'INVALID_WORK_HANDOFF_COMPLETION',
  );
  await expect(
    f.service.complete(recipient, input.id, 1, 'not-a-claim', resultRef),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_COMPLETION');
  f.verifyWorkHandoffDraft.mockResolvedValueOnce(false);
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNVERIFIED',
  );
  f.verifyWorkHandoffDraft.mockResolvedValueOnce({ ok: false } as never);
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNVERIFIED',
  );
  f.verifyWorkHandoffDraft.mockRejectedValueOnce(new Error('artifact store unavailable'));
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'artifact store unavailable',
  );
  expect(f.updateWorkHandoff).not.toHaveBeenCalled();
});

it('refuses stale claim, revoked source and changed source after result verification', async () => {
  const f = await runningFixture();
  await expect(f.service.complete(recipient, input.id, 0, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_CLAIM_NOT_CURRENT',
  );
  f.get.mockRejectedValueOnce(new Error('GROUP_NOT_AUTHORIZED'));
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'GROUP_NOT_AUTHORIZED',
  );
  f.get.mockResolvedValueOnce(detail).mockResolvedValueOnce({
    ...detail,
    order: { ...detail.order, status: 'completed' },
  });
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_SOURCE_CHANGED',
  );
  expect(f.updateWorkHandoff).not.toHaveBeenCalled();
});

it('refuses completion when recipient agent access is revoked after result verification', async () => {
  const f = await runningFixture();
  f.canUseAgent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  expect(f.verifyWorkHandoffDraft).toHaveBeenCalledTimes(1);
  expect(f.updateWorkHandoff).not.toHaveBeenCalled();
});

it('does not overwrite a cancellation or a fenced claim conflict', async () => {
  const f = await runningFixture();
  f.getReceivedWorkHandoff.mockResolvedValueOnce({ ...f.running, status: 'cancel_requested' });
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).rejects.toThrow(
    'WORK_HANDOFF_CLAIM_NOT_CURRENT',
  );
  f.updateWorkHandoff.mockResolvedValueOnce({ status: 'conflict' });
  await expect(f.service.complete(recipient, input.id, 1, claimToken, resultRef)).resolves.toEqual({
    status: 'conflict',
  });
  expect(f.updateWorkHandoff).toHaveBeenCalledTimes(1);
});

it('reads full cross-user handoff content only after admin authorization, source access and durable audit', async () => {
  const f = fixture();
  const admin = { ...sender, riverUserId: '507f1f77bcf86cd799439099' };
  const record = {
    ...input,
    senderUserId: sender.riverUserId,
    recipientUserId: recipient.riverUserId,
  };
  f.getScopedWorkHandoff.mockResolvedValue(record);
  f.get.mockRejectedValue(new Error('ORDINARY_GROUP_MEMBERSHIP_REQUIRED'));
  const authorize = jest.fn(async () => true);
  const readSource = jest.fn(async () => ({ tenantId: admin.tenantId, detail }));
  const audit = jest.fn(async () => undefined);
  await expect(
    f.service.readAdministrative(
      admin,
      { id: input.id, groupId: input.groupId, workOrderId: input.workOrderId },
      { authorize, readSource, audit },
    ),
  ).resolves.toBe(record);
  expect(authorize).toHaveBeenCalledWith(admin, input.groupId, input.workOrderId);
  expect(readSource).toHaveBeenCalledWith(admin, input.groupId, input.workOrderId);
  expect(f.get).not.toHaveBeenCalled();
  expect(f.getScopedWorkHandoff).toHaveBeenCalledWith({
    actor: { tenantId: admin.tenantId, userId: admin.riverUserId },
    id: input.id,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
  });
  expect(audit).toHaveBeenCalledWith({
    tenantId: admin.tenantId,
    actorUserId: admin.riverUserId,
    handoffId: input.id,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
    senderUserId: sender.riverUserId,
    recipientUserId: recipient.riverUserId,
  });
});

it('discovers tenant handoffs as audited metadata only, including an empty page', async () => {
  const f = fixture();
  const admin = { ...sender, riverUserId: '507f1f77bcf86cd799439099' };
  const record = {
    ...input,
    revision: 2,
    senderUserId: sender.riverUserId,
    recipientUserId: recipient.riverUserId,
    status: 'waiting',
    createdAt: new Date('2026-10-20T00:00:00.000Z'),
    updatedAt: new Date('2026-10-22T00:00:00.000Z'),
  };
  const authorize = jest.fn(async () => true);
  const audit = jest.fn(async () => undefined);
  f.listAdministrativeWorkHandoffs.mockResolvedValueOnce({ records: [record] });
  const page = await f.service.listAdministrative(admin, { groupId: '764' }, { authorize, audit });
  expect(page).toEqual({
    records: [
      {
        id: input.id,
        revision: 2,
        senderUserId: sender.riverUserId,
        recipientUserId: recipient.riverUserId,
        groupId: '764',
        workOrderId: '1164',
        status: 'waiting',
        createdAt: '2026-10-20T00:00:00.000Z',
        updatedAt: '2026-10-22T00:00:00.000Z',
      },
    ],
  });
  expect(JSON.stringify(page)).not.toContain(input.instruction);
  expect(f.listAdministrativeWorkHandoffs).toHaveBeenCalledWith({
    actor: { tenantId: admin.tenantId, userId: admin.riverUserId },
    groupId: '764',
  });
  expect(audit).toHaveBeenCalledWith({
    tenantId: admin.tenantId,
    actorUserId: admin.riverUserId,
    groupId: '764',
    resultCount: 1,
    handoffIds: [input.id],
  });
  f.listAdministrativeWorkHandoffs.mockResolvedValueOnce({ records: [] });
  await expect(f.service.listAdministrative(admin, {}, { authorize, audit })).resolves.toEqual({
    records: [],
  });
  expect(audit).toHaveBeenCalledTimes(2);
});

it('never queries or returns an admin list on denial, invalid cursor or audit failure', async () => {
  const f = fixture();
  const audit = jest.fn(async () => undefined);
  await expect(
    f.service.listAdministrative(sender, {}, { authorize: async () => false, audit }),
  ).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  await expect(
    f.service.listAdministrative(sender, { cursor: 'bad' }, { authorize: async () => true, audit }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_CURSOR');
  expect(f.listAdministrativeWorkHandoffs).not.toHaveBeenCalled();
  f.listAdministrativeWorkHandoffs.mockResolvedValueOnce({ records: [] });
  await expect(
    f.service.listAdministrative(
      sender,
      {},
      {
        authorize: async () => true,
        audit: async () => {
          throw new Error('AUDIT_UNAVAILABLE');
        },
      },
    ),
  ).rejects.toThrow('AUDIT_UNAVAILABLE');
});

it('fails closed on denied admin access or a failed audit write', async () => {
  const f = fixture();
  const scope = { id: input.id, groupId: input.groupId, workOrderId: input.workOrderId };
  f.getScopedWorkHandoff.mockResolvedValue({
    ...input,
    senderUserId: sender.riverUserId,
    recipientUserId: recipient.riverUserId,
  });
  const audit = jest.fn(async () => undefined);
  const readSource = jest.fn(async () => ({ tenantId: sender.tenantId, detail }));
  await expect(
    f.service.readAdministrative(sender, scope, {
      authorize: async () => false,
      readSource,
      audit,
    }),
  ).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  expect(f.getScopedWorkHandoff).not.toHaveBeenCalled();
  expect(readSource).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
  await expect(
    f.service.readAdministrative(sender, scope, {
      authorize: async () => true,
      readSource,
      audit: async () => {
        throw new Error('AUDIT_UNAVAILABLE');
      },
    }),
  ).rejects.toThrow('AUDIT_UNAVAILABLE');
});

it('does not expose administrative content when the current Work Order read fails or scope has no record', async () => {
  const f = fixture();
  const scope = { id: input.id, groupId: input.groupId, workOrderId: input.workOrderId };
  const audit = jest.fn(async () => undefined);
  const readSource = jest.fn(async () => ({ tenantId: sender.tenantId, detail }));
  const controls = { authorize: async () => true, readSource, audit };
  readSource.mockRejectedValueOnce(new Error('WORK_ORDER_READ_DENIED'));
  await expect(f.service.readAdministrative(sender, scope, controls)).rejects.toThrow(
    'WORK_ORDER_READ_DENIED',
  );
  expect(f.getScopedWorkHandoff).not.toHaveBeenCalled();
  f.getScopedWorkHandoff.mockResolvedValueOnce(null);
  await expect(f.service.readAdministrative(sender, scope, controls)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
  f.getScopedWorkHandoff.mockResolvedValueOnce({ ...input, groupId: '772' });
  await expect(f.service.readAdministrative(sender, scope, controls)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
  expect(audit).not.toHaveBeenCalled();
});

it('rechecks both users and the exact Work Order before reassigning a pending handoff', async () => {
  const f = fixture();
  const nextRecipient = '507f1f77bcf86cd799439088';
  f.recipientBindings.mockResolvedValue([{ leafUserId: '22', riverUserId: nextRecipient }]);
  const record = {
    ...input,
    senderUserId: sender.riverUserId,
    revision: 0,
    status: 'pending',
    sourceVersion: createHash('sha256').update(JSON.stringify(detail.order)).digest('hex'),
  };
  f.getSentWorkHandoff.mockResolvedValue(record);
  f.reassignPendingWorkHandoff.mockResolvedValue({
    status: 'updated',
    record: { ...record, recipientUserId: nextRecipient, revision: 1 },
  });
  const result = await f.service.reassignPending(sender, input.id, {
    revision: 0,
    recipientUserId: nextRecipient,
  });
  expect(result).toMatchObject({
    status: 'updated',
    record: { id: input.id, revision: 1, recipientUserId: nextRecipient },
  });
  expect(JSON.stringify(result)).not.toContain(input.instruction);
  expect(f.findRecipient).toHaveBeenCalledWith(sender.tenantId, nextRecipient);
  expect(f.canUseAgent).toHaveBeenCalledWith(
    { tenantId: sender.tenantId, userId: nextRecipient },
    input.recipientAgentId,
  );
  expect(f.canReceiveWork).toHaveBeenCalledWith(
    { tenantId: sender.tenantId, userId: nextRecipient },
    input.groupId,
    input.workOrderId,
  );
  expect(f.reassignPendingWorkHandoff).toHaveBeenCalledWith({
    sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
    id: input.id,
    revision: 0,
    currentRecipientUserId: recipient.riverUserId,
    recipientUserId: nextRecipient,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
  });
});

it('fails closed on revoked authority, invalid target, stale revision, and unknown write outcome', async () => {
  const f = fixture();
  const nextRecipient = '507f1f77bcf86cd799439088';
  f.recipientBindings.mockResolvedValue([{ leafUserId: '22', riverUserId: nextRecipient }]);
  const record = {
    ...input,
    senderUserId: sender.riverUserId,
    revision: 0,
    status: 'pending',
    sourceVersion: createHash('sha256').update(JSON.stringify(detail.order)).digest('hex'),
  };
  f.getSentWorkHandoff.mockResolvedValue(record);
  const body = { revision: 0, recipientUserId: nextRecipient };
  await expect(
    f.service.reassignPending(sender, input.id, { ...body, extra: true }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_REASSIGNMENT');
  f.findRecipient.mockResolvedValueOnce(null);
  await expect(f.service.reassignPending(sender, input.id, body)).rejects.toThrow(
    'WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE',
  );
  f.canUseAgent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.service.reassignPending(sender, input.id, body)).rejects.toThrow(
    'WORK_HANDOFF_AGENT_NOT_AUTHORIZED',
  );
  f.canReceiveWork.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.service.reassignPending(sender, input.id, body)).rejects.toThrow(
    'WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED',
  );
  expect(f.reassignPendingWorkHandoff).not.toHaveBeenCalled();
  f.reassignPendingWorkHandoff.mockResolvedValueOnce({ status: 'conflict' });
  await expect(f.service.reassignPending(sender, input.id, body)).resolves.toEqual({
    status: 'conflict',
  });
  f.reassignPendingWorkHandoff.mockRejectedValueOnce(new Error('write outcome unknown'));
  await expect(f.service.reassignPending(sender, input.id, body)).rejects.toThrow(
    'write outcome unknown',
  );
  expect(f.reassignPendingWorkHandoff).toHaveBeenCalledTimes(2);
});

it('does not reassign a recipient removed from the current LEAF source list', async () => {
  const f = fixture();
  const nextRecipient = '507f1f77bcf86cd799439088';
  f.getSentWorkHandoff.mockResolvedValue({
    ...input,
    senderUserId: sender.riverUserId,
    revision: 0,
    status: 'pending',
    sourceVersion: createHash('sha256').update(JSON.stringify(detail.order)).digest('hex'),
  });
  await expect(
    f.service.reassignPending(sender, input.id, {
      revision: 0,
      recipientUserId: nextRecipient,
    }),
  ).rejects.toThrow('WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE');
  expect(f.users).toHaveBeenCalledWith(sender, input.groupId);
  expect(f.reassignPendingWorkHandoff).not.toHaveBeenCalled();
});

it('rejects an admin source response for the wrong Group or Work Order before reading handoff content', async () => {
  const f = fixture();
  const scope = { id: input.id, groupId: input.groupId, workOrderId: input.workOrderId };
  const audit = jest.fn(async () => undefined);
  const readSource = jest.fn(async () => ({
    tenantId: sender.tenantId,
    detail: { ...detail, groupId: '772' },
  }));
  await expect(
    f.service.readAdministrative(sender, scope, {
      authorize: async () => true,
      readSource,
      audit,
    }),
  ).rejects.toThrow('WORK_HANDOFF_SOURCE_UNAVAILABLE');
  expect(f.getScopedWorkHandoff).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
  readSource.mockResolvedValueOnce({
    tenantId: sender.tenantId,
    detail: { ...detail, order: detail.order && { ...detail.order, id: 1165 } },
  });
  await expect(
    f.service.readAdministrative(sender, scope, {
      authorize: async () => true,
      readSource,
      audit,
    }),
  ).rejects.toThrow('WORK_HANDOFF_SOURCE_UNAVAILABLE');
  readSource.mockResolvedValueOnce({ tenantId: 'team-two', detail });
  await expect(
    f.service.readAdministrative(sender, scope, {
      authorize: async () => true,
      readSource,
      audit,
    }),
  ).rejects.toThrow('WORK_HANDOFF_SOURCE_UNAVAILABLE');
});
