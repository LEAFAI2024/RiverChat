import type { WorkOrderDetailResponse } from 'librechat-data-provider';
import { WorkHandoffConflictError } from '@librechat/data-schemas';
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
  const getSentWorkHandoff = jest.fn();
  const claimWorkHandoff = jest.fn();
  const cancelWorkHandoff = jest.fn();
  const get = jest.fn(async () => detail);
  const findRecipient = jest.fn(async () => ({ tenantId: 'team-one', provider: 'leaf' }));
  const canUseAgent = jest.fn(async () => true);
  const canReceiveWork = jest.fn(async () => true);
  const service = new WorkHandoffService({
    store: {
      createWorkHandoff,
      getReceivedWorkHandoff,
      getSentWorkHandoff,
      claimWorkHandoff,
      cancelWorkHandoff,
    },
    workOrders: { get },
    findRecipient,
    canUseAgent,
    canReceiveWork,
    leaseMs: 60_000,
  } as WorkHandoffServiceDependencies);
  return {
    service,
    createWorkHandoff,
    getReceivedWorkHandoff,
    getSentWorkHandoff,
    claimWorkHandoff,
    cancelWorkHandoff,
    get,
    findRecipient,
    canUseAgent,
    canReceiveWork,
  };
}

it('derives source version from the authorized source read and authenticated sender', async () => {
  const f = fixture();
  const saved = { id: input.id, status: 'pending' } as WorkHandoffRecord;
  f.createWorkHandoff.mockResolvedValue(saved);
  await expect(f.service.create(sender, input)).resolves.toBe(saved);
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
