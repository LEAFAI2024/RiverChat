import { z } from 'zod';
import type { PrivateEmailSendContent } from './sendApproval';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));

export type PrivateEmailApprovalGeneration = {
  responseMessageId: string;
  generationCreatedAt: number;
};

export type PrivateEmailApprovalExpectation = {
  tenantId: string;
  userId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  approvalDigest: string;
  generation: PrivateEmailApprovalGeneration;
  policyVersion: number | null;
  policyGroupId: string;
  policyDigest: string | null;
};

const receiptSchema = z.strictObject({
  receiptId: id,
  tenantId: id,
  userId: id,
  projectId: id.nullable(),
  conversationId: id,
  mailboxId: id,
  approvalDigest: z.string().regex(/^[a-f0-9]{64}$/),
  responseMessageId: id,
  generationCreatedAt: z.number().int().positive().safe(),
  policyVersion: z.number().int().positive().safe().nullable(),
  policyGroupId: id,
  policyDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  decision: z.enum(['approve', 'reject']),
  recordedAt: z.string().datetime({ offset: true }),
});

export type PrivateEmailApprovalReceipt = z.infer<typeof receiptSchema>;

function matches(receipt: PrivateEmailApprovalReceipt, expected: PrivateEmailApprovalExpectation) {
  return (
    receipt.decision === 'approve' &&
    receipt.tenantId === expected.tenantId &&
    receipt.userId === expected.userId &&
    receipt.projectId === expected.projectId &&
    receipt.conversationId === expected.conversationId &&
    receipt.mailboxId === expected.mailboxId &&
    receipt.approvalDigest === expected.approvalDigest &&
    receipt.responseMessageId === expected.generation.responseMessageId &&
    receipt.generationCreatedAt === expected.generation.generationCreatedAt &&
    receipt.policyVersion === expected.policyVersion &&
    receipt.policyGroupId === expected.policyGroupId &&
    receipt.policyDigest === expected.policyDigest
  );
}

/**
 * Email-only adapter contract for the CRS receipt store. The host must provide a durable,
 * atomic one-time consume operation; this module deliberately does not trust model fields
 * or infer approval from a missing/unavailable receipt store.
 */
export function createPrivateEmailApprovalHost(deps: {
  resolveCurrentGeneration: (
    content: PrivateEmailSendContent,
  ) => Promise<PrivateEmailApprovalGeneration | null>;
  readReceipt: (expected: PrivateEmailApprovalExpectation) => Promise<unknown>;
  consumeReceipt: (
    receiptId: string,
    expected: PrivateEmailApprovalExpectation,
  ) => Promise<boolean>;
  isPolicyCurrent: (
    content: PrivateEmailSendContent,
    expected: Pick<
      PrivateEmailApprovalExpectation,
      'policyVersion' | 'policyGroupId' | 'policyDigest'
    >,
  ) => Promise<boolean>;
}) {
  async function resolve(
    content: PrivateEmailSendContent,
    approvalDigest: string,
    policy: Pick<
      PrivateEmailApprovalExpectation,
      'policyVersion' | 'policyGroupId' | 'policyDigest'
    >,
  ): Promise<{
    expected: PrivateEmailApprovalExpectation;
    receipt: PrivateEmailApprovalReceipt;
  } | null> {
    if (!/^[a-f0-9]{64}$/.test(approvalDigest)) return null;
    const generation = await deps.resolveCurrentGeneration(content);
    if (
      !generation ||
      !id.safeParse(generation.responseMessageId).success ||
      !Number.isSafeInteger(generation.generationCreatedAt) ||
      generation.generationCreatedAt <= 0
    )
      return null;
    const expected: PrivateEmailApprovalExpectation = {
      tenantId: content.tenantId,
      userId: content.userId,
      projectId: content.projectId,
      conversationId: content.conversationId,
      mailboxId: content.mailboxId,
      approvalDigest,
      generation,
      policyVersion: policy.policyVersion,
      policyGroupId: policy.policyGroupId,
      policyDigest: policy.policyDigest,
    };
    const parsed = receiptSchema.safeParse(await deps.readReceipt(expected));
    if (!parsed.success || !matches(parsed.data, expected)) return null;
    if ((await deps.isPolicyCurrent(content, policy)) !== true) return null;
    return { expected, receipt: parsed.data };
  }

  return {
    async hasApproval(
      content: PrivateEmailSendContent,
      approvalDigest: string,
      policy: Pick<
        PrivateEmailApprovalExpectation,
        'policyVersion' | 'policyGroupId' | 'policyDigest'
      >,
    ): Promise<boolean> {
      return (await resolve(content, approvalDigest, policy)) !== null;
    },
    async consumeApproval(
      content: PrivateEmailSendContent,
      approvalDigest: string,
      policy: Pick<
        PrivateEmailApprovalExpectation,
        'policyVersion' | 'policyGroupId' | 'policyDigest'
      >,
    ): Promise<boolean> {
      const result = await resolve(content, approvalDigest, policy);
      if (!result) return false;
      return (await deps.consumeReceipt(result.receipt.receiptId, result.expected)) === true;
    },
  };
}
