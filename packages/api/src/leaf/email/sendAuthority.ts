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
  authorizeWrite: (content: Content, sessionId: string) => Promise<boolean>;
  verifyInvocation: (reservation: Reservation, invocation: unknown) => Promise<boolean>;
  resolveProjectGroup: (content: Content) => Promise<string | null>;
  readPolicies: (tenantId: string, groupId: string) => Promise<ActionPolicy[]>;
  consumeApproval: (content: Content, digest: string, assessment: Assessment) => Promise<boolean>;
  intentVault: ReturnType<typeof createPrivateEmailSendIntentVault>;
  markDispatch: (reservation: Reservation, sealedIntent: string) => Promise<void>;
}): Begin {
  return async (reservation, content, approvalRequired, assessment, invocation) => {
    if (
      !['auto_execute', 'requires_approval', 'blocked', 'unscorable'].includes(assessment.decision)
    )
      return false;
    const required =
      assessment.decision === 'blocked' ||
      assessment.decision === 'unscorable' ||
      assessment.decision === 'requires_approval' ||
      assessment.quotation !== 'no';
    if (required !== approvalRequired) return false;
    if (!(await deps.authorizeWrite(content, reservation.sessionId))) return false;
    if (!(await deps.verifyInvocation(reservation, invocation))) return false;
    const groupId = await deps.resolveProjectGroup(content);
    if (groupId !== assessment.policyGroupId) return false;
    const policies = await deps.readPolicies(content.tenantId, groupId);
    if (!matchesPrivateEmailCrsPolicy(assessment, groupId, policies)) return false;
    const decision = assessment.decision === 'auto_execute' ? 'auto_execute' : 'requires_approval';
    const sealed = deps.intentVault.seal(reservation, content, { ...assessment, decision });
    if (required && !(await deps.consumeApproval(content, reservation.digest, assessment)))
      return false;
    // An operational failure after approval consumption is uncertain, never an automatic resend.
    await deps.markDispatch(reservation, sealed);
    return true;
  };
}
