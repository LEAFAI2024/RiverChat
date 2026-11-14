import { z } from 'zod';
import { createSocialPolicyModel } from '~/models/socialPolicy';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);
const rule = z
  .object({
    id,
    effect: z.literal('deny'),
    direction: z.enum(['inbound', 'outbound']),
    subject: z
      .object({ kind: z.enum(['organization', 'project']), id })
      .strict()
      .nullable(),
    counterparty: z
      .object({
        tenantId: id.refine((value) => value !== SYSTEM_TENANT_ID),
        kind: z.enum(['tenant', 'organization', 'project', 'person', 'agent']),
        id,
      })
      .strict()
      .refine(
        (counterparty) =>
          counterparty.kind !== 'tenant' || counterparty.id === counterparty.tenantId,
      ),
  })
  .strict();
const record = z
  .object({
    tenantId: id,
    revision: z.number().int().positive().safe(),
    // Keep one policy document well below MongoDB's BSON document size limit.
    rules: z.array(rule).max(1000),
    updatedBy: id,
    updatedAt: z.date(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.rules.map((item) => item.id)).size !== value.rules.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate rule ID' });
    }
  });

export type SocialPolicyRule = {
  id: string;
  effect: 'deny';
  direction: 'inbound' | 'outbound';
  subject: { kind: 'organization' | 'project'; id: string } | null;
  counterparty: {
    tenantId: string;
    kind: 'tenant' | 'organization' | 'project' | 'person' | 'agent';
    id: string;
  };
};
export type SocialPolicyRecord = {
  tenantId: string;
  revision: number;
  rules: SocialPolicyRule[];
  updatedBy: string;
  updatedAt: Date;
};

/** Validate data at service boundaries without substituting missing policy values. */
export function parseSocialPolicyRecord(value: unknown): SocialPolicyRecord {
  return record.parse(value);
}

/** Internal repository: caller must separately authorize policy administration. */
export interface SocialPolicyMethods {
  getSocialPolicy(tenantId: string): Promise<SocialPolicyRecord | null>;
}

export function assertSocialPolicyTenantScope(tenantId: string): void {
  id.parse(tenantId);
  if (tenantId === SYSTEM_TENANT_ID) throw new Error('SOCIAL_POLICY_TENANT_SCOPE_REQUIRED');
  const scope = currentTenantScope();
  if (scope.kind !== 'system' && (scope.kind !== 'scoped' || scope.tenantId !== tenantId)) {
    throw new Error('SOCIAL_POLICY_TENANT_SCOPE_REQUIRED');
  }
}

export function createSocialPolicyMethods(
  mongoose: typeof import('mongoose'),
): SocialPolicyMethods {
  const collection = () => createSocialPolicyModel(mongoose).collection;
  return {
    async getSocialPolicy(tenantId) {
      assertSocialPolicyTenantScope(tenantId);
      const rows = await collection()
        .find({ tenantId }, { projection: { _id: 0 } })
        .limit(2)
        .toArray();
      if (rows.length === 0) return null;
      if (rows.length !== 1) throw new Error('SOCIAL_POLICY_AMBIGUOUS');
      return parseSocialPolicyRecord(rows[0]);
    },
  };
}
