import { z } from 'zod';
import { hkdfSync } from 'node:crypto';
import type { ManualDraftPlan, ManualDraftScope } from './draftManualSend';
import { createPrivateEmailCredentialVault } from './credential';

/** Encrypted review carries no plaintext mail and is bound to the current owner and session. */
export function createManualDraftReviewVault(deps: {
  key: Buffer;
  lifetimeMs: number;
  now: () => number;
}) {
  if (
    !Buffer.isBuffer(deps.key) ||
    deps.key.length !== 32 ||
    !Number.isSafeInteger(deps.lifetimeMs) ||
    deps.lifetimeMs <= 0
  ) {
    throw new Error('EMAIL_DRAFT_REVIEW_CONFIGURATION_INVALID');
  }
  const vault = createPrivateEmailCredentialVault(
    Buffer.from(hkdfSync('sha256', deps.key, '', 'leaf-email-manual-review-v1', 32)),
  );
  const owner = (scope: ManualDraftScope) => ({
    tenantId: scope.tenantId,
    userId: scope.userId,
    mailboxId: `manual-review:${scope.sessionId}`,
  });
  return {
    issue(plan: Readonly<ManualDraftPlan>): string {
      const now = deps.now();
      const expires = now + deps.lifetimeMs;
      if (!Number.isSafeInteger(now) || !Number.isSafeInteger(expires))
        throw new Error('EMAIL_DRAFT_REVIEW_CLOCK_INVALID');
      return vault.seal(owner(plan.scope), JSON.stringify({ version: 1, expires, plan }));
    },
    read(scope: ManualDraftScope, ticket: string): unknown | null {
      let text: string;
      try {
        text = vault.open(owner(scope), ticket);
      } catch (error) {
        if (error instanceof Error && error.message === 'EMAIL_CREDENTIAL_INVALID') return null;
        throw error;
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return null;
      }
      const parsed = z
        .strictObject({
          version: z.literal(1),
          expires: z.number().int().safe(),
          plan: z.unknown(),
        })
        .safeParse(value);
      const now = deps.now();
      if (!Number.isSafeInteger(now)) throw new Error('EMAIL_DRAFT_REVIEW_CLOCK_INVALID');
      if (!parsed.success || parsed.data.expires <= now) return null;
      return parsed.data.plan;
    },
  };
}
