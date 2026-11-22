import { createHash, randomUUID } from 'node:crypto';
import { notebookDailyProvenanceSchema } from 'librechat-data-provider';
import type { NotebookEdit, NotebookInput } from 'librechat-data-provider';
import type { Model, Types } from 'mongoose';
import type { INotebookDailyLogRevocation } from '~/types/notebookDailyLogRevocation';
import type { INotebook, NotebookRecord } from '~/types/notebook';
import { createNotebookDailyLogRevocationModel } from '~/models/notebookDailyLogRevocation';
import { createNotebookModel } from '~/models/notebook';
import { currentTenantScope } from '~/tenant/policy';
import { runAsSystem } from '~/config/tenantContext';

export type NotebookOwnerScope = { userId: string; tenantId?: string };
export type NotebookDailyLogRevocationConversation = { conversationId: string; tenantId?: string };
export type NotebookDailyLogRevocationResult =
  | { ok: true; purged: number }
  | { ok: false; code: 'DAILY_LOG_REVOCATION_PURGE_FAILED' };

export interface NotebookDailyLogSourceSnapshot {
  id: string;
  kind: 'daily_log';
  content: string;
  source: { kind: 'manual' | 'chat' | 'activity'; reference: string };
}

export class NotebookDailyLogSourceVerifierRequiredError extends Error {
  public readonly code = 'NOTEBOOK_DAILY_LOG_SOURCE_VERIFIER_REQUIRED';

  constructor() {
    super('NOTEBOOK_DAILY_LOG_SOURCE_VERIFIER_REQUIRED');
    this.name = 'NotebookDailyLogSourceVerifierRequiredError';
  }
}

export type NotebookListParams = NotebookOwnerScope & {
  kind: 'note' | 'daily_log';
  query?: string;
  state?: 'active' | 'archived';
  categoryPath?: string[];
  cursor?: string;
  verifyDailyLogs?: (
    rows: readonly NotebookDailyLogSourceSnapshot[],
  ) => Promise<ReadonlySet<string>>;
};

export type NotebookUpdateResult =
  | { status: 'updated'; record: NotebookRecord }
  | { status: 'not_found' | 'conflict' | 'immutable' };

export type NotebookMethods = {
  createNotebookNote: (params: {
    userId: string;
    tenantId?: string;
    input: NotebookInput;
    source: INotebook['source'];
  }) => Promise<NotebookRecord>;
  listNotebookRecords: (params: NotebookListParams) => Promise<{
    records: NotebookRecord[];
    nextCursor?: string;
  }>;
  listNotebookCategoryPaths: (params: NotebookOwnerScope) => Promise<string[][]>;
  searchNotebookNotes: (
    params: NotebookOwnerScope & { query: string; limit?: number },
  ) => Promise<{ records: NotebookRecord[]; hasMore: boolean }>;
  updateNotebookRecord: (params: {
    scope: NotebookOwnerScope;
    id: string;
    input: NotebookEdit;
    verifyDailyLogs?: NotebookListParams['verifyDailyLogs'];
  }) => Promise<NotebookUpdateResult>;
  deleteNotebookRecord: (params: {
    scope: NotebookOwnerScope;
    id: string;
    revision: number;
  }) => Promise<{ status: 'deleted'; id: string } | { status: 'conflict' | 'not_found' }>;
  deleteAllNotebookRecordsForUser: (scope: NotebookOwnerScope) => Promise<void>;
  revokeDailyLogsForConversations: (
    userId: string,
    conversations: readonly NotebookDailyLogRevocationConversation[],
  ) => Promise<NotebookDailyLogRevocationResult>;
  processPendingDailyLogRevocations: (limit?: number) => Promise<{
    complete: boolean;
    processed: number;
  }>;
};

const REVOCATION_BATCH_SIZE = 100;
const MAX_REVOCATIONS_PER_PASS = 500;

function sourceConversationIds(reference: string, content: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reference);
  } catch {
    return null;
  }
  const provenance = notebookDailyProvenanceSchema.safeParse(parsed);
  if (
    !provenance.success ||
    reference !== JSON.stringify(provenance.data) ||
    provenance.data.contentSha256 !== createHash('sha256').update(content).digest('hex')
  ) {
    return null;
  }
  return provenance.data.sources.flatMap((source) =>
    source.kind === 'message' ? [source.conversationId] : [],
  );
}

function revocationId(
  mongoose: typeof import('mongoose'),
  userId: string,
  tenantId: string | null,
  conversationId: string,
): Types.ObjectId {
  const digest = createHash('sha256')
    .update(JSON.stringify([userId.toLowerCase(), tenantId, conversationId]))
    .digest('hex');
  return new mongoose.Types.ObjectId(digest.slice(0, 24));
}

function revocationTenantFilter(tenantId: string | null): {
  tenantId: string | null | { $exists: false };
} {
  const scope = currentTenantScope('native');
  if (scope.kind === 'absent') {
    if (tenantId !== null) throw new Error('DAILY_LOG_REVOCATION_SCOPE_MISMATCH');
    return { tenantId: { $exists: false } };
  }
  if (scope.kind === 'scoped' && scope.tenantId !== tenantId) {
    throw new Error('DAILY_LOG_REVOCATION_SCOPE_MISMATCH');
  }
  return { tenantId };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toNotebookRecord(row: INotebook): NotebookRecord {
  return {
    id: row.id,
    revision: row.__v,
    kind: row.kind,
    title: row.title,
    content: row.content,
    source: { kind: row.source.kind, reference: row.source.reference },
    archived: row.archived,
    ...(row.categoryPath !== undefined ? { categoryPath: [...row.categoryPath] } : {}),
    history: row.history.map((entry) => ({
      title: entry.title,
      content: entry.content,
      archived: entry.archived,
      ...(entry.categoryPath !== undefined ? { categoryPath: [...entry.categoryPath] } : {}),
      revision: entry.revision,
      changedAt: entry.changedAt,
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createNotebookMethods(mongoose: typeof import('mongoose')): NotebookMethods {
  const getModel = (): Model<INotebook> =>
    (mongoose.models.Notebook as Model<INotebook> | undefined) ?? createNotebookModel(mongoose);
  const getRevocationModel = (): Model<INotebookDailyLogRevocation> =>
    (mongoose.models.NotebookDailyLogRevocation as
      | Model<INotebookDailyLogRevocation>
      | undefined) ?? createNotebookDailyLogRevocationModel(mongoose);

  async function purgeDailyLogs(
    userId: string,
    tenantId: string | null,
    conversationIds: readonly string[],
  ): Promise<number> {
    const owner = new mongoose.Types.ObjectId(userId);
    const scope = { user: owner, ...revocationTenantFilter(tenantId) };
    const targetIds = new Set(conversationIds);
    const cursor = getModel()
      .find({ ...scope, kind: 'daily_log' })
      .select('id source content')
      .lean()
      .cursor();
    let purged = 0;
    let batch: string[] = [];
    const flush = async () => {
      if (batch.length === 0) return;
      const result = await getModel().deleteMany({
        ...scope,
        kind: 'daily_log',
        id: { $in: batch },
      });
      if (!result.acknowledged) throw new Error('DAILY_LOG_PURGE_UNACKNOWLEDGED');
      purged += result.deletedCount;
      batch = [];
    };
    try {
      for await (const row of cursor) {
        if (row.source?.kind !== 'activity') continue;
        const ids = sourceConversationIds(row.source.reference, row.content);
        // Keep unverifiable legacy rows; the Daily Log read path already hides them.
        if (ids !== null && ids.some((id) => targetIds.has(id))) {
          batch.push(row.id);
          if (batch.length >= REVOCATION_BATCH_SIZE) await flush();
        }
      }
      await flush();
    } finally {
      await cursor.close();
    }
    return purged;
  }

  async function completeRevocations(
    userId: string,
    tenantId: string | null,
    conversationIds: readonly string[],
  ): Promise<number> {
    const purged = await purgeDailyLogs(userId, tenantId, conversationIds);
    const result = await getRevocationModel().updateMany(
      {
        user: new mongoose.Types.ObjectId(userId),
        ...revocationTenantFilter(tenantId),
        conversationId: { $in: conversationIds },
        state: 'pending',
      },
      { $set: { state: 'complete', completedAt: new Date() } },
    );
    if (!result.acknowledged) throw new Error('DAILY_LOG_REVOCATION_ACKNOWLEDGEMENT_FAILED');
    return purged;
  }

  async function revokeDailyLogsForConversations(
    userId: string,
    conversations: readonly NotebookDailyLogRevocationConversation[],
  ): Promise<NotebookDailyLogRevocationResult> {
    if (!mongoose.isObjectIdOrHexString(userId)) return { ok: true, purged: 0 };
    const groups = new Map<string | null, Set<string>>();
    for (const conversation of conversations) {
      if (typeof conversation.conversationId !== 'string' || !conversation.conversationId.trim()) {
        throw new Error('DAILY_LOG_REVOCATION_CONVERSATION_ID_INVALID');
      }
      const tenantId = conversation.tenantId ?? null;
      const ids = groups.get(tenantId) ?? new Set<string>();
      ids.add(conversation.conversationId);
      groups.set(tenantId, ids);
    }

    const Revocation = getRevocationModel();
    for (const [tenantId, ids] of groups) {
      const conversationIds = [...ids];
      for (let offset = 0; offset < conversationIds.length; offset += REVOCATION_BATCH_SIZE) {
        const batch = conversationIds.slice(offset, offset + REVOCATION_BATCH_SIZE);
        await Promise.all(
          batch.map(async (conversationId) => {
            const filter = {
              _id: revocationId(mongoose, userId, tenantId, conversationId),
              user: new mongoose.Types.ObjectId(userId),
              ...revocationTenantFilter(tenantId),
              conversationId,
            };
            try {
              await Revocation.updateOne(
                filter,
                { $set: { state: 'pending', completedAt: null } },
                { upsert: true },
              );
            } catch (error) {
              if (
                typeof error !== 'object' ||
                error === null ||
                !('code' in error) ||
                error.code !== 11000
              ) {
                throw error;
              }
              const scope = currentTenantScope('native');
              if (scope.kind === 'absent' && tenantId === null) {
                const migrated = await runAsSystem(
                  async () =>
                    await Revocation.updateOne(
                      {
                        user: filter.user,
                        tenantId: null,
                        conversationId,
                      },
                      {
                        $set: { state: 'pending', completedAt: null },
                        $unset: { tenantId: 1 },
                      },
                    ),
                );
                if (migrated.matchedCount === 0 || !migrated.acknowledged) throw error;
                return;
              }
              await Revocation.updateOne(filter, { $set: { state: 'pending', completedAt: null } });
            }
          }),
        );
      }
    }

    let purged = 0;
    try {
      for (const [tenantId, ids] of groups) {
        purged += await completeRevocations(userId, tenantId, [...ids]);
      }
    } catch {
      return { ok: false, code: 'DAILY_LOG_REVOCATION_PURGE_FAILED' };
    }
    return { ok: true, purged };
  }

  async function processPendingDailyLogRevocations(limit = MAX_REVOCATIONS_PER_PASS) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_REVOCATIONS_PER_PASS) {
      throw new Error('DAILY_LOG_REVOCATION_LIMIT_INVALID');
    }
    const rows = await getRevocationModel()
      .find({ state: 'pending' })
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit)
      .lean()
      .exec();
    const groups = new Map<string, { userId: string; tenantId: string | null; ids: Set<string> }>();
    for (const row of rows) {
      const userId = row.user.toString();
      const tenantId = row.tenantId ?? null;
      const key = JSON.stringify([userId, tenantId]);
      const group = groups.get(key) ?? { userId, tenantId, ids: new Set<string>() };
      group.ids.add(row.conversationId);
      groups.set(key, group);
    }
    let processed = 0;
    for (const group of groups.values()) {
      try {
        await completeRevocations(group.userId, group.tenantId, [...group.ids]);
        processed += group.ids.size;
      } catch {
        return { complete: false, processed };
      }
    }
    return { complete: rows.length < limit, processed };
  }

  async function createNotebookNote(params: {
    userId: string;
    tenantId?: string;
    input: NotebookInput;
    source: INotebook['source'];
  }): Promise<NotebookRecord> {
    const row = await getModel().create({
      id: randomUUID(),
      user: params.userId,
      ...(params.tenantId !== undefined ? { tenantId: params.tenantId } : {}),
      ...params.input,
      kind: 'note',
      archived: false,
      source: params.source,
    });
    return toNotebookRecord(row);
  }

  async function listNotebookRecords(params: NotebookListParams): Promise<{
    records: NotebookRecord[];
    nextCursor?: string;
  }> {
    const { userId, tenantId, kind, query, state, categoryPath, cursor } = params;
    if (kind === 'daily_log' && !params.verifyDailyLogs) {
      throw new NotebookDailyLogSourceVerifierRequiredError();
    }
    const categoryFilters: Record<string, unknown>[] = [];
    if (categoryPath?.length === 0) {
      categoryFilters.push({
        $or: [{ categoryPath: { $exists: false } }, { categoryPath: { $size: 0 } }],
      });
    } else if (categoryPath) {
      categoryFilters.push(
        ...categoryPath.map((part, index) => ({ [`categoryPath.${index}`]: part })),
      );
    }
    const search = query
      ? {
          $or: ['title', 'content'].map((field) => ({
            [field]: { $regex: escapeRegex(query), $options: 'i' },
          })),
        }
      : {};
    const rows = await getModel()
      .find({
        user: new mongoose.Types.ObjectId(userId),
        tenantId: tenantId ?? { $exists: false },
        kind,
        archived: state === 'archived',
        $and: [search, ...categoryFilters],
        ...(cursor ? { _id: { $lt: cursor } } : {}),
      })
      .sort({ _id: -1 })
      .limit(51)
      .exec();
    const pageRows = rows.slice(0, 50);
    const currentDailyLogIds =
      kind === 'daily_log'
        ? await params.verifyDailyLogs!(
            pageRows.map(({ id, content, source }) => ({
              id,
              kind: 'daily_log' as const,
              content,
              source,
            })),
          )
        : undefined;
    return {
      records: pageRows
        .filter((row) => {
          if (kind !== 'daily_log') return true;
          // Daily logs are immutable; unverifiable legacy history may contain revoked source text.
          return (
            (!row.history || row.history.length === 0) && currentDailyLogIds?.has(row.id) === true
          );
        })
        .map(toNotebookRecord),
      ...(rows.length > 50 ? { nextCursor: rows[49]._id.toString() } : {}),
    };
  }

  async function listNotebookCategoryPaths(params: NotebookOwnerScope): Promise<string[][]> {
    const paths = await getModel()
      .aggregate<{ _id: string[] }>([
        {
          $match: {
            user: new mongoose.Types.ObjectId(params.userId),
            tenantId: params.tenantId ?? { $exists: false },
            kind: 'note',
            'categoryPath.0': { $exists: true },
          },
        },
        { $group: { _id: '$categoryPath' } },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return paths.map((entry) => entry._id);
  }

  async function searchNotebookNotes(
    params: NotebookOwnerScope & {
      query: string;
      limit?: number;
    },
  ): Promise<{ records: NotebookRecord[]; hasMore: boolean }> {
    const limit = params.limit ?? 10;
    const literal = escapeRegex(params.query);
    const rows = await getModel()
      .find({
        user: new mongoose.Types.ObjectId(params.userId),
        tenantId: params.tenantId ?? { $exists: false },
        archived: false,
        kind: 'note',
        $or: [
          { title: { $regex: literal, $options: 'i' } },
          { content: { $regex: literal, $options: 'i' } },
        ],
      })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .exec();
    return {
      records: rows.slice(0, limit).map(toNotebookRecord),
      hasMore: rows.length > limit,
    };
  }

  async function updateNotebookRecord(params: {
    scope: NotebookOwnerScope;
    id: string;
    input: NotebookEdit;
    verifyDailyLogs?: NotebookListParams['verifyDailyLogs'];
  }): Promise<NotebookUpdateResult> {
    const verifyDailyLogs = params.verifyDailyLogs;
    const row = await getModel()
      .findOne({
        user: new mongoose.Types.ObjectId(params.scope.userId),
        tenantId: params.scope.tenantId ?? { $exists: false },
        id: params.id,
      })
      .exec();
    if (!row) return { status: 'not_found' };
    let dailyLogSnapshot: NotebookDailyLogSourceSnapshot | undefined;
    if (row.kind === 'daily_log') {
      if ((row.history?.length ?? 0) > 0) return { status: 'not_found' };
      const conversationIds = sourceConversationIds(row.source.reference, row.content);
      if (row.source.kind !== 'activity' || conversationIds === null) {
        return { status: 'not_found' };
      }
      dailyLogSnapshot = {
        id: row.id,
        kind: 'daily_log',
        content: row.content,
        source: { kind: 'activity', reference: row.source.reference },
      };
      if (conversationIds.length > 0) {
        const revoked = await getRevocationModel()
          .exists({
            user: new mongoose.Types.ObjectId(params.scope.userId),
            tenantId: params.scope.tenantId ?? null,
            conversationId: { $in: conversationIds },
          })
          .exec();
        if (revoked) return { status: 'not_found' };
      }
    }
    const { revision, ...changes } = params.input;
    if (
      row.kind === 'daily_log' &&
      (changes.archived === undefined || Object.keys(changes).some((key) => key !== 'archived'))
    ) {
      return { status: 'immutable' };
    }
    if (row.__v !== revision) return { status: 'conflict' };
    if (dailyLogSnapshot) {
      if (!verifyDailyLogs) throw new NotebookDailyLogSourceVerifierRequiredError();
      const currentIds = await verifyDailyLogs([dailyLogSnapshot]);
      if (!currentIds.has(row.id)) return { status: 'not_found' };
    }
    if (row.kind === 'note') {
      row.history.push({
        title: row.title,
        content: row.content,
        archived: row.archived,
        ...(row.categoryPath !== undefined ? { categoryPath: [...row.categoryPath] } : {}),
        revision: row.__v,
        changedAt: new Date(),
      });
    }
    row.set(changes);
    try {
      await row.save();
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) return { status: 'conflict' };
      throw error;
    }
    if (row.kind === 'daily_log') {
      if (!dailyLogSnapshot) return { status: 'not_found' };
      if (!verifyDailyLogs) throw new NotebookDailyLogSourceVerifierRequiredError();
      const currentIds = await verifyDailyLogs([dailyLogSnapshot]);
      if (!currentIds.has(row.id)) {
        await getModel().deleteOne({
          user: new mongoose.Types.ObjectId(params.scope.userId),
          tenantId: params.scope.tenantId ?? { $exists: false },
          id: params.id,
          kind: 'daily_log',
        });
        return { status: 'not_found' };
      }
      const conversationIds = sourceConversationIds(row.source.reference, row.content);
      if (conversationIds === null) return { status: 'not_found' };
      if (conversationIds.length > 0) {
        const revoked = await getRevocationModel()
          .exists({
            user: new mongoose.Types.ObjectId(params.scope.userId),
            tenantId: params.scope.tenantId ?? null,
            conversationId: { $in: conversationIds },
          })
          .exec();
        if (revoked) {
          await getModel().deleteOne({
            user: new mongoose.Types.ObjectId(params.scope.userId),
            tenantId: params.scope.tenantId ?? { $exists: false },
            id: params.id,
            kind: 'daily_log',
          });
          return { status: 'not_found' };
        }
      }
    }
    return { status: 'updated', record: toNotebookRecord(row) };
  }

  async function deleteNotebookRecord(params: {
    scope: NotebookOwnerScope;
    id: string;
    revision: number;
  }): Promise<{ status: 'deleted'; id: string } | { status: 'conflict' | 'not_found' }> {
    const filter = {
      user: new mongoose.Types.ObjectId(params.scope.userId),
      tenantId: params.scope.tenantId ?? { $exists: false },
      id: params.id,
    };
    const deleted = await getModel()
      .findOneAndDelete({ ...filter, __v: params.revision })
      .exec();
    if (deleted) return { status: 'deleted', id: deleted.id };
    const exists = await getModel().exists(filter);
    return { status: exists ? 'conflict' : 'not_found' };
  }

  async function deleteAllNotebookRecordsForUser(scope: NotebookOwnerScope): Promise<void> {
    const user = new mongoose.Types.ObjectId(scope.userId);
    const tenantId = scope.tenantId ?? null;
    const deleted = await getModel().deleteMany({
      user,
      tenantId: scope.tenantId ?? { $exists: false },
    });
    if (!deleted.acknowledged) throw new Error('NOTEBOOK_ERASURE_UNACKNOWLEDGED');
    const markers = await getRevocationModel().deleteMany({ user, tenantId });
    if (!markers.acknowledged) throw new Error('DAILY_LOG_REVOCATION_ERASURE_UNACKNOWLEDGED');
  }

  return {
    createNotebookNote,
    listNotebookRecords,
    listNotebookCategoryPaths,
    searchNotebookNotes,
    updateNotebookRecord,
    deleteNotebookRecord,
    deleteAllNotebookRecordsForUser,
    revokeDailyLogsForConversations,
    processPendingDailyLogRevocations,
  };
}
