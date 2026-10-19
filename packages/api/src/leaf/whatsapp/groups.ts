import { z } from 'zod';
import { DatabaseSync } from 'node:sqlite';
import type { WhatsAppGroupInfo, WhatsAppParticipant } from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppSourceStore } from './types';
import { whatsappDirectJidPattern, whatsappGroupJidPattern } from './identifiers';
import { FoundationError } from '../foundation/types';
import { readWhatsAppContactNames } from './contacts';
import { canonicalWhatsAppSource } from './bindings';

export { whatsappDirectJidPattern, whatsappGroupJidPattern } from './identifiers';
const groupId = z
  .string()
  .max(256)
  .regex(new RegExp(whatsappGroupJidPattern))
  .refine((value) => value === value.trim());
const participantId = z
  .string()
  .max(256)
  .regex(new RegExp(whatsappDirectJidPattern))
  .refine((value) => value === value.trim());
const epoch = z
  .number()
  .int()
  .nonnegative()
  .safe()
  .refine((value) => Number.isFinite(new Date(value * 1000).getTime()));
const text = z
  .string()
  .refine((value) => !value.includes('\0'))
  .nullable();
const groupRow = z.object({
  jid: groupId,
  name: text,
  owner_jid: text,
  updated_at: epoch,
});
const participantRow = z.object({
  user_jid: participantId,
  role: z.enum(['member', 'admin', 'superadmin']),
  updated_at: epoch,
});
const columns = {
  groups: ['jid', 'name', 'owner_jid', 'updated_at'],
  group_participants: ['group_jid', 'user_jid', 'role', 'updated_at'],
  contacts: ['jid', 'full_name', 'push_name', 'business_name', 'system_name', 'first_name'],
};

function nonblank(value: string | null): string | undefined {
  return value !== null && value.trim().length > 0 ? value : undefined;
}

/** The oldest participant timestamp bounds freshness; the snapshot does not prove completeness. */
export async function readWhatsAppGroup(
  store: WhatsAppSourceStore,
  binding: WhatsAppBinding,
  chatId: string,
): Promise<WhatsAppGroupInfo> {
  if (!groupId.safeParse(chatId).success) throw new FoundationError('WHATSAPP_GROUP_ID_INVALID');
  await store.chat(binding, binding.accountId, chatId);
  const path = canonicalWhatsAppSource(binding);
  await store.verifySource(binding, binding.accountId, path);
  return readWhatsAppGroupSource(path, chatId);
}

export function readWhatsAppGroupSource(path: string, chatId: string): WhatsAppGroupInfo {
  if (!groupId.safeParse(chatId).success) throw new FoundationError('WHATSAPP_GROUP_ID_INVALID');
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    database.exec('PRAGMA busy_timeout=250; BEGIN');
    for (const [table, required] of Object.entries(columns)) {
      const names = new Set(
        database
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => row.name),
      );
      if (required.some((name) => !names.has(name)))
        throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    }
    const rows = database
      .prepare('SELECT jid,name,owner_jid,updated_at FROM groups WHERE jid=?')
      .all(chatId);
    if (rows.length === 0) throw new FoundationError('WHATSAPP_GROUP_NOT_FOUND');
    if (rows.length !== 1) throw new FoundationError('WHATSAPP_GROUP_SOURCE_INVALID');
    const parsed = groupRow.safeParse(rows[0]);
    if (!parsed.success) throw new FoundationError('WHATSAPP_GROUP_SOURCE_INVALID');
    const group = parsed.data;
    const name = nonblank(group.name);
    const ownerId = nonblank(group.owner_jid);
    if (ownerId !== undefined && !participantId.safeParse(ownerId).success)
      throw new FoundationError('WHATSAPP_GROUP_SOURCE_INVALID');
    const result: WhatsAppGroupInfo = {
      id: group.jid,
      ...(name === undefined ? {} : { name }),
      ...(ownerId === undefined ? {} : { ownerId }),
      updatedAt: new Date(group.updated_at * 1000).toISOString(),
      participants: [],
      source: 'local_wacli_store',
    };
    const participants = database
      .prepare(
        `
      SELECT user_jid,role,updated_at FROM group_participants
      WHERE group_jid=? ORDER BY user_jid COLLATE BINARY`,
      )
      .iterate(chatId);
    let oldest: number | undefined;
    let previous: string | undefined;
    let batch: z.infer<typeof participantRow>[] = [];
    const consume = () => {
      const names = readWhatsAppContactNames(
        database,
        batch.map((row) => row.user_jid),
      );
      for (const row of batch) {
        const current = names.get(row.user_jid);
        const display = current?.displayName ?? current?.phone;
        const participant: WhatsAppParticipant = {
          id: row.user_jid,
          role: row.role,
          ...(display === undefined ? {} : { name: display }),
        };
        result.participants.push(participant);
        oldest = oldest === undefined ? row.updated_at : Math.min(oldest, row.updated_at);
      }
      batch = [];
    };
    for (const raw of participants) {
      const parsed = participantRow.safeParse(raw);
      if (!parsed.success || previous === parsed.data.user_jid)
        throw new FoundationError('WHATSAPP_GROUP_SOURCE_INVALID');
      previous = parsed.data.user_jid;
      batch.push(parsed.data);
      if (batch.length === 100) consume();
    }
    consume();
    if (oldest !== undefined) result.participantsUpdatedAt = new Date(oldest * 1000).toISOString();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    database.close();
  }
}
