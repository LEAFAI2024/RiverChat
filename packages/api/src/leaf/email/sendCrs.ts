import type { ActionPolicy } from 'librechat-data-provider';
import type { PrivateEmailSendContent } from './sendApproval';
import type { CrsFactors } from '../../actionGovernance/crs';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { assessCrsAction } from '../../actionGovernance/crs';

/** Call immediately before dispatch with freshly loaded, server-owned policy data. */
export function matchesPrivateEmailCrsPolicy(
  assessment: { policyVersion: number; policyGroupId: string; policyDigest: string },
  currentGroup: string | null,
  currentPolicies: ActionPolicy[],
): boolean {
  if (currentGroup !== assessment.policyGroupId || currentPolicies.length !== 1) return false;
  const policy = currentPolicies[0];
  return (
    policy.scopeType === 'project' &&
    policy.scopeId === currentGroup &&
    policy.version === assessment.policyVersion &&
    digestActionApprovalArguments(policy) === assessment.policyDigest
  );
}

/** Adapter for the existing Project CRS engine. Inputs must be resolved server-side. */
export function createPrivateEmailCrsAssessor(deps: {
  resolveProjectGroup: (content: PrivateEmailSendContent) => Promise<string | null>;
  readPolicies: (tenantId: string, groupId: string) => Promise<ActionPolicy[]>;
  assessContent: (content: PrivateEmailSendContent) => Promise<{
    factors?: CrsFactors;
    quotation: 'yes' | 'no' | 'unknown';
  }>;
}) {
  return async (content: PrivateEmailSendContent) => {
    const groupId = await deps.resolveProjectGroup(content);
    if (!groupId || groupId.trim() !== groupId) throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
    const [policies, evaluated] = await Promise.all([
      deps.readPolicies(content.tenantId, groupId),
      deps.assessContent(content),
    ]);
    if (!['yes', 'no', 'unknown'].includes(evaluated.quotation))
      throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
    const matching = policies.filter(
      (policy) => policy.scopeType === 'project' && policy.scopeId === groupId,
    );
    if (matching.length !== 1 || policies.length !== 1)
      throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
    const scope = { scopeType: 'project' as const, scopeId: groupId };
    const assessment = assessCrsAction({
      factors: evaluated.factors,
      scopes: [scope],
      policies,
      mandatoryApproval: evaluated.quotation !== 'no',
    });
    const [currentGroup, currentPolicies] = await Promise.all([
      deps.resolveProjectGroup(content),
      deps.readPolicies(content.tenantId, groupId),
    ]);
    if (
      currentGroup !== groupId ||
      currentPolicies.length !== 1 ||
      digestActionApprovalArguments(currentPolicies[0]) !==
        digestActionApprovalArguments(matching[0])
    )
      throw new Error('EMAIL_SEND_POLICY_CHANGED');
    return {
      decision: assessment.decision,
      quotation: evaluated.quotation,
      policyVersion: matching[0].version,
      policyGroupId: groupId,
      policyDigest: digestActionApprovalArguments(matching[0]),
    };
  };
}
