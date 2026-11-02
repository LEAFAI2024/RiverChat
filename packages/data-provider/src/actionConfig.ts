import { z } from 'zod';
import { actionPolicyInputSchema } from './actionGovernance';

export const whatsAppActionConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Enable only after every API instance understands photoEvidence in action-plan metadata. */
    photoSendEnabled: z.boolean().default(false),
    outboxBatchSize: z.number().int().min(1).max(1000).default(50),
    outboxLeaseMs: z.number().int().min(1000).max(3600000).default(30000),
    outboxRetryDelayMs: z.number().int().min(100).max(3600000).default(5000),
    outboxFlushIntervalMs: z.number().int().min(100).max(3600000).default(1000),
    outboxRecoveryIntervalMs: z.number().int().min(1000).max(3600000).default(60000),
  })
  .strict();

/** V1.0 form defaults are never an implicit saved Project policy. */
export const actionGovernanceConfigSchema = z
  .object({
    logPageSize: z.number().int().min(1).max(100).default(50),
    whatsAppActions: whatsAppActionConfigSchema.default(() => whatsAppActionConfigSchema.parse({})),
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
