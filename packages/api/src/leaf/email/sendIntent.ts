import { z } from 'zod';
import { hkdfSync } from 'node:crypto';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { ActionPolicy } from 'librechat-data-provider';
import type {
  PrivateEmailSendDispatchAuthorization,
  PrivateEmailSendInstruction,
} from './sendInstruction';
import type { PrivateEmailSendContent } from './sendApproval';
import { matchesPrivateEmailCrsPolicy, privateEmailCrsAssessmentSchema } from './sendCrs';
import { createPrivateEmailCredentialVault } from './credential';
import { parsePrivateEmailSendContent } from './sendApproval';

const assessmentSchema = privateEmailCrsAssessmentSchema;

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
      .union([
        z.strictObject({
          content: z.unknown(),
          authorization: z.discriminatedUnion('kind', [
            z.strictObject({
              kind: z.literal('direct_user'),
              instruction: z.object({
                instructionMessageId: z.string().min(1),
                assistantMessageId: z.string().min(1),
                runEpoch: z.number().int().positive().safe(),
                nativeTenantId: z.string().nullable(),
                directUserAuthorization: z.literal(true),
              }),
            }),
            z.strictObject({
              kind: z.literal('crs'),
              instruction: z
                .object({
                  instructionMessageId: z.string().min(1),
                  assistantMessageId: z.string().min(1),
                  runEpoch: z.number().int().positive().safe(),
                  nativeTenantId: z.string().nullable().default(null),
                  directUserAuthorization: z.boolean(),
                })
                .optional(),
              assessment: assessmentSchema,
            }),
          ]),
        }),
        z.strictObject({ content: z.unknown(), assessment: assessmentSchema }),
      ])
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
    const authorization: PrivateEmailSendDispatchAuthorization =
      'authorization' in parsed
        ? parsed.authorization
        : { kind: 'crs', assessment: parsed.assessment };
    return { content, authorization };
  };
  return {
    seal(
      scope: PrivateEmailSendReservation,
      content: PrivateEmailSendContent,
      authorization: PrivateEmailSendDispatchAuthorization,
    ) {
      return vault.seal(owner(scope), JSON.stringify(parse(scope, { content, authorization })));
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
  authorizeDirectInstruction?: (
    content: PrivateEmailSendContent,
    instruction: PrivateEmailSendInstruction,
  ) => Promise<boolean>;
  authorizeReviewMode?: (
    content: PrivateEmailSendContent,
    assessment: z.infer<typeof assessmentSchema>,
  ) => Promise<boolean>;
}) {
  return async (reservation: PrivateEmailSendReservation): Promise<boolean> => {
    const sealed = await deps.readIntent(reservation);
    if (sealed === null) return false;
    const { content, authorization } = deps.vault.open(reservation, sealed);
    if (!(await deps.authorizeWrite(content, reservation.sessionId))) return false;
    if (authorization.kind === 'direct_user')
      return (
        authorization.instruction.directUserAuthorization === true &&
        (await deps.authorizeDirectInstruction?.(content, authorization.instruction)) === true
      );
    const { assessment } = authorization;
    if (deps.authorizeReviewMode && !(await deps.authorizeReviewMode(content, assessment)))
      return false;
    const group = await deps.resolveProjectGroup(content);
    if (group !== assessment.policyGroupId) return false;
    const policies = await deps.readPolicies(content.tenantId, group);
    return matchesPrivateEmailCrsPolicy(assessment, group, policies);
  };
}
