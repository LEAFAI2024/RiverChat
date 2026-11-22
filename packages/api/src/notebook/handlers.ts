import { z } from 'zod';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  createNotebookModels,
  logger,
  getNativeTenantId,
  getUserId,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import {
  notebookCategoriesSchema,
  notebookDailyResultSchema,
  notebookInputSchema,
  notebookEditSchema,
  notebookItemResponseSchema,
  notebookPageSchema,
  notebookStoredCategoryPathSchema,
  notebookDeleteSchema,
} from 'librechat-data-provider';
import type { NotebookItem, NotebookInput } from 'librechat-data-provider';
import type { Request, Response, RequestHandler } from 'express';
import type { INotebook } from '@librechat/data-schemas';
import type { Model, FilterQuery } from 'mongoose';
import type { DailyLogModels } from './daily';
import { DailyLogError, filterDailyLogSources, generateDailyLog } from './daily';

type AuthenticatedRequest = Request & { user?: { id?: string } };

const dailyInputSchema = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    timezone: z.string().min(1).max(128),
  })
  .strict();
const dailyErrorStatuses = new Map<string, number>([
  ['AUTH_REQUIRED', 401],
  ['DAILY_LOG_OWNER_MISMATCH', 403],
  ['DAILY_LOG_TENANT_REQUIRED', 403],
  ['INVALID_DAILY_LOG_DAY', 400],
  ['INVALID_DAILY_LOG_TIMEZONE', 400],
  ['DAILY_LOG_FUTURE_DAY', 400],
  ['DAILY_LOG_SOURCE_LIMIT_EXCEEDED', 422],
  ['DAILY_LOG_CONTENT_LIMIT_EXCEEDED', 422],
  ['DAILY_LOG_INDEX_REQUIRED', 503],
  ['DAILY_LOG_ID_CONFLICT', 409],
  ['DAILY_LOG_PROVENANCE_INVALID', 409],
  ['DAILY_LOG_SOURCE_REVOKED', 409],
  ['INVALID_DAILY_LOG_CLOCK', 500],
  ['DAILY_LOG_READ_FAILED', 500],
  ['DAILY_LOG_SOURCE_READ_FAILED', 500],
  ['DAILY_LOG_SOURCE_INVALID', 500],
  ['DAILY_LOG_WRITE_FAILED', 500],
]);

export const serializeNotebook = (row: INotebook): NotebookItem =>
  notebookItemResponseSchema.parse({
    id: row.id,
    revision: row.__v,
    kind: row.kind,
    title: row.title,
    content: row.content,
    source: { kind: row.source.kind, reference: row.source.reference },
    archived: row.archived,
    ...(row.categoryPath !== undefined ? { categoryPath: [...row.categoryPath] } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
export function notebookModel(): Model<INotebook> {
  return createNotebookModels(mongoose).Notebook;
}
export async function saveNotebookNote(
  authenticatedOwner: string | undefined,
  input: NotebookInput,
  source: INotebook['source'],
  model: Model<INotebook> = notebookModel(),
): Promise<NotebookItem> {
  if (!authenticatedOwner || !mongoose.isObjectIdOrHexString(authenticatedOwner))
    throw new Error('AUTH_REQUIRED');
  if (getUserId() && getUserId()?.toLowerCase() !== authenticatedOwner.toLowerCase())
    throw new Error('NOTEBOOK_OWNER_MISMATCH');
  const tenantId = getNativeTenantId();
  if (tenantId === SYSTEM_TENANT_ID) throw new Error('NOTEBOOK_TENANT_REQUIRED');
  const values = notebookInputSchema.parse(input);
  return serializeNotebook(
    await model.create({
      id: randomUUID(),
      user: authenticatedOwner,
      ...(tenantId !== undefined ? { tenantId } : {}),
      ...values,
      kind: 'note',
      archived: false,
      source,
    }),
  );
}
export function createNotebookHandlers(
  model: Model<INotebook> = notebookModel(),
  sources?: Partial<
    Pick<DailyLogModels, 'NotebookDailyLogRevocation' | 'Message' | 'Conversation'>
  >,
): {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
  generate: RequestHandler;
  categories: RequestHandler;
  remove: RequestHandler;
} {
  const authorize = (req: Request) => {
    const id = (req as AuthenticatedRequest).user?.id;
    return typeof id === 'string' && mongoose.isObjectIdOrHexString(id) ? id : undefined;
  };
  const scope = (user: string, res: Response) => {
    if (getUserId() && getUserId()?.toLowerCase() !== user.toLowerCase()) {
      res.status(403).json({ error: 'NOTEBOOK_OWNER_MISMATCH' });
      return;
    }
    const tenantId = getNativeTenantId();
    if (tenantId === SYSTEM_TENANT_ID) {
      res.status(403).json({ error: 'NOTEBOOK_TENANT_REQUIRED' });
      return;
    }
    return { user: new mongoose.Types.ObjectId(user), tenantId: tenantId ?? { $exists: false } };
  };
  const dailyModels = (): DailyLogModels => ({
    ...createNotebookModels(mongoose),
    ...sources,
    Notebook: model,
  });
  const list: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    const ownerScope = scope(user, res);
    if (!ownerScope) return;
    const { kind, q, cursor, state, categoryPath } = req.query;
    if (
      (kind !== 'note' && kind !== 'daily_log') ||
      Object.keys(req.query).some(
        (key) => !['kind', 'q', 'cursor', 'state', 'categoryPath'].includes(key),
      ) ||
      (state !== undefined && state !== 'active' && state !== 'archived') ||
      (categoryPath !== undefined && typeof categoryPath !== 'string') ||
      (q !== undefined && (typeof q !== 'string' || q.length > 256)) ||
      (cursor !== undefined &&
        (typeof cursor !== 'string' || !mongoose.isObjectIdOrHexString(cursor)))
    ) {
      res.status(400).json({ error: 'INVALID_NOTE_QUERY' });
      return;
    }
    let path: string[] | undefined;
    if (typeof categoryPath === 'string') {
      try {
        const parsed = notebookStoredCategoryPathSchema.safeParse(JSON.parse(categoryPath));
        if (!parsed.success) {
          res.status(400).json({ error: 'INVALID_NOTE_QUERY' });
          return;
        }
        path = parsed.data;
      } catch {
        res.status(400).json({ error: 'INVALID_NOTE_QUERY' });
        return;
      }
    }
    const categoryFilters: FilterQuery<INotebook>[] = [];
    if (path?.length === 0) {
      categoryFilters.push({
        $or: [{ categoryPath: { $exists: false } }, { categoryPath: { $size: 0 } }],
      });
    } else if (path) {
      categoryFilters.push(...path.map((part, index) => ({ [`categoryPath.${index}`]: part })));
    }
    try {
      const search =
        typeof q === 'string' && q
          ? {
              $or: ['title', 'content'].map((field) => ({
                [field]: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' },
              })),
            }
          : {};
      const rows = await model
        .find({
          ...ownerScope,
          kind,
          archived: state === 'archived',
          $and: [search, ...categoryFilters],
          ...(cursor ? { _id: { $lt: cursor } } : {}),
        })
        .sort({ _id: -1 })
        .limit(51)
        .exec();
      const pageRows = rows.slice(0, 50);
      let visibleRows = pageRows;
      if (kind === 'daily_log') {
        visibleRows = await filterDailyLogSources(
          pageRows,
          dailyModels(),
          user,
          getNativeTenantId(),
        );
      }
      const items = visibleRows.map(serializeNotebook);
      res.json(
        notebookPageSchema.parse({
          items,
          ...(rows.length > 50 ? { nextCursor: rows[49]._id.toString() } : {}),
        }),
      );
    } catch (error) {
      logger.error('[notebook] read failed', error);
      res
        .status(
          error instanceof DailyLogError && error.code === 'DAILY_LOG_SOURCE_REVOKED' ? 409 : 500,
        )
        .json({ error: error instanceof DailyLogError ? error.code : 'NOTE_READ_FAILED' });
    }
  };
  const categories: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    const ownerScope = scope(user, res);
    if (!ownerScope) return;
    if (Object.keys(req.query).length > 0) {
      res.status(400).json({ error: 'INVALID_NOTE_QUERY' });
      return;
    }
    try {
      const paths = await model
        .aggregate<{
          _id: string[];
        }>([
          { $match: { ...ownerScope, kind: 'note', 'categoryPath.0': { $exists: true } } },
          { $group: { _id: '$categoryPath' } },
          { $sort: { _id: 1 } },
        ])
        .exec();
      res.json(notebookCategoriesSchema.parse({ paths: paths.map((entry) => entry._id) }));
    } catch (error) {
      logger.error('[notebook] categories read failed', error);
      res.status(500).json({ error: 'NOTE_READ_FAILED' });
    }
  };
  const create: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    if (!scope(user, res)) return;
    const input = notebookInputSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_NOTE' });
      return;
    }
    try {
      res
        .status(201)
        .json(
          await saveNotebookNote(
            user,
            input.data,
            { kind: 'manual', reference: 'notebook:manual-entry' },
            model,
          ),
        );
    } catch (error) {
      logger.error('[notebook] write failed', error);
      res.status(500).json({ error: 'NOTE_WRITE_FAILED' });
    }
  };
  const update: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    const ownerScope = scope(user, res);
    if (!ownerScope) return;
    const input = notebookEditSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_NOTE' });
      return;
    }
    try {
      const row = await model.findOne({ ...ownerScope, id: req.params.id }).exec();
      if (!row) {
        res.status(404).json({ error: 'NOTE_NOT_FOUND' });
        return;
      }
      const sourceModels = row.kind === 'daily_log' ? dailyModels() : undefined;
      if (
        sourceModels &&
        (await filterDailyLogSources([row], sourceModels, user, getNativeTenantId())).length === 0
      ) {
        res.status(404).json({ error: 'NOTE_NOT_FOUND' });
        return;
      }
      if (
        row.kind === 'daily_log' &&
        (input.data.archived === undefined ||
          Object.keys(input.data).some((key) => !['revision', 'archived'].includes(key)))
      ) {
        res.status(400).json({ error: 'DAILY_LOG_IMMUTABLE' });
        return;
      }
      if (row.__v !== input.data.revision) {
        res.status(409).json({ error: 'NOTE_CHANGED' });
        return;
      }
      const { revision: _revision, ...changes } = input.data;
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
      await row.save();
      if (
        sourceModels &&
        (await filterDailyLogSources([row], sourceModels, user, getNativeTenantId())).length === 0
      ) {
        res.status(404).json({ error: 'NOTE_NOT_FOUND' });
        return;
      }
      res.json(serializeNotebook(row));
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) {
        res.status(409).json({ error: 'NOTE_CHANGED' });
        return;
      }
      logger.error('[notebook] update failed', error);
      res.status(500).json({ error: 'NOTE_WRITE_FAILED' });
    }
  };
  const remove: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    const ownerScope = scope(user, res);
    if (!ownerScope) return;
    const input = notebookDeleteSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_NOTE' });
      return;
    }
    try {
      const key = { ...ownerScope, id: req.params.id };
      const deleted = await model.findOneAndDelete({ ...key, __v: input.data.revision }).exec();
      if (deleted) {
        res.json({ id: deleted.id });
        return;
      }
      const exists = await model.exists(key);
      res.status(exists ? 409 : 404).json({ error: exists ? 'NOTE_CHANGED' : 'NOTE_NOT_FOUND' });
    } catch (error) {
      logger.error('[notebook] delete failed', error);
      res.status(500).json({ error: 'NOTE_DELETE_FAILED' });
    }
  };
  const generate: RequestHandler = async (req, res) => {
    const user = authorize(req);
    if (!user) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    const input = dailyInputSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_DAILY_LOG_INPUT' });
      return;
    }
    try {
      const sourceModels = { ...createNotebookModels(mongoose), ...sources, Notebook: model };
      const result = await generateDailyLog({ ownerId: user, ...input.data }, sourceModels);
      const response = notebookDailyResultSchema.parse(result);
      res.status(response.status === 'created' ? 201 : 200).json(response);
    } catch (error) {
      const status =
        error instanceof DailyLogError ? dailyErrorStatuses.get(error.code) : undefined;
      const code =
        status && error instanceof DailyLogError ? error.code : 'DAILY_LOG_GENERATION_FAILED';
      logger.error('[notebook] daily generation failed', error);
      res.status(status ?? 500).json({ error: code });
    }
  };
  return { list, create, update, generate, categories, remove };
}
