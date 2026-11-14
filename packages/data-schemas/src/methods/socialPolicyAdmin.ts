import { createHash } from 'node:crypto';
import type { SocialPolicyRecord, SocialPolicyRule } from './socialPolicy';
import type { AuditLogMethods } from './auditLog';
import { assertSocialPolicyTenantScope, parseSocialPolicyRecord } from './socialPolicy';
import { createSocialPolicyModel } from '~/models/socialPolicy';

class SocialPolicyAlreadyExists extends Error {}

function fingerprint(policy: SocialPolicyRecord): string {
  const rules = [...policy.rules].sort((left, right) => {
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
  return createHash('sha256')
    .update(JSON.stringify({ tenantId: policy.tenantId, revision: policy.revision, rules }))
    .digest('hex');
}

/**
 * Internal storage primitive. The caller must verify the administrator and the
 * tenant before invoking it. Requires a MongoDB deployment supporting transactions.
 */
export interface AuditedSocialPolicyMethods {
  write(input: {
    tenantId: string;
    actorId: string;
    expectedRevision: number | null;
    rules: SocialPolicyRule[];
  }): Promise<'updated' | 'conflict_or_missing'>;
}

export function createAuditedSocialPolicyMethods(
  mongoose: typeof import('mongoose'),
  audit: Pick<AuditLogMethods, 'prepareAuditLogIndexes' | 'recordAuditEntry'>,
): AuditedSocialPolicyMethods {
  async function write(input: {
    tenantId: string;
    actorId: string;
    expectedRevision: number | null;
    rules: SocialPolicyRule[];
  }): Promise<'updated' | 'conflict_or_missing'> {
    assertSocialPolicyTenantScope(input.tenantId);
    const creating = input.expectedRevision === null;
    if (
      !creating &&
      (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision! < 1)
    ) {
      throw new Error('SOCIAL_POLICY_REVISION_INVALID');
    }
    if (creating && input.rules.length !== 0)
      throw new Error('SOCIAL_POLICY_INITIAL_RULES_INVALID');
    const revision = creating ? 1 : input.expectedRevision! + 1;
    const value = parseSocialPolicyRecord({
      tenantId: input.tenantId,
      revision,
      rules: input.rules,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    });
    const model = createSocialPolicyModel(mongoose);
    await model.createIndexes();
    await audit.prepareAuditLogIndexes();
    const session = await mongoose.startSession();
    let result: 'updated' | 'conflict_or_missing' | undefined;
    try {
      await session.withTransaction(async () => {
        result = undefined;
        const existing = await model
          .findOne({ tenantId: input.tenantId })
          .select('-_id')
          .session(session)
          .lean();
        if (creating ? existing !== null : existing === null) {
          result = 'conflict_or_missing';
          return;
        }
        const before = existing ? parseSocialPolicyRecord(existing) : null;
        if (before && before.revision !== input.expectedRevision) {
          result = 'conflict_or_missing';
          return;
        }
        if (creating) {
          try {
            await model.create([value], { session });
          } catch (error) {
            if (
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 11000 &&
              'keyPattern' in error &&
              typeof error.keyPattern === 'object' &&
              error.keyPattern !== null &&
              'tenantId' in error.keyPattern &&
              error.keyPattern.tenantId === 1
            ) {
              throw new SocialPolicyAlreadyExists();
            }
            throw error;
          }
        } else {
          const changed = await model.updateOne(
            { tenantId: input.tenantId, revision: input.expectedRevision },
            { $set: { ...value } },
            { session },
          );
          if (changed.matchedCount !== 1) {
            result = 'conflict_or_missing';
            return;
          }
        }
        const action = creating ? 'social_policy.created' : 'social_policy.updated';
        const policyHash = fingerprint(value);
        const entry = await audit.recordAuditEntry(
          {
            action,
            tenantId: input.tenantId,
            actor: { type: 'user', id: input.actorId, name: input.actorId },
            target: { type: 'social_policy', id: input.tenantId },
            metadata: {
              previousRevision: before?.revision ?? 0,
              revision,
              policyHash,
              ...(before ? { previousPolicyHash: fingerprint(before) } : {}),
            },
          },
          { session, failClosed: true },
        );
        if (
          !entry ||
          entry.action !== action ||
          entry.category !== 'config' ||
          entry.outcome !== 'success' ||
          entry.tenantId !== input.tenantId ||
          entry.actor.type !== 'user' ||
          entry.actor.id?.toString() !== input.actorId ||
          entry.target.type !== 'social_policy' ||
          entry.target.id?.toString() !== input.tenantId ||
          entry.metadata?.policyHash !== policyHash ||
          entry.metadata?.revision !== revision ||
          entry.metadata?.previousRevision !== (before?.revision ?? 0) ||
          (before && entry.metadata?.previousPolicyHash !== fingerprint(before))
        ) {
          throw new Error('SOCIAL_POLICY_AUDIT_UNAVAILABLE');
        }
        result = 'updated';
      });
      if (!result) throw new Error('SOCIAL_POLICY_TRANSACTION_UNAVAILABLE');
      return result;
    } catch (error) {
      if (error instanceof SocialPolicyAlreadyExists) return 'conflict_or_missing';
      throw error;
    } finally {
      await session.endSession();
    }
  }
  return { write };
}
