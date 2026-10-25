import type { WhatsAppActionRun, WhatsAppActionGenerationPort } from './whatsapp';
import type { WhatsAppExecutionIdentity } from './execution';
import { recoverWhatsAppActionPlans } from './recovery';
import { actionEvent } from './events';

function setup(nativeTenantId: string | null = null) {
  const event = actionEvent({
    source: {
      tenantId: 'business',
      userId: 'owner',
      conversationId: 'conversation',
      instructionMessageId: 'human',
      projectId: '764',
      text: 'Original instruction',
      createdAt: '2026-10-25T00:00:00.000Z',
    },
    actionId: 'stored-action',
    attempt: 1,
    eventType: 'action_planned',
    actor: 'ai',
    actorId: 'agent',
    status: 'awaiting_approval',
    createdAt: '2026-10-25T00:01:00.000Z',
    toolName: 'leaf_company_whatsapp_send',
    relatedObject: { type: 'agent_run', id: 'response:1000' },
    executionEvidence: JSON.stringify({
      responseMessageId: 'response',
      runEpoch: 1000,
      toolCallId: 'call',
      agentId: 'agent',
      nativeTenantId,
      generationTenantId: 'business',
    }),
  });
  const plans = [{ id: '1', userId: 'owner', event }];
  let job: WhatsAppActionRun | null = {
    streamId: 'conversation',
    conversationId: 'conversation',
    userId: 'owner',
    tenantId: 'business',
    responseMessageId: 'response',
    createdAt: 1000,
    status: 'running',
  };
  const read = jest.fn(async () => job);
  const updateMetadata = jest.fn(async () => undefined);
  const generation: WhatsAppActionGenerationPort = {
    getJobStore: () => ({ getJob: read }),
    updateMetadata,
  };
  const settle = jest.fn(
    async (
      _identity: WhatsAppExecutionIdentity,
      _reason: string,
      _outcome: 'blocked' | 'cancelled',
    ) => undefined,
  );
  const run = () => recoverWhatsAppActionPlans({ tenantId: 'business', plans, generation, settle });
  return {
    plans,
    event,
    read,
    updateMetadata,
    settle,
    run,
    replace: (next: WhatsAppActionRun | null) => {
      job = next;
    },
    getJob: () => job!,
  };
}
it.each([null, 'business'])(
  'leaves a live exact native generation untouched, namespace %s',
  async (namespace) => {
    const { run, settle, updateMetadata } = setup(namespace);
    await run();
    expect(settle).not.toHaveBeenCalled();
    expect(updateMetadata).not.toHaveBeenCalled();
  },
);
it('keeps a real paused approval pending', async () => {
  const state = setup();
  state.getJob().status = 'requires_action';
  await state.run();
  expect(state.settle).not.toHaveBeenCalled();
});
it('settles a lost pre-marker plan using its actual business and native scopes', async () => {
  const state = setup();
  state.replace(null);
  await state.run();
  expect(state.settle).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'business',
      nativeTenantId: undefined,
      userId: 'owner',
      toolCallId: 'call',
      runEpoch: 1000,
    }),
    'Generation is no longer retained; execution is not certified',
    'blocked',
  );
  expect(state.updateMetadata).not.toHaveBeenCalled();
});
it.each(['complete', 'error', 'aborted'])(
  'settles actual terminal native state %s without a provider capability',
  async (status) => {
    const state = setup();
    state.getJob().status = status;
    await state.run();
    expect(state.settle).toHaveBeenCalledWith(
      expect.any(Object),
      `Generation ended: ${status}`,
      status === 'aborted' ? 'cancelled' : 'blocked',
    );
    expect(state.updateMetadata).not.toHaveBeenCalled();
  },
);
it.each(['userId', 'tenantId', 'streamId', 'conversationId', 'responseMessageId'] as const)(
  'never treats a different native %s as the old action owner',
  async (field) => {
    const state = setup();
    state.getJob()[field] = 'replacement';
    await state.run();
    expect(state.settle).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'owner' }),
      'Generation is no longer retained; execution is not certified',
      'blocked',
    );
    expect(state.updateMetadata).not.toHaveBeenCalled();
  },
);
it('does not mutate a replacement epoch', async () => {
  const state = setup();
  state.getJob().createdAt = 2000;
  await state.run();
  expect(state.getJob().createdAt).toBe(2000);
  expect(state.updateMetadata).not.toHaveBeenCalled();
});
it('does not turn a native store outage into a missing job', async () => {
  const state = setup();
  state.read.mockRejectedValueOnce(new Error('synthetic native outage'));
  await expect(state.run()).rejects.toThrow('synthetic native outage');
  expect(state.settle).not.toHaveBeenCalled();
});
it('preserves an audit outage for the durable worker retry', async () => {
  const state = setup();
  state.replace(null);
  state.settle.mockRejectedValueOnce(new Error('synthetic audit outage'));
  await expect(state.run()).rejects.toThrow('synthetic audit outage');
});
it('rejects inconsistent stored agent evidence before reading the native job', async () => {
  const state = setup();
  state.event.actorId = 'different';
  await expect(state.run()).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_PLAN_INVALID' });
  expect(state.read).not.toHaveBeenCalled();
});
it('rejects an invalid native status instead of inventing a terminal result', async () => {
  const state = setup();
  state.getJob().status = 'invalid';
  await expect(state.run()).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_GENERATION_MISMATCH' });
  expect(state.settle).not.toHaveBeenCalled();
});

it('retains and explicitly reports historical missing generation scope without guessing or settling', async () => {
  const state = setup();
  const metadata = JSON.parse(state.event.executionEvidence!);
  delete metadata.generationTenantId;
  state.event.executionEvidence = JSON.stringify(metadata);
  const original = structuredClone(state.event);
  await expect(state.run()).resolves.toEqual({ unverified: ['1'] });
  expect(state.read).not.toHaveBeenCalled();
  expect(state.settle).not.toHaveBeenCalled();
  expect(state.event).toEqual(original);
});

it('distinguishes an explicit unscoped generation identity from historical missing evidence', async () => {
  const state = setup();
  const metadata = JSON.parse(state.event.executionEvidence!);
  metadata.generationTenantId = null;
  state.event.executionEvidence = JSON.stringify(metadata);
  delete state.getJob().tenantId;
  await expect(state.run()).resolves.toEqual({ unverified: [] });
  expect(state.read).toHaveBeenCalledTimes(1);
  expect(state.settle).not.toHaveBeenCalled();
});
