import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { createSocialIdentityModel } from '~/models/socialIdentity';
import { createSocialAgentModel } from '~/models/socialAgent';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);
const delegation = z
  .object({
    id,
    delegateUserId: id,
    scope: z.enum(['send', 'receive']),
    projectId: id.nullable(),
    projectScope: z.enum(['project', 'unscoped']),
    expiresAt: z.date(),
    revokedAt: z.date().nullable(),
  })
  .strict()
  .refine((value) => (value.projectScope === 'project') === (value.projectId !== null));
const agent = z
  .object({
    tenantId: id.refine((value) => value !== SYSTEM_TENANT_ID),
    agentId: id,
    definitionId: id.optional(),
    openIMUserId: z.string().regex(/^im_agent_[a-f0-9]{32}$/),
    ownerUserId: id,
    state: z.enum(['provisioning', 'active', 'disabled']),
    revision: z.number().int().positive().safe(),
    delegations: z.array(delegation).max(1000),
    updatedBy: id,
    updatedAt: z.date(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.delegations.map((item) => item.id)).size !== value.delegations.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate delegation ID' });
    }
  });
const updateInput = z
  .object({
    tenantId: id,
    agentId: id,
    expectedRevision: z.number().int().positive().safe(),
    state: z.enum(['active', 'disabled']),
    delegations: z.array(delegation).max(1000),
    updatedBy: id,
  })
  .strict();
const reserveInput = z
  .object({ tenantId: id, agentId: id, ownerUserId: id, updatedBy: id })
  .strict();
const initializedIndexes = new WeakMap<
  ReturnType<typeof createSocialAgentModel>,
  Promise<unknown>
>();

export type SocialAgentDelegation = {
  id: string;
  delegateUserId: string;
  scope: 'send' | 'receive';
  projectId: string | null;
  projectScope: 'project' | 'unscoped';
  expiresAt: Date;
  revokedAt: Date | null;
};
export type SocialAgentRecord = {
  tenantId: string;
  agentId: string;
  definitionId?: string;
  openIMUserId: string;
  ownerUserId: string;
  state: 'provisioning' | 'active' | 'disabled';
  revision: number;
  delegations: SocialAgentDelegation[];
  updatedBy: string;
  updatedAt: Date;
};

/** Storage only. Callers must independently verify owner, delegation and administrative authority. */
export interface SocialAgentMethods {
  /** Storage only: caller must independently authorize the owner and Agent definition. */
  reserveSocialAgentInstance(input: {
    tenantId: string;
    ownerUserId: string;
    definitionId: string;
    updatedBy: string;
  }): Promise<{ status: 'created' | 'existing' | 'disabled'; record: SocialAgentRecord }>;
  getSocialAgent(input: { tenantId: string; agentId: string }): Promise<SocialAgentRecord | null>;
  /** Storage lookup only; caller must verify the current user session and Agent permissions. */
  getActiveSocialAgentInstanceByOwner(input: {
    tenantId: string;
    ownerUserId: string;
    definitionId: string;
  }): Promise<SocialAgentRecord | null>;
  /** Storage lookup only; caller must separately verify sender identity and delegation. */
  getActiveSocialAgentByOpenIMUserId(input: {
    tenantId: string;
    openIMUserId: string;
  }): Promise<SocialAgentRecord | null>;
  /** Checks stored status only; callers must still verify owner and delegation authority. */
  hasStoredSocialAgentDelegation(input: {
    tenantId: string;
    agentId: string;
    ownerUserId: string;
    delegateUserId: string;
    scope: 'send' | 'receive';
    projectId: string | null;
    projectScope: 'project' | 'unscoped';
  }): Promise<boolean>;
  /** Storage only: the caller must separately verify the actor, target and current policy. */
  getActiveSocialAgentDelegation(input: {
    tenantId: string;
    agentId: string;
    ownerUserId: string;
    delegateUserId: string;
    delegationId: string;
    scope: 'send' | 'receive';
    projectId: string | null;
    projectScope: 'project' | 'unscoped';
  }): Promise<{ revision: number; delegation: SocialAgentDelegation } | null>;
  /** Storage only: caller must independently authorize the owner and revoke intent. */
  revokeSocialAgentDelegation(input: {
    tenantId: string;
    agentId: string;
    ownerUserId: string;
    delegateUserId: string;
    delegationId: string;
    scope: 'send' | 'receive';
    projectId: string | null;
    projectScope: 'project' | 'unscoped';
    expectedRevision: number;
  }): Promise<'revoked' | 'conflict_or_missing'>;
  reserveSocialAgent(input: {
    tenantId: string;
    agentId: string;
    ownerUserId: string;
    updatedBy: string;
  }): Promise<'created' | 'exists' | 'conflict'>;
  updateSocialAgent(input: {
    tenantId: string;
    agentId: string;
    expectedRevision: number;
    state: 'active' | 'disabled';
    delegations: SocialAgentDelegation[];
    updatedBy: string;
  }): Promise<'updated' | 'conflict_or_missing'>;
}

function requireTenant(tenantId: string) {
  id.parse(tenantId);
  const scope = currentTenantScope();
  if (
    tenantId === SYSTEM_TENANT_ID ||
    (scope.kind !== 'system' && (scope.kind !== 'scoped' || scope.tenantId !== tenantId))
  ) {
    throw new Error('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
  }
}

export function createSocialAgentMethods(
  mongoose: typeof import('mongoose'),
  options: { newId?: () => string; now?: () => number } = {},
): SocialAgentMethods {
  const model = () => createSocialAgentModel(mongoose);
  async function ensureIndexes() {
    const current = model();
    let pending = initializedIndexes.get(current);
    if (!pending) {
      pending = current.createIndexes().catch((error) => {
        initializedIndexes.delete(current);
        throw error;
      });
      initializedIndexes.set(current, pending);
    }
    await pending;
  }
  const generate = options.newId ?? (() => randomUUID().replace(/-/g, ''));
  const now = options.now ?? Date.now;
  const getSocialAgent: SocialAgentMethods['getSocialAgent'] = async (input) => {
    requireTenant(input.tenantId);
    id.parse(input.agentId);
    const rows = await model()
      .find({ tenantId: input.tenantId, agentId: input.agentId })
      .select('-_id')
      .limit(2)
      .lean()
      .exec();
    if (!rows.length) return null;
    if (rows.length !== 1) throw new Error('SOCIAL_AGENT_AMBIGUOUS');
    return agent.parse(rows[0]);
  };
  return {
    getSocialAgent,
    async getActiveSocialAgentInstanceByOwner(input) {
      requireTenant(input.tenantId);
      const selected = z
        .object({ tenantId: id, ownerUserId: id, definitionId: id })
        .strict()
        .parse(input);
      const rows = await model().find(selected).select('-_id').limit(2).lean().exec();
      if (!rows.length) return null;
      if (rows.length !== 1) throw new Error('SOCIAL_AGENT_AMBIGUOUS');
      const record = agent.parse(rows[0]);
      if (
        record.state !== 'active' ||
        (await createSocialIdentityModel(mongoose).exists({ openIMUserId: record.openIMUserId }))
      )
        return null;
      return record;
    },
    async revokeSocialAgentDelegation(input) {
      requireTenant(input.tenantId);
      const selected = z
        .object({
          tenantId: id,
          agentId: id,
          ownerUserId: id,
          delegateUserId: id,
          delegationId: id,
          scope: z.enum(['send', 'receive']),
          projectId: id.nullable(),
          projectScope: z.enum(['project', 'unscoped']),
          expectedRevision: z.number().int().positive().safe(),
        })
        .strict()
        .parse(input);
      if (
        (selected.projectScope === 'project') !== (selected.projectId !== null) ||
        selected.expectedRevision >= Number.MAX_SAFE_INTEGER
      )
        return 'conflict_or_missing';
      const saved = await getSocialAgent({
        tenantId: selected.tenantId,
        agentId: selected.agentId,
      });
      if (
        !saved ||
        saved.ownerUserId !== selected.ownerUserId ||
        saved.revision !== selected.expectedRevision
      )
        return 'conflict_or_missing';
      const timestamp = now();
      const revokedAt = new Date(timestamp);
      if (!Number.isFinite(timestamp) || !Number.isFinite(revokedAt.getTime()))
        throw new Error('SOCIAL_AGENT_CLOCK_UNAVAILABLE');
      const grant = saved.delegations.find((item) => item.id === selected.delegationId);
      if (
        !grant ||
        grant.delegateUserId !== selected.delegateUserId ||
        grant.scope !== selected.scope ||
        grant.projectScope !== selected.projectScope ||
        grant.projectId !== selected.projectId ||
        grant.revokedAt !== null
      )
        return 'conflict_or_missing';
      const result = await model()
        .updateOne(
          {
            tenantId: selected.tenantId,
            agentId: selected.agentId,
            ownerUserId: selected.ownerUserId,
            revision: selected.expectedRevision,
            delegations: {
              $elemMatch: {
                id: selected.delegationId,
                delegateUserId: selected.delegateUserId,
                scope: selected.scope,
                projectScope: selected.projectScope,
                projectId: selected.projectId,
                revokedAt: null,
              },
            },
          },
          {
            $set: {
              'delegations.$[grant].revokedAt': revokedAt,
              updatedAt: revokedAt,
              updatedBy: selected.ownerUserId,
            },
            $inc: { revision: 1 },
          },
          {
            arrayFilters: [{ 'grant.id': selected.delegationId, 'grant.revokedAt': null }],
            writeConcern: { w: 'majority', j: true },
          },
        )
        .exec();
      return result.modifiedCount === 1 ? 'revoked' : 'conflict_or_missing';
    },
    async getActiveSocialAgentDelegation(input) {
      requireTenant(input.tenantId);
      const selected = z
        .object({
          tenantId: id,
          agentId: id,
          ownerUserId: id,
          delegateUserId: id,
          delegationId: id,
          scope: z.enum(['send', 'receive']),
          projectId: id.nullable(),
          projectScope: z.enum(['project', 'unscoped']),
        })
        .strict()
        .parse(input);
      if ((selected.projectScope === 'project') !== (selected.projectId !== null)) return null;
      const saved = await getSocialAgent({
        tenantId: selected.tenantId,
        agentId: selected.agentId,
      });
      if (
        !saved ||
        saved.state !== 'active' ||
        saved.ownerUserId !== selected.ownerUserId ||
        (await createSocialIdentityModel(mongoose).exists({ openIMUserId: saved.openIMUserId }))
      )
        return null;
      const latest = await getSocialAgent({
        tenantId: selected.tenantId,
        agentId: selected.agentId,
      });
      if (
        !latest ||
        latest.state !== 'active' ||
        latest.ownerUserId !== saved.ownerUserId ||
        latest.openIMUserId !== saved.openIMUserId ||
        latest.revision !== saved.revision
      )
        return null;
      const time = now();
      if (!Number.isFinite(time)) throw new Error('SOCIAL_AGENT_CLOCK_UNAVAILABLE');
      const found = latest.delegations.find(
        (grant) =>
          grant.id === selected.delegationId &&
          grant.delegateUserId === selected.delegateUserId &&
          grant.scope === selected.scope &&
          grant.projectScope === selected.projectScope &&
          grant.projectId === selected.projectId &&
          grant.revokedAt === null &&
          grant.expiresAt.getTime() > time,
      );
      return found ? { revision: latest.revision, delegation: found } : null;
    },
    async reserveSocialAgentInstance(input) {
      requireTenant(input.tenantId);
      const value = z
        .object({ tenantId: id, ownerUserId: id, definitionId: id, updatedBy: id })
        .strict()
        .parse(input);
      await ensureIndexes();
      const key = {
        tenantId: value.tenantId,
        ownerUserId: value.ownerUserId,
        definitionId: value.definitionId,
      };
      const read = async () => {
        const rows = await model().find(key).select('-_id').limit(2).lean().exec();
        if (rows.length > 1) throw new Error('SOCIAL_AGENT_AMBIGUOUS');
        return rows.length === 1 ? agent.parse(rows[0]) : null;
      };
      const existing = await read();
      if (existing)
        return {
          status: existing.state === 'disabled' ? 'disabled' : 'existing',
          record: existing,
        };
      const record = agent.parse({
        ...value,
        agentId: `social_agent_${randomUUID().replace(/-/g, '')}`,
        openIMUserId: `im_agent_${generate()}`,
        state: 'provisioning',
        revision: 1,
        delegations: [],
        updatedAt: new Date(),
      });
      if (await createSocialIdentityModel(mongoose).exists({ openIMUserId: record.openIMUserId }))
        throw new Error('SOCIAL_AGENT_IDENTITY_CONFLICT');
      try {
        await model().create(record);
        return { status: 'created', record };
      } catch (error) {
        if (
          !(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        )
          throw error;
        const raced = await read();
        if (!raced) throw new Error('SOCIAL_AGENT_IDENTITY_CONFLICT');
        return { status: raced.state === 'disabled' ? 'disabled' : 'existing', record: raced };
      }
    },
    async getActiveSocialAgentByOpenIMUserId(input) {
      requireTenant(input.tenantId);
      const openIMUserId = z
        .string()
        .regex(/^im_agent_[a-f0-9]{32}$/)
        .parse(input.openIMUserId);
      const rows = await model()
        .find({ tenantId: input.tenantId, openIMUserId, state: 'active' })
        .select('-_id')
        .limit(2)
        .lean()
        .exec();
      if (!rows.length) return null;
      if (rows.length !== 1) throw new Error('SOCIAL_AGENT_AMBIGUOUS');
      return agent.parse(rows[0]);
    },
    async hasStoredSocialAgentDelegation(input) {
      requireTenant(input.tenantId);
      const selected = z
        .object({
          tenantId: id,
          agentId: id,
          ownerUserId: id,
          delegateUserId: id,
          scope: z.enum(['send', 'receive']),
          projectId: id.nullable(),
          projectScope: z.enum(['project', 'unscoped']),
        })
        .strict()
        .parse(input);
      if ((selected.projectScope === 'project') !== (selected.projectId !== null)) return false;
      const saved = await getSocialAgent({
        tenantId: selected.tenantId,
        agentId: selected.agentId,
      });
      if (!saved || saved.state !== 'active' || saved.ownerUserId !== selected.ownerUserId)
        return false;
      if (await createSocialIdentityModel(mongoose).exists({ openIMUserId: saved.openIMUserId }))
        return false;
      const time = now();
      if (!Number.isFinite(time)) throw new Error('SOCIAL_AGENT_CLOCK_UNAVAILABLE');
      return saved.delegations.some(
        (grant) =>
          grant.delegateUserId === selected.delegateUserId &&
          grant.scope === selected.scope &&
          grant.projectScope === selected.projectScope &&
          grant.projectId === selected.projectId &&
          grant.revokedAt === null &&
          grant.expiresAt.getTime() > time,
      );
    },
    async reserveSocialAgent(input) {
      requireTenant(input.tenantId);
      const selected = reserveInput.parse(input);
      const value = agent.parse({
        ...selected,
        openIMUserId: `im_agent_${generate()}`,
        state: 'provisioning',
        revision: 1,
        delegations: [],
        updatedAt: new Date(),
      });
      await model().createIndexes();
      const existing = await model()
        .findOne({
          tenantId: value.tenantId,
          agentId: value.agentId,
        })
        .select('-_id')
        .lean()
        .exec();
      if (existing) {
        const saved = agent.parse(existing);
        return saved.ownerUserId === value.ownerUserId && saved.state !== 'disabled'
          ? 'exists'
          : 'conflict';
      }
      if (await createSocialIdentityModel(mongoose).exists({ openIMUserId: value.openIMUserId }))
        return 'conflict';
      try {
        await model().create(value);
        return 'created';
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 11000
        ) {
          const raced = await getSocialAgent({ tenantId: value.tenantId, agentId: value.agentId });
          return raced && raced.ownerUserId === value.ownerUserId && raced.state !== 'disabled'
            ? 'exists'
            : 'conflict';
        }
        throw error;
      }
    },
    async updateSocialAgent(input) {
      requireTenant(input.tenantId);
      updateInput.parse(input);
      const saved = await getSocialAgent({ tenantId: input.tenantId, agentId: input.agentId });
      if (!saved || saved.revision !== input.expectedRevision || saved.state === 'disabled')
        return 'conflict_or_missing';
      const next = agent.parse({
        ...saved,
        state: input.state,
        delegations: input.delegations,
        revision: input.expectedRevision + 1,
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      });
      const nextDelegations = new Map(next.delegations.map((grant) => [grant.id, grant]));
      // Provisioning may retain or revoke existing grants, but cannot mint new grants.
      if (nextDelegations.size !== saved.delegations.length) return 'conflict_or_missing';
      for (const prior of saved.delegations) {
        const current = nextDelegations.get(prior.id);
        if (
          !current ||
          current.delegateUserId !== prior.delegateUserId ||
          current.scope !== prior.scope ||
          current.projectId !== prior.projectId ||
          current.projectScope !== prior.projectScope ||
          current.expiresAt.getTime() !== prior.expiresAt.getTime() ||
          (prior.revokedAt !== null &&
            (current.revokedAt === null ||
              current.revokedAt.getTime() !== prior.revokedAt.getTime()))
        )
          return 'conflict_or_missing';
      }
      if (
        next.state === 'active' &&
        (await createSocialIdentityModel(mongoose).exists({ openIMUserId: next.openIMUserId }))
      )
        return 'conflict_or_missing';
      await model().createIndexes();
      const result = await model()
        .updateOne(
          {
            tenantId: input.tenantId,
            agentId: input.agentId,
            revision: input.expectedRevision,
            state: { $ne: 'disabled' },
          },
          {
            $set: {
              state: next.state,
              delegations: next.delegations,
              updatedBy: next.updatedBy,
              updatedAt: next.updatedAt,
            },
            $inc: { revision: 1 },
          },
        )
        .exec();
      return result.matchedCount === 1 ? 'updated' : 'conflict_or_missing';
    },
  };
}
