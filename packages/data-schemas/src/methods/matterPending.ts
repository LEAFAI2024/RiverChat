import { z } from 'zod';
import { Schema } from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import { currentTenantScope } from '~/tenant/policy';

const hasForbiddenIdentifierCharacters = (value: string) =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return /\s/u.test(character) || code <= 0x1f || code === 0x7f;
  });
const id: z.ZodEffects<z.ZodString, string, string> = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !hasForbiddenIdentifierCharacters(value));
export type MatterPendingInput = {
  tenantId: string;
  actorId: string;
  conversationId: string;
  sourceMessageId: string;
  responseMessageId: string;
  sourceInstance: string;
  sourceProjectId: string;
  target: 'personal' | 'project';
  policy: { minimumScore: number; segmentIdleTimeoutHours: number };
  observation?: {
    kind: 'intent';
    title: string;
    intentSummary: string;
    metaScore: number;
    importanceScore: number;
    boundary: 'continue' | 'topic_change' | 'complete';
  };
  observations?: MatterPendingObservation[];
};
type MatterPendingObservation = NonNullable<MatterPendingInput['observation']>;
type MatterPendingIdentityInput = { tenantId: string; actorId: string; pendingId: string };
type MatterPendingFailureInput = MatterPendingIdentityInput & {
  failureCode?: 'OBSERVATION_INVALID' | 'OBSERVATION_UNAVAILABLE';
};
type MatterPendingReadyInput = MatterPendingIdentityInput & {
  sourceRevision: string;
  captureDigest: string;
};
type MatterPendingCompleteInput = MatterPendingIdentityInput & { sourceRevision: string };
type MatterPendingListingInput = {
  tenantId: string;
  actorId: string;
  limit: number;
  state: 'awaiting' | 'ready';
};
type MatterPendingMessagesInput = Pick<
  MatterPendingInput,
  'tenantId' | 'actorId' | 'conversationId' | 'sourceMessageId' | 'responseMessageId'
>;

const observationSchema = z
  .object({
    kind: z.literal('intent'),
    title: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .regex(/^[\x20-\x7e]+$/u),
    intentSummary: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((value) => /^[\x20-\x7e]+$/u.test(value) && value.split(/\s+/u).length <= 20),
    metaScore: z.number().int().min(1).max(5),
    importanceScore: z.number().int().min(1).max(5),
    boundary: z.enum(['continue', 'topic_change', 'complete']),
  })
  .strict();
const admission: z.ZodType<MatterPendingInput> = z
  .object({
    tenantId: id,
    actorId: id,
    conversationId: id,
    sourceMessageId: id,
    responseMessageId: id,
    sourceInstance: id,
    sourceProjectId: id,
    target: z.enum(['personal', 'project']),
    policy: z
      .object({
        minimumScore: z.number().int().min(1).max(5),
        segmentIdleTimeoutHours: z.number().int().min(1).max(720),
      })
      .strict(),
    observation: observationSchema.optional(),
    observations: z.array(observationSchema).min(1).max(10).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.sourceMessageId !== v.responseMessageId &&
      (((v.observations?.length ?? 0) > 0 && v.observation === undefined) ||
        (v.observations === undefined && v.observation !== undefined)),
  );
const identity: z.ZodObject<
  { tenantId: typeof id; actorId: typeof id; pendingId: z.ZodString },
  'strict'
> = z.object({ tenantId: id, actorId: id, pendingId: z.string().uuid() }).strict();
const ready: z.ZodType<MatterPendingReadyInput> = identity
  .extend({
    sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
    captureDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const complete: z.ZodType<MatterPendingCompleteInput> = identity
  .extend({ sourceRevision: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const listing: z.ZodType<MatterPendingListingInput> = z
  .object({
    tenantId: id,
    actorId: id,
    limit: z.number().int().min(1).max(100),
    state: z.enum(['awaiting', 'ready']),
  })
  .strict();
const messagesInput: z.ZodType<MatterPendingMessagesInput> = z
  .object({
    tenantId: id,
    actorId: id,
    conversationId: id,
    sourceMessageId: id,
    responseMessageId: id,
  })
  .strict()
  .refine((v) => v.sourceMessageId !== v.responseMessageId);
export interface MatterPendingRecord extends Omit<MatterPendingInput, 'observation' | 'policy'> {
  policy?: { minimumScore: number; segmentIdleTimeoutHours?: number };
  observation?: MatterPendingObservation;
  observations?: MatterPendingObservation[];
  /** True only when a completed pre-observation record carries its former proof. */
  legacyCompletionProofValid?: boolean;
  signalDigest?: string;
  proofCallId?: string;
  proofDigest?: string;
  toolCallIds?: string[];
  pendingId: string;
  state: 'awaiting' | 'ready' | 'completed' | 'failed';
  failureCode?: 'OBSERVATION_INVALID' | 'OBSERVATION_UNAVAILABLE';
  sourceRevision?: string;
  captureDigest?: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface MatterCaptureMessage {
  tenantId: string;
  user: string;
  messageId: string;
  conversationId: string;
  parentMessageId?: string;
  text?: string;
  privacyRevision?: string;
  isCreatedByUser: boolean;
  isUserSubmitted?: boolean;
  isTemporary?: boolean;
  unfinished?: boolean;
  error?: boolean;
  socialDelivery?: unknown;
  content?: unknown[];
  sender?: string;
  socialSource?: { kind?: string; agentId?: string } | null;
  createdAt: Date;
}
export interface MatterCaptureMessages {
  source: MatterCaptureMessage;
  response: MatterCaptureMessage;
}
export interface MatterPendingMethods {
  getMatterSource(input: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    messageId: string;
  }): Promise<MatterCaptureMessage | null>;
  getMatterCaptureMessages(
    input: z.infer<typeof messagesInput>,
  ): Promise<MatterCaptureMessages | null>;
  enqueueMatterPending(input: MatterPendingInput): Promise<MatterPendingRecord>;
  getMatterPending(input: MatterPendingIdentityInput): Promise<MatterPendingRecord | null>;
  markMatterPendingReady(input: z.infer<typeof ready>): Promise<MatterPendingRecord>;
  listRecoverableMatterPending(input: z.infer<typeof listing>): Promise<MatterPendingRecord[]>;
  completeMatterPending(input: z.infer<typeof complete>): Promise<MatterPendingRecord>;
  deferMatterPending(input: z.infer<typeof identity>): Promise<MatterPendingRecord>;
  failMatterPending(input: MatterPendingFailureInput): Promise<MatterPendingRecord>;
}
export class MatterPendingConflictError extends Error {
  constructor() {
    super('MATTER_PENDING_CONFLICT');
    this.name = 'MatterPendingConflictError';
  }
}
const identifier = { type: String, required: true, maxlength: 256 };
const schema = new Schema(
  {
    pendingId: { ...identifier, match: /^[a-f\d-]{36}$/ },
    tenantId: identifier,
    actorId: identifier,
    conversationId: identifier,
    sourceMessageId: identifier,
    responseMessageId: identifier,
    sourceInstance: identifier,
    sourceProjectId: identifier,
    target: { type: String, required: true, enum: ['personal', 'project'] },
    policy: {
      minimumScore: { type: Number, required: true, min: 1, max: 5, validate: Number.isInteger },
      segmentIdleTimeoutHours: { type: Number, min: 1, max: 720, validate: Number.isInteger },
    },
    observation: {
      kind: { type: String, required: true, enum: ['intent'] },
      title: { type: String, required: true, maxlength: 255, match: /^[\x20-\x7e]+$/ },
      intentSummary: { type: String, required: true, maxlength: 160, match: /^[\x20-\x7e]+$/ },
      metaScore: { type: Number, min: 1, max: 5, validate: Number.isInteger },
      importanceScore: { type: Number, min: 1, max: 5, validate: Number.isInteger },
      score: { type: Number, min: 1, max: 5, validate: Number.isInteger },
      boundary: { type: String, required: true, enum: ['continue', 'topic_change', 'complete'] },
    },
    observations: [
      {
        kind: { type: String, required: true, enum: ['intent'] },
        title: { type: String, required: true, maxlength: 255, match: /^[\x20-\x7e]+$/ },
        intentSummary: {
          type: String,
          required: true,
          maxlength: 160,
          match: /^[\x20-\x7e]+$/,
        },
        metaScore: { type: Number, required: true, min: 1, max: 5, validate: Number.isInteger },
        importanceScore: {
          type: Number,
          required: true,
          min: 1,
          max: 5,
          validate: Number.isInteger,
        },
        boundary: { type: String, required: true, enum: ['continue', 'topic_change', 'complete'] },
      },
    ],
    state: { type: String, required: true, enum: ['awaiting', 'ready', 'completed', 'failed'] },
    failureCode: { type: String, enum: ['OBSERVATION_INVALID', 'OBSERVATION_UNAVAILABLE'] },
    sourceRevision: { type: String, match: /^[a-f0-9]{64}$/ },
    captureDigest: { type: String, match: /^[a-f0-9]{64}$/ },
    // Read-only compatibility for completed records written by the former signal flow.
    signalDigest: { type: String, match: /^[a-f0-9]{64}$/ },
    proofCallId: identifier,
    proofDigest: { type: String, match: /^[a-f0-9]{64}$/ },
    toolCallIds: [{ type: String, maxlength: 256 }],
  },
  { collection: 'leaf_matter_pending', timestamps: true, strict: 'throw', versionKey: false },
);
schema.index(
  { tenantId: 1, actorId: 1, conversationId: 1, sourceMessageId: 1, responseMessageId: 1 },
  { unique: true },
);
schema.index({ tenantId: 1, actorId: 1, pendingId: 1 }, { unique: true });
schema.index({ tenantId: 1, actorId: 1, state: 1, updatedAt: 1, pendingId: 1 });
applyTenantIsolation(schema);
function tenant(tenantId: string): void {
  const scope = currentTenantScope();
  if (scope.kind === 'scoped' && scope.tenantId !== tenantId)
    throw new Error('MATTER_PENDING_TENANT_MISMATCH');
}
function observationsFor(row: Pick<MatterPendingRecord, 'observation' | 'observations'>) {
  if (row.observations?.length) return row.observations;
  return row.observation ? [row.observation] : [];
}
function comparableObservations(observations: MatterPendingObservation[]) {
  return JSON.stringify(
    observations.map(({ kind, title, intentSummary, metaScore, importanceScore, boundary }) => ({
      kind,
      title,
      intentSummary,
      metaScore,
      importanceScore,
      boundary,
    })),
  );
}
function publicObservation(observation: MatterPendingObservation) {
  return {
    kind: observation.kind,
    title: observation.title,
    intentSummary: observation.intentSummary,
    metaScore: observation.metaScore,
    importanceScore: observation.importanceScore,
    boundary: observation.boundary,
  };
}
function view(row: MatterPendingRecord): MatterPendingRecord {
  const legacyProof = row as MatterPendingRecord & {
    signalDigest?: string;
    proofCallId?: string;
    proofDigest?: string;
    toolCallIds?: string[];
  };
  const legacyCompletionProofValid =
    row.state === 'completed' &&
    /^[a-f0-9]{64}$/.test(row.sourceRevision ?? '') &&
    /^[a-f0-9]{64}$/.test(legacyProof.signalDigest ?? '') &&
    /^[a-f0-9]{64}$/.test(legacyProof.proofDigest ?? '') &&
    legacyProof.proofDigest === legacyProof.signalDigest &&
    typeof legacyProof.proofCallId === 'string' &&
    legacyProof.proofCallId.length > 0 &&
    legacyProof.toolCallIds?.length === 1 &&
    legacyProof.toolCallIds[0] === legacyProof.proofCallId;
  return {
    pendingId: row.pendingId,
    tenantId: row.tenantId,
    actorId: row.actorId,
    conversationId: row.conversationId,
    sourceMessageId: row.sourceMessageId,
    responseMessageId: row.responseMessageId,
    sourceInstance: row.sourceInstance,
    sourceProjectId: row.sourceProjectId,
    target: row.target,
    ...(row.policy ? { policy: { ...row.policy } } : {}),
    ...(row.observation &&
    Number.isInteger(row.observation.metaScore) &&
    Number.isInteger(row.observation.importanceScore)
      ? { observation: publicObservation(row.observation) }
      : {}),
    ...(row.observations?.length
      ? {
          observations: row.observations
            .filter(
              (item) => Number.isInteger(item.metaScore) && Number.isInteger(item.importanceScore),
            )
            .map(publicObservation),
        }
      : {}),
    ...(legacyCompletionProofValid ? { legacyCompletionProofValid: true } : {}),
    state: row.state,
    ...(row.failureCode && { failureCode: row.failureCode }),
    ...(row.sourceRevision !== undefined ? { sourceRevision: row.sourceRevision } : {}),
    ...(row.captureDigest !== undefined ? { captureDigest: row.captureDigest } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
/** Server-only metadata; host must verify source, scope, live authorization and service receipt. */
export function createMatterPendingMethods(
  mongoose: typeof import('mongoose'),
): MatterPendingMethods {
  const model = (): Model<MatterPendingRecord> =>
    (mongoose.models.MatterPending as Model<MatterPendingRecord> | undefined) ??
    mongoose.model<MatterPendingRecord>('MatterPending', schema);
  let indexReady: Promise<unknown> | undefined;
  const ensureIndexes = async (Model: Model<MatterPendingRecord>) => {
    if (!indexReady)
      indexReady = Model.createIndexes().catch((error: unknown) => {
        indexReady = undefined;
        throw error;
      });
    await indexReady;
  };
  const key = (v: MatterPendingInput) => ({
    tenantId: v.tenantId,
    actorId: v.actorId,
    conversationId: v.conversationId,
    sourceMessageId: v.sourceMessageId,
    responseMessageId: v.responseMessageId,
  });
  const byId = (v: { tenantId: string; actorId: string; pendingId: string }) => ({
    tenantId: v.tenantId,
    actorId: v.actorId,
    pendingId: v.pendingId,
  });
  return {
    async getMatterPending(raw) {
      const input = identity.parse(raw);
      tenant(input.tenantId);
      const row = await model().findOne(byId(input)).lean<MatterPendingRecord>();
      return row ? view(row) : null;
    },
    async getMatterSource(raw) {
      const input = z
        .object({ tenantId: id, actorId: id, conversationId: id, messageId: id })
        .strict()
        .parse(raw);
      tenant(input.tenantId);
      const Message = mongoose.models.Message;
      if (!Message) throw new Error('MATTER_MESSAGE_MODEL_UNAVAILABLE');
      const row = await Message.findOne({
        tenantId: input.tenantId,
        user: input.actorId,
        conversationId: input.conversationId,
        messageId: input.messageId,
        isCreatedByUser: true,
        isTemporary: { $ne: true },
        $or: [
          { expiredAt: { $exists: false } },
          { expiredAt: null },
          { expiredAt: { $gt: new Date() } },
        ],
      })
        .select(
          '-_id tenantId user messageId conversationId text privacyRevision isCreatedByUser isTemporary unfinished error createdAt sender socialSource socialDelivery',
        )
        .lean<MatterCaptureMessage | null>();
      if (
        !row ||
        row.isCreatedByUser !== true ||
        row.unfinished === true ||
        row.error === true ||
        typeof row.text !== 'string'
      )
        return null;
      return row;
    },
    async getMatterCaptureMessages(raw) {
      const input = messagesInput.parse(raw);
      tenant(input.tenantId);
      const Message = mongoose.models.Message;
      if (!Message) throw new Error('MATTER_MESSAGE_MODEL_UNAVAILABLE');
      const rows = await Message.find({
        tenantId: input.tenantId,
        user: input.actorId,
        conversationId: input.conversationId,
        messageId: { $in: [input.sourceMessageId, input.responseMessageId] },
        isTemporary: { $ne: true },
        $or: [
          { expiredAt: { $exists: false } },
          { expiredAt: null },
          { expiredAt: { $gt: new Date() } },
        ],
      })
        .select(
          '-_id tenantId user messageId conversationId parentMessageId text privacyRevision isCreatedByUser isUserSubmitted isTemporary unfinished error content createdAt sender socialSource socialDelivery',
        )
        .lean<MatterCaptureMessage[]>();
      if (rows.length !== 2) return null;
      const source = rows.find((v) => v.messageId === input.sourceMessageId);
      const response = rows.find((v) => v.messageId === input.responseMessageId);
      if (
        !source ||
        !response ||
        source.isCreatedByUser !== true ||
        response.isCreatedByUser !== false ||
        response.isUserSubmitted === true ||
        response.parentMessageId !== source.messageId ||
        source.unfinished === true ||
        response.unfinished === true ||
        source.error === true ||
        response.error === true ||
        typeof source.text !== 'string' ||
        !Array.isArray(response.content)
      )
        return null;
      return { source, response };
    },
    async enqueueMatterPending(raw) {
      const input = admission.parse(raw);
      tenant(input.tenantId);
      const Model = model();
      await ensureIndexes(Model);
      try {
        await Model.updateOne(
          key(input),
          { $setOnInsert: { ...input, pendingId: randomUUID(), state: 'awaiting' } },
          { upsert: true, runValidators: true },
        );
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000))
          throw error;
      }
      const row = await Model.findOne(key(input)).lean<MatterPendingRecord>();
      if (
        !row ||
        row.sourceInstance !== input.sourceInstance ||
        row.sourceProjectId !== input.sourceProjectId ||
        row.target !== input.target ||
        (row.state !== 'completed' &&
          comparableObservations(observationsFor(row)) !==
            comparableObservations(input.observations ?? [input.observation!]))
      )
        throw new MatterPendingConflictError();
      return view(row);
    },
    async markMatterPendingReady(raw) {
      const input = ready.parse(raw);
      tenant(input.tenantId);
      const Model = model();
      const row = await Model.findOneAndUpdate(
        {
          ...byId(input),
          state: 'awaiting',
        },
        {
          $set: {
            state: 'ready',
            sourceRevision: input.sourceRevision,
            captureDigest: input.captureDigest,
          },
        },
        { new: true, runValidators: true },
      ).lean<MatterPendingRecord>();
      if (row) return view(row);
      const prior = await Model.findOne(byId(input)).lean<MatterPendingRecord>();
      if (
        !prior ||
        prior.state === 'awaiting' ||
        prior.sourceRevision !== input.sourceRevision ||
        prior.captureDigest !== input.captureDigest
      )
        throw new MatterPendingConflictError();
      return view(prior);
    },
    async listRecoverableMatterPending(raw) {
      const input = listing.parse(raw);
      tenant(input.tenantId);
      const rows = await model()
        .find({
          tenantId: input.tenantId,
          actorId: input.actorId,
          state: input.state,
          $or: [
            {
              'observation.metaScore': { $exists: true },
              'observation.importanceScore': { $exists: true },
            },
            {
              'observations.0.metaScore': { $exists: true },
              'observations.0.importanceScore': { $exists: true },
            },
          ],
          policy: { $exists: true },
        })
        .sort({ updatedAt: 1, pendingId: 1 })
        .limit(input.limit)
        .lean<MatterPendingRecord[]>();
      return rows.map(view);
    },
    async deferMatterPending(raw) {
      const input = identity.parse(raw);
      tenant(input.tenantId);
      const row = await model()
        .findOneAndUpdate(
          { ...byId(input), state: { $in: ['awaiting', 'ready'] } },
          { $currentDate: { updatedAt: true } },
          { new: true },
        )
        .lean<MatterPendingRecord>();
      if (!row) throw new MatterPendingConflictError();
      return view(row);
    },
    async failMatterPending(raw) {
      const input = identity
        .extend({
          failureCode: z
            .enum(['OBSERVATION_INVALID', 'OBSERVATION_UNAVAILABLE'])
            .default('OBSERVATION_INVALID'),
        })
        .parse(raw);
      tenant(input.tenantId);
      const Model = model();
      const row = await Model.findOneAndUpdate(
        { ...byId(input), state: { $in: ['awaiting', 'ready'] } },
        { $set: { state: 'failed', failureCode: input.failureCode } },
        { new: true, runValidators: true },
      ).lean<MatterPendingRecord>();
      if (row) return view(row);
      const prior = await Model.findOne(byId(input)).lean<MatterPendingRecord>();
      if (!prior || prior.state !== 'failed' || prior.failureCode !== input.failureCode)
        throw new MatterPendingConflictError();
      return view(prior);
    },
    async completeMatterPending(raw) {
      const input = complete.parse(raw);
      tenant(input.tenantId);
      const Model = model();
      const row = await Model.findOneAndUpdate(
        { ...byId(input), state: 'ready', sourceRevision: input.sourceRevision },
        { $set: { state: 'completed' }, $unset: { observation: 1, observations: 1 } },
        // Completion is guarded by the ready-state and source-revision CAS above;
        // update validators would incorrectly require the intentionally scrubbed observation.
        { new: true },
      ).lean<MatterPendingRecord>();
      if (row) return view(row);
      const prior = await Model.findOne(byId(input)).lean<MatterPendingRecord>();
      if (!prior || prior.state !== 'completed' || prior.sourceRevision !== input.sourceRevision)
        throw new MatterPendingConflictError();
      return view(prior);
    },
  };
}
