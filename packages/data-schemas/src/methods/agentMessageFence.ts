import { z } from 'zod';
import { Schema, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';

const id: z.ZodType<string> = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value);
export type AgentMessageFenceKey = {
  tenantId: string;
  ownerUserId: string;
  conversationId: string;
  turnId: string;
  senderAgentId: string;
  recipientAgentId: string;
  payloadHmac: string;
};
const schema: z.ZodType<AgentMessageFenceKey> = z
  .object({
    tenantId: id,
    ownerUserId: id,
    conversationId: id,
    turnId: id,
    senderAgentId: id,
    recipientAgentId: id,
    payloadHmac: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type AgentMessageFence = AgentMessageFenceKey & {
  reservationId: string;
  clientMsgID: string;
  sdkClientMsgID?: string;
  recoveryCompleted?: boolean;
};
type FenceEpoch = Pick<
  AgentMessageFenceKey,
  'tenantId' | 'ownerUserId' | 'conversationId' | 'turnId' | 'senderAgentId'
> & { keyFingerprint: string };
const epochRecord = new Schema<FenceEpoch>(
  {
    tenantId: { type: String, required: true },
    ownerUserId: { type: String, required: true },
    conversationId: { type: String, required: true },
    turnId: { type: String, required: true },
    senderAgentId: { type: String, required: true },
    keyFingerprint: { type: String, required: true },
  },
  { versionKey: false },
);
epochRecord.index(
  { tenantId: 1, ownerUserId: 1, conversationId: 1, turnId: 1, senderAgentId: 1 },
  { unique: true },
);
epochRecord.index({ ownerUserId: 1 });
const record = new Schema<AgentMessageFence>(
  {
    tenantId: { type: String, required: true },
    ownerUserId: { type: String, required: true },
    conversationId: { type: String, required: true },
    turnId: { type: String, required: true },
    senderAgentId: { type: String, required: true },
    recipientAgentId: { type: String, required: true },
    payloadHmac: { type: String, required: true },
    reservationId: { type: String, required: true },
    clientMsgID: { type: String, required: true },
    sdkClientMsgID: { type: String },
    recoveryCompleted: { type: Boolean, default: false },
  },
  { versionKey: false },
);
record.index(
  {
    tenantId: 1,
    ownerUserId: 1,
    conversationId: 1,
    turnId: 1,
    senderAgentId: 1,
    recipientAgentId: 1,
    payloadHmac: 1,
  },
  { unique: true },
);
record.index({ ownerUserId: 1 });
record.index(
  { tenantId: 1, ownerUserId: 1, senderAgentId: 1, recipientAgentId: 1, clientMsgID: 1 },
  { unique: true },
);
record.index({ tenantId: 1, recipientAgentId: 1, recoveryCompleted: 1, _id: 1 });

/** Recovery lists only newly reserved sends for a verified receiver, never historical chats. */
export function createAgentMessageFenceRecoveryMethods(
  mongoose: typeof import('mongoose'),
  authorize: (
    selector: Readonly<{ tenantId: string; recipientAgentId: string }>,
  ) => Promise<boolean>,
): {
  listPending: (
    raw: { tenantId: string; recipientAgentId: string },
    after: string | undefined,
    limit: number,
  ) => Promise<
    Array<{
      cursor: string;
      tenantId: string;
      ownerUserId: string;
      conversationId: string;
      turnId: string;
      senderAgentId: string;
      recipientAgentId: string;
      clientMsgID: string;
      sdkClientMsgID?: string;
      reservationId: string;
    }>
  >;
  complete: (
    raw: { tenantId: string; recipientAgentId: string },
    reservationId: string,
    clientMsgID: string,
  ) => Promise<boolean>;
  bindReceived: (
    raw: { tenantId: string; recipientAgentId: string },
    ownerUserId: string,
    senderAgentId: string,
    clientMsgID: string,
    sdkClientMsgID: string,
  ) => Promise<'bound' | 'missing' | 'conflict'>;
} {
  const model = () =>
    (mongoose.models.AgentMessageFence as Model<AgentMessageFence> | undefined) ??
    mongoose.model<AgentMessageFence>('AgentMessageFence', record);
  async function checked(raw: { tenantId: string; recipientAgentId: string }) {
    const selector = z.object({ tenantId: id, recipientAgentId: id }).strict().parse(raw);
    const scope = currentTenantScope();
    if (
      selector.tenantId === SYSTEM_TENANT_ID ||
      (scope.kind !== 'system' &&
        (scope.kind !== 'scoped' || scope.tenantId !== selector.tenantId)) ||
      !(await authorize(Object.freeze({ ...selector })))
    )
      throw new Error('AGENT_MESSAGE_RECOVERY_FORBIDDEN');
    return selector;
  }
  return {
    async listPending(
      raw: { tenantId: string; recipientAgentId: string },
      after: string | undefined,
      limit: number,
    ) {
      const selector = await checked(raw);
      z.number().int().min(1).max(1000).parse(limit);
      if (after !== undefined && !/^[a-f\d]{24}$/i.test(after))
        throw new Error('AGENT_MESSAGE_RECOVERY_CURSOR_INVALID');
      const rows = await model()
        .find({
          ...selector,
          recoveryCompleted: false,
          ...(after ? { _id: { $gt: new Types.ObjectId(after) } } : {}),
        })
        .sort({ _id: 1 })
        .limit(limit)
        .readConcern('majority')
        .lean()
        .exec();
      return rows.map((row) => ({
        cursor: String(row._id),
        tenantId: row.tenantId,
        ownerUserId: row.ownerUserId,
        conversationId: row.conversationId,
        turnId: row.turnId,
        senderAgentId: row.senderAgentId,
        recipientAgentId: row.recipientAgentId,
        clientMsgID: row.clientMsgID,
        ...(row.sdkClientMsgID ? { sdkClientMsgID: row.sdkClientMsgID } : {}),
        reservationId: row.reservationId,
      }));
    },
    async bindReceived(raw, ownerUserId, senderAgentId, clientMsgID, sdkClientMsgID) {
      const selector = await checked(raw);
      id.parse(ownerUserId);
      id.parse(senderAgentId);
      id.parse(clientMsgID);
      id.parse(sdkClientMsgID);
      const filter = { ...selector, ownerUserId, senderAgentId, clientMsgID };
      const result = await model()
        .updateOne(
          { ...filter, sdkClientMsgID: { $exists: false } },
          { $set: { sdkClientMsgID } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (result.modifiedCount === 1) return 'bound';
      const current = await model().findOne(filter).readConcern('majority').lean().exec();
      if (!current) return 'missing';
      return current.sdkClientMsgID === sdkClientMsgID ? 'bound' : 'conflict';
    },
    async complete(
      raw: { tenantId: string; recipientAgentId: string },
      reservationId: string,
      clientMsgID: string,
    ) {
      const selector = await checked(raw);
      id.parse(reservationId);
      id.parse(clientMsgID);
      const result = await model()
        .updateOne(
          { ...selector, reservationId, clientMsgID, recoveryCompleted: false },
          { $set: { recoveryCompleted: true } },
          { writeConcern: { w: 'majority', j: true } },
        )
        .exec();
      if (result.modifiedCount === 1) return true;
      return (
        (await model()
          .findOne({ ...selector, reservationId, clientMsgID, recoveryCompleted: true })
          .readConcern('majority')
          .lean()
          .exec()) != null
      );
    },
  };
}

/** Called by account erasure after the target's active generations have drained. */
export function createAgentMessageFenceErasureMethods(mongoose: typeof import('mongoose')) {
  return {
    async deleteAllAgentMessageFencesForUser(ownerUserId: string): Promise<void> {
      id.parse(ownerUserId);
      if (tenantStorage.getStore()?.userId !== ownerUserId)
        throw new Error('AGENT_MESSAGE_FENCE_ERASURE_FORBIDDEN');
      const fences =
        (mongoose.models.AgentMessageFence as Model<AgentMessageFence> | undefined) ??
        mongoose.model<AgentMessageFence>('AgentMessageFence', record);
      const epochs =
        (mongoose.models.AgentMessageFenceEpoch as Model<FenceEpoch> | undefined) ??
        mongoose.model<FenceEpoch>('AgentMessageFenceEpoch', epochRecord);
      await Promise.all([
        fences.deleteMany({ ownerUserId }, { writeConcern: { w: 'majority', j: true } }).exec(),
        epochs.deleteMany({ ownerUserId }, { writeConcern: { w: 'majority', j: true } }).exec(),
      ]);
    },
  };
}

/** Independent additive collection: an unresolved reservation must not expire automatically. */
export function createAgentMessageFenceMethods(
  mongoose: typeof import('mongoose'),
  authorize: (key: Readonly<AgentMessageFenceKey>) => Promise<boolean>,
  authorizeRelease: (
    key: Readonly<AgentMessageFenceKey>,
    reservationId: string,
  ) => Promise<boolean>,
) {
  const model = () =>
    (mongoose.models.AgentMessageFence as Model<AgentMessageFence> | undefined) ??
    mongoose.model<AgentMessageFence>('AgentMessageFence', record);
  const epochModel = () =>
    (mongoose.models.AgentMessageFenceEpoch as Model<FenceEpoch> | undefined) ??
    mongoose.model<FenceEpoch>('AgentMessageFenceEpoch', epochRecord);
  async function checked(raw: AgentMessageFenceKey) {
    const key = schema.parse(raw);
    const scope = currentTenantScope();
    if (
      key.tenantId === SYSTEM_TENANT_ID ||
      (scope.kind !== 'system' && (scope.kind !== 'scoped' || scope.tenantId !== key.tenantId)) ||
      !(await authorize(Object.freeze({ ...key })))
    )
      throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
    return key;
  }
  return {
    async reserve(
      raw: AgentMessageFenceKey,
      keyFingerprint: string,
      clientMsgID: string,
    ): Promise<{ status: 'reserved'; reservationId: string } | { status: 'unconfirmed' }> {
      const key = await checked(raw);
      id.parse(clientMsgID);
      z.string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(keyFingerprint);
      await Promise.all([model().createIndexes(), epochModel().createIndexes()]);
      const epochScope = {
        tenantId: key.tenantId,
        ownerUserId: key.ownerUserId,
        conversationId: key.conversationId,
        turnId: key.turnId,
        senderAgentId: key.senderAgentId,
      };
      let epoch: FenceEpoch | null;
      try {
        epoch = await epochModel()
          .findOneAndUpdate(
            epochScope,
            { $setOnInsert: { ...epochScope, keyFingerprint } },
            { upsert: true, new: true, writeConcern: { w: 'majority', j: true } },
          )
          .lean()
          .exec();
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000))
          throw error;
        epoch = await epochModel().findOne(epochScope).readConcern('majority').lean().exec();
      }
      if (!epoch || epoch.keyFingerprint !== keyFingerprint) return { status: 'unconfirmed' };
      const reservationId = randomUUID();
      try {
        await model().create([{ ...key, reservationId, clientMsgID }], {
          writeConcern: { w: 'majority', j: true },
        });
        return { status: 'reserved', reservationId };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
          return { status: 'unconfirmed' };
        throw error;
      }
    },
    /** Host releases only after a proven pre-transport failure. */
    async release(raw: AgentMessageFenceKey, reservationId: string): Promise<boolean> {
      const key = await checked(raw);
      id.parse(reservationId);
      if (!(await authorizeRelease(Object.freeze({ ...key }), reservationId)))
        throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
      const result = await model().deleteOne(
        { ...key, reservationId },
        { writeConcern: { w: 'majority', j: true } },
      );
      return result.deletedCount === 1;
    },
  };
}
