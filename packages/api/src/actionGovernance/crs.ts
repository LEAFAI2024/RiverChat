import { z } from 'zod';
import { actionPolicySchema } from 'librechat-data-provider';
import type { ActionPolicy, ActionPolicyScopeType, ActionLogItem } from 'librechat-data-provider';

export const crsFactorsSchema: z.ZodType<CrsFactors> = z
  .object({
    risk: z.number().int().safe().nonnegative(),
    urgency: z.number().int().safe().nonnegative(),
    importance: z.number().int().safe().nonnegative(),
    sensitivity: z.number().int().safe().nonnegative(),
    financialLevel: z.number().int().min(0).max(5),
    exposure: z.number().int().safe().nonnegative(),
    contact: z.number().int().safe().nonnegative(),
    amount: z.enum(['A0', 'A1', 'A2']),
    delayImpact: z.number().int().safe().nonnegative(),
    legalReputation: z.number().int().safe().nonnegative(),
  })
  .strict();

export type CrsFactors = NonNullable<NonNullable<ActionLogItem['crs']>['breakdown']>;
export type CrsPolicyScope = { scopeType: ActionPolicyScopeType; scopeId: string };
export type CrsDecision = 'auto_execute' | 'requires_approval' | 'blocked' | 'unscorable';

export interface CrsAssessment {
  decision: CrsDecision;
  reasonCode: string;
  score?: number;
  threshold?: number;
  breakdown?: CrsFactors;
  policyVersions: { scopeType: ActionPolicyScopeType; scopeId: string; version: number }[];
}

/** Combines overlapping scope scores conservatively using the strictest threshold and weights. */
export function assessCrsAction(input: {
  factors?: CrsFactors;
  scopes: CrsPolicyScope[];
  policies: ActionPolicy[];
  /** Email and WhatsApp outbound sends use the CRS score as their only risk gate. */
  riskOnly?: boolean;
  /** Preserve non-CRS governance requirements for other action types. */
  mandatoryApproval?: boolean;
  /** A user may require review in addition to the project policy. */
  userRequiresReview?: boolean;
}): CrsAssessment {
  if (
    input.scopes.some((scope) => !scope.scopeId.trim()) ||
    new Set(input.scopes.map((scope) => `${scope.scopeType}\u0000${scope.scopeId}`)).size !==
      input.scopes.length ||
    new Set(input.policies.map((policy) => `${policy.scopeType}\u0000${policy.scopeId}`)).size !==
      input.policies.length
  )
    return { decision: 'unscorable', reasonCode: 'CRS_SCOPE_INVALID', policyVersions: [] };
  if (input.policies.some((policy) => !actionPolicySchema.safeParse(policy).success))
    return { decision: 'unscorable', reasonCode: 'CRS_POLICY_INVALID', policyVersions: [] };
  const policyByScope = new Map(
    input.policies.map((policy) => [`${policy.scopeType}\u0000${policy.scopeId}`, policy]),
  );
  const selectedPolicies = input.scopes.flatMap((scope) => {
    const policy = policyByScope.get(`${scope.scopeType}\u0000${scope.scopeId}`);
    return policy ? [policy] : [];
  });
  const policyVersions = selectedPolicies.map(({ scopeType, scopeId, version }) => ({
    scopeType,
    scopeId,
    version,
  }));

  if (input.scopes.length === 0 || selectedPolicies.length !== input.scopes.length) {
    return { decision: 'unscorable', reasonCode: 'CRS_POLICY_REQUIRED', policyVersions };
  }
  const threshold = Math.min(...selectedPolicies.map((policy) => policy.humanReviewThreshold));
  if (!input.factors) {
    return { decision: 'unscorable', reasonCode: 'CRS_SCORE_REQUIRED', threshold, policyVersions };
  }
  if (!crsFactorsSchema.safeParse(input.factors).success)
    return {
      decision: 'unscorable',
      reasonCode: 'CRS_FACTORS_INVALID',
      threshold,
      policyVersions,
    };

  const financialWeight = Math.max(...selectedPolicies.map((policy) => policy.financialWeight));
  const amountPoints = {
    A0: Math.max(...selectedPolicies.map((policy) => policy.amountPoints.A0)),
    A1: Math.max(...selectedPolicies.map((policy) => policy.amountPoints.A1)),
    A2: Math.max(...selectedPolicies.map((policy) => policy.amountPoints.A2)),
  };
  const score =
    input.factors.risk * Math.max(...selectedPolicies.map((policy) => policy.factorWeights.risk)) +
    input.factors.urgency *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.urgency)) +
    input.factors.importance *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.importance)) +
    input.factors.sensitivity *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.sensitivity)) +
    input.factors.financialLevel * financialWeight +
    input.factors.exposure *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.exposure)) +
    input.factors.contact *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.contact)) +
    amountPoints[input.factors.amount] +
    input.factors.delayImpact *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.delayImpact)) +
    input.factors.legalReputation *
      Math.max(...selectedPolicies.map((policy) => policy.factorWeights.legalReputation));

  if (!Number.isSafeInteger(score)) {
    return { decision: 'unscorable', reasonCode: 'CRS_SCORE_OVERFLOW', threshold, policyVersions };
  }

  if (
    !input.riskOnly &&
    (input.mandatoryApproval || selectedPolicies.some((policy) => policy.mandatoryApproval))
  ) {
    return {
      decision: 'requires_approval',
      reasonCode: 'CRS_MANDATORY_APPROVAL',
      score,
      threshold,
      breakdown: input.factors,
      policyVersions,
    };
  }
  if (!input.riskOnly && input.factors.financialLevel >= 4) {
    return {
      decision: 'requires_approval',
      reasonCode: 'CRS_FINANCIAL_APPROVAL_REQUIRED',
      score,
      threshold,
      breakdown: input.factors,
      policyVersions,
    };
  }
  if (score > threshold) {
    return {
      decision: 'requires_approval',
      reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
      score,
      threshold,
      breakdown: input.factors,
      policyVersions,
    };
  }
  if (!input.riskOnly && selectedPolicies.some((policy) => !policy.automaticExecutionEnabled)) {
    return {
      decision: 'requires_approval',
      reasonCode: 'CRS_AUTOMATION_DISABLED',
      score,
      threshold,
      breakdown: input.factors,
      policyVersions,
    };
  }
  if (input.userRequiresReview) {
    return {
      decision: 'requires_approval',
      reasonCode: 'CRS_USER_REVIEW_SELECTED',
      score,
      threshold,
      breakdown: input.factors,
      policyVersions,
    };
  }
  return {
    decision: 'auto_execute',
    reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
    score,
    threshold,
    breakdown: input.factors,
    policyVersions,
  };
}
