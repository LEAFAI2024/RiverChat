import { randomUUID } from 'node:crypto';
import type { NotebookEdit, NotebookInput } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { INotebook, NotebookRecord } from '~/types/notebook';
import { createNotebookModel } from '~/models/notebook';

export type NotebookOwnerScope = { userId: string; tenantId?: string };

export type NotebookListParams = NotebookOwnerScope & {
  kind: 'note' | 'daily_log';
  query?: string;
  state?: 'active' | 'archived';
  categoryPath?: string[];
  cursor?: string;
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
  }) => Promise<NotebookUpdateResult>;
  deleteNotebookRecord: (params: {
    scope: NotebookOwnerScope;
    id: string;
    revision: number;
  }) => Promise<{ status: 'deleted'; id: string } | { status: 'conflict' | 'not_found' }>;
  deleteAllNotebookRecordsForUser: (scope: NotebookOwnerScope) => Promise<void>;
};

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
    return {
      records: rows.slice(0, 50).map(toNotebookRecord),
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
  }): Promise<NotebookUpdateResult> {
    const row = await getModel()
      .findOne({
        user: new mongoose.Types.ObjectId(params.scope.userId),
        tenantId: params.scope.tenantId ?? { $exists: false },
        id: params.id,
      })
      .exec();
    if (!row) return { status: 'not_found' };
    const { revision, ...changes } = params.input;
    if (
      row.kind === 'daily_log' &&
      (changes.archived === undefined || Object.keys(changes).some((key) => key !== 'archived'))
    ) {
      return { status: 'immutable' };
    }
    if (row.__v !== revision) return { status: 'conflict' };
    row.history.push({
      title: row.title,
      content: row.content,
      archived: row.archived,
      ...(row.categoryPath !== undefined ? { categoryPath: [...row.categoryPath] } : {}),
      revision: row.__v,
      changedAt: new Date(),
    });
    row.set(changes);
    try {
      await row.save();
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) return { status: 'conflict' };
      throw error;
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
    await getModel().deleteMany({
      user: new mongoose.Types.ObjectId(scope.userId),
      tenantId: scope.tenantId ?? { $exists: false },
    });
  }

  return {
    createNotebookNote,
    listNotebookRecords,
    listNotebookCategoryPaths,
    searchNotebookNotes,
    updateNotebookRecord,
    deleteNotebookRecord,
    deleteAllNotebookRecordsForUser,
  };
}
