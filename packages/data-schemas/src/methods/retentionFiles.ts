import { FileContext } from 'librechat-data-provider';
import type { ClientSession, Model } from 'mongoose';
import type { IConversation, IMessage, IMongoFile } from '~/types';

type References = { files?: { file_id?: string }[]; attachments?: { file_id?: string }[] };
type Holder = { ids: string[]; expiredAt?: Date | null };
type Reach = {
  tenantId: string | null;
  /** Only holders that end after this moment, or never, can keep a file. */
  after: Date;
  exclude?: { user: string; conversationId: string };
};
type Due = Pick<IMongoFile, '_id' | 'file_id' | 'tenantId' | 'expiredAt' | 'retentionHold'>;

/** Most file IDs one holder lookup carries, which bounds the size of Mongo's `$in` predicate. */
const BATCH = 256;
/**
 * How long a file a permanent holder still keeps waits before the next look. Fixed on purpose: it
 * only paces holder lookups, which the file sweep's own interval and limit already bound, and a
 * day matches the longest ordinary retry delay of that sweep. An upload can outlast its last
 * permanent holder by about this long.
 */
const RECHECK_MS = 24 * 60 * 60 * 1000;

export type ReleaseResult = { examined: number; released: number };

function fileIds(message: References): string[] {
  return [...(message.files ?? []), ...(message.attachments ?? [])]
    .map((file) => file?.file_id)
    .filter((id): id is string => typeof id === 'string');
}

/** The items under the instant each one belongs to. */
function bucket<T>(items: T[], instant: (item: T) => number): Map<number, T[]> {
  const buckets = new Map<number, T[]>();
  for (const item of items) {
    const time = instant(item);
    const group = buckets.get(time);
    if (group) group.push(item);
    else buckets.set(time, [item]);
  }
  return buckets;
}

/** The conversations and messages that reference one of `ids` and outlast `after`, or never end. */
async function* holders(
  mongoose: typeof import('mongoose'),
  ids: string[],
  { tenantId, after, exclude }: Reach,
  session?: ClientSession,
): AsyncGenerator<Holder> {
  const Conversation = mongoose.models.Conversation as Model<IConversation>;
  const Message = mongoose.models.Message as Model<IMessage>;
  const others = {
    tenantId,
    $and: [{ $or: [{ expiredAt: null }, { expiredAt: { $gt: after } }] }],
    ...(exclude && { $nor: [exclude] }),
  };
  const found = { $in: ids };
  const conversations = Conversation.find({ ...others, files: found })
    .select('files expiredAt')
    .session(session ?? null)
    .lean<Pick<IConversation, 'files' | 'expiredAt'>[]>()
    .cursor();
  for await (const holder of conversations) {
    yield { ids: holder.files ?? [], expiredAt: holder.expiredAt };
  }
  const rows = Message.find({
    ...others,
    $or: [{ 'files.file_id': found }, { 'attachments.file_id': found }],
  })
    .select('files.file_id attachments.file_id expiredAt')
    .session(session ?? null)
    .lean<(References & { expiredAt?: Date })[]>()
    .cursor();
  for await (const row of rows) {
    yield { ids: fileIds(row), expiredAt: row.expiredAt };
  }
}

/**
 * A fork reuses the original file IDs. Check permanent holders before expiring file bytes.
 *
 * A file a permanent holder keeps loses its deadline and records the one retention selected for it
 * in `retentionHold`, so `releaseHeldFiles` can apply it once no permanent holder remains.
 */
export async function retainConversationFiles(
  mongoose: typeof import('mongoose'),
  scope: { user: string; tenantId: string | null; conversationId: string },
  expiredAt: Date,
  session?: ClientSession,
): Promise<void> {
  if (!mongoose.isObjectIdOrHexString(scope.user)) return;
  const Conversation = mongoose.models.Conversation as Model<IConversation>;
  const Message = mongoose.models.Message as Model<IMessage>;
  const File = mongoose.models.File as Model<IMongoFile>;
  const owner = { user: scope.user, tenantId: scope.tenantId };
  const reach = {
    tenantId: scope.tenantId,
    after: expiredAt,
    exclude: { user: scope.user, conversationId: scope.conversationId },
  };
  const eligible = {
    ...owner,
    context: {
      $nin: [
        FileContext.agents,
        FileContext.assistants,
        FileContext.skill_file,
        FileContext.avatar,
      ],
    },
  };
  const pending = new Set<string>();
  const flush = async () => {
    if (!pending.size) return;
    const ids = [...pending];
    const deadlines = new Map(ids.map((id) => [id, expiredAt.getTime()]));
    const kept = new Set<string>();
    for await (const holder of holders(mongoose, ids, reach, session)) {
      for (const id of holder.ids) {
        const current = deadlines.get(id);
        if (current == null) continue;
        if (holder.expiredAt == null) kept.add(id);
        else deadlines.set(id, Math.max(current, holder.expiredAt.getTime()));
      }
    }
    const deadline = (id: string) => deadlines.get(id) ?? 0;
    const dated = bucket(
      ids.filter((id) => !kept.has(id)),
      deadline,
    );
    const held = bucket(
      ids.filter((id) => kept.has(id)),
      deadline,
    );
    const options = { timestamps: false as const, session };
    for (const [time, group] of dated) {
      const date = new Date(time);
      await File.updateMany(
        {
          ...eligible,
          file_id: { $in: group },
          $or: [{ expiredAt: { $ne: date } }, { retentionHold: { $ne: null } }],
        },
        { $set: { expiredAt: date }, $unset: { retentionHold: 1 } },
        options,
      );
    }
    for (const [time, group] of held) {
      const hold = new Date(time);
      await File.updateMany(
        {
          ...eligible,
          file_id: { $in: group },
          $or: [
            { expiredAt: { $ne: null } },
            { retentionHold: null },
            { retentionHold: { $lt: hold } },
          ],
        },
        { $unset: { expiredAt: 1 }, $max: { retentionHold: hold } },
        options,
      );
    }
    pending.clear();
  };
  // Limit the size of Mongo's $in predicate even on a large imported history.
  const add = async (ids: string[]) => {
    for (const id of ids) {
      pending.add(id);
      if (pending.size === BATCH) await flush();
    }
  };
  const parent = await Conversation.findOne(scope)
    .select('files')
    .session(session ?? null)
    .lean<Pick<IConversation, 'files'>>();
  await add(parent?.files ?? []);
  const messages = Message.find({
    ...scope,
    $or: [{ 'files.0': { $exists: true } }, { 'attachments.0': { $exists: true } }],
  })
    .select('files.file_id attachments.file_id')
    .session(session ?? null)
    .lean<References[]>()
    .cursor();
  for await (const row of messages) await add(fileIds(row));
  const owned = File.find(scope)
    .select('file_id')
    .session(session ?? null)
    .lean<Pick<IMongoFile, 'file_id'>[]>()
    .cursor();
  for await (const file of owned) await add([file.file_id]);
  await flush();
}

/** What the live holders of `ids` say: which are kept by a permanent one, and how long the rest are held. */
async function survey(
  mongoose: typeof import('mongoose'),
  ids: string[],
  reach: Reach,
): Promise<{ kept: Set<string>; until: Map<string, number> }> {
  const wanted = new Set(ids);
  const kept = new Set<string>();
  const until = new Map<string, number>();
  for await (const holder of holders(mongoose, ids, reach)) {
    for (const id of holder.ids) {
      if (!wanted.has(id)) continue;
      if (holder.expiredAt == null) kept.add(id);
      else until.set(id, Math.max(until.get(id) ?? 0, holder.expiredAt.getTime()));
    }
  }
  return { kept, until };
}

/**
 * Applies the deadline of every file a permanent holder was keeping once no permanent holder is
 * left, so the file sweep removes it as it would have without that holder.
 *
 * Only files `retainConversationFiles` marked with `retentionHold` are looked at, never a plain
 * upload, and at most `limit` per pass, oldest mark first. A mark is not looked at before the
 * deadline it carries, since the file would still be live without its holder. A file whose
 * permanent holder remains is looked at again a day later. Holders are searched in the file's own
 * tenant, whoever owns them, so a reference never has to be proven to be the owner's.
 *
 * A write only applies to a file that is still marked and due, so a conversion that raised or
 * cleared the mark in the meantime wins. Holders are read again after the deadline is written: a
 * file that a permanent attachment reached in between goes back to waiting for its holder, and one
 * a dated chat attached keeps its deadline until that chat ends.
 */
export async function releaseHeldFiles(
  mongoose: typeof import('mongoose'),
  { limit = 100, now = new Date() }: { limit?: number; now?: Date } = {},
): Promise<ReleaseResult> {
  const File = mongoose.models.File as Model<IMongoFile>;
  const options = { timestamps: false as const };
  const waiting = new Date(now.getTime() + RECHECK_MS);
  const ids = (files: Due[]) => [...new Set(files.map((file) => file.file_id))];
  const settle = async (batch: Due[], tenantId: string | null): Promise<number> => {
    const reach = { tenantId, after: now };
    const { kept, until } = await survey(mongoose, ids(batch), reach);
    const waits = batch.filter((file) => kept.has(file.file_id));
    if (waits.length) {
      await File.updateMany(
        {
          _id: { $in: waits.map((file) => file._id) },
          expiredAt: null,
          retentionHold: { $lte: now },
        },
        { $set: { retentionHold: waiting } },
        options,
      );
    }
    const freed = bucket(
      batch.filter((file) => !kept.has(file.file_id)),
      (file) => Math.max(file.retentionHold?.getTime() ?? 0, until.get(file.file_id) ?? 0),
    );
    let applied = 0;
    for (const [time, group] of freed) {
      const result = await File.updateMany(
        {
          _id: { $in: group.map((file) => file._id) },
          expiredAt: null,
          retentionHold: { $lte: now },
        },
        { $set: { expiredAt: new Date(time) }, $unset: { retentionHold: 1 } },
        options,
      );
      applied += result.modifiedCount;
    }
    if (!applied) return 0;
    // An attachment can land between the read above and the write: look once more, so that a
    // permanent one takes the file back and a dated one extends its deadline.
    const again = await survey(mongoose, ids([...freed.values()].flat()), reach);
    let reverted = 0;
    for (const [time, group] of freed) {
      const raced = group.filter((file) => again.kept.has(file.file_id));
      if (raced.length) {
        const result = await File.updateMany(
          { _id: { $in: raced.map((file) => file._id) }, expiredAt: new Date(time) },
          { $unset: { expiredAt: 1 }, $set: { retentionHold: waiting } },
          options,
        );
        reverted += result.modifiedCount;
      }
      const later = (file: Due) => again.until.get(file.file_id) ?? 0;
      const extended = group.filter((file) => !again.kept.has(file.file_id) && later(file) > time);
      for (const [until, files] of bucket(extended, later)) {
        await File.updateMany(
          { _id: { $in: files.map((file) => file._id) }, expiredAt: new Date(time) },
          { $set: { expiredAt: new Date(until) } },
          options,
        );
      }
    }
    return applied - reverted;
  };

  const due = await File.find({ retentionHold: { $lte: now }, trashedAt: null })
    .select('+retentionHold file_id tenantId expiredAt')
    .sort({ retentionHold: 1 })
    .limit(Math.max(1, limit))
    .lean<Due[]>();
  const stale = due.filter((file) => file.expiredAt != null).map((file) => file._id);
  if (stale.length) {
    // Another writer dated the file after it was marked, so there is nothing left to apply.
    await File.updateMany(
      { _id: { $in: stale }, expiredAt: { $ne: null } },
      { $unset: { retentionHold: 1 } },
      options,
    );
  }
  const tenants = new Map<string | null, Due[]>();
  for (const file of due) {
    if (file.expiredAt != null) continue;
    const tenant = file.tenantId ?? null;
    const files = tenants.get(tenant);
    if (files) files.push(file);
    else tenants.set(tenant, [file]);
  }
  let released = 0;
  for (const [tenantId, files] of tenants) {
    for (let start = 0; start < files.length; start += BATCH) {
      released += await settle(files.slice(start, start + BATCH), tenantId);
    }
  }
  return { examined: due.length, released };
}
