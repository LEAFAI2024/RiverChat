import { z } from 'zod';
import { Schema } from 'mongoose';
import { isDeepStrictEqual } from 'node:util';
import type { Model } from 'mongoose';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';

const id = z
  .string()
  .min(1)
  .max(255)
  .refine((v) => v.trim() === v);
export type SocialReplyKey = { tenantId: string; ownerUserId: string; deliveryId: string };
const keySchema: z.ZodType<SocialReplyKey> = z
  .object({ tenantId: id, ownerUserId: id, deliveryId: id })
  .strict();
export type SocialReplyRoute = {
  sourceConversationId: string;
  targetConversationId: string;
  responseMessageId: string;
  parentMessageId?: string;
  senderAgentId: string;
  recipientAgentId: string;
  leafSessionHash: string;
};
const routeSchema: z.ZodType<SocialReplyRoute> = z
  .object({
    sourceConversationId: id,
    targetConversationId: id,
    responseMessageId: id,
    parentMessageId: id.optional(),
    senderAgentId: id,
    recipientAgentId: id,
    leafSessionHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const beginSchema = z
  .object({
    tenantId: id,
    ownerUserId: id,
    deliveryId: id,
    requestHash: z.string().regex(/^[a-f0-9]{64}$/),
    route: routeSchema.optional(),
  })
  .strict();
export type SocialReplyAttempt = SocialReplyKey & {
  requestHash: string;
  state: 'sending' | 'accepted' | 'not_sent';
  messageId?: string;
  route?: SocialReplyRoute;
  receiveParentMessageId?: string;
};
const routeMongooseSchema = new Schema(
  {
    sourceConversationId: { type: String, required: true },
    targetConversationId: { type: String, required: true },
    responseMessageId: { type: String, required: true },
    parentMessageId: { type: String },
    senderAgentId: { type: String, required: true },
    recipientAgentId: { type: String, required: true },
    leafSessionHash: { type: String, required: true },
  },
  { _id: false },
);
const schema = new Schema<SocialReplyAttempt>(
  {
    tenantId: { type: String, required: true, immutable: true },
    ownerUserId: { type: String, required: true, immutable: true },
    deliveryId: { type: String, required: true, immutable: true },
    requestHash: { type: String, required: true, immutable: true },
    state: { type: String, required: true },
    messageId: { type: String },
    receiveParentMessageId: { type: String },
    route: { type: routeMongooseSchema, immutable: true, default: undefined },
  },
  { versionKey: false },
);
schema.index({ tenantId: 1, ownerUserId: 1, deliveryId: 1 }, { unique: true });

/** A sending record is ambiguous forever until an independently authoritative reconciliation.
 * No lease expiry permits re-sending. The host must validate live authority and retain a trusted
 * source for the full request; route fields alone do not contain the message body. */
export function createSocialReplyAttemptMethods(
  mongoose: typeof import('mongoose'),
  authorize: (key: Readonly<SocialReplyKey>) => Promise<boolean>,
  authorizeRouteLookup?: (
    selector: Readonly<{
      tenantId: string;
      senderAgentId: string;
      recipientAgentId: string;
      responseMessageId: string;
    }>,
  ) => Promise<boolean>,
  authorizeReceiveParent?: (
    key: Readonly<SocialReplyKey>,
    messageId: string,
    parentMessageId: string,
  ) => Promise<boolean>,
) {
  const model = () =>
    (mongoose.models.SocialReplyAttempt as Model<SocialReplyAttempt> | undefined) ??
    mongoose.model<SocialReplyAttempt>('SocialReplyAttempt', schema);
  const ensureRouteIndex = async () => {
    // Index DDL only: registering this on the shared schema would make unrelated
    // legacy sends retry a failed route index during their own createIndexes().
    // eslint-disable-next-line no-restricted-syntax
    await model().collection.createIndex(
      {
        tenantId: 1,
        'route.senderAgentId': 1,
        'route.recipientAgentId': 1,
        'route.responseMessageId': 1,
      },
      {
        name: 'social_chat_route_unique',
        unique: true,
        partialFilterExpression: { 'route.responseMessageId': { $type: 'string' } },
      },
    );
  };
  async function check(key: SocialReplyKey): Promise<void> {
    const scope = currentTenantScope();
    if (
      key.tenantId === SYSTEM_TENANT_ID ||
      (scope.kind !== 'system' && (scope.kind !== 'scoped' || scope.tenantId !== key.tenantId)) ||
      (await authorize(Object.freeze({ ...key }))) !== true
    )
      throw new Error('SOCIAL_REPLY_FORBIDDEN');
  }
  async function read(key: SocialReplyKey): Promise<SocialReplyAttempt | null> {
    const rows = await model()
      .find(key)
      .select('-_id')
      .limit(2)
      .readConcern('majority')
      .lean()
      .exec();
    if (rows.length > 1) throw new Error('SOCIAL_REPLY_ATTEMPT_AMBIGUOUS');
    if (!rows[0]) return null;
    const parsed = beginSchema
      .extend({
        state: z.enum(['sending', 'accepted', 'not_sent']),
        messageId: id.optional(),
        receiveParentMessageId: id.optional(),
      })
      .strict()
      .parse(rows[0]);
    if ((parsed.state === 'accepted') !== (parsed.messageId !== undefined))
      throw new Error('SOCIAL_REPLY_ATTEMPT_CORRUPT');
    return parsed;
  }
  return {
    /** First accepted receipt pins one branch for the lifetime of this Hub delivery.
     * The caller must revalidate the returned parent and conversation before dispatch. */
    async pinReceiveParent(
      raw: SocialReplyKey & { messageId: string; parentMessageId: string },
    ): Promise<string> {
      const input = z
        .object({
          tenantId: id,
          ownerUserId: id,
          deliveryId: id,
          messageId: id,
          parentMessageId: id,
        })
        .strict()
        .parse(raw);
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: input.ownerUserId,
        deliveryId: input.deliveryId,
      });
      await check(key);
      if (
        !authorizeReceiveParent ||
        !(await authorizeReceiveParent(
          Object.freeze({ ...key }),
          input.messageId,
          input.parentMessageId,
        ))
      )
        throw new Error('SOCIAL_REPLY_FORBIDDEN');
      const result = await model()
        .findOneAndUpdate(
          {
            ...key,
            state: 'accepted',
            messageId: input.messageId,
            route: { $exists: true },
            receiveParentMessageId: { $exists: false },
          },
          { $set: { receiveParentMessageId: input.parentMessageId } },
          { new: true, writeConcern: { w: 'majority', j: true } },
        )
        .lean()
        .exec();
      if (result?.receiveParentMessageId) return result.receiveParentMessageId;
      const current = await read(key);
      if (
        !current?.route ||
        current.state !== 'accepted' ||
        current.messageId !== input.messageId ||
        !current.receiveParentMessageId
      )
        throw new Error('SOCIAL_REPLY_PARENT_UNAVAILABLE');
      return current.receiveParentMessageId;
    },
    /** Release a pinned parent when no continuation was dispatched because the chat was busy. */
    async clearReceiveParent(
      raw: SocialReplyKey & { messageId: string; parentMessageId: string },
    ): Promise<boolean> {
      const input = z
        .object({
          tenantId: id,
          ownerUserId: id,
          deliveryId: id,
          messageId: id,
          parentMessageId: id,
        })
        .strict()
        .parse(raw);
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: input.ownerUserId,
        deliveryId: input.deliveryId,
      });
      await check(key);
      const result = await model()
        .updateOne(
          {
            ...key,
            state: 'accepted',
            messageId: input.messageId,
            route: { $exists: true },
            receiveParentMessageId: input.parentMessageId,
          },
          { $unset: { receiveParentMessageId: 1 } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      return result.modifiedCount === 1;
    },
    async get(raw: SocialReplyKey): Promise<SocialReplyAttempt | null> {
      const key = keySchema.parse(raw);
      await check(key);
      return read(key);
    },
    /** Only a trusted receiver may resolve a verified sender execution into an owner. */
    async findRoute(
      raw: {
        tenantId: string;
        senderAgentId: string;
        recipientAgentId: string;
        responseMessageId: string;
      },
      includeSending = false,
    ): Promise<SocialReplyAttempt | null> {
      const input = z
        .object({ tenantId: id, senderAgentId: id, recipientAgentId: id, responseMessageId: id })
        .strict()
        .parse(raw);
      const scope = currentTenantScope();
      if (
        input.tenantId === SYSTEM_TENANT_ID ||
        (scope.kind !== 'system' &&
          (scope.kind !== 'scoped' || scope.tenantId !== input.tenantId)) ||
        !authorizeRouteLookup ||
        !(await authorizeRouteLookup(Object.freeze({ ...input })))
      )
        throw new Error('SOCIAL_REPLY_FORBIDDEN');
      await ensureRouteIndex();
      const rows = await model()
        .find({
          tenantId: input.tenantId,
          state: includeSending ? { $in: ['sending', 'accepted'] } : 'accepted',
          'route.senderAgentId': input.senderAgentId,
          'route.recipientAgentId': input.recipientAgentId,
          'route.responseMessageId': input.responseMessageId,
        })
        .select('-_id')
        .limit(2)
        .readConcern('majority')
        .lean()
        .exec();
      if (rows.length > 1) throw new Error('SOCIAL_REPLY_ATTEMPT_AMBIGUOUS');
      if (!rows[0]) return null;
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: rows[0].ownerUserId,
        deliveryId: rows[0].deliveryId,
      });
      await check(key);
      const result = await read(key);
      if (
        !result?.route ||
        result.route.senderAgentId !== input.senderAgentId ||
        result.route.recipientAgentId !== input.recipientAgentId ||
        result.route.responseMessageId !== input.responseMessageId
      )
        throw new Error('SOCIAL_REPLY_ATTEMPT_AMBIGUOUS');
      return result;
    },
    async begin(
      raw: SocialReplyKey & { requestHash: string; route?: SocialReplyRoute },
    ): Promise<'started' | 'existing' | 'conflict'> {
      const input = beginSchema.parse(raw);
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: input.ownerUserId,
        deliveryId: input.deliveryId,
      });
      await check(key);
      await model().createIndexes();
      if (input.route) await ensureRouteIndex();
      try {
        await model().create([{ ...input, state: 'sending' }], {
          writeConcern: { w: 'majority', j: true },
        });
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
          const current = await read(key);
          if (!current) throw new Error('SOCIAL_REPLY_ATTEMPT_OUTCOME_UNKNOWN');
          if (
            current.requestHash !== input.requestHash ||
            !isDeepStrictEqual(current.route, input.route)
          )
            return 'conflict';
          if (current.state !== 'not_sent') return 'existing';
          const retry = await model()
            .updateOne(
              { ...key, requestHash: input.requestHash, state: 'not_sent' },
              { $set: { state: 'sending' } },
              { writeConcern: { w: 'majority', j: true } },
            )
            .exec();
          if (retry.modifiedCount === 1) return 'started';
          const afterRetry = await read(key);
          if (!afterRetry) throw new Error('SOCIAL_REPLY_ATTEMPT_OUTCOME_UNKNOWN');
          return afterRetry.requestHash === input.requestHash &&
            isDeepStrictEqual(afterRetry.route, input.route)
            ? 'existing'
            : 'conflict';
        }
        throw error;
      }
      return 'started';
    },
    /** A throwing sender is guaranteed to have failed before the Hub transport started. */
    async markNotSent(
      raw: SocialReplyKey & { requestHash: string },
    ): Promise<'released' | 'unknown'> {
      const input = beginSchema.parse(raw);
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: input.ownerUserId,
        deliveryId: input.deliveryId,
      });
      await check(key);
      await model().createIndexes();
      const result = await model()
        .updateOne(
          {
            ...key,
            requestHash: input.requestHash,
            state: 'sending',
            messageId: { $exists: false },
          },
          { $set: { state: 'not_sent' } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (result.modifiedCount === 1) return 'released';
      const current = await read(key);
      return current?.requestHash === input.requestHash && current.state === 'not_sent'
        ? 'released'
        : 'unknown';
    },
    async markAccepted(
      raw: SocialReplyKey & { requestHash: string; messageId: string },
    ): Promise<'accepted' | 'conflict' | 'unknown'> {
      const input = beginSchema.extend({ messageId: id }).strict().parse(raw);
      const key = keySchema.parse({
        tenantId: input.tenantId,
        ownerUserId: input.ownerUserId,
        deliveryId: input.deliveryId,
      });
      await check(key);
      await model().createIndexes();
      const before = await read(key);
      if (!before) return 'unknown';
      if (before.requestHash !== input.requestHash) return 'conflict';
      if (before.state === 'accepted')
        return before.messageId === input.messageId ? 'accepted' : 'conflict';
      const result = await model()
        .updateOne(
          { ...key, requestHash: input.requestHash, state: 'sending' },
          { $set: { state: 'accepted', messageId: input.messageId } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (result.modifiedCount === 1) return 'accepted';
      const row = await read(key);
      if (!row) return 'unknown';
      if (row.requestHash !== input.requestHash) return 'conflict';
      if (row.state === 'accepted')
        return row.messageId === input.messageId ? 'accepted' : 'conflict';
      return 'unknown';
    },
  };
}
