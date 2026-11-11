import { createHash, randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import type {
  MemoryCoreCaptureRecord,
  MemoryCoreCaptureSources,
  MemoryCoreOwnerRecord,
  MemoryCoreSourceInput,
  MemoryCoreMethods,
  MemoryCoreOwner,
  MemoryCoreSourceValidation,
  MemoryCoreScopeValidation,
} from '~/types/memorycore';
import { createMemoryCoreCaptureModel, createMemoryCoreOwnerModel } from '~/models/memorycore';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';
import { withPrivateEmailMemoryLock } from './privateEmailMemoryLock';
import { createMemoryCoreBudgetModel } from '~/models/memorycore';

interface SourceRow {
  conversationId: string;
  isCreatedByUser: boolean;
  messageId: string;
  text?: string;
  content?: unknown[];
  parentMessageId?: string;
  createdAt: Date;
  updatedAt: Date;
  privacyRevision?: string;
  privateText?: string;
}

function requireString(value: string): void {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error('MEMORYCORE_INVALID_ARGUMENT');
  }
}

function ownerPredicate(owner: MemoryCoreOwner) {
  requireString(owner.userId);
  requireString(owner.deploymentId);
  if (owner.tenantId !== undefined) {
    requireString(owner.tenantId);
    if (owner.tenantId === SYSTEM_TENANT_ID) {
      throw new Error('MEMORYCORE_INVALID_OWNER');
    }
  }
  const ambient = tenantStorage.getStore();
  if (
    (ambient?.userId !== undefined && ambient.userId !== owner.userId) ||
    (ambient?.tenantId !== undefined &&
      ambient.tenantId !== SYSTEM_TENANT_ID &&
      ambient.tenantId !== owner.tenantId)
  ) {
    throw new Error('MEMORYCORE_OWNER_MISMATCH');
  }
  return {
    userId: owner.userId,
    deploymentId: owner.deploymentId,
    tenantId: owner.tenantId === undefined ? { $exists: false as const } : owner.tenantId,
  };
}

function digest(value: object): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function namespace(owner: MemoryCoreOwner, generation: string): string {
  return digest([owner.deploymentId, owner.tenantId ?? null, owner.userId, generation]);
}

function sourceText(row: SourceRow): string | null {
  if (row.content?.length) {
    const texts: string[] = [];
    for (const part of row.content) {
      if (typeof part !== 'object' || part === null || !('type' in part) || part.type !== 'text') {
        continue;
      }
      if (!('text' in part) || typeof part.text !== 'string') {
        return null;
      }
      texts.push(part.text);
    }
    const text = texts.join('\n');
    return text.trim() ? text : null;
  }
  return typeof row.text === 'string' && row.text.trim() ? row.text : null;
}

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 11000;
}

/**
 * Uses standalone-compatible CAS and checks persisted generation before and after each operation.
 * Rotation can leave inert old-generation rows; it does not claim deletion of external data.
 * Callers authenticate owners, enforce consent, and revalidate sources around external I/O.
 */
export function createMemoryCoreMethods(mongoose: typeof import('mongoose')): MemoryCoreMethods {
  const Owner = createMemoryCoreOwnerModel(mongoose);
  const Capture = createMemoryCoreCaptureModel(mongoose);
  const Budget = createMemoryCoreBudgetModel(mongoose);

  function ownerRecord(row: MemoryCoreOwnerRecord): MemoryCoreOwnerRecord {
    return {
      userId: row.userId,
      deploymentId: row.deploymentId,
      ...(row.tenantId === undefined ? {} : { tenantId: row.tenantId }),
      generation: row.generation,
      namespace: row.namespace,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function captureRecord(
    row: Omit<MemoryCoreCaptureRecord, 'id'> & { _id: Types.ObjectId },
  ): MemoryCoreCaptureRecord {
    return {
      userId: row.userId,
      deploymentId: row.deploymentId,
      ...(row.tenantId === undefined ? {} : { tenantId: row.tenantId }),
      generation: row.generation,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      id: row._id.toString(),
      conversationId: row.conversationId,
      userMessageId: row.userMessageId,
      responseMessageId: row.responseMessageId,
      contentHash: row.contentHash,
      idempotencyKey: row.idempotencyKey,
      state: row.state,
      attempts: row.attempts,
      ...(row.leaseToken === undefined ? {} : { leaseToken: row.leaseToken }),
      ...(row.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: row.leaseExpiresAt }),
      ...(row.retryAt === undefined ? {} : { retryAt: row.retryAt }),
      ...(row.errorCode === undefined ? {} : { errorCode: row.errorCode }),
      ...(row.reconciledAt === undefined ? {} : { reconciledAt: row.reconciledAt }),
      ...(row.reconciliationRef === undefined ? {} : { reconciliationRef: row.reconciliationRef }),
    };
  }

  async function inGeneration<T>(
    owner: MemoryCoreOwner,
    generation: string,
    stale: T,
    operation: () => Promise<T>,
  ): Promise<T> {
    const filter = ownerPredicate(owner);
    requireString(generation);
    if (!(await Owner.exists({ ...filter, generation }))) {
      return stale;
    }
    const result = await operation();
    return (await Owner.exists({ ...filter, generation })) ? result : stale;
  }

  async function validateSourcesBatch(
    owner: MemoryCoreOwner,
    inputs: MemoryCoreSourceInput[],
  ): Promise<MemoryCoreSourceValidation[]> {
    if (inputs.length === 0) {
      return [];
    }
    for (const input of inputs) {
      requireString(input.conversationId);
      requireString(input.userMessageId);
      requireString(input.responseMessageId);
    }
    const tenantId = ownerPredicate(owner).tenantId;
    const now = new Date();
    const eligible = {
      user: owner.userId,
      tenantId,
      isTemporary: { $ne: true },
      $or: [{ expiredAt: { $exists: false } }, { expiredAt: null }, { expiredAt: { $gt: now } }],
    };
    const conversationIds = [...new Set(inputs.map((input) => input.conversationId))];
    const projection =
      'conversationId messageId isCreatedByUser parentMessageId text content createdAt updatedAt privacyRevision +privateText';
    const rows = await mongoose.models.Message.find({
      ...eligible,
      unfinished: { $ne: true },
      error: { $ne: true },
      $and: [
        {
          $or: inputs.flatMap((input) => [
            {
              conversationId: input.conversationId,
              messageId: input.userMessageId,
              isCreatedByUser: true,
            },
            {
              conversationId: input.conversationId,
              messageId: input.responseMessageId,
              isCreatedByUser: false,
              parentMessageId: input.userMessageId,
            },
          ]),
        },
      ],
    })
      .select(projection)
      .limit(inputs.length * 2 + 1)
      .lean<SourceRow[]>();
    // Email marks the conversation before releasing mail. Check after reading messages
    // so a capture racing the mark cannot accept a newer reply from a protected conversation.
    const conversations = await mongoose.models.Conversation.find({
      ...eligible,
      conversationId: { $in: conversationIds },
    })
      .select('conversationId +privateEmailProtected')
      .limit(conversationIds.length + 1)
      .lean<{ conversationId: string; privateEmailProtected?: boolean }[]>();
    const protectedConversations = new Set<string>();
    const conversationCounts = new Map<string, number>();
    for (const row of conversations) {
      if (row.privateEmailProtected === true) protectedConversations.add(row.conversationId);
      conversationCounts.set(
        row.conversationId,
        (conversationCounts.get(row.conversationId) ?? 0) + 1,
      );
    }
    const messagesByRef = new Map<string, SourceRow>();
    const duplicates = new Set<string>();
    const key = (conversationId: string, messageId: string, user: boolean) =>
      JSON.stringify([conversationId, messageId, user]);
    for (const row of rows) {
      const ref = key(row.conversationId, row.messageId, row.isCreatedByUser);
      if (messagesByRef.has(ref)) {
        duplicates.add(ref);
      }
      messagesByRef.set(ref, row);
    }
    return inputs.map((input): MemoryCoreSourceValidation => {
      const { conversationId, userMessageId, responseMessageId } = input;
      const userRef = key(conversationId, userMessageId, true);
      const assistantRef = key(conversationId, responseMessageId, false);
      const user = messagesByRef.get(userRef);
      const assistant = messagesByRef.get(assistantRef);
      if (
        rows.length > inputs.length * 2 ||
        conversations.length > conversationIds.length ||
        conversationCounts.get(conversationId) !== 1 ||
        duplicates.has(userRef) ||
        duplicates.has(assistantRef) ||
        !user ||
        !assistant ||
        userMessageId === responseMessageId ||
        assistant.parentMessageId !== userMessageId
      ) {
        return { ok: false, code: 'SOURCE_UNAVAILABLE' };
      }
      if (protectedConversations.has(conversationId)) {
        return { ok: false, code: 'SOURCE_PRIVATE_EMAIL' };
      }
      if (
        user.privateText !== undefined ||
        user.privacyRevision !== undefined ||
        assistant.privateText !== undefined ||
        assistant.privacyRevision !== undefined
      ) {
        return { ok: false, code: 'SOURCE_PROTECTED' };
      }
      const userText = sourceText(user);
      const assistantText = sourceText(assistant);
      if (
        userText === null ||
        assistantText === null ||
        !validDate(user.createdAt) ||
        !validDate(user.updatedAt) ||
        !validDate(assistant.createdAt) ||
        !validDate(assistant.updatedAt)
      ) {
        return { ok: false, code: 'SOURCE_UNAVAILABLE' };
      }
      const messages: MemoryCoreCaptureSources['messages'] = [
        {
          messageId: userMessageId,
          role: 'user',
          text: userText,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
        {
          messageId: responseMessageId,
          role: 'assistant',
          text: assistantText,
          createdAt: assistant.createdAt,
          updatedAt: assistant.updatedAt,
        },
      ];
      const contentHash = digest({
        version: 1,
        conversationId,
        messages: messages.map(({ messageId, role, text, createdAt }) => ({
          messageId,
          role,
          text,
          createdAt,
        })),
        parents: [user.parentMessageId ?? null, assistant.parentMessageId],
        privacy: [user.privacyRevision ?? null, assistant.privacyRevision ?? null],
      });
      if (input.expectedContentHash !== undefined && input.expectedContentHash !== contentHash) {
        return { ok: false, code: 'SOURCE_VERSION_MISMATCH' };
      }
      return {
        ok: true,
        sources: { conversationId, userMessageId, responseMessageId, contentHash, messages },
      };
    });
  }

  async function validateSources(
    input: MemoryCoreSourceInput,
  ): Promise<MemoryCoreSourceValidation> {
    const [result] = await validateSourcesBatch(input.owner, [input]);
    return result;
  }

  async function readSources(
    input: MemoryCoreSourceInput,
  ): Promise<MemoryCoreCaptureSources | null> {
    const result = await validateSources(input);
    return result.ok ? result.sources : null;
  }

  async function validateScope({
    owner,
    generation,
    maxRecords,
  }: {
    owner: MemoryCoreOwner;
    generation: string;
    maxRecords: number;
  }): Promise<MemoryCoreScopeValidation> {
    // The source projection uses a Mongo limit of 2 * maxRecords + 1.
    if (!Number.isSafeInteger(maxRecords) || maxRecords <= 0 || maxRecords >= 1_073_741_823) {
      throw new Error('MEMORYCORE_INVALID_ARGUMENT');
    }
    return inGeneration<MemoryCoreScopeValidation>(
      owner,
      generation,
      { ok: false, code: 'STALE_GENERATION' },
      async () => {
        const records = await Capture.find({ ...ownerPredicate(owner), generation })
          .sort({ _id: 1 })
          .limit(maxRecords + 1)
          .select(
            'conversationId userMessageId responseMessageId contentHash state attempts errorCode',
          )
          .lean();
        if (records.length > maxRecords) {
          return { ok: false, code: 'SOURCE_VALIDATION_LIMIT_EXCEEDED' };
        }
        const results = await validateSourcesBatch(
          owner,
          records.map((record) => ({
            owner,
            generation,
            conversationId: record.conversationId,
            userMessageId: record.userMessageId,
            responseMessageId: record.responseMessageId,
            expectedContentHash: record.contentHash,
          })),
        );
        for (const [index, result] of results.entries()) {
          if (result.ok) continue;
          const record = records[index];
          // Only ignore rows known never to have reached the remote Memory service.
          if (
            result.code === 'SOURCE_PRIVATE_EMAIL' &&
            ((record.state === 'pending' && record.attempts === 0) ||
              (record.state === 'failed' &&
                record.attempts === 1 &&
                record.errorCode === 'MEMORY_SOURCE_PRIVATE_EMAIL_NOT_SENT'))
          )
            continue;
          return result;
        }
        return { ok: true };
      },
    );
  }

  return {
    async withMemoryCoreSourceLock({ owner, conversationId, operation }) {
      ownerPredicate(owner);
      requireString(conversationId);
      return withPrivateEmailMemoryLock(
        mongoose,
        { tenantId: owner.tenantId, userId: owner.userId, conversationId },
        operation,
      );
    },
    async reserveMemoryCoreBudget({ owner, turnId, maxCalls, tokenLimit }) {
      if (!owner || typeof owner !== 'object') {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      const filter = { ...ownerPredicate(owner), turnId };
      requireString(turnId);
      if (
        !Number.isSafeInteger(maxCalls) ||
        maxCalls <= 0 ||
        !Number.isSafeInteger(tokenLimit) ||
        tokenLimit <= 0
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      const tokens = Math.max(1, Math.floor(tokenLimit / maxCalls));
      await Budget.init();
      try {
        await Budget.updateOne(
          filter,
          {
            $setOnInsert: {
              userId: owner.userId,
              deploymentId: owner.deploymentId,
              ...(owner.tenantId === undefined ? {} : { tenantId: owner.tenantId }),
              turnId,
              maxCalls,
              tokenLimit,
              calls: 0,
              tokens: 0,
            },
          },
          { upsert: true },
        );
      } catch (error) {
        if (!isDuplicateKey(error)) {
          throw error;
        }
        // A concurrent first reservation inserted the unique owner/turn row.
      }
      const result = await Budget.updateOne(
        {
          ...filter,
          maxCalls,
          tokenLimit,
          calls: { $lt: maxCalls },
          tokens: { $lte: tokenLimit - tokens },
        },
        { $inc: { calls: 1, tokens } },
      );
      return result.modifiedCount === 1
        ? { ok: true, tokens }
        : { ok: false, code: 'MEMORY_TURN_BUDGET_REACHED' };
    },

    async listMemoryCorePendingOwners({ deploymentId, limit, afterId }) {
      requireString(deploymentId);
      const ambient = tenantStorage.getStore();
      if (
        ambient?.userId !== undefined ||
        (ambient?.tenantId !== undefined && ambient.tenantId !== SYSTEM_TENANT_ID)
      ) {
        throw new Error('MEMORYCORE_WORKER_CONTEXT_REQUIRED');
      }
      if (
        !Number.isSafeInteger(limit) ||
        limit <= 0 ||
        limit > 2_147_483_647 ||
        (afterId !== undefined && !mongoose.isObjectIdOrHexString(afterId))
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      const now = new Date();
      const rows = await Owner.aggregate<MemoryCoreOwnerRecord & { _id: Types.ObjectId }>([
        {
          $match: {
            deploymentId,
            ...(afterId === undefined
              ? {}
              : { _id: { $gt: new mongoose.Types.ObjectId(afterId) } }),
          },
        },
        { $sort: { _id: 1 } },
        {
          $lookup: {
            // eslint-disable-next-line no-restricted-syntax -- Collection name metadata only; the lookup explicitly scopes owner, tenant, deployment and generation.
            from: Capture.collection.name,
            let: {
              user: '$userId',
              tenant: '$tenantId',
              generation: '$generation',
              deployment: '$deploymentId',
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$userId', '$$user'] },
                      { $eq: ['$deploymentId', '$$deployment'] },
                      { $eq: ['$generation', '$$generation'] },
                      { $eq: [{ $type: '$tenantId' }, { $type: '$$tenant' }] },
                      { $eq: [{ $ifNull: ['$tenantId', null] }, { $ifNull: ['$$tenant', null] }] },
                    ],
                  },
                  $or: [
                    { state: 'pending' },
                    { state: 'claimed', leaseExpiresAt: { $lte: now } },
                    { state: 'sending', leaseExpiresAt: { $lte: now } },
                    { state: 'failed', retryAt: { $lte: now } },
                  ],
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'pendingWork',
          },
        },
        { $match: { 'pendingWork.0': { $exists: true } } },
        { $limit: limit },
        { $project: { pendingWork: 0 } },
      ]);
      return rows.map((row) => ({ ...ownerRecord(row), id: row._id.toString() }));
    },

    async getOrCreateMemoryCoreOwner(owner) {
      const filter = ownerPredicate(owner);
      const generation = randomUUID();
      const now = new Date();
      await Owner.init();
      let row;
      try {
        row = await Owner.findOneAndUpdate(
          filter,
          {
            $setOnInsert: {
              ...owner,
              generation,
              namespace: namespace(owner, generation),
              createdAt: now,
              updatedAt: now,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true, timestamps: false },
        ).lean();
      } catch (error) {
        if (!isDuplicateKey(error)) {
          throw error;
        }
        // A concurrent first request won the unique owner insert.
        row = await Owner.findOne(filter).lean();
      }
      if (!row) {
        throw new Error('MEMORYCORE_OWNER_CREATION_FAILED');
      }
      return ownerRecord(row);
    },

    async isMemoryCoreGenerationCurrent({ owner, generation }) {
      requireString(generation);
      return (await Owner.exists({ ...ownerPredicate(owner), generation })) !== null;
    },

    async isMemoryCoreScopeCurrent({ owner, generation, maxRecords }) {
      return (await validateScope({ owner, generation, maxRecords })).ok;
    },

    validateMemoryCoreScope: validateScope,

    async rotateMemoryCoreGeneration({ owner, expectedGeneration }) {
      requireString(expectedGeneration);
      const generation = randomUUID();
      const row = await Owner.findOneAndUpdate(
        { ...ownerPredicate(owner), generation: expectedGeneration },
        { $set: { generation, namespace: namespace(owner, generation) } },
        { new: true },
      ).lean();
      return row ? ownerRecord(row) : null;
    },

    async enqueueMemoryCoreCapture(input) {
      await Capture.init();
      return inGeneration(input.owner, input.generation, null, async () => {
        const sources = await readSources(input);
        if (!sources) {
          return null;
        }
        const filter = {
          ...ownerPredicate(input.owner),
          generation: input.generation,
          responseMessageId: input.responseMessageId,
        };
        const row = await Capture.findOneAndUpdate(
          filter,
          {
            $setOnInsert: {
              ...input.owner,
              generation: input.generation,
              conversationId: input.conversationId,
              userMessageId: input.userMessageId,
              responseMessageId: input.responseMessageId,
              contentHash: sources.contentHash,
              idempotencyKey: digest([
                namespace(input.owner, input.generation),
                input.responseMessageId,
              ]),
              state: 'pending',
              attempts: 0,
            },
          },
          { upsert: true, new: true },
        )
          .lean()
          .catch(async (error: unknown) => {
            if (!isDuplicateKey(error)) {
              throw error;
            }
            // The unique owner/response/generation insert won on another replica.
            return Capture.findOne(filter).lean();
          });
        if (
          !row ||
          row.contentHash !== sources.contentHash ||
          row.conversationId !== input.conversationId ||
          row.userMessageId !== input.userMessageId
        ) {
          return null;
        }
        return captureRecord(row);
      });
    },

    async claimMemoryCoreCapture({ owner, generation, leaseMs, maxAttempts }) {
      if (
        !Number.isSafeInteger(leaseMs) ||
        leaseMs <= 0 ||
        !Number.isSafeInteger(maxAttempts) ||
        maxAttempts <= 0
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      return inGeneration(owner, generation, null, async () => {
        const now = new Date();
        // A worker may die after the provider request was started. That outcome is
        // ambiguous, so an expired sending lease must be reconciled, never resent.
        await Capture.updateMany(
          {
            ...ownerPredicate(owner),
            generation,
            state: 'sending',
            leaseExpiresAt: { $lte: now },
          },
          {
            $set: { state: 'unknown', errorCode: 'MEMORY_CAPTURE_OUTCOME_UNKNOWN' },
            $unset: { leaseToken: 1, leaseExpiresAt: 1, retryAt: 1 },
          },
        );
        await Capture.updateMany(
          {
            ...ownerPredicate(owner),
            generation,
            state: 'claimed',
            leaseExpiresAt: { $lte: now },
            attempts: { $gte: maxAttempts },
          },
          {
            $set: { state: 'failed', errorCode: 'LEASE_EXPIRED' },
            $unset: { leaseToken: 1, leaseExpiresAt: 1, retryAt: 1 },
          },
        );
        await Capture.updateMany(
          {
            ...ownerPredicate(owner),
            generation,
            state: 'failed',
            retryAt: { $lte: now },
            attempts: { $gte: maxAttempts },
          },
          { $set: { errorCode: 'RETRY_EXHAUSTED' }, $unset: { retryAt: 1 } },
        );
        const row = await Capture.findOneAndUpdate(
          {
            ...ownerPredicate(owner),
            generation,
            attempts: { $lt: maxAttempts },
            $or: [
              { state: 'pending' },
              { state: 'claimed', leaseExpiresAt: { $lte: now } },
              { state: 'failed', retryAt: { $lte: now } },
            ],
          },
          {
            $set: {
              state: 'claimed',
              leaseToken: randomUUID(),
              leaseExpiresAt: new Date(now.getTime() + leaseMs),
            },
            $inc: { attempts: 1 },
            $unset: { retryAt: 1, errorCode: 1 },
          },
          { new: true, sort: { _id: 1 } },
        ).lean();
        return row ? captureRecord(row) : null;
      });
    },

    async markMemoryCoreCaptureSending({ owner, generation, captureId, leaseToken }) {
      requireString(leaseToken);
      if (!mongoose.isObjectIdOrHexString(captureId)) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      return inGeneration(owner, generation, false, async () => {
        const result = await Capture.updateOne(
          {
            ...ownerPredicate(owner),
            generation,
            _id: captureId,
            state: 'claimed',
            leaseToken,
            leaseExpiresAt: { $gt: new Date() },
          },
          { $set: { state: 'sending' } },
        );
        return result.modifiedCount === 1;
      });
    },

    async renewMemoryCoreCaptureLease({ owner, generation, captureId, leaseToken, leaseMs }) {
      requireString(leaseToken);
      if (
        !mongoose.isObjectIdOrHexString(captureId) ||
        !Number.isSafeInteger(leaseMs) ||
        leaseMs <= 0
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      return inGeneration(owner, generation, false, async () => {
        const now = new Date();
        const result = await Capture.updateOne(
          {
            ...ownerPredicate(owner),
            generation,
            _id: captureId,
            state: { $in: ['claimed', 'sending'] },
            leaseToken,
            leaseExpiresAt: { $gt: now },
          },
          { $set: { leaseExpiresAt: new Date(now.getTime() + leaseMs) } },
        );
        return result.modifiedCount === 1;
      });
    },

    async settleMemoryCoreCapture({ owner, generation, captureId, leaseToken, outcome }) {
      requireString(leaseToken);
      if (!mongoose.isObjectIdOrHexString(captureId)) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      if (
        outcome.state !== 'delivered' &&
        outcome.state !== 'failed' &&
        outcome.state !== 'unknown'
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      if (outcome.state === 'failed' || outcome.state === 'unknown') {
        if (
          !/^[A-Z][A-Z0-9_]{0,99}$/.test(outcome.errorCode) ||
          (outcome.state === 'failed' &&
            outcome.retryAt !== undefined &&
            !validDate(outcome.retryAt))
        ) {
          throw new Error('MEMORYCORE_INVALID_ARGUMENT');
        }
      }
      const setFields: Record<string, unknown> = { state: outcome.state };
      if (outcome.state === 'failed' || outcome.state === 'unknown') {
        setFields.errorCode = outcome.errorCode;
        if (outcome.state === 'failed' && outcome.retryAt) {
          setFields.retryAt = outcome.retryAt;
        }
      }
      return inGeneration(owner, generation, false, async () => {
        const result = await Capture.updateOne(
          {
            ...ownerPredicate(owner),
            generation,
            _id: captureId,
            state: { $in: ['claimed', 'sending'] },
            leaseToken,
            leaseExpiresAt: { $gt: new Date() },
          },
          { $set: setFields, $unset: { leaseToken: 1, leaseExpiresAt: 1 } },
        );
        return result.modifiedCount === 1;
      });
    },

    async reconcileMemoryCoreCapture({
      owner,
      generation,
      captureId,
      resolution,
      reconciliationRef,
    }) {
      requireString(reconciliationRef);
      if (
        reconciliationRef.length > 200 ||
        !mongoose.isObjectIdOrHexString(captureId) ||
        (resolution !== 'confirmed_delivered' && resolution !== 'confirmed_not_accepted')
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      return inGeneration(owner, generation, false, async () => {
        const now = new Date();
        const result = await Capture.updateOne(
          { ...ownerPredicate(owner), generation, _id: captureId, state: 'unknown' },
          resolution === 'confirmed_delivered'
            ? {
                $set: { state: 'delivered', reconciledAt: now, reconciliationRef },
                $unset: { errorCode: 1, retryAt: 1, leaseToken: 1, leaseExpiresAt: 1 },
              }
            : {
                $set: {
                  state: 'pending',
                  attempts: 0,
                  reconciledAt: now,
                  reconciliationRef,
                },
                $unset: { errorCode: 1, retryAt: 1, leaseToken: 1, leaseExpiresAt: 1 },
              },
        );
        return result.modifiedCount === 1;
      });
    },

    async getMemoryCoreCaptureSources(input) {
      return inGeneration(input.owner, input.generation, null, () => readSources(input));
    },

    async validateMemoryCoreCaptureSources(input) {
      return inGeneration<MemoryCoreSourceValidation>(
        input.owner,
        input.generation,
        { ok: false, code: 'STALE_GENERATION' },
        () => validateSources(input),
      );
    },

    async listMemoryCoreCaptures({ owner, generation, limit, afterId }) {
      if (
        !Number.isSafeInteger(limit) ||
        limit <= 0 ||
        (afterId !== undefined && !mongoose.isObjectIdOrHexString(afterId))
      ) {
        throw new Error('MEMORYCORE_INVALID_ARGUMENT');
      }
      return inGeneration<MemoryCoreCaptureRecord[]>(owner, generation, [], async () => {
        const rows = await Capture.find({
          ...ownerPredicate(owner),
          generation,
          ...(afterId === undefined ? {} : { _id: { $gt: new mongoose.Types.ObjectId(afterId) } }),
        })
          .sort({ _id: 1 })
          .limit(limit)
          .lean();
        return rows.map(captureRecord);
      });
    },
  };
}
