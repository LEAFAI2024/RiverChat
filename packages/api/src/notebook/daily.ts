import { z } from 'zod';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import { getNativeTenantId, getUserId, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type {
  IConversation,
  IMessage,
  INotebook,
  INotebookDailyLogRevocation,
} from '@librechat/data-schemas';
import type { NotebookItem } from 'librechat-data-provider';
import type { Model } from 'mongoose';

export const DAILY_LOG_SOURCE_LIMIT = 100;
const CONTENT_LIMIT = 50_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const timestamp = z.string().datetime();
const origin = z
  .object({ kind: z.enum(['manual', 'chat', 'activity']), reference: z.string().min(1) })
  .strict();
const evidenceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('note'),
      id: z.string().min(1),
      revision: z.number().int().nonnegative(),
      createdAt: timestamp,
      updatedAt: timestamp,
      source: origin,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z
    .object({
      kind: z.literal('message'),
      conversationId: z.string().min(1),
      messageId: z.string().min(1),
      role: z.enum(['user', 'assistant']),
      createdAt: timestamp,
      updatedAt: timestamp,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
]);
const selectionText: typeof NOTEBOOK_DAILY_SELECTION = NOTEBOOK_DAILY_SELECTION;
export interface DailyLogProvenance {
  version: 1;
  producer: 'notebook:daily';
  day: string;
  timezone: string;
  capturedAt: string;
  contentSha256: string;
  selection: typeof selectionText;
  sources: Array<
    | {
        kind: 'note';
        id: string;
        revision: number;
        createdAt: string;
        updatedAt: string;
        source: INotebook['source'];
        sha256: string;
      }
    | {
        kind: 'message';
        conversationId: string;
        messageId: string;
        role: 'user' | 'assistant';
        createdAt: string;
        updatedAt: string;
        sha256: string;
      }
  >;
}
const provenanceSchema: z.ZodType<DailyLogProvenance> = z
  .object({
    version: z.literal(1),
    producer: z.literal('notebook:daily'),
    day: z.string(),
    timezone: z.string(),
    capturedAt: timestamp,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    selection: z.literal(selectionText),
    sources: z
      .array(evidenceSchema)
      .min(1)
      .max(DAILY_LOG_SOURCE_LIMIT * 2),
  })
  .strict();

export interface DailyLogModels {
  Notebook: Model<INotebook>;
  NotebookDailyLogRevocation: Model<INotebookDailyLogRevocation>;
  Message: Model<IMessage>;
  Conversation: Model<IConversation>;
}
export interface DailyLogSourceSnapshot {
  id: string;
  kind: INotebook['kind'];
  content: string;
  source: INotebook['source'];
}
export interface DailyLogInput {
  /** Trusted authenticated owner, never a model-selected or arbitrary request-body owner. */
  ownerId: string;
  day: string;
  timezone: string;
}
export type DailyLogResult =
  | { status: 'empty'; day: string; timezone: string; capturedAt: string }
  | { status: 'created' | 'existing'; item: NotebookItem; provenance: DailyLogProvenance };

export class DailyLogError extends Error {
  public readonly cause?: unknown;

  constructor(
    public readonly code: string,
    options?: { cause?: unknown },
  ) {
    super(code);
    this.name = 'DailyLogError';
    this.cause = options?.cause;
  }
}

export function verifyDailyLogRecord(
  row: Pick<DailyLogSourceSnapshot, 'kind' | 'source' | 'content'>,
): DailyLogProvenance {
  let provenance: DailyLogProvenance;
  try {
    provenance = provenanceSchema.parse(JSON.parse(row.source.reference));
  } catch (cause) {
    throw new DailyLogError('DAILY_LOG_PROVENANCE_INVALID', { cause });
  }
  if (
    row.kind !== 'daily_log' ||
    row.source.kind !== 'activity' ||
    row.source.reference !== JSON.stringify(provenance) ||
    provenance.contentSha256 !== digest(row.content)
  ) {
    throw new DailyLogError('DAILY_LOG_ID_CONFLICT');
  }
  return provenance;
}

/** Resolve source liveness for each record while keeping operational read failures fatal. */
async function currentDailyLogIds(
  rows: readonly DailyLogSourceSnapshot[],
  models: DailyLogModels,
  ownerId: string,
  tenantId: string | undefined,
  now: Date = new Date(),
): Promise<ReadonlySet<string>> {
  const invalid = new Set<string>();
  const provenanceById = new Map<string, DailyLogProvenance>();
  for (const row of rows) {
    try {
      provenanceById.set(row.id, verifyDailyLogRecord(row));
    } catch {
      invalid.add(row.id);
    }
  }
  const sources = [...provenanceById.values()].flatMap((provenance) => provenance.sources);
  if (!sources.length) return new Set(rows.map((row) => row.id).filter((id) => !invalid.has(id)));
  const notes = sources.filter((source) => source.kind === 'note');
  const messages = sources.filter((source) => source.kind === 'message');
  const scope = { user: ownerId, tenantId: tenantId ?? { $exists: false } };
  const unexpired = { $or: [{ expiredAt: null }, { expiredAt: { $gt: now } }] };
  let currentNotes: INotebook[] = [];
  let currentMessages: IMessage[] = [];
  let conversations: IConversation[] = [];
  let revokedConversations: INotebookDailyLogRevocation[] = [];
  try {
    [currentNotes, currentMessages, conversations] = await Promise.all([
      notes.length
        ? models.Notebook.find({
            ...scope,
            kind: 'note',
            archived: false,
            id: { $in: [...new Set(notes.map((source) => source.id))] },
          })
            .select('id title content source createdAt updatedAt __v')
            .exec()
        : Promise.resolve([]),
      messages.length
        ? models.Message.find({
            ...scope,
            ...unexpired,
            messageId: { $in: [...new Set(messages.map((source) => source.messageId))] },
            isTemporary: { $ne: true },
            unfinished: { $ne: true },
            error: { $ne: true },
            'subagentTask.status': { $nin: ['running', 'error', 'cancelled'] },
          })
            .select('messageId conversationId text isCreatedByUser createdAt updatedAt')
            .exec()
        : Promise.resolve([]),
      messages.length
        ? models.Conversation.find({
            ...scope,
            ...unexpired,
            isTemporary: { $ne: true },
            conversationId: { $in: [...new Set(messages.map((source) => source.conversationId))] },
          })
            .select('conversationId')
            .exec()
        : Promise.resolve([]),
    ]);
    // Check the revocation fence after source reads so a marker written while
    // those reads are in flight cannot be missed by this snapshot.
    if (messages.length > 0) {
      revokedConversations = await models.NotebookDailyLogRevocation.find({
        user: ownerId,
        tenantId: tenantId ?? null,
        conversationId: { $in: [...new Set(messages.map((source) => source.conversationId))] },
      })
        .select('conversationId')
        .exec();
    }
  } catch (cause) {
    throw new DailyLogError('DAILY_LOG_SOURCE_READ_FAILED', { cause });
  }
  const noteById = new Map(currentNotes.map((note) => [note.id, note]));
  const messageById = new Map(
    currentMessages.map((message) => [
      JSON.stringify([message.conversationId, message.messageId]),
      message,
    ]),
  );
  const accessibleConversations = new Set(conversations.map((row) => row.conversationId));
  const revokedConversationIds = new Set(revokedConversations.map((row) => row.conversationId));
  for (const row of rows) {
    const provenance = provenanceById.get(row.id);
    if (!provenance) continue;
    for (const source of provenance.sources) {
      if (source.kind === 'note') {
        const note = noteById.get(source.id);
        if (
          !note ||
          note.__v !== source.revision ||
          note.createdAt?.toISOString() !== source.createdAt ||
          note.updatedAt?.toISOString() !== source.updatedAt ||
          note.source.kind !== source.source.kind ||
          note.source.reference !== source.source.reference ||
          digest(JSON.stringify([note.title, note.content])) !== source.sha256
        ) {
          invalid.add(row.id);
          break;
        }
        continue;
      }
      if (revokedConversationIds.has(source.conversationId)) {
        invalid.add(row.id);
        break;
      }
      const message = messageById.get(JSON.stringify([source.conversationId, source.messageId]));
      if (
        !accessibleConversations.has(source.conversationId) ||
        !message ||
        message.createdAt?.toISOString() !== source.createdAt ||
        message.updatedAt?.toISOString() !== source.updatedAt ||
        (message.isCreatedByUser ? 'user' : 'assistant') !== source.role ||
        !message.text ||
        digest(message.text) !== source.sha256
      ) {
        invalid.add(row.id);
        break;
      }
    }
  }
  return new Set(rows.map((row) => row.id).filter((id) => !invalid.has(id)));
}

/** Omit individual stale or malformed snapshots; operational source read failures still throw. */
export async function filterDailyLogSources<T extends DailyLogSourceSnapshot>(
  rows: readonly T[],
  models: DailyLogModels,
  ownerId: string,
  tenantId: string | undefined,
  now: Date = new Date(),
): Promise<T[]> {
  const currentIds = await currentDailyLogIds(rows, models, ownerId, tenantId, now);
  return rows.filter((row) => currentIds.has(row.id));
}

/** Generation replay remains strict: a single stale source invalidates the saved snapshot. */
export async function verifyDailyLogSources(
  rows: readonly INotebook[],
  models: DailyLogModels,
  ownerId: string,
  tenantId: string | undefined,
  now: Date = new Date(),
): Promise<void> {
  const currentIds = await currentDailyLogIds(rows, models, ownerId, tenantId, now);
  if (currentIds.size !== rows.length) throw new DailyLogError('DAILY_LOG_SOURCE_REVOKED');
}

function localDay(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function validate(input: DailyLogInput, now: Date) {
  if (!mongoose.isObjectIdOrHexString(input.ownerId)) throw new DailyLogError('AUTH_REQUIRED');
  if (getUserId() && getUserId() !== input.ownerId)
    throw new DailyLogError('DAILY_LOG_OWNER_MISMATCH');
  const tenantId = getNativeTenantId();
  if (tenantId === SYSTEM_TENANT_ID) throw new DailyLogError('DAILY_LOG_TENANT_REQUIRED');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw new DailyLogError('INVALID_DAILY_LOG_DAY');
  const midnight = new Date(`${input.day}T00:00:00.000Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== input.day)
    throw new DailyLogError('INVALID_DAILY_LOG_DAY');
  if (typeof input.timezone !== 'string' || !input.timezone.trim())
    throw new DailyLogError('INVALID_DAILY_LOG_TIMEZONE');
  let timezone: string;
  try {
    timezone = new Intl.DateTimeFormat('en', { timeZone: input.timezone }).resolvedOptions()
      .timeZone;
  } catch (cause) {
    throw new DailyLogError('INVALID_DAILY_LOG_TIMEZONE', { cause });
  }
  if (!Number.isFinite(now.getTime())) throw new DailyLogError('INVALID_DAILY_LOG_CLOCK');
  if (input.day > localDay(now, timezone)) throw new DailyLogError('DAILY_LOG_FUTURE_DAY');
  return { timezone, tenantId, midnight };
}

async function persisted(
  row: INotebook,
  input: DailyLogInput,
  timezone: string,
  status: 'created' | 'existing',
  models: DailyLogModels,
  tenantId: string | undefined,
  now: Date,
): Promise<DailyLogResult> {
  const provenance = verifyDailyLogRecord(row);
  if (provenance.day !== input.day || provenance.timezone !== timezone)
    throw new DailyLogError('DAILY_LOG_ID_CONFLICT');
  try {
    await verifyDailyLogSources([row], models, input.ownerId.toLowerCase(), tenantId, now);
  } catch (cause) {
    if (cause instanceof DailyLogError && cause.code === 'DAILY_LOG_SOURCE_REVOKED') {
      try {
        await models.Notebook.deleteOne({
          user: input.ownerId.toLowerCase(),
          tenantId: tenantId ?? { $exists: false },
          id: row.id,
          kind: 'daily_log',
        }).exec();
      } catch (purgeCause) {
        throw new DailyLogError('DAILY_LOG_REVOCATION_PURGE_FAILED', { cause: purgeCause });
      }
    }
    throw cause;
  }
  return {
    status,
    provenance,
    item: {
      id: row.id,
      revision: row.__v,
      kind: row.kind,
      title: row.title,
      content: row.content,
      source: { kind: row.source.kind, reference: row.source.reference },
      archived: row.archived,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
}

const quoted = (value: string) =>
  value
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

/** Immutable first snapshot per owner/local day/canonical timezone, not a business-progress summary.
 * Requires the existing unique {user,id} index. Never creates indexes or connects to a database.
 * Provenance is versioned JSON in source.reference; integration must render it as attribution,
 * not expose the raw reference. Read/write errors reject with a stage code and preserved cause.
 */
export async function generateDailyLog(
  input: DailyLogInput,
  models: DailyLogModels,
  now: Date = new Date(),
): Promise<DailyLogResult> {
  const { timezone, tenantId, midnight } = validate(input, now);
  const scope = { user: input.ownerId.toLowerCase(), tenantId: tenantId ?? { $exists: false } };
  const id = `daily:${digest(JSON.stringify([tenantId ?? null, input.ownerId.toLowerCase(), input.day, timezone]))}`;
  const key = { ...scope, id };
  try {
    const indexes = await models.Notebook.collection.indexes();
    if (
      !indexes.some(
        (index) =>
          index.unique === true &&
          !index.sparse &&
          !index.partialFilterExpression &&
          Object.keys(index.key).length === 2 &&
          index.key.user === 1 &&
          index.key.id === 1,
      )
    )
      throw new DailyLogError('DAILY_LOG_INDEX_REQUIRED');
    const existing = await models.Notebook.findOne(key).exec();
    if (existing) return persisted(existing, input, timezone, 'existing', models, tenantId, now);
  } catch (cause) {
    if (cause instanceof DailyLogError) throw cause;
    throw new DailyLogError('DAILY_LOG_READ_FAILED', { cause });
  }

  const dayFilter = (field: 'createdAt' | 'updatedAt') => ({
    [field]: {
      $gte: new Date(midnight.getTime() - 36 * 60 * 60 * 1000),
      $lt: new Date(midnight.getTime() + 60 * 60 * 60 * 1000),
      $lte: now,
    },
    $expr: {
      $eq: [{ $dateToString: { date: `$${field}`, format: '%Y-%m-%d', timezone } }, input.day],
    },
  });
  const unexpired = { $or: [{ expiredAt: null }, { expiredAt: { $gt: now } }] };
  let notes: INotebook[];
  let messages: IMessage[];
  try {
    [notes, messages] = await Promise.all([
      models.Notebook.find({ ...scope, kind: 'note', archived: false, ...dayFilter('updatedAt') })
        .select('id title content source createdAt updatedAt __v')
        .sort({ updatedAt: 1, id: 1 })
        .limit(DAILY_LOG_SOURCE_LIMIT + 1)
        .exec(),
      models.Message.find({
        ...scope,
        ...dayFilter('createdAt'),
        ...unexpired,
        text: { $regex: '\\S' },
        isTemporary: { $ne: true },
        unfinished: { $ne: true },
        error: { $ne: true },
        updatedAt: { $lte: now },
        isCreatedByUser: { $in: [true, false] },
        'subagentTask.status': { $nin: ['running', 'error', 'cancelled'] },
      })
        .select('messageId conversationId text isCreatedByUser createdAt updatedAt')
        .sort({ createdAt: 1, messageId: 1 })
        .limit(DAILY_LOG_SOURCE_LIMIT + 1)
        .exec(),
    ]);
    if (notes.length > DAILY_LOG_SOURCE_LIMIT || messages.length > DAILY_LOG_SOURCE_LIMIT)
      throw new DailyLogError('DAILY_LOG_SOURCE_LIMIT_EXCEEDED');
    if (messages.length) {
      const conversations = await models.Conversation.find({
        ...scope,
        ...unexpired,
        isTemporary: { $ne: true },
        conversationId: { $in: [...new Set(messages.map((message) => message.conversationId))] },
      })
        .select('conversationId')
        .exec();
      const accessible = new Set(conversations.map((conversation) => conversation.conversationId));
      messages = messages.filter((message) => accessible.has(message.conversationId));
    }
  } catch (cause) {
    if (cause instanceof DailyLogError) throw cause;
    throw new DailyLogError('DAILY_LOG_SOURCE_READ_FAILED', { cause });
  }
  if (!notes.length && !messages.length)
    return { status: 'empty', day: input.day, timezone, capturedAt: now.toISOString() };

  const sources: DailyLogProvenance['sources'] = [];
  const sections = [
    `# Daily work journal — ${input.day} (${timezone})`,
    'Source-derived journal: verbatim recorded text, not verified business progress. No decisions, task completion or actions are inferred.',
    `Snapshot captured: ${now.toISOString()}. This is the first saved snapshot, not a complete-day or all-source report.`,
    selectionText,
  ];
  for (const note of notes) {
    sources.push({
      kind: 'note',
      id: note.id,
      revision: note.__v,
      source: { kind: note.source.kind, reference: note.source.reference },
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt.toISOString(),
      sha256: digest(JSON.stringify([note.title, note.content])),
    });
    sections.push(
      `## Recorded note\nSource: notebook:${encodeURIComponent(note.id)} (revision ${note.__v})\nUpdated: ${note.updatedAt.toISOString()}\n\n${quoted(note.title)}\n\n${quoted(note.content)}`,
    );
  }
  for (const message of messages) {
    if (!message.text || !message.createdAt || !message.updatedAt)
      throw new DailyLogError('DAILY_LOG_SOURCE_INVALID');
    const role = message.isCreatedByUser ? 'user' : 'assistant';
    sources.push({
      kind: 'message',
      conversationId: message.conversationId,
      messageId: message.messageId,
      role,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
      sha256: digest(message.text),
    });
    sections.push(
      `## Recorded ${role} message${role === 'assistant' ? ' (unverified claims)' : ''}\nSource: conversation:${encodeURIComponent(message.conversationId)} / message:${encodeURIComponent(message.messageId)}\nCreated: ${message.createdAt.toISOString()}\n\n${quoted(message.text)}`,
    );
  }
  const content = sections.join('\n\n');
  if (content.length > CONTENT_LIMIT) throw new DailyLogError('DAILY_LOG_CONTENT_LIMIT_EXCEEDED');
  const parsed = provenanceSchema.safeParse({
    version: 1,
    producer: 'notebook:daily',
    day: input.day,
    timezone,
    capturedAt: now.toISOString(),
    contentSha256: digest(content),
    selection: selectionText,
    sources,
  });
  if (!parsed.success) throw new DailyLogError('DAILY_LOG_SOURCE_INVALID', { cause: parsed.error });
  const provenance = parsed.data;
  try {
    const row = await models.Notebook.create({
      id,
      user: scope.user,
      ...(tenantId !== undefined ? { tenantId } : {}),
      kind: 'daily_log',
      archived: false,
      title: `Daily work journal — ${input.day}`,
      content,
      source: { kind: 'activity', reference: JSON.stringify(provenance) },
    });
    return await persisted(row, input, timezone, 'created', models, tenantId, now);
  } catch (cause) {
    if (cause instanceof mongoose.mongo.MongoServerError && cause.code === 11000) {
      const existing = await models.Notebook.findOne(key).exec();
      if (existing)
        return await persisted(existing, input, timezone, 'existing', models, tenantId, now);
    }
    if (cause instanceof DailyLogError) throw cause;
    throw new DailyLogError('DAILY_LOG_WRITE_FAILED', { cause });
  }
}
