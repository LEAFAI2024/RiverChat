import { z } from 'zod';
import type { ActionPolicy } from 'librechat-data-provider';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';
import type { PrivateEmailSendContent } from './sendApproval';
import type { CrsFactors } from '../../actionGovernance/crs';
import type { PrivateEmailCrsReport } from './report';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { assessCrsAction } from '../../actionGovernance/crs';
import { privateEmailCrsReportSchema } from './report';

export type PrivateEmailCrsAssessment = {
  decision: 'auto_execute' | 'requires_approval' | 'blocked' | 'unscorable';
  report?: PrivateEmailCrsReport;
  policyVersion: number | null;
  policyGroupId: string;
  policyDigest: string | null;
};
type PrivateEmailCrsResult = PrivateEmailCrsAssessment & { report: PrivateEmailCrsReport };
export const privateEmailCrsAssessmentSchema: z.ZodType<PrivateEmailCrsAssessment> = z
  .strictObject({
    decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
    report: privateEmailCrsReportSchema.optional(),
    policyVersion: z.number().int().positive().safe().nullable(),
    policyGroupId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim()),
    policyDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .refine(
    (value) =>
      (value.policyVersion === null) === (value.policyDigest === null) &&
      (value.policyVersion !== null ||
        value.decision === 'unscorable' ||
        (value.decision === 'requires_approval' && value.report === undefined)) &&
      (value.decision !== 'unscorable' ||
        (value.report !== undefined && value.report.score === undefined)),
  );

/** A user's manual-review choice can only add an approval requirement. */
export function applyPrivateEmailReviewMode(
  assessment: PrivateEmailCrsAssessment,
  mode: 'risk_policy' | 'manual_review',
): PrivateEmailCrsAssessment {
  if (mode !== 'risk_policy' && mode !== 'manual_review') {
    throw new Error('EMAIL_REVIEW_MODE_INVALID');
  }
  if (mode === 'risk_policy' || assessment.decision !== 'auto_execute') return assessment;
  return privateEmailCrsAssessmentSchema.parse({
    ...assessment,
    decision: 'requires_approval',
    report: { ...assessment.report, reasonCode: 'CRS_USER_APPROVAL_REQUIRED' },
  });
}

/** Call immediately before dispatch with freshly loaded, server-owned policy data. */
export function matchesPrivateEmailCrsPolicy(
  assessment: { policyVersion: number | null; policyGroupId: string; policyDigest: string | null },
  currentGroup: string | null,
  currentPolicies: ActionPolicy[],
): boolean {
  if (currentGroup !== assessment.policyGroupId) return false;
  if (assessment.policyVersion === null || assessment.policyDigest === null) {
    return (
      assessment.policyVersion === null &&
      assessment.policyDigest === null &&
      currentPolicies.length === 0
    );
  }
  if (currentPolicies.length !== 1) return false;
  const policy = currentPolicies[0];
  return (
    policy.scopeType === 'project' &&
    policy.scopeId === currentGroup &&
    digestPrivateEmailCrsPolicy(policy) === assessment.policyDigest
  );
}

function digestPrivateEmailCrsPolicy(policy: ActionPolicy): string {
  return digestActionApprovalArguments({
    scopeType: policy.scopeType,
    scopeId: policy.scopeId,
    humanReviewThreshold: policy.humanReviewThreshold,
    financialWeight: policy.financialWeight,
    factorWeights: policy.factorWeights,
    amountPoints: policy.amountPoints,
  });
}

/** Adapter for the existing Project CRS engine. Inputs must be resolved server-side. */
export function createScopedEmailCrsAssessor<T extends { tenantId: string }>(deps: {
  resolveProjectGroup: (content: T) => Promise<string | null>;
  readPolicies: (tenantId: string, groupId: string) => Promise<ActionPolicy[]>;
  assessContent: (
    content: T,
    context: PrivateEmailCrsInvocationContext,
    signal?: AbortSignal,
  ) => Promise<{
    factors?: CrsFactors;
  }>;
}): (
  content: T,
  context: PrivateEmailCrsInvocationContext,
  signal?: AbortSignal,
) => Promise<PrivateEmailCrsResult> {
  return async (
    content: T,
    context: PrivateEmailCrsInvocationContext,
    signal?: AbortSignal,
  ): Promise<PrivateEmailCrsResult> => {
    const groupId = await deps.resolveProjectGroup(content);
    if (!groupId || groupId.trim() !== groupId) throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
    const policies = await deps.readPolicies(content.tenantId, groupId);
    if (
      policies.length > 1 ||
      policies.some((policy) => policy.scopeType !== 'project' || policy.scopeId !== groupId)
    )
      throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');

    // A successful empty policy lookup is evidence of absence. Store it in the
    // approval and recheck it at dispatch just as we do for a versioned policy.
    const policy = policies[0];
    const binding = {
      policyGroupId: groupId,
      policyVersion: policy?.version ?? null,
      policyDigest: policy ? digestPrivateEmailCrsPolicy(policy) : null,
    };
    let evaluated: Awaited<ReturnType<typeof deps.assessContent>> = {};
    if (policy) {
      try {
        evaluated = await deps.assessContent(content, context, signal);
      } catch {
        // An unavailable classifier cannot authorize automation without a CRS score.
        evaluated = {};
      }
    }
    const scope = { scopeType: 'project' as const, scopeId: groupId };
    const assessment = assessCrsAction({
      factors: evaluated.factors,
      scopes: [scope],
      policies,
    });
    const [currentGroup, currentPolicies] = await Promise.all([
      deps.resolveProjectGroup(content),
      deps.readPolicies(content.tenantId, groupId),
    ]);
    if (assessment.reasonCode === 'CRS_POLICY_INVALID')
      throw new Error('EMAIL_SEND_POLICY_UNAVAILABLE');
    if (!matchesPrivateEmailCrsPolicy(binding, currentGroup, currentPolicies))
      throw new Error('EMAIL_SEND_POLICY_CHANGED');
    return {
      decision: assessment.decision,
      report: privateEmailCrsReportSchema.parse({
        reasonCode: assessment.reasonCode,
        score: assessment.score,
        threshold: assessment.threshold,
      }),
      ...binding,
    };
  };
}

export function createPrivateEmailCrsAssessor(
  deps: Parameters<typeof createScopedEmailCrsAssessor<PrivateEmailSendContent>>[0],
): (
  content: PrivateEmailSendContent,
  context: PrivateEmailCrsInvocationContext,
  signal?: AbortSignal,
) => Promise<PrivateEmailCrsResult> {
  return createScopedEmailCrsAssessor<PrivateEmailSendContent>(deps);
}
