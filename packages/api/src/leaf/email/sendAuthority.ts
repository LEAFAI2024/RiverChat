import type { ActionPolicy } from 'librechat-data-provider';
import type { createPrivateEmailSendIntentVault } from './sendIntent';
import type { createPrivateEmailSendService } from './sendService';
import { matchesPrivateEmailCrsPolicy } from './sendCrs';

type Begin = Parameters<typeof createPrivateEmailSendService>[0]['authorizeAndBegin'];
type Content = Parameters<Begin>[1];
type Assessment = Parameters<Begin>[3];
type Reservation = Parameters<Begin>[0];

/** Compose the last host authority check and persist the encrypted plan with the dispatch CAS. */
export function createPrivateEmailSendAuthority(deps: {
  authorizeCapability: () => Promise<void>;
  authorizeWrite: (content: Content, sessionId: string) => Promise<boolean>;
  verifyInvocation: (reservation: Reservation, invocation: unknown) => Promise<boolean>;
  resolveProjectGroup: (content: Content) => Promise<string | null>;
  readPolicies: (tenantId: string, groupId: string) => Promise<ActionPolicy[]>;
  consumeApproval: (content: Content, digest: string, assessment: Assessment) => Promise<boolean>;
  intentVault: ReturnType<typeof createPrivateEmailSendIntentVault>;
  markDispatch: (reservation: Reservation, sealedIntent: string) => Promise<void>;
  cancelBeforeProviderCall: (reservation: Reservation) => Promise<void>;
  authorizeReviewMode?: (content: Content, approvalRequired: boolean) => Promise<boolean>;
}): Begin {
  return async (reservation, content, approvalRequired, assessment, invocation) => {
    const required = assessment.decision !== 'auto_execute' || assessment.quotation !== 'no';
    if (required && !approvalRequired) return false;
    if (deps.authorizeReviewMode && !(await deps.authorizeReviewMode(content, approvalRequired)))
      return false;
    if (!(await deps.authorizeWrite(content, reservation.sessionId))) return false;
    if (!(await deps.verifyInvocation(reservation, invocation))) return false;
    const groupId = await deps.resolveProjectGroup(content);
    if (groupId !== assessment.policyGroupId) return false;
    const policies = await deps.readPolicies(content.tenantId, groupId);
    if (!matchesPrivateEmailCrsPolicy(assessment, groupId, policies)) return false;
    const sealed = deps.intentVault.seal(reservation, content, {
      decision: assessment.decision,
      ...(assessment.report && { report: assessment.report }),
      quotation: assessment.quotation,
      policyVersion: assessment.policyVersion,
      policyGroupId: assessment.policyGroupId,
      policyDigest: assessment.policyDigest,
    });
    if (approvalRequired && !(await deps.consumeApproval(content, reservation.digest, assessment)))
      return false;
    // Revalidate the request's Hub resolver after policy/approval awaits and before dispatch CAS.
    try {
      if (deps.authorizeReviewMode && !(await deps.authorizeReviewMode(content, approvalRequired)))
        throw new Error('EMAIL_SEND_ACCESS_DENIED');
      await deps.authorizeCapability();
    } catch {
      return false;
    }
    // An operational failure after approval consumption is uncertain, never an automatic resend.
    await deps.markDispatch(reservation, sealed);
    try {
      // markDispatch is awaited; recheck after that boundary, immediately before provider dispatch.
      if (deps.authorizeReviewMode && !(await deps.authorizeReviewMode(content, approvalRequired)))
        throw new Error('EMAIL_SEND_ACCESS_DENIED');
      await deps.authorizeCapability();
    } catch {
      await deps.cancelBeforeProviderCall(reservation);
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    }
    return true;
  };
}
