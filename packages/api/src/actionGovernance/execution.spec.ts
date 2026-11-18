import { actionPolicySchema, actionGovernanceConfigSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppExecutionDependencies, WhatsAppExecutionIdentity } from './execution';
import type { ActionInstructionSource } from './events';
import { digestActionApprovalArguments } from './approval';
import { WhatsAppActionExecution } from './execution';

const source: ActionInstructionSource = {
  tenantId: 'tenant',
  nativeTenantId: 'tenant',
  userId: 'user',
  conversationId: 'conversation',
  instructionMessageId: 'human',
  text: 'send this exact instruction',
  createdAt: '2026-10-25T00:00:00.000Z',
  projectId: '764',
};
const identity: WhatsAppExecutionIdentity = {
  ...source,
  assistantMessageId: 'response',
  runEpoch: 1000,
  toolCallId: 'call',
  toolName: 'leaf_company_whatsapp_send',
  agentId: 'agent',
};
const input = {
  groupId: '764',
  text: 'Hello',
  chatId: '123@s.whatsapp.net',
  accountId: '12345678-1234-4234-a234-123456789012',
};
const photoEvidence = {
  fileId: 'attached-image',
  mimeType: 'image/png',
  byteLength: 15,
  sha256: '6f252e1d85c9df6308cbb574aa764fcb8d35d477e9cca0adfa6257617f1fffd7',
};
const lowRiskFactors = {
  risk: 1,
  urgency: 0,
  importance: 1,
  sensitivity: 0,
  financialLevel: 0,
  exposure: 1,
  contact: 1,
  amount: 'A0' as const,
  delayImpact: 0,
  legalReputation: 0,
};
function setup() {
  const events = new Map<string, ActionLogItem>();
  const policy = actionPolicySchema.parse({
    ...actionGovernanceConfigSchema.parse({}).policyDefaults,
    scopeType: 'project',
    scopeId: '764',
    version: 1,
    updatedAt: '2026-10-25T00:00:00.000Z',
    updatedBy: 'admin',
  });
  const dependencies: WhatsAppExecutionDependencies = {
    outbox: {
      get: jest.fn(async ({ eventId }) => events.get(eventId) ?? null),
      listRun: jest.fn(async () => [...events.values()]),
      enqueueEvents: jest.fn(async ({ events: batch }) => {
        for (const event of batch) events.set(event.eventId, event);
      }),
      enqueue: jest.fn(async (_client, { event }) => {
        events.set(event.eventId, event);
      }),
      settleAction: jest.fn(async ({ terminal, report, preserveStarted }) => {
        const started = [...events.values()].find(
          (event) => event.actionId === terminal.actionId && event.eventType === 'action_started',
        );
        if (preserveStarted && started) return started;
        events.set(terminal.eventId, terminal);
        events.set(report.eventId, report);
        return terminal;
      }),
    },
    policies: { getActionPoliciesForScopes: jest.fn(async () => [policy]) },
    score: jest.fn(async () => undefined),
    reviewMode: jest.fn(async () => 'risk_policy' as const),
    lockReviewMode: jest.fn(async () => 'risk_policy' as 'risk_policy' | 'manual_review'),
    reportReviewDiagnostic: jest.fn(),
    now: () => '2026-10-25T00:01:00.000Z',
  };
  return { dependencies, execution: new WhatsAppActionExecution(dependencies), events, policy };
}

it.each([
  'leaf_company_whatsapp_lines',
  'leaf_company_whatsapp_chats',
  'leaf_company_whatsapp_messages',
])('settles a started read and records its report for %s', async (toolName) => {
  const { execution, events } = setup();
  const plan = await execution.prepare({ ...identity, toolName }, source, {
    groupId: input.groupId,
  });
  await execution.startRead(plan, 'not_required');

  await expect(
    execution.recordTerminal(plan, 'completed', 'Read result digest', 'not_required'),
  ).resolves.toMatchObject({ eventType: 'action_completed', status: 'completed' });
  expect([...events.values()]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ eventType: 'report_recorded', reportedOutcome: 'completed' }),
    ]),
  );
});

it('preserves an in-flight send fence when a separate failure tries to settle the action', async () => {
  const { execution, events } = setup();
  const plan = await execution.prepare(identity, source, input);
  await execution.startRead(plan, 'approved');

  await expect(
    execution.recordTerminal(plan, 'failed', 'Failure before dispatch', 'approved'),
  ).resolves.toMatchObject({ eventType: 'action_started', status: 'running' });
  expect([...events.values()].some((event) => event.eventType === 'action_failed')).toBe(false);
});

it('retains original source, exact review input and saved policy without inventing CRS grades', async () => {
  const { execution, events } = setup();
  const plan = await execution.prepare(identity, source, { ...input, policyVersion: 999 });
  expect(plan.assessment).toMatchObject({
    decision: 'unscorable',
    reasonCode: 'CRS_SCORE_REQUIRED',
  });
  expect(plan.assessment?.score).toBeUndefined();
  expect(plan.input.policyVersion).toBe(1);
  expect([...events.values()].find((event) => event.eventType === 'instruction')).toMatchObject({
    content: source.text,
    createdAt: source.createdAt,
  });
  expect((await execution.prepare(identity, source, input)).event).toEqual(plan.event);
});
it('blocks a changed policy from reusing the same reviewed tool call', async () => {
  const { execution, policy, dependencies } = setup();
  await execution.prepare(identity, source, input);
  policy.version = 2;
  await expect(execution.prepare(identity, source, input)).rejects.toMatchObject({
    code: 'WHATSAPP_ACTION_REVIEW_CHANGED',
  });
  expect(dependencies.reportReviewDiagnostic).toHaveBeenCalledWith(
    'durable_plan_arguments_changed',
  );
});

it('keeps the manual review dispatch fence and records a content-free diagnostic reason', async () => {
  const { execution, dependencies } = setup();
  jest.mocked(dependencies.lockReviewMode).mockResolvedValue('manual_review');
  const plan = await execution.prepare(identity, source, input);
  const audit = execution.sendAudit(plan, 'not_required');
  const client = {} as import('pg').PoolClient;

  await expect(
    audit.onFence(client, {
      clientRequestId: 'synthetic-request',
      chatId: 'synthetic-chat',
      startedAt: '2026-10-25T00:02:00.000Z',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_REVIEW_CHANGED' });
  expect(dependencies.reportReviewDiagnostic).toHaveBeenCalledWith('review_mode_fenced');
});
it('reuses the durable plan without rescoring an identical tool call', async () => {
  const { execution } = setup();
  const scoreCrs = jest.fn(async () => ({ factors: lowRiskFactors }));
  const first = await execution.prepare(identity, source, input, undefined, { score: scoreCrs });
  const replay = await execution.prepare(identity, source, input, undefined, { score: scoreCrs });

  expect(replay.event).toEqual(first.event);
  expect(scoreCrs).toHaveBeenCalledTimes(1);
});
it('keeps a draft for human review when CRS scoring fails', async () => {
  const { execution } = setup();
  const scoreCrs = jest.fn(async () => {
    throw new Error('provider unavailable');
  });

  const plan = await execution.prepare(identity, source, input, undefined, { score: scoreCrs });

  expect(plan.event).toMatchObject({ status: 'awaiting_approval', approvalStatus: 'awaiting' });
  expect(plan.assessment).toMatchObject({
    decision: 'unscorable',
    reasonCode: 'CRS_SCORE_UNAVAILABLE',
  });
  expect(plan.input.text).toBe(input.text);
});
it('requires human review when the saved account preference is manual review', async () => {
  const { dependencies, execution } = setup();
  const policies = await dependencies.policies.getActionPoliciesForScopes({
    tenantId: source.tenantId,
    scopes: [{ scopeType: 'project', scopeId: source.projectId }],
  });
  jest
    .mocked(dependencies.policies.getActionPoliciesForScopes)
    .mockResolvedValue(
      policies.map((savedPolicy) => ({ ...savedPolicy, automaticExecutionEnabled: true })),
    );
  jest.mocked(dependencies.reviewMode).mockResolvedValue('manual_review');

  const plan = await execution.prepare(identity, source, input, undefined, {
    score: async () => ({ factors: lowRiskFactors }),
  });

  expect(plan.assessment).toMatchObject({
    decision: 'requires_approval',
    reasonCode: 'CRS_USER_REVIEW_SELECTED',
  });
  expect(plan.event.approvalStatus).toBe('awaiting');
});
it('uses the CRS threshold as the only WhatsApp send risk gate', async () => {
  const { dependencies, execution } = setup();
  const policies = await dependencies.policies.getActionPoliciesForScopes({
    tenantId: source.tenantId,
    scopes: [{ scopeType: 'project', scopeId: source.projectId }],
  });
  jest.mocked(dependencies.policies.getActionPoliciesForScopes).mockResolvedValue(
    policies.map((savedPolicy) => ({
      ...savedPolicy,
      automaticExecutionEnabled: false,
      mandatoryApproval: true,
      humanReviewThreshold: 1000,
    })),
  );

  const plan = await execution.prepare(identity, source, input, undefined, {
    score: async () => ({ factors: { ...lowRiskFactors, financialLevel: 4 } }),
  });

  expect(plan.assessment).toMatchObject({
    decision: 'auto_execute',
    threshold: 1000,
  });
  expect(plan.event.approvalStatus).toBe('not_required');
});
it('persists and restores exact server photo evidence with the action plan', async () => {
  const { execution } = setup();
  const imageInput = { ...input, imageFileId: photoEvidence.fileId };
  const plan = await execution.prepare(identity, source, imageInput, photoEvidence);
  expect(JSON.parse(plan.event.executionEvidence!).photoEvidence).toEqual(photoEvidence);
  expect((await execution.loadDurablePlan(identity)).photoEvidence).toEqual(photoEvidence);
  await expect(
    execution.prepare(identity, source, imageInput, { ...photoEvidence, sha256: 'a'.repeat(64) }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_REVIEW_CHANGED' });
});
it('refuses missing, mismatched, malformed or unsolicited photo evidence', async () => {
  const { execution } = setup();
  const imageInput = { ...input, imageFileId: photoEvidence.fileId };
  for (const [candidate, evidence] of [
    [imageInput, undefined],
    [imageInput, { ...photoEvidence, fileId: 'other' }],
    [imageInput, { ...photoEvidence, sha256: 'bad' }],
    [input, photoEvidence],
  ] as const) {
    await expect(execution.prepare(identity, source, candidate, evidence)).rejects.toMatchObject({
      code: 'WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID',
    });
  }
});
it('refuses to restore an image plan with missing or different photo evidence', async () => {
  const { execution, events } = setup();
  const imageInput = { ...input, imageFileId: photoEvidence.fileId };
  const plan = await execution.prepare(identity, source, imageInput, photoEvidence);
  const metadata = JSON.parse(plan.event.executionEvidence!);
  for (const evidence of [undefined, { ...photoEvidence, fileId: 'other' }]) {
    events.set(plan.event.eventId, {
      ...plan.event,
      executionEvidence: JSON.stringify({ ...metadata, photoEvidence: evidence }),
    });
    await expect(execution.loadDurablePlan(identity)).rejects.toMatchObject({
      code: 'WHATSAPP_ACTION_PHOTO_EVIDENCE_INVALID',
    });
  }
});
it('records rejection and mandatory in-app report without execution', async () => {
  const { execution, events } = setup();
  const plan = await execution.prepare(identity, source, input);
  await execution.recordDecision(
    {
      ...identity,
      actionId: 'native-batch',
      argumentsDigest: digestActionApprovalArguments(plan.input),
      proposedArgumentsDigest: digestActionApprovalArguments(plan.input),
      decision: 'reject',
      claimReference: 'durable-provider-claim',
      recordedAt: '2026-10-25T00:02:00.000Z',
    },
    source.tenantId,
  );
  expect(
    [...events.values()].filter((event) => event.eventType === 'action_cancelled'),
  ).toHaveLength(1);
  const report = [...events.values()].find((event) => event.eventType === 'report_recorded');
  expect(JSON.parse(report!.content!)).toMatchObject({
    channel: 'action_log',
    externalNotification: 'not_sent',
    outcome: 'cancelled',
  });
});
it('rejects changed approval arguments and cross-owner source', async () => {
  const { execution } = setup();
  const plan = await execution.prepare(identity, source, input);
  await expect(
    execution.recordDecision(
      {
        ...identity,
        actionId: 'native-batch',
        argumentsDigest: digestActionApprovalArguments(input),
        proposedArgumentsDigest: digestActionApprovalArguments(plan.input),
        decision: 'approve',
        claimReference: 'claim',
        recordedAt: '2026-10-25T00:02:00.000Z',
      },
      source.tenantId,
    ),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_REVIEW_CHANGED' });
  await expect(
    execution.prepare(identity, { ...source, userId: 'other' }, plan.input),
  ).rejects.toMatchObject({ code: 'WHATSAPP_ACTION_SOURCE_MISMATCH' });
});

it.each(['approve', 'edit'] as const)(
  'retains durable %s approval when a later cancellation settles',
  async (decision) => {
    const { execution, events } = setup();
    const plan = await execution.prepare(identity, source, input);
    const finalInput =
      decision === 'edit' ? { ...plan.input, text: 'Human final draft' } : plan.input;
    await execution.recordDecision(
      {
        ...identity,
        actionId: 'batch',
        decision,
        proposedArgumentsDigest: digestActionApprovalArguments(plan.input),
        argumentsDigest: digestActionApprovalArguments(finalInput),
        ...(decision === 'edit'
          ? { finalArguments: { ...input, policyVersion: 1, text: 'Human final draft' } }
          : {}),
        claimReference: 'claim',
        recordedAt: '2026-10-25T00:02:00.000Z',
      },
      source.tenantId,
    );
    const restored = await execution.loadDurablePlan(identity);
    expect(restored.event.approvalStatus).toBe('awaiting');
    await execution.stopAction(restored, 'Generation cancelled');
    expect(
      [...events.values()].find((event) => event.eventType === 'action_cancelled'),
    ).toMatchObject({ approvalStatus: 'approved' });
  },
);
