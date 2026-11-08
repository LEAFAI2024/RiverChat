import { z } from 'zod';
import { hkdfSync } from 'node:crypto';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { ActionPolicy } from 'librechat-data-provider';
import type { PrivateEmailSendContent } from './sendApproval';
import { createPrivateEmailCredentialVault } from './credential';
import { parsePrivateEmailSendContent } from './sendApproval';
import { matchesPrivateEmailCrsPolicy } from './sendCrs';

const assessmentSchema = z.strictObject({
  decision: z.enum(['auto_execute', 'requires_approval']),
  quotation: z.enum(['yes', 'no', 'unknown']),
  policyVersion: z.number().int().positive().safe(),
  policyGroupId: z.string().min(1).max(256),
  policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Intent content is encrypted separately from mailbox credentials and bound to the exact dispatch attempt. */
export function createPrivateEmailSendIntentVault(key: Buffer) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('EMAIL_SEND_INTENT_KEY_INVALID');
  const vault = createPrivateEmailCredentialVault(
    Buffer.from(hkdfSync('sha256', key, '', 'leaf-email-send-intent-v1', 32)),
  );
  const owner = (scope: PrivateEmailSendReservation) => ({
    tenantId: scope.tenantId,
    userId: scope.userId,
    mailboxId: JSON.stringify([
      scope.mailboxId,
      scope.mailboxRevision,
      scope.sessionId,
      scope.projectId,
      scope.conversationId,
      scope.operationId,
      scope.attemptId,
      scope.digest,
    ]),
  });
  const parse = (scope: PrivateEmailSendReservation, input: unknown) => {
    const parsed = z
      .strictObject({ content: z.unknown(), assessment: assessmentSchema })
      .parse(input);
    const content = parsePrivateEmailSendContent(parsed.content);
    if (
      content.tenantId !== scope.tenantId ||
      content.userId !== scope.userId ||
      content.projectId !== scope.projectId ||
      content.conversationId !== scope.conversationId ||
      content.mailboxId !== scope.mailboxId ||
      content.mailboxRevision !== scope.mailboxRevision
    )
      throw new Error('EMAIL_SEND_INTENT_SCOPE_MISMATCH');
    return { content, assessment: parsed.assessment };
  };
  return {
    seal(
      scope: PrivateEmailSendReservation,
      content: PrivateEmailSendContent,
      assessment: z.infer<typeof assessmentSchema>,
    ) {
      return vault.seal(owner(scope), JSON.stringify(parse(scope, { content, assessment })));
    },
    open(scope: PrivateEmailSendReservation, sealed: string) {
      return parse(scope, JSON.parse(vault.open(owner(scope), sealed)));
    },
  };
}

/** Redeem-side revalidation reads the exact encrypted dispatch plan, then current identity and policy. */
export function createPrivateEmailSendIntentRevalidator(deps: {
  vault: ReturnType<typeof createPrivateEmailSendIntentVault>;
  readIntent: (reservation: PrivateEmailSendReservation) => Promise<string | null>;
  authorizeWrite: (content: PrivateEmailSendContent, sessionId: string) => Promise<boolean>;
  resolveProjectGroup: (content: PrivateEmailSendContent) => Promise<string | null>;
  readPolicies: (tenantId: string, groupId: string) => Promise<ActionPolicy[]>;
}) {
  return async (reservation: PrivateEmailSendReservation): Promise<boolean> => {
    const sealed = await deps.readIntent(reservation);
    if (sealed === null) return false;
    const { content, assessment } = deps.vault.open(reservation, sealed);
    if (!(await deps.authorizeWrite(content, reservation.sessionId))) return false;
    const group = await deps.resolveProjectGroup(content);
    if (group !== assessment.policyGroupId) return false;
    const policies = await deps.readPolicies(content.tenantId, group);
    return matchesPrivateEmailCrsPolicy(assessment, group, policies);
  };
}
