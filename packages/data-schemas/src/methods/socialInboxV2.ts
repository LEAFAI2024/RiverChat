import { Schema } from 'mongoose';
import { createHash } from 'node:crypto';
import type { Model } from 'mongoose';

export type SocialInboxV2Scope = {
  tenantId: string;
  recipient: string;
  principalId: string;
  principalType: 'person';
  ownerUserId: string;
  projectScope: 'project' | 'individual' | 'unscoped';
  projectId: string | null;
};

export type SocialInboxV2Input = SocialInboxV2Scope & {
  hubMessageId: string;
  content: string;
};

type InboxDocument = SocialInboxV2Input & { contentHash: string };

const schema = new Schema<InboxDocument>(
  {
    tenantId: { type: String, required: true, immutable: true },
    recipient: { type: String, required: true, immutable: true },
    principalId: { type: String, required: true, immutable: true },
    principalType: { type: String, required: true, immutable: true },
    ownerUserId: { type: String, required: true, immutable: true },
    projectScope: { type: String, required: true, immutable: true },
    projectId: { type: String, default: null, immutable: true },
    hubMessageId: { type: String, required: true, immutable: true },
    content: { type: String, required: true, immutable: true },
    contentHash: { type: String, required: true, immutable: true },
  },
  { timestamps: true },
);
schema.index({ tenantId: 1, recipient: 1, hubMessageId: 1 }, { unique: true });
const indexInitialization = new WeakMap<Model<InboxDocument>, Promise<unknown>>();

/** The host authorizer must check current ownership and scope on every operation. */
export function createSocialInboxV2Methods(
  mongoose: typeof import('mongoose'),
  authorize: (scope: SocialInboxV2Scope) => Promise<boolean>,
) {
  if (typeof authorize !== 'function') throw new Error('SOCIAL_INBOX_AUTHORIZER_REQUIRED');
  const model: Model<InboxDocument> =
    mongoose.models.SocialInboxV2 || mongoose.model<InboxDocument>('SocialInboxV2', schema);
  const text = (value: unknown) =>
    typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value;
  const verify = async (scope: SocialInboxV2Scope) => {
    if (
      ![scope.tenantId, scope.recipient, scope.principalId, scope.ownerUserId].every(text) ||
      scope.principalType !== 'person' ||
      (scope.projectScope === 'project'
        ? !text(scope.projectId)
        : !['individual', 'unscoped'].includes(scope.projectScope) || scope.projectId !== null)
    )
      throw new Error('INVALID_SOCIAL_INBOX_SCOPE');
    if ((await authorize(scope)) !== true) throw new Error('SOCIAL_INBOX_FORBIDDEN');
  };
  const ensureIndex = () => {
    const existing = indexInitialization.get(model);
    if (existing) return existing;
    const pending = model.createIndexes().catch((error) => {
      indexInitialization.delete(model);
      throw error;
    });
    indexInitialization.set(model, pending);
    return pending;
  };
  return {
    async persist(input: SocialInboxV2Input): Promise<'created' | 'existing' | 'conflict'> {
      const {
        tenantId,
        recipient,
        principalId,
        principalType,
        ownerUserId,
        projectScope,
        projectId,
      } = input;
      await verify({
        tenantId,
        recipient,
        principalId,
        principalType,
        ownerUserId,
        projectScope,
        projectId,
      });
      if (
        !text(input.hubMessageId) ||
        typeof input.content !== 'string' ||
        !input.content ||
        Buffer.byteLength(input.content, 'utf8') > 128 * 1024
      )
        throw new Error('INVALID_SOCIAL_INBOX_INPUT');
      await ensureIndex();
      const key = { tenantId, recipient, hubMessageId: input.hubMessageId };
      const contentHash = createHash('sha256').update(input.content, 'utf8').digest('hex');
      let inserted = false;
      try {
        const result = await model.updateOne(
          key,
          { $setOnInsert: { ...input, contentHash } },
          { upsert: true, writeConcern: { w: 'majority', j: true } },
        );
        inserted = result.upsertedCount === 1;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
      }
      const stored = await model.findOne(key).lean<InboxDocument>().exec();
      if (!stored) throw new Error('SOCIAL_INBOX_WRITE_NOT_FOUND');
      if (
        stored.ownerUserId !== ownerUserId ||
        stored.principalId !== principalId ||
        stored.principalType !== principalType ||
        stored.projectScope !== projectScope ||
        stored.projectId !== projectId ||
        stored.contentHash !== contentHash ||
        stored.content !== input.content
      )
        return 'conflict';
      return inserted ? 'created' : 'existing';
    },
    async get(
      input: SocialInboxV2Scope & { hubMessageId: string },
    ): Promise<SocialInboxV2Input | null> {
      const {
        tenantId,
        recipient,
        principalId,
        principalType,
        ownerUserId,
        projectScope,
        projectId,
      } = input;
      await verify({
        tenantId,
        recipient,
        principalId,
        principalType,
        ownerUserId,
        projectScope,
        projectId,
      });
      if (!text(input.hubMessageId)) throw new Error('INVALID_SOCIAL_INBOX_INPUT');
      const stored = await model
        .findOne({
          tenantId: input.tenantId,
          recipient: input.recipient,
          principalId: input.principalId,
          principalType: input.principalType,
          ownerUserId: input.ownerUserId,
          projectScope: input.projectScope,
          projectId: input.projectId,
          hubMessageId: input.hubMessageId,
        })
        .lean<InboxDocument>()
        .exec();
      if (!stored) return null;
      return {
        tenantId: stored.tenantId,
        recipient: stored.recipient,
        principalId: stored.principalId,
        principalType: stored.principalType,
        ownerUserId: stored.ownerUserId,
        projectScope: stored.projectScope,
        projectId: stored.projectId,
        hubMessageId: stored.hubMessageId,
        content: stored.content,
      };
    },
  };
}
