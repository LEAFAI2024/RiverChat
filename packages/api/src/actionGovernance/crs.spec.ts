import type { ActionPolicy } from 'librechat-data-provider';
import type { CrsFactors } from './crs';
import { assessCrsAction } from './crs';

const scopes = [
  { scopeType: 'group' as const, scopeId: '3' },
  { scopeType: 'role' as const, scopeId: 'ROLE_COMMUNITY_MANAGER' },
  { scopeType: 'project' as const, scopeId: 'project-1' },
];

const policies: ActionPolicy[] = scopes.map((scope) => ({
  ...scope,
  automaticExecutionEnabled: true,
  humanReviewThreshold: 16,
  financialWeight: 3,
  factorWeights: {
    risk: 1,
    urgency: 1,
    importance: 1,
    sensitivity: 1,
    exposure: 1,
    contact: 1,
    delayImpact: 1,
    legalReputation: 1,
  },
  amountPoints: { A0: 0, A1: 2, A2: 4 },
  mandatoryApproval: false,
  mandatoryReporting: true,
  version: 1,
  updatedBy: 'admin-1',
  updatedAt: '2026-10-22T00:00:00.000Z',
}));

const cases: { name: string; factors: CrsFactors; score: number }[] = [
  {
    name: 'uncollected rubbish',
    factors: {
      risk: 1,
      urgency: 2,
      importance: 1,
      sensitivity: 1,
      financialLevel: 0,
      exposure: 1,
      contact: 0,
      amount: 'A0',
      delayImpact: 0,
      legalReputation: 0,
    },
    score: 6,
  },
  {
    name: 'price inquiry',
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 1,
      financialLevel: 1,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
    score: 10,
  },
  {
    name: 'negotiation',
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 2,
      financialLevel: 3,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
    score: 17,
  },
  {
    name: 'equipment fault',
    factors: {
      risk: 2,
      urgency: 2,
      importance: 2,
      sensitivity: 2,
      financialLevel: 1,
      exposure: 1,
      contact: 0,
      amount: 'A2',
      delayImpact: 2,
      legalReputation: 0,
    },
    score: 18,
  },
  {
    name: 'price decision',
    factors: {
      risk: 1,
      urgency: 1,
      importance: 1,
      sensitivity: 2,
      financialLevel: 4,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 0,
      legalReputation: 0,
    },
    score: 20,
  },
  {
    name: 'car damages railing',
    factors: {
      risk: 3,
      urgency: 3,
      importance: 3,
      sensitivity: 3,
      financialLevel: 2,
      exposure: 1,
      contact: 0,
      amount: 'A1',
      delayImpact: 2,
      legalReputation: 3,
    },
    score: 26,
  },
];

describe('CRS V1 assessment', () => {
  it('keeps scopes separate and honors non-CRS approval policy for standard actions', () => {
    const projectA = { ...policies[0], scopeType: 'project' as const, scopeId: 'A', version: 2 };
    const projectB = { ...projectA, scopeId: 'B', mandatoryApproval: true, version: 8 };
    expect(
      assessCrsAction({
        factors: cases[0].factors,
        scopes: [projectA],
        policies: [projectA, projectB],
      }),
    ).toMatchObject({
      decision: 'auto_execute',
      score: 6,
      policyVersions: [{ scopeId: 'A', version: 2 }],
    });
    expect(
      assessCrsAction({
        factors: cases[0].factors,
        scopes: [projectB],
        policies: [projectA, projectB],
      }),
    ).toMatchObject({
      decision: 'requires_approval',
      score: 6,
      policyVersions: [{ scopeId: 'B', version: 8 }],
    });
  });

  it('applies the stored parameter weights rather than the calculation baseline', () => {
    const policy = { ...policies[0], factorWeights: { ...policies[0].factorWeights, risk: 4 } };
    expect(
      assessCrsAction({ factors: cases[0].factors, scopes: [policy], policies: [policy] }).score,
    ).toBe(9);
  });

  it('keeps the direct financial-level gate for standard actions', () => {
    const policy = { ...policies[0], humanReviewThreshold: 1000, financialWeight: 0 };
    expect(
      assessCrsAction({ factors: cases[4].factors, scopes: [policy], policies: [policy] }),
    ).toMatchObject({
      decision: 'requires_approval',
      reasonCode: 'CRS_FINANCIAL_APPROVAL_REQUIRED',
      score: 8,
      threshold: 1000,
    });
  });

  it('uses the CRS threshold as the only send risk gate for Email and WhatsApp', () => {
    const policy = {
      ...policies[0],
      automaticExecutionEnabled: false,
      mandatoryApproval: true,
      humanReviewThreshold: 1000,
      financialWeight: 0,
    };
    expect(
      assessCrsAction({
        factors: cases[4].factors,
        scopes: [policy],
        policies: [policy],
        riskOnly: true,
      }),
    ).toMatchObject({ decision: 'auto_execute', score: 8, threshold: 1000 });
  });

  it('keeps explicit user review enabled for CRS-only send assessment', () => {
    const policy = { ...policies[0], automaticExecutionEnabled: false, mandatoryApproval: true };
    expect(
      assessCrsAction({
        factors: cases[0].factors,
        scopes: [policy],
        policies: [policy],
        riskOnly: true,
        userRequiresReview: true,
      }),
    ).toMatchObject({ decision: 'requires_approval', reasonCode: 'CRS_USER_REVIEW_SELECTED' });
  });

  it('rejects ambiguous duplicate policy scopes', () => {
    expect(
      assessCrsAction({ factors: cases[0].factors, scopes, policies: [...policies, policies[0]] }),
    ).toMatchObject({ decision: 'unscorable', reasonCode: 'CRS_SCOPE_INVALID' });
  });

  it('rejects invalid factors and unsafe weighted totals', () => {
    expect(
      assessCrsAction({ factors: { ...cases[0].factors, risk: -1 }, scopes, policies }),
    ).toMatchObject({ decision: 'unscorable', reasonCode: 'CRS_FACTORS_INVALID' });
    const policy = { ...policies[0], financialWeight: Number.MAX_SAFE_INTEGER };
    expect(
      assessCrsAction({ factors: cases[2].factors, scopes: [policy], policies: [policy] }),
    ).toMatchObject({ decision: 'unscorable', reasonCode: 'CRS_SCORE_OVERFLOW' });
  });

  it('uses the specified greater-than threshold, including the exact boundary', () => {
    const policy = { ...policies[0], humanReviewThreshold: 6 };
    expect(
      assessCrsAction({ factors: cases[0].factors, scopes: [policy], policies: [policy] }).decision,
    ).toBe('auto_execute');
  });
  it.each(cases)('reproduces the V0.5 $name baseline at $score', ({ factors, score }) => {
    const result = assessCrsAction({ factors, scopes, policies });
    expect(result.score).toBe(score);
    expect(result.decision).toBe(score <= 16 ? 'auto_execute' : 'requires_approval');
  });

  it('requires policies for every selected group, role and project scope', () => {
    const result = assessCrsAction({
      factors: cases[0].factors,
      scopes,
      policies: policies.slice(1),
    });
    expect(result).toMatchObject({ decision: 'unscorable', reasonCode: 'CRS_POLICY_REQUIRED' });
  });

  it('does not auto-execute without trusted scoring inputs', () => {
    const result = assessCrsAction({ scopes, policies });
    expect(result).toMatchObject({
      decision: 'unscorable',
      reasonCode: 'CRS_SCORE_REQUIRED',
      threshold: 16,
    });
  });

  it('uses the strictest CRS threshold across matching scopes', () => {
    const strictPolicies = policies.map((policy, index) => ({
      ...policy,
      humanReviewThreshold: index === 1 ? 5 : policy.humanReviewThreshold,
    }));
    const result = assessCrsAction({ factors: cases[0].factors, scopes, policies: strictPolicies });
    expect(result).toMatchObject({
      decision: 'requires_approval',
      reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
      threshold: 5,
    });
  });

  it('honors the automatic-execution flag for standard actions', () => {
    const disabledPolicies = policies.map((policy, index) =>
      index === 0 ? { ...policy, automaticExecutionEnabled: false } : policy,
    );
    const result = assessCrsAction({
      factors: cases[0].factors,
      scopes,
      policies: disabledPolicies,
    });
    expect(result).toMatchObject({
      decision: 'requires_approval',
      reasonCode: 'CRS_AUTOMATION_DISABLED',
      score: 6,
      threshold: 16,
    });
  });
});
