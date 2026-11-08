import {
  createPrivateEmailApprovalHost,
  type PrivateEmailApprovalReceipt,
} from './sendApprovalHost';
import { parsePrivateEmailSendContent } from './sendApproval';

const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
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
  subject: 'Quotation',
  text: 'Synthetic quotation',
  attachments: [],
});
const policy = {
  policyVersion: 3,
  policyGroupId: 'project-group',
  policyDigest: 'd'.repeat(64),
};
const generation = { responseMessageId: 'assistant-message', generationCreatedAt: 123 };
const receipt: PrivateEmailApprovalReceipt = {
  receiptId: 'approval-receipt',
  tenantId: content.tenantId,
  userId: content.userId,
  projectId: content.projectId,
  conversationId: content.conversationId,
  mailboxId: content.mailboxId,
  approvalDigest: 'a'.repeat(64),
  ...generation,
  ...policy,
  decision: 'approve',
  recordedAt: '2026-11-08T00:00:00.000Z',
};

function setup() {
  const readReceipt = jest.fn(async () => receipt);
  const consumeReceipt = jest.fn(async () => true);
  const resolveCurrentGeneration = jest
    .fn<
      ReturnType<Parameters<typeof createPrivateEmailApprovalHost>[0]['resolveCurrentGeneration']>,
      Parameters<Parameters<typeof createPrivateEmailApprovalHost>[0]['resolveCurrentGeneration']>
    >()
    .mockResolvedValue(generation);
  const isPolicyCurrent = jest.fn(async () => true);
  return {
    readReceipt,
    consumeReceipt,
    resolveCurrentGeneration,
    isPolicyCurrent,
    host: createPrivateEmailApprovalHost({
      readReceipt,
      consumeReceipt,
      resolveCurrentGeneration,
      isPolicyCurrent,
    }),
  };
}

it('accepts and consumes only a current exact-scope approval receipt once', async () => {
  const f = setup();
  await expect(f.host.hasApproval(content, receipt.approvalDigest, policy)).resolves.toBe(true);
  await expect(f.host.consumeApproval(content, receipt.approvalDigest, policy)).resolves.toBe(true);
  expect(f.consumeReceipt).toHaveBeenCalledWith(receipt.receiptId, {
    tenantId: content.tenantId,
    userId: content.userId,
    projectId: content.projectId,
    conversationId: content.conversationId,
    mailboxId: content.mailboxId,
    approvalDigest: receipt.approvalDigest,
    generation,
    ...policy,
  });
});

it.each([
  ['owner', { ...receipt, userId: 'different-owner' }],
  ['tenant', { ...receipt, tenantId: 'different-tenant' }],
  ['project', { ...receipt, projectId: 'different-project' }],
  ['conversation', { ...receipt, conversationId: 'different-conversation' }],
  ['mailbox', { ...receipt, mailboxId: 'different-mailbox' }],
  ['MIME/content digest', { ...receipt, approvalDigest: 'b'.repeat(64) }],
  ['generation', { ...receipt, generationCreatedAt: 124 }],
  ['policy version', { ...receipt, policyVersion: 4 }],
  ['policy group', { ...receipt, policyGroupId: 'other-group' }],
  ['policy digest', { ...receipt, policyDigest: 'e'.repeat(64) }],
  ['decision', { ...receipt, decision: 'reject' as const }],
])('fails closed for a mismatched %s', async (_field, altered) => {
  const f = setup();
  f.readReceipt.mockResolvedValue(altered);
  await expect(f.host.hasApproval(content, receipt.approvalDigest, policy)).resolves.toBe(false);
  await expect(f.host.consumeApproval(content, receipt.approvalDigest, policy)).resolves.toBe(
    false,
  );
  expect(f.consumeReceipt).not.toHaveBeenCalled();
});

it('fails closed when generation or current CRS policy is unavailable or changed', async () => {
  const staleGeneration = setup();
  staleGeneration.resolveCurrentGeneration.mockResolvedValue(null);
  await expect(
    staleGeneration.host.consumeApproval(content, receipt.approvalDigest, policy),
  ).resolves.toBe(false);
  expect(staleGeneration.readReceipt).not.toHaveBeenCalled();

  const stalePolicy = setup();
  stalePolicy.isPolicyCurrent.mockResolvedValue(false);
  await expect(
    stalePolicy.host.consumeApproval(content, receipt.approvalDigest, policy),
  ).resolves.toBe(false);
  expect(stalePolicy.consumeReceipt).not.toHaveBeenCalled();
});

it('does not report an approval when the durable atomic consume loses a race', async () => {
  const f = setup();
  f.consumeReceipt.mockResolvedValue(false);
  await expect(f.host.consumeApproval(content, receipt.approvalDigest, policy)).resolves.toBe(
    false,
  );
});
