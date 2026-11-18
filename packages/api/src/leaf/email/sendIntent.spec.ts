import type { ActionPolicy } from 'librechat-data-provider';
import {
  createPrivateEmailSendIntentVault,
  createPrivateEmailSendIntentRevalidator,
} from './sendIntent';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { parsePrivateEmailSendContent } from './sendApproval';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: '11111111-1111-4111-8111-111111111111',
  attemptId: '22222222-2222-4222-8222-222222222222',
  digest: 'b'.repeat(64),
};
const content = parsePrivateEmailSendContent({
  ...{
    tenantId: scope.tenantId,
    userId: scope.userId,
    projectId: scope.projectId,
    conversationId: scope.conversationId,
    mailboxId: scope.mailboxId,
    mailboxRevision: 1,
  },
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test'],
  from: 'owner@example.test',
  action: 'send',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Confidential quotation',
  text: 'Sensitive content',
  attachments: [],
});
const assessment = {
  decision: 'requires_approval' as const,
  policyVersion: 1,
  policyGroupId: '764',
  policyDigest: 'c'.repeat(64),
};
const crsPolicyDigest = (policy: ActionPolicy) =>
  digestActionApprovalArguments({
    scopeType: policy.scopeType,
    scopeId: policy.scopeId,
    humanReviewThreshold: policy.humanReviewThreshold,
    financialWeight: policy.financialWeight,
    factorWeights: policy.factorWeights,
    amountPoints: policy.amountPoints,
  });
it('stores private intent ciphertext and restores only for the exact reservation', () => {
  const vault = createPrivateEmailSendIntentVault(Buffer.alloc(32, 7));
  const authorization = { kind: 'crs' as const, assessment };
  const sealed = vault.seal(scope, content, authorization);
  expect(sealed).not.toContain('Sensitive');
  expect(vault.open(scope, sealed)).toEqual({ content, authorization });
  for (const changed of [
    { ...scope, userId: 'other' },
    { ...scope, attemptId: 'other' },
    { ...scope, digest: 'd'.repeat(64) },
    { ...scope, projectId: 'other' },
  ]) {
    expect(() => vault.open(changed, sealed)).toThrow();
  }
});
it('rejects another owner content before persisting', () => {
  const vault = createPrivateEmailSendIntentVault(Buffer.alloc(32, 7));
  expect(() =>
    vault.seal(scope, { ...content, userId: 'other' }, { kind: 'crs', assessment }),
  ).toThrow('EMAIL_SEND_INTENT_SCOPE_MISMATCH');
});

it('revalidates current ownership and detects policy changes before grant consumption', async () => {
  const vault = createPrivateEmailSendIntentVault(Buffer.alloc(32, 7));
  const policyInput: ActionPolicy = {
    scopeType: 'project' as const,
    scopeId: '764',
    version: 1,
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
    updatedBy: 'admin',
    updatedAt: '2026-11-08T00:00:00.000Z',
  };
  const sealed = vault.seal(scope, content, {
    kind: 'crs',
    instruction: {
      instructionMessageId: 'instruction-1',
      assistantMessageId: 'assistant-1',
      runEpoch: 123,
      nativeTenantId: null,
      directUserAuthorization: true,
    },
    assessment: {
      ...assessment,
      policyDigest: crsPolicyDigest(policyInput),
    },
  });
  const readIntent = jest.fn().mockResolvedValue(sealed);
  const authorizeWrite = jest.fn().mockResolvedValue(true);
  const readPolicies = jest.fn().mockResolvedValue([policyInput]);
  const authorizeReviewMode = jest.fn().mockResolvedValue(true);
  const authorizeDirectInstruction = jest.fn().mockResolvedValue(true);
  const check = createPrivateEmailSendIntentRevalidator({
    vault,
    readIntent,
    authorizeWrite,
    readPolicies,
    authorizeReviewMode,
    authorizeDirectInstruction,
    resolveProjectGroup: async () => '764',
  });
  await expect(check(scope)).resolves.toBe(true);
  expect(authorizeDirectInstruction).toHaveBeenCalledWith(
    content,
    expect.objectContaining({
      directUserAuthorization: true,
    }),
  );
  authorizeDirectInstruction.mockResolvedValue(false);
  await expect(check(scope)).resolves.toBe(false);
  authorizeDirectInstruction.mockResolvedValue(true);
  authorizeReviewMode.mockResolvedValue(false);
  await expect(check(scope)).resolves.toBe(false);
  authorizeReviewMode.mockResolvedValue(true);
  readPolicies.mockResolvedValue([{ ...policyInput, humanReviewThreshold: 15 }]);
  await expect(check(scope)).resolves.toBe(false);
  authorizeWrite.mockResolvedValue(false);
  readPolicies.mockClear();
  await expect(check(scope)).resolves.toBe(false);
  expect(readPolicies).not.toHaveBeenCalled();
  readIntent.mockResolvedValue(null);
  await expect(check(scope)).resolves.toBe(false);
});
