import { z } from 'zod';
import { Schema } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import type { SocialAgentMethods } from './socialAgent';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((v) => v.trim() === v);
const selector = z
  .object({ tenantId: id, ownerUserId: id, definitionId: id, instanceId: id })
  .strict();
export type SocialAgentPrincipalSelector = {
  tenantId: string;
  ownerUserId: string;
  definitionId: string;
  instanceId: string;
};
/** Platform registration is called only by a trusted RiverChat registrar, never from client input. */
export type SocialPlatformAgentSelector = {
  tenantId: string;
  /** Saved RiverChat Agent ID; no Workspace or human-owner selector is required. */
  agentId: string;
};
type PlatformSelector = { tenantId: string; definitionId: string; instanceId: string };
type Selector = SocialAgentPrincipalSelector;
export type SocialAgentPrincipalRecord = Omit<Selector, 'ownerUserId'> & {
  /** Null for a platform Agent that has no human owner or delegation. */
  ownerUserId: string | null;
  principalId: string;
  openIMUserId: string;
  revision: number;
  state: 'pending' | 'active' | 'revoked';
};
type Record = SocialAgentPrincipalRecord;
export interface SocialAgentPrincipalMethods {
  get(raw: Selector): Promise<Record | null>;
  getActive(raw: Selector): Promise<Record | null>;
  /** Authenticated host lookup only. The result identifies an Agent; it is not a grant. */
  getActiveByPrincipal(raw: { tenantId: string; principalId: string }): Promise<Record | null>;
  /** Authenticated receiver lookup by OpenIM identity; it is not a grant. */
  getActivePlatformByOpenIMUserId(raw: {
    tenantId: string;
    openIMUserId: string;
  }): Promise<Record | null>;
  /** Trusted platform registration; Agent ID is also its Hub principal and OpenIM user ID. */
  reservePlatform(raw: SocialPlatformAgentSelector): Promise<Record>;
  /** Activates a platform identity only after its OpenIM user and address are provisioned. */
  activatePlatform(raw: SocialPlatformAgentSelector, expectedRevision: number): Promise<Record>;
  /** Hub lookup only: confirms current active status; it grants no send/receive permission. */
  getActivePlatform(raw: SocialPlatformAgentSelector): Promise<Record | null>;
  /** Trusted platform revocation; the principal and OpenIM IDs remain reserved permanently. */
  revokePlatform(
    raw: SocialPlatformAgentSelector,
    expectedRevision: number,
  ): Promise<Record | null>;
  reserve(raw: Selector): Promise<Record>;
  activate(raw: Selector, expectedRevision: number): Promise<Record>;
  /** Revocation applies to the immutable identity even if activation advanced the revision. */
  revoke(raw: Selector, expectedRevision: number): Promise<Record | null>;
}
const recordSchema = selector
  .extend({
    ownerUserId: id.nullable(),
    principalId: id,
    openIMUserId: id,
    revision: z.number().int().positive().safe(),
    state: z.enum(['pending', 'active', 'revoked']),
  })
  .strict()
  .superRefine((value, context) => {
    const platform = value.ownerUserId === null;
    if (
      platform
        ? !/^hub_agent_[a-f0-9]{32}$/.test(value.principalId) &&
          value.principalId !== value.instanceId
        : !/^hub_agent_[a-f0-9]{32}$/.test(value.principalId)
    ) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['principalId'] });
    }
    if (
      platform
        ? !/^im_agent_[a-f0-9]{32}$/.test(value.openIMUserId) &&
          value.openIMUserId !== value.instanceId
        : !/^im_agent_[a-f0-9]{32}$/.test(value.openIMUserId)
    ) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['openIMUserId'] });
    }
  });
const schema = new Schema<Record>(
  {
    tenantId: { type: String, required: true, immutable: true },
    ownerUserId: { type: String, default: null, immutable: true },
    definitionId: { type: String, required: true, immutable: true },
    instanceId: { type: String, required: true, immutable: true },
    principalId: { type: String, required: true, immutable: true },
    openIMUserId: { type: String, required: true, immutable: true },
    revision: { type: Number, required: true },
    state: { type: String, required: true },
  },
  { versionKey: false },
);
schema.index({ tenantId: 1, instanceId: 1 }, { unique: true });
schema.index({ tenantId: 1, principalId: 1 }, { unique: true });

/**
 * Storage-only identity registration. Host must verify the current owner/session/definition.
 * An active mapping identifies an Agent, but grants no permission to receive, send or execute.
 * After any write error the host must treat the outcome as unknown and reconcile by the exact
 * authorized selector. A single absent read does not exclude a still-running earlier write.
 */
export function createSocialAgentPrincipalMethods(
  mongoose: typeof import('mongoose'),
  input: {
    getAgent: SocialAgentMethods['getSocialAgent'];
    verifyOwner: (selector: Readonly<Selector>) => Promise<boolean>;
    hasHumanIdentity: (openIMUserId: string) => Promise<boolean>;
  },
): SocialAgentPrincipalMethods {
  const model = () =>
    (mongoose.models.SocialAgentPrincipal as Model<Record> | undefined) ??
    mongoose.model<Record>('SocialAgentPrincipal', schema);
  const checkScope = (tenantId: string) => {
    const current = currentTenantScope();
    if (
      tenantId === SYSTEM_TENANT_ID ||
      (current.kind !== 'system' && (current.kind !== 'scoped' || current.tenantId !== tenantId))
    )
      throw new Error('SOCIAL_AGENT_TENANT_SCOPE_REQUIRED');
  };
  const read = async (s: Selector) => {
    const rows = await model()
      .find({ tenantId: s.tenantId, instanceId: s.instanceId })
      .select('-_id')
      .limit(2)
      .readConcern('majority')
      .lean()
      .exec();
    if (rows.length > 1) throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
    if (!rows[0]) return null;
    const parsed = recordSchema.safeParse(rows[0]);
    if (!parsed.success) throw new Error('SOCIAL_PRINCIPAL_CORRUPT');
    const value = parsed.data;
    if (
      value.tenantId !== s.tenantId ||
      value.instanceId !== s.instanceId ||
      value.ownerUserId !== s.ownerUserId ||
      value.definitionId !== s.definitionId
    )
      throw new Error('SOCIAL_PRINCIPAL_CONFLICT');
    const reverse = await model()
      .find({ tenantId: s.tenantId, principalId: value.principalId })
      .select('instanceId')
      .limit(2)
      .readConcern('majority')
      .lean()
      .exec();
    if (reverse.length !== 1 || reverse[0].instanceId !== s.instanceId)
      throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
    return value;
  };
  const readPlatform = async (s: PlatformSelector): Promise<Record | null> => {
    const rows = await model()
      .find({ tenantId: s.tenantId, instanceId: s.instanceId })
      .select('-_id')
      .limit(2)
      .readConcern('majority')
      .lean()
      .exec();
    if (rows.length > 1) throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
    if (!rows[0]) return null;
    const parsed = recordSchema.safeParse(rows[0]);
    if (!parsed.success) throw new Error('SOCIAL_PRINCIPAL_CORRUPT');
    const value = parsed.data;
    if (
      value.tenantId !== s.tenantId ||
      value.instanceId !== s.instanceId ||
      value.definitionId !== s.definitionId ||
      value.ownerUserId !== null
    )
      throw new Error('SOCIAL_PRINCIPAL_CONFLICT');
    const reverse = await model()
      .find({ tenantId: s.tenantId, principalId: value.principalId })
      .select('instanceId ownerUserId definitionId')
      .limit(2)
      .readConcern('majority')
      .lean()
      .exec();
    if (
      reverse.length !== 1 ||
      reverse[0].instanceId !== s.instanceId ||
      reverse[0].ownerUserId !== null ||
      reverse[0].definitionId !== s.definitionId
    )
      throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
    return value;
  };
  const parsePlatformSelector = (raw: SocialPlatformAgentSelector) =>
    z
      .object({ tenantId: id, agentId: id })
      .strict()
      .transform(({ tenantId, agentId }) => ({
        tenantId,
        definitionId: agentId,
        instanceId: agentId,
      }))
      .parse(raw);
  const getActivePlatform = async (s: PlatformSelector): Promise<Record | null> => {
    const value = await readPlatform(s);
    if (!value || value.state !== 'active') return null;
    if ((await input.hasHumanIdentity(value.openIMUserId)) !== false)
      throw new Error('SOCIAL_PRINCIPAL_UNAUTHORIZED');
    const current = await readPlatform(s);
    if (
      !current ||
      current.state !== 'active' ||
      current.revision !== value.revision ||
      current.principalId !== value.principalId ||
      current.openIMUserId !== value.openIMUserId
    )
      return null;
    return current;
  };
  const authorize = async (s: Selector, allowDisabled: boolean) => {
    if ((await input.verifyOwner(Object.freeze({ ...s }))) !== true)
      throw new Error('SOCIAL_PRINCIPAL_UNAUTHORIZED');
    const agent = await input.getAgent({ tenantId: s.tenantId, agentId: s.instanceId });
    if (
      !agent ||
      agent.tenantId !== s.tenantId ||
      agent.agentId !== s.instanceId ||
      agent.ownerUserId !== s.ownerUserId ||
      agent.definitionId !== s.definitionId ||
      (!allowDisabled && agent.state !== 'active') ||
      !Number.isSafeInteger(agent.revision) ||
      agent.revision < 1 ||
      !/^im_agent_[a-f0-9]{32}$/.test(agent.openIMUserId) ||
      (!allowDisabled && (await input.hasHumanIdentity(agent.openIMUserId)) !== false)
    )
      throw new Error('SOCIAL_PRINCIPAL_UNAUTHORIZED');
    return agent;
  };
  const readActive = async (s: Selector): Promise<Record | null> => {
    const first = await authorize(s, false);
    const value = await read(s);
    const last = await authorize(s, false);
    const current = await read(s);
    if (
      first.revision !== last.revision ||
      first.openIMUserId !== last.openIMUserId ||
      (value && value.openIMUserId !== last.openIMUserId)
    )
      throw new Error('SOCIAL_PRINCIPAL_CHANGED');
    if (!value || value.state !== 'active' || !current || current.state !== 'active') return null;
    if (
      value.revision !== current.revision ||
      value.principalId !== current.principalId ||
      value.openIMUserId !== current.openIMUserId
    )
      throw new Error('SOCIAL_PRINCIPAL_CHANGED');
    return current;
  };
  return {
    async getActive(raw: Selector): Promise<Record | null> {
      const s = selector.parse(raw);
      checkScope(s.tenantId);
      return readActive(s);
    },
    async getActiveByPrincipal(raw: {
      tenantId: string;
      principalId: string;
    }): Promise<Record | null> {
      const selected = z.object({ tenantId: id, principalId: id }).strict().parse(raw);
      checkScope(selected.tenantId);
      const rows = await model()
        .find(selected)
        .select('-_id')
        .limit(2)
        .readConcern('majority')
        .lean()
        .exec();
      if (rows.length > 1) throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
      if (!rows[0]) return null;
      const parsed = recordSchema.safeParse(rows[0]);
      if (!parsed.success) throw new Error('SOCIAL_PRINCIPAL_CORRUPT');
      const value = parsed.data;
      if (value.state !== 'active') return null;
      if (value.ownerUserId === null) {
        return getActivePlatform({
          tenantId: value.tenantId,
          definitionId: value.definitionId,
          instanceId: value.instanceId,
        });
      }
      const current = await readActive({
        tenantId: value.tenantId,
        ownerUserId: value.ownerUserId,
        definitionId: value.definitionId,
        instanceId: value.instanceId,
      });
      if (!current) return null;
      if (current.principalId !== selected.principalId || current.revision !== value.revision)
        throw new Error('SOCIAL_PRINCIPAL_CHANGED');
      return current;
    },
    async reservePlatform(raw: SocialPlatformAgentSelector): Promise<Record> {
      const s = parsePlatformSelector(raw);
      checkScope(s.tenantId);
      await model().createIndexes();
      try {
        await model().create(
          [
            {
              ...s,
              ownerUserId: null,
              principalId: s.instanceId,
              openIMUserId: s.instanceId,
              revision: 1,
              state: 'pending',
            },
          ],
          { w: 'majority', j: true },
        );
      } catch (error) {
        if (
          !(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        )
          throw error;
      }
      const value = await readPlatform(s);
      if (!value) throw new Error('SOCIAL_PRINCIPAL_RESERVE_OUTCOME_UNKNOWN');
      if ((await input.hasHumanIdentity(value.openIMUserId)) !== false)
        throw new Error('SOCIAL_PRINCIPAL_UNAUTHORIZED');
      return value;
    },
    async activatePlatform(
      raw: SocialPlatformAgentSelector,
      expectedRevision: number,
    ): Promise<Record> {
      const s = parsePlatformSelector(raw);
      checkScope(s.tenantId);
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        expectedRevision >= Number.MAX_SAFE_INTEGER
      )
        throw new Error('INVALID_SOCIAL_PRINCIPAL_REVISION');
      const before = await readPlatform(s);
      if (!before) throw new Error('SOCIAL_PRINCIPAL_NOT_FOUND');
      if (before.state === 'revoked') throw new Error('SOCIAL_PRINCIPAL_REVOKED');
      if (before.state === 'active') return before;
      if ((await input.hasHumanIdentity(before.openIMUserId)) !== false)
        throw new Error('SOCIAL_PRINCIPAL_UNAUTHORIZED');
      const updated = await model()
        .updateOne(
          {
            tenantId: s.tenantId,
            instanceId: s.instanceId,
            definitionId: s.definitionId,
            ownerUserId: null,
            revision: expectedRevision,
            state: 'pending',
            openIMUserId: before.openIMUserId,
          },
          { $set: { state: 'active' }, $inc: { revision: 1 } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (updated.modifiedCount !== 1) throw new Error('SOCIAL_PRINCIPAL_REVISION_CONFLICT');
      const current = await getActivePlatform(s);
      if (!current || current.principalId !== before.principalId)
        throw new Error('SOCIAL_PRINCIPAL_ACTIVATION_OUTCOME_UNKNOWN');
      return current;
    },
    async getActivePlatform(raw: SocialPlatformAgentSelector): Promise<Record | null> {
      const s = parsePlatformSelector(raw);
      checkScope(s.tenantId);
      return getActivePlatform(s);
    },
    async getActivePlatformByOpenIMUserId(raw: {
      tenantId: string;
      openIMUserId: string;
    }): Promise<Record | null> {
      const selected = z.object({ tenantId: id, openIMUserId: id }).strict().parse(raw);
      checkScope(selected.tenantId);
      const rows = await model()
        .find({ ...selected, ownerUserId: null })
        .select('-_id')
        .limit(2)
        .readConcern('majority')
        .lean()
        .exec();
      if (rows.length > 1) throw new Error('SOCIAL_PRINCIPAL_AMBIGUOUS');
      if (!rows[0]) return null;
      const parsed = recordSchema.safeParse(rows[0]);
      if (!parsed.success) throw new Error('SOCIAL_PRINCIPAL_CORRUPT');
      const value = parsed.data;
      if (
        value.tenantId !== selected.tenantId ||
        value.ownerUserId !== null ||
        value.openIMUserId !== selected.openIMUserId ||
        value.state !== 'active'
      )
        return null;
      const current = await getActivePlatform({
        tenantId: value.tenantId,
        definitionId: value.definitionId,
        instanceId: value.instanceId,
      });
      if (!current) return null;
      if (
        current.openIMUserId !== selected.openIMUserId ||
        current.principalId !== value.principalId ||
        current.revision !== value.revision
      )
        throw new Error('SOCIAL_PRINCIPAL_CHANGED');
      return current;
    },
    async revokePlatform(
      raw: SocialPlatformAgentSelector,
      expectedRevision: number,
    ): Promise<Record | null> {
      const s = parsePlatformSelector(raw);
      checkScope(s.tenantId);
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        expectedRevision >= Number.MAX_SAFE_INTEGER
      )
        throw new Error('INVALID_SOCIAL_PRINCIPAL_REVISION');
      const current = await readPlatform(s);
      if (!current) return null;
      if (current.state === 'revoked') return current;
      const updated = await model()
        .updateOne(
          {
            tenantId: s.tenantId,
            instanceId: s.instanceId,
            definitionId: s.definitionId,
            ownerUserId: null,
            revision: expectedRevision,
            state: { $in: ['pending', 'active'] },
          },
          { $set: { state: 'revoked' }, $inc: { revision: 1 } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (updated.modifiedCount !== 1) {
        const raced = await readPlatform(s);
        if (raced?.state === 'revoked') return raced;
        throw new Error('SOCIAL_PRINCIPAL_REVOCATION_CONFLICT');
      }
      const final = await readPlatform(s);
      if (!final || final.state !== 'revoked' || final.principalId !== current.principalId)
        throw new Error('SOCIAL_PRINCIPAL_REVOCATION_OUTCOME_UNKNOWN');
      return final;
    },
    async get(raw: Selector): Promise<Record | null> {
      const s = selector.parse(raw);
      checkScope(s.tenantId);
      const first = await authorize(s, true);
      const value = await read(s);
      const last = await authorize(s, true);
      if (
        first.revision !== last.revision ||
        first.openIMUserId !== last.openIMUserId ||
        (value && value.openIMUserId !== last.openIMUserId)
      )
        throw new Error('SOCIAL_PRINCIPAL_CHANGED');
      return value;
    },
    async reserve(raw: Selector): Promise<Record> {
      const s = selector.parse(raw);
      checkScope(s.tenantId);
      const agent = await authorize(s, false);
      await model().createIndexes();
      try {
        await model().create(
          [
            {
              ...s,
              principalId: `hub_agent_${randomUUID().replace(/-/g, '')}`,
              openIMUserId: agent.openIMUserId,
              revision: 1,
              state: 'pending',
            },
          ],
          { w: 'majority', j: true },
        );
      } catch (error) {
        if (
          !(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        )
          throw error;
      }
      const value = await read(s);
      let current;
      try {
        current = await authorize(s, value?.state === 'revoked');
      } catch {
        throw new Error('SOCIAL_PRINCIPAL_RESERVE_OUTCOME_UNKNOWN');
      }
      if (
        !value ||
        value.openIMUserId !== current.openIMUserId ||
        agent.revision !== current.revision
      )
        throw new Error('SOCIAL_PRINCIPAL_RESERVE_OUTCOME_UNKNOWN');
      return value;
    },
    async activate(raw: Selector, expectedRevision: number): Promise<Record> {
      const s = selector.parse(raw);
      checkScope(s.tenantId);
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        expectedRevision >= Number.MAX_SAFE_INTEGER
      )
        throw new Error('INVALID_SOCIAL_PRINCIPAL_REVISION');
      const agent = await authorize(s, false);
      const before = await read(s);
      if (!before || before.openIMUserId !== agent.openIMUserId)
        throw new Error('SOCIAL_PRINCIPAL_CONFLICT');
      if (before.state === 'revoked') throw new Error('SOCIAL_PRINCIPAL_REVOKED');
      if (before.state === 'active') return before;
      const updated = await model()
        .updateOne(
          { ...s, revision: expectedRevision, state: 'pending', openIMUserId: agent.openIMUserId },
          { $set: { state: 'active' }, $inc: { revision: 1 } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (updated.modifiedCount !== 1) throw new Error('SOCIAL_PRINCIPAL_REVISION_CONFLICT');
      try {
        const last = await authorize(s, false);
        const final = await read(s);
        if (
          !final ||
          final.state !== 'active' ||
          final.openIMUserId !== last.openIMUserId ||
          last.revision !== agent.revision
        )
          throw new Error('SOCIAL_PRINCIPAL_CHANGED');
        return final;
      } catch {
        throw new Error('SOCIAL_PRINCIPAL_ACTIVATION_OUTCOME_UNKNOWN');
      }
    },
    async revoke(raw: Selector, expectedRevision: number): Promise<Record | null> {
      const s = selector.parse(raw);
      checkScope(s.tenantId);
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        expectedRevision >= Number.MAX_SAFE_INTEGER
      )
        throw new Error('INVALID_SOCIAL_PRINCIPAL_REVISION');
      const agent = await authorize(s, true);
      await model().createIndexes();
      let current = await read(s);
      if (!current) {
        try {
          await model().create(
            [
              {
                ...s,
                principalId: `hub_agent_${randomUUID().replace(/-/g, '')}`,
                openIMUserId: agent.openIMUserId,
                revision: 1,
                state: 'revoked',
              },
            ],
            { w: 'majority', j: true },
          );
        } catch (error) {
          if (
            !(
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 11000
            )
          )
            throw error;
        }
        current = await read(s);
        if (!current) throw new Error('SOCIAL_PRINCIPAL_REVOKE_OUTCOME_UNKNOWN');
      }
      if (current.openIMUserId !== agent.openIMUserId) throw new Error('SOCIAL_PRINCIPAL_CONFLICT');
      if (current.state === 'revoked') return current;
      const updated = await model()
        .updateOne(
          {
            ...s,
            revision: { $lt: Number.MAX_SAFE_INTEGER },
            state: { $in: ['pending', 'active'] },
            openIMUserId: agent.openIMUserId,
          },
          { $set: { state: 'revoked' }, $inc: { revision: 1 } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (updated.modifiedCount !== 1) {
        const concurrent = await read(s);
        if (concurrent?.state === 'revoked') return concurrent;
        throw new Error('SOCIAL_PRINCIPAL_REVOKE_OUTCOME_UNKNOWN');
      }
      const latestAgent = await authorize(s, true);
      const final = await read(s);
      if (!final || final.state !== 'revoked' || final.openIMUserId !== latestAgent.openIMUserId)
        throw new Error('SOCIAL_PRINCIPAL_REVOKE_OUTCOME_UNKNOWN');
      return final;
    },
  };
}
