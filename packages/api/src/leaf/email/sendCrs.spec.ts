import type { ActionPolicy } from 'librechat-data-provider';
import { createPrivateEmailCrsAssessor, matchesPrivateEmailCrsPolicy } from './sendCrs';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { parsePrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailRiskAssessor } from './sendRisk';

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

it('uses the real Project CRS policy for an assessed low-risk message', async () => {
  const f = setup('no');
  await expect(f.assess(content)).resolves.toEqual({
    decision: 'auto_execute',
    quotation: 'no',
    policyVersion: 3,
    policyGroupId: '764',
    policyDigest: digestActionApprovalArguments(policy),
  });
  expect(f.readPolicies).toHaveBeenCalledWith('tenant', '764');
  expect(f.resolveProjectGroup).toHaveBeenCalledTimes(2);
});

it.each(['yes', 'unknown'] as const)(
  'requires approval for quotation classification %s',
  async (quotation) => {
    await expect(setup(quotation).assess(content)).resolves.toEqual({
      decision: 'requires_approval',
      quotation,
      policyVersion: 3,
      policyGroupId: '764',
      policyDigest: digestActionApprovalArguments(policy),
    });
  },
);

it('rejects absent, mismatched, or changed policy and group', async () => {
  const missing = setup('no');
  missing.readPolicies.mockResolvedValue([]);
  await expect(missing.assess(content)).rejects.toThrow('EMAIL_SEND_POLICY_UNAVAILABLE');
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

it('allows a classified greeting but requires quotation approval even if the model downgrades it', async () => {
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
  ).resolves.toMatchObject({ decision: 'requires_approval', quotation: 'yes' });
});
