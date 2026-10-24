import { z } from 'zod';
import { actionPolicyInputSchema } from './actionGovernance';

/** V1.0 form defaults are never an implicit saved Project policy. */
export const actionGovernanceConfigSchema = z
  .object({
    logPageSize: z.number().int().min(1).max(100).default(50),
    policyDefaults: actionPolicyInputSchema.omit({ scopeType: true, scopeId: true }).default({
      automaticExecutionEnabled: false,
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
    }),
  })
  .strict();

export type ActionGovernanceConfig = z.infer<typeof actionGovernanceConfigSchema>;
