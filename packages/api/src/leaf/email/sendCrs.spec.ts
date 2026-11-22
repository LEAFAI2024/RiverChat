import type { ActionPolicy } from 'librechat-data-provider';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';
import {
  applyPrivateEmailReviewMode,
  createPrivateEmailCrsAssessor,
  matchesPrivateEmailCrsPolicy,
} from './sendCrs';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { WhatsAppActionExecution } from '../../actionGovernance/execution';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailRiskAssessor } from './sendRisk';
import * as crs from '../../actionGovernance/crs';

const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'private-project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test'],
  action: 'send',
  from: 'owner@example.test',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hello',
  text: 'Hello',
  attachments: [],
});
const context: PrivateEmailCrsInvocationContext = {
  moduleCode: 'email',
  actionCode: 'crs_assess',
  capabilityId: 'rc.email.message.send',
  userId: content.userId,
  tenantId: content.tenantId,
  assistantMessageId: 'response',
  runEpoch: 1,
  toolCallId: 'call',
};
const policy: ActionPolicy = {
  scopeType: 'project',
  scopeId: '764',
  humanReviewThreshold: 16,
  financialWeight: 3,
  factorWeights: {
    risk: 1,
    urgency: 1,
    importance: 1,
    sensitivity: 1,
    exposure: 1,
    contact: 1,
    delayImpact: 1,
    legalReputation: 1,
  },
  amountPoints: { A0: 0, A1: 2, A2: 4 },
  mandatoryReporting: true,
  version: 3,
  updatedBy: 'admin',
  updatedAt: '2026-11-08T00:00:00.000Z',
};
const scoreDigest = (value: ActionPolicy) =>
  digestActionApprovalArguments({
    scopeType: value.scopeType,
    scopeId: value.scopeId,
    humanReviewThreshold: value.humanReviewThreshold,
    financialWeight: value.financialWeight,
    factorWeights: value.factorWeights,
    amountPoints: value.amountPoints,
  });
const factors = {
  risk: 0,
  urgency: 0,
  importance: 0,
  sensitivity: 0,
  financialLevel: 0,
  exposure: 0,
  contact: 0,
  amount: 'A0' as const,
  delayImpact: 0,
  legalReputation: 0,
};

it('lets an explicit mailbox review preference add review without changing the CRS score', () => {
  const evaluated = {
    decision: 'auto_execute' as const,
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 3, threshold: 16 },
    policyGroupId: 'group',
    policyVersion: 1,
    policyDigest: 'a'.repeat(64),
  };
  expect(applyPrivateEmailReviewMode(evaluated, 'risk_policy')).toEqual(evaluated);
  expect(applyPrivateEmailReviewMode(evaluated, 'manual_review')).toEqual({
    ...evaluated,
    decision: 'requires_approval',
    report: { ...evaluated.report, reasonCode: 'CRS_USER_APPROVAL_REQUIRED' },
  });
  expect(
    applyPrivateEmailReviewMode({ ...evaluated, decision: 'unscorable' }, 'manual_review'),
  ).toMatchObject({ decision: 'unscorable' });
});

it.each([
  { risk: 0, decision: 'auto_execute', whatsapp: 'planned' },
  { risk: 16, decision: 'auto_execute', whatsapp: 'planned' },
  { risk: 17, decision: 'requires_approval', whatsapp: 'awaiting_approval' },
] as const)('applies the same CRS threshold in Email and WhatsApp: %j', async (scenario) => {
  const scope = { scopeType: 'project' as const, scopeId: policy.scopeId };
  const readPolicy = jest.fn(async (tenantId: string, groupId: string) =>
    tenantId === content.tenantId && groupId === scope.scopeId ? [policy] : [],
  );
  const riskFactors = { ...factors, risk: scenario.risk };
  const assessEmail = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => scope.scopeId,
    readPolicies: readPolicy,
    assessContent: async () => ({ factors: riskFactors }),
  });
  const source = {
    tenantId: content.tenantId,
    userId: content.userId,
    conversationId: content.conversationId,
    instructionMessageId: 'human',
    text: 'Synthetic send instruction',
    createdAt: policy.updatedAt,
    projectId: scope.scopeId,
  };
  const execution = new WhatsAppActionExecution({
    outbox: {
      get: jest.fn().mockResolvedValue(null),
      listRun: jest.fn(),
      enqueueEvents: jest.fn(),
      enqueue: jest.fn(),
      settleAction: jest.fn(),
    },
    policies: {
      getActionPoliciesForScopes: async ({ tenantId, scopes }) =>
        scopes.length === 1 && scopes[0].scopeType === 'project'
          ? readPolicy(tenantId, scopes[0].scopeId)
          : [],
    },
    score: async () => riskFactors,
    reviewMode: async () => 'risk_policy',
    lockReviewMode: async () => 'risk_policy',
    now: () => policy.updatedAt,
  });
  const assess = jest.spyOn(crs, 'assessCrsAction');
  try {
    const email = await assessEmail(content, context);
    const whatsapp = await execution.prepare(
      {
        ...source,
        assistantMessageId: 'response',
        runEpoch: 1,
        toolCallId: 'call',
        toolName: 'leaf_company_whatsapp_send',
        agentId: 'agent',
      },
      source,
      {
        groupId: scope.scopeId,
        accountId: '12345678-1234-4234-a234-123456789012',
        text: 'Hello',
      },
    );
    expect(assess).toHaveBeenCalledTimes(2);
    expect(email.decision).toBe(scenario.decision);
    expect(whatsapp.assessment?.decision).toBe(
      scenario.whatsapp === 'planned' ? 'auto_execute' : 'requires_approval',
    );
    for (const call of assess.mock.results)
      expect(call.value).toMatchObject({ score: scenario.risk, threshold: 16 });
    expect(whatsapp.event.status).toBe(scenario.whatsapp);
  } finally {
    assess.mockRestore();
  }
});

it('scores email content with CRS only and binds only the CRS scoring configuration', async () => {
  const assessor = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => '764',
    readPolicies: async () => [policy],
    assessContent: async () => ({ factors }),
  });
  await expect(assessor(content, context)).resolves.toEqual({
    decision: 'auto_execute',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
    policyVersion: 3,
    policyGroupId: '764',
    policyDigest: scoreDigest(policy),
  });
  expect(
    matchesPrivateEmailCrsPolicy(
      { policyVersion: 3, policyGroupId: '764', policyDigest: scoreDigest(policy) },
      '764',
      [{ ...policy, version: 4 }],
    ),
  ).toBe(true);
  expect(
    matchesPrivateEmailCrsPolicy(
      { policyVersion: 3, policyGroupId: '764', policyDigest: scoreDigest(policy) },
      '764',
      [{ ...policy, humanReviewThreshold: 15 }],
    ),
  ).toBe(false);
});

it('holds when the CRS policy or score is unavailable instead of inventing a low score', async () => {
  const resolveProjectGroup = jest.fn().mockResolvedValue('764');
  const readPolicies = jest.fn().mockResolvedValue([policy]);
  const assessContent = jest.fn().mockRejectedValue(new Error('Synthetic scorer unavailable'));
  const assessor = createPrivateEmailCrsAssessor({
    resolveProjectGroup,
    readPolicies,
    assessContent,
  });
  await expect(assessor(content, context)).resolves.toMatchObject({
    decision: 'unscorable',
    report: { reasonCode: 'CRS_SCORE_REQUIRED' },
    policyGroupId: '764',
    policyVersion: 3,
  });
  const missing = createPrivateEmailCrsAssessor({
    resolveProjectGroup,
    readPolicies: async () => [],
    assessContent: jest.fn(),
  });
  await expect(missing(content, context)).resolves.toMatchObject({
    decision: 'unscorable',
    report: { reasonCode: 'CRS_POLICY_REQUIRED' },
    policyGroupId: '764',
    policyVersion: null,
    policyDigest: null,
  });
});

it('does not let quote wording introduce a separate CRS gate', async () => {
  const assessContent = createPrivateEmailRiskAssessor({
    invoke: jest.fn().mockResolvedValue({
      content: JSON.stringify({ factors }),
    }),
  });
  const assessor = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => '764',
    readPolicies: async () => [policy],
    assessContent,
  });
  await expect(
    assessor(
      { ...content, subject: 'Service quotation', text: 'Please see the pricing.' },
      context,
    ),
  ).resolves.toMatchObject({
    decision: 'auto_execute',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0 },
  });
});

it('keeps policy/group failures from authorizing a dispatch', async () => {
  const mismatched = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => '764',
    readPolicies: async () => [{ ...policy, scopeId: '765' }],
    assessContent: async () => ({ factors }),
  });
  await expect(mismatched(content, context)).rejects.toThrow('EMAIL_SEND_POLICY_UNAVAILABLE');
  const changed = createPrivateEmailCrsAssessor({
    resolveProjectGroup: jest.fn().mockResolvedValueOnce('764').mockResolvedValueOnce('765'),
    readPolicies: async () => [policy],
    assessContent: async () => ({ factors }),
  });
  await expect(changed(content, context)).rejects.toThrow('EMAIL_SEND_POLICY_CHANGED');
});
