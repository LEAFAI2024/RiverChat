import type { ActionPolicy } from 'librechat-data-provider';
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

it('requires user review in manual mode while preserving the real CRS score and policy result', () => {
  const evaluated = {
    decision: 'auto_execute' as const,
    quotation: 'no' as const,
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
  const blocked = { ...evaluated, decision: 'blocked' as const };
  expect(applyPrivateEmailReviewMode(blocked, 'manual_review')).toEqual(blocked);
});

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
const policy: ActionPolicy = {
  scopeType: 'project',
  scopeId: '764',
  automaticExecutionEnabled: true,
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
  mandatoryApproval: false,
  mandatoryReporting: true,
  version: 3,
  updatedBy: 'admin',
  updatedAt: '2026-11-08T00:00:00.000Z',
};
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
function setup(quotation: 'yes' | 'no' | 'unknown') {
  const resolveProjectGroup = jest.fn().mockResolvedValue('764');
  const readPolicies = jest.fn().mockResolvedValue([policy]);
  const assessContent = jest.fn().mockResolvedValue({ factors, quotation });
  return {
    resolveProjectGroup,
    readPolicies,
    assessContent,
    assess: createPrivateEmailCrsAssessor({ resolveProjectGroup, readPolicies, assessContent }),
  };
}

it.each([
  { risk: 0, quotation: 'no', email: 'auto_execute', whatsapp: 'auto_execute' },
  { risk: 16, quotation: 'no', email: 'auto_execute', whatsapp: 'auto_execute' },
  { risk: 17, quotation: 'no', email: 'requires_approval', whatsapp: 'requires_approval' },
  { risk: 0, quotation: 'yes', email: 'auto_execute', whatsapp: 'auto_execute' },
  { risk: 17, quotation: 'yes', email: 'requires_approval', whatsapp: 'requires_approval' },
] as const)('applies the same Project CRS policy in both channels: %j', async (scenario) => {
  const scope = { scopeType: 'project' as const, scopeId: policy.scopeId };
  const readPolicy = jest.fn(async (tenantId: string, groupId: string) =>
    tenantId === content.tenantId && groupId === scope.scopeId ? [policy] : [],
  );
  const riskFactors = { ...factors, risk: scenario.risk };
  const assessEmail = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => scope.scopeId,
    readPolicies: readPolicy,
    assessContent: async () => ({ factors: riskFactors, quotation: scenario.quotation }),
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
    const email = await assessEmail(content);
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
    expect(readPolicy.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [content.tenantId, scope.scopeId]),
    );
    expect(email.decision).toBe(scenario.email);
    expect(whatsapp.assessment?.decision).toBe(scenario.whatsapp);
    for (const call of assess.mock.results)
      expect(call.value).toMatchObject({ score: scenario.risk, threshold: 16 });
    expect(whatsapp.event.status).toBe(
      scenario.whatsapp === 'requires_approval' ? 'awaiting_approval' : 'planned',
    );
  } finally {
    assess.mockRestore();
  }
});

it('uses the real Project CRS policy for an assessed low-risk message', async () => {
  const f = setup('no');
  await expect(f.assess(content)).resolves.toEqual({
    decision: 'auto_execute',
    report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
    quotation: 'no',
    policyVersion: 3,
    policyGroupId: '764',
    policyDigest: digestActionApprovalArguments(policy),
  });
  expect(f.readPolicies).toHaveBeenCalledWith('tenant', '764');
  expect(f.resolveProjectGroup).toHaveBeenCalledTimes(2);
});

it('requires review when the quotation classifier is uncertain', async () => {
  await expect(setup('unknown').assess(content)).resolves.toEqual({
    decision: 'requires_approval',
    report: { reasonCode: 'CRS_MANDATORY_APPROVAL', score: 0, threshold: 16 },
    quotation: 'unknown',
    policyVersion: 3,
    policyGroupId: '764',
    policyDigest: digestActionApprovalArguments(policy),
  });
});

it('records a verified missing policy without classifying content or inventing a score', async () => {
  const missing = setup('no');
  missing.readPolicies.mockResolvedValue([]);
  const result = await missing.assess(content);
  expect(result).toEqual({
    decision: 'unscorable',
    report: { reasonCode: 'CRS_POLICY_REQUIRED', score: undefined, threshold: undefined },
    quotation: 'unknown',
    policyGroupId: '764',
    policyVersion: null,
    policyDigest: null,
  });
  expect(missing.assessContent).not.toHaveBeenCalled();
  expect(matchesPrivateEmailCrsPolicy(result, '764', [])).toBe(true);
  expect(matchesPrivateEmailCrsPolicy(result, '764', [policy])).toBe(false);
  expect(matchesPrivateEmailCrsPolicy(result, '765', [])).toBe(false);
});

it('requires human review when the classifier cannot score, while retaining the current policy binding', async () => {
  const fixture = setup('no');
  fixture.assessContent.mockRejectedValue(new Error('Synthetic classifier unavailable'));
  const result = await fixture.assess(content);
  expect(result).toMatchObject({
    decision: 'unscorable',
    report: { reasonCode: 'CRS_SCORE_REQUIRED' },
    quotation: 'unknown',
    policyGroupId: '764',
    policyVersion: 3,
  });
  expect(result.report.score).toBeUndefined();
  expect(matchesPrivateEmailCrsPolicy(result, '764', [policy])).toBe(true);
});

it('rejects mismatched or changed policy and group and propagates lookup outages', async () => {
  const mismatched = setup('no');
  mismatched.readPolicies.mockResolvedValue([{ ...policy, scopeId: '765' }]);
  await expect(mismatched.assess(content)).rejects.toThrow('EMAIL_SEND_POLICY_UNAVAILABLE');
  const failed = setup('no');
  const outage = new Error('Synthetic policy store unavailable');
  failed.readPolicies.mockRejectedValue(outage);
  await expect(failed.assess(content)).rejects.toBe(outage);
  const appeared = setup('no');
  appeared.readPolicies.mockResolvedValueOnce([]).mockResolvedValueOnce([policy]);
  await expect(appeared.assess(content)).rejects.toThrow('EMAIL_SEND_POLICY_CHANGED');
  const changed = setup('no');
  changed.readPolicies
    .mockResolvedValueOnce([policy])
    .mockResolvedValueOnce([{ ...policy, version: 4 }]);
  await expect(changed.assess(content)).rejects.toThrow('EMAIL_SEND_POLICY_CHANGED');
  const moved = setup('no');
  moved.resolveProjectGroup.mockResolvedValueOnce('764').mockResolvedValueOnce('765');
  await expect(moved.assess(content)).rejects.toThrow('EMAIL_SEND_POLICY_CHANGED');
});

it('detects policy edits even when a stale writer does not increment its version', async () => {
  const assessment = await setup('no').assess(content);
  expect(matchesPrivateEmailCrsPolicy(assessment, '764', [policy])).toBe(true);
  expect(
    matchesPrivateEmailCrsPolicy(assessment, '764', [{ ...policy, mandatoryApproval: true }]),
  ).toBe(false);
  expect(matchesPrivateEmailCrsPolicy(assessment, '765', [policy])).toBe(false);
  expect(matchesPrivateEmailCrsPolicy(assessment, '764', [])).toBe(false);
});

it('scores recognized quotations under CRS even if the classifier initially downgrades them', async () => {
  const assessContent = createPrivateEmailRiskAssessor({
    invoke: jest.fn().mockResolvedValue({ content: JSON.stringify({ quotation: 'no', factors }) }),
  });
  const assess = createPrivateEmailCrsAssessor({
    resolveProjectGroup: async () => '764',
    readPolicies: async () => [policy],
    assessContent,
  });
  await expect(
    assess({ ...content, subject: 'Merry Christmas', text: 'Wishing you a happy holiday.' }),
  ).resolves.toMatchObject({ decision: 'auto_execute' });
  await expect(
    assess({ ...content, subject: '服務報價單', text: '請確認附件內容。' }),
  ).resolves.toMatchObject({ decision: 'auto_execute', quotation: 'yes' });
});
