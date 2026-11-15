import type { ActionPolicy } from 'librechat-data-provider';
import { createManualDraftCrsAssessor } from './draftCrs';

const scope = { tenantId: 'tenant', userId: 'user', sessionId: 'a'.repeat(64) };
const draft = {
  mailboxId: 'a'.repeat(24),
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 1,
  uidValidity: 2,
  projectId: 'project',
  conversationId: 'chat',
};
const policy: ActionPolicy = {
  scopeType: 'project',
  scopeId: 'group',
  version: 1,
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
  updatedBy: 'admin',
  updatedAt: '2026-11-08T00:00:00.000Z',
};
const contents = {
  from: 'owner@example.test',
  to: ['recipient@example.test'],
  cc: [],
  subject: 'Edited quote',
  text: 'Edited body',
  operationId: 'a',
  attachments: [
    { filename: 'quote.pdf', contentType: 'application/pdf', content: Buffer.from([1, 2, 3]) },
  ],
};

it('assesses the verified edited content using the real project policy and attachment metadata', async () => {
  const classify = jest.fn().mockResolvedValue({
    quotation: 'yes',
    factors: {
      risk: 1,
      urgency: 0,
      importance: 0,
      sensitivity: 0,
      financialLevel: 0,
      exposure: 0,
      contact: 0,
      amount: 'A0',
      delayImpact: 0,
      legalReputation: 0,
    },
  });
  const resolveGroup = jest.fn().mockResolvedValue('group');
  const readPolicies = jest.fn().mockResolvedValue([policy]);
  const assess = createManualDraftCrsAssessor({ resolveGroup, readPolicies, classify });
  const result = await assess(scope, draft, contents);
  expect(result).toMatchObject({
    decision: 'requires_approval',
    policyGroupId: 'group',
    policyVersion: 1,
    report: { score: 1, threshold: 16 },
  });
  expect(classify).toHaveBeenCalledWith(
    scope,
    draft,
    expect.objectContaining({
      subject: 'Edited quote',
      text: 'Edited body',
      attachments: [{ filename: 'quote.pdf', contentType: 'application/pdf', size: 3 }],
    }),
    undefined,
  );
  expect(resolveGroup).toHaveBeenCalledTimes(2);
  expect(readPolicies).toHaveBeenCalledTimes(2);
});

it('does not invent a score if the classifier is unavailable', async () => {
  const assess = createManualDraftCrsAssessor({
    resolveGroup: async () => 'group',
    readPolicies: async () => [policy],
    classify: async () => {
      throw new Error('unavailable');
    },
  });
  const result = await assess(scope, draft, contents);
  expect(result.decision).not.toBe('auto_execute');
  expect(result.report?.score).toBeUndefined();
});
