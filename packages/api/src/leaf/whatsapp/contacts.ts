import { z } from 'zod';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  ContactNames,
  ContactNameSource,
  WhatsAppContact,
  WhatsAppContactsPage,
} from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppSourceStore } from './types';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';

const namePriority: ContactNameSource[] = [
  'alias',
  'system_name',
  'full_name',
  'push_name',
  'business_name',
  'first_name',
];
const sourceText = z
  .string()
  .refine((value) => !value.includes('\0'))
  .nullable();
export const whatsappContactId = z
  .string()
  .max(256)
  .regex(/^\d+@(?:s\.whatsapp\.net|lid)$/)
  .refine((value) => value === value.trim());
const epoch = z
  .number()
  .int()
  .nonnegative()
  .safe()
  .refine((value) => Number.isFinite(new Date(value * 1000).getTime()));
const namesRow = z.object({
  jid: whatsappContactId,
  invalid_name_text: z.literal(0),
  alias: sourceText,
  system_name: sourceText,
  full_name: sourceText,
  push_name: sourceText,
  business_name: sourceText,
  first_name: sourceText,
  alias_updated_at: epoch.nullable(),
});
const displayRow = namesRow.extend({
  invalid_phone_text: z.literal(0),
  phone: sourceText,
});
const contactRow = displayRow.extend({
  updated_at: epoch,
});
const cursorRow = z
  .object({
    v: z.literal(1),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    id: whatsappContactId,
  })
  .strict();
const pageSize = 100;
const technicalName = /^\S+@(s\.whatsapp\.net|lid|g\.us|c\.us)$/i;

export function resolveWhatsAppContactName(names: ContactNames): {
  displayName?: string;
  nameSource?: ContactNameSource;
} {
  for (const source of namePriority) {
    const value = names[source];
    if (value !== undefined && value.trim().length > 0 && !technicalName.test(value.trim()))
      return { displayName: value, nameSource: source };
  }
  return {};
}

function rawNames(row: z.infer<typeof namesRow>): ContactNames {
  const names: ContactNames = {};
  for (const source of namePriority) {
    if (row[source] !== null) names[source] = row[source];
  }
  return names;
}

function requireColumns(database: DatabaseSync, table: string, required: string[]) {
  const names = new Set(
    database
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => row.name),
  );
  if (required.some((name) => !names.has(name)))
    throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  return names;
}

/** Only the verified v0.20 contact_aliases schema supplies local aliases. */
function whatsAppContactProjection(database: DatabaseSync): {
  names: string;
  join: string;
  aliasTimestamp: string;
  phone: string;
} {
  const columns = requireColumns(database, 'contacts', [
    'jid',
    ...namePriority.filter((key) => key !== 'alias'),
  ]);
  const aliases = database
    .prepare("SELECT name FROM sqlite_master WHERE name='contact_aliases'")
    .all();
  if (aliases.length > 0)
    requireColumns(database, 'contact_aliases', ['jid', 'alias', 'updated_at']);
  return {
    names: `${aliases.length > 0 ? 'a.alias' : 'NULL AS alias'},c.system_name,c.full_name,c.push_name,c.business_name,c.first_name,
      CASE WHEN ${['c.jid', ...namePriority.filter((key) => key !== 'alias').map((key) => `c.${key}`), ...(aliases.length > 0 ? ['a.alias'] : [])].map((field) => `instr(${field},char(0))>0`).join(' OR ')} THEN 1 ELSE 0 END AS invalid_name_text`,
    join: aliases.length > 0 ? 'LEFT JOIN contact_aliases a ON a.jid=c.jid' : '',
    aliasTimestamp:
      aliases.length > 0 ? 'a.updated_at AS alias_updated_at' : 'NULL AS alias_updated_at',
    phone: columns.has('phone')
      ? 'c.phone,CASE WHEN instr(c.phone,char(0))>0 THEN 1 ELSE 0 END AS invalid_phone_text'
      : 'NULL AS phone,0 AS invalid_phone_text',
  };
}

function sourcePhone(row: z.infer<typeof displayRow>): { phone?: string } {
  return row.jid.endsWith('@lid') || row.phone === null || row.phone.trim().length === 0
    ? {}
    : { phone: row.phone };
}

export function readWhatsAppContactNames(
  database: DatabaseSync,
  ids: readonly string[],
): Map<string, ReturnType<typeof resolveWhatsAppContactName> & { phone?: string }> {
  const projection = whatsAppContactProjection(database);
  const result = new Map<
    string,
    ReturnType<typeof resolveWhatsAppContactName> & { phone?: string }
  >();
  const unique = [...new Set(ids.filter((id) => whatsappContactId.safeParse(id).success))];
  for (let offset = 0; offset < unique.length; offset += pageSize) {
    const batch = unique.slice(offset, offset + pageSize);
    const rows = database
      .prepare(
        `SELECT c.jid,${projection.names},${projection.aliasTimestamp},${projection.phone} FROM contacts c ${projection.join}
      WHERE c.jid IN (${batch.map(() => '?').join(',')})`,
      )
      .all(...batch);
    for (const raw of rows) {
      const parsed = displayRow.safeParse(raw);
      if (!parsed.success || result.has(parsed.data.jid))
        throw new FoundationError('WHATSAPP_CONTACT_SOURCE_INVALID');
      result.set(parsed.data.jid, {
        ...resolveWhatsAppContactName(rawNames(parsed.data)),
        ...sourcePhone(parsed.data),
      });
    }
  }
  return result;
}

/** Returns only JIDs present in this account's own local contacts table. */
export function readWhatsAppContactIds(path: string, ids: readonly string[]): Set<string> {
  const requested = [...new Set(ids.filter((id) => whatsappContactId.safeParse(id).success))];
  if (requested.length === 0) return new Set();
  return withWhatsAppContactsSource(path, (database) => {
    requireColumns(database, 'contacts', ['jid']);
    const found = new Set<string>();
    for (let offset = 0; offset < requested.length; offset += pageSize) {
      const batch = requested.slice(offset, offset + pageSize);
      const rows = database
        .prepare(`SELECT jid FROM contacts WHERE jid IN (${batch.map(() => '?').join(',')})`)
        .all(...batch);
      for (const row of rows) {
        if (typeof row.jid !== 'string' || !whatsappContactId.safeParse(row.jid).success)
          throw new FoundationError('WHATSAPP_CONTACT_SOURCE_INVALID');
        found.add(row.jid);
      }
    }
    return found;
  });
}

export function withWhatsAppContactsSource<T>(
  path: string,
  read: (database: DatabaseSync) => T,
): T {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    database.exec('PRAGMA busy_timeout=250; BEGIN');
    const result = read(database);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    database.close();
  }
}

/** Keeps one read-only snapshot alive across bounded PostgreSQL candidate batches. */
export async function withWhatsAppContactsSnapshot<T>(
  path: string,
  read: (database: DatabaseSync) => Promise<T>,
): Promise<T> {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    database.exec('PRAGMA busy_timeout=250; BEGIN');
    const result = await read(database);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    if (error instanceof Error && 'code' in error && error.code === 'ERR_SQLITE_ERROR')
      throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
    throw error;
  } finally {
    database.close();
  }
}

function contactFromRow(raw: object, accountId: string): WhatsAppContact {
  const parsed = contactRow.safeParse(raw);
  if (!parsed.success) throw new FoundationError('WHATSAPP_CONTACT_SOURCE_INVALID');
  const row = parsed.data;
  const names = rawNames(row);
  const updated =
    row.alias_updated_at === null ? row.updated_at : Math.max(row.updated_at, row.alias_updated_at);
  return {
    id: row.jid,
    accountId,
    source: 'whatsapp',
    scope: 'personal',
    names,
    ...resolveWhatsAppContactName(names),
    ...sourcePhone(row),
    updatedAt: new Date(updated * 1000).toISOString(),
  };
}

export function normalizeWhatsAppContactQuery(input: string | undefined): string {
  if (input === undefined) return '';
  const parsed = z
    .string()
    .max(256)
    .refine((value) => !value.includes('\0'))
    .safeParse(input);
  if (!parsed.success) throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
  return parsed.data.trim();
}

function decodeContactCursor(cursor: string | undefined, scope: string): string | undefined {
  if (cursor === undefined) return undefined;
  if (cursor.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(cursor))
    throw new FoundationError('WHATSAPP_CURSOR_INVALID');
  try {
    const buffer = Buffer.from(cursor, 'base64url');
    const parsed = cursorRow.safeParse(JSON.parse(buffer.toString('utf8')));
    if (buffer.toString('base64url') !== cursor || !parsed.success || parsed.data.scope !== scope)
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    return parsed.data.id;
  } catch {
    throw new FoundationError('WHATSAPP_CURSOR_INVALID');
  }
}

export function readWhatsAppContactsSource(
  path: string,
  binding: WhatsAppBinding,
  query?: string,
  cursor?: string,
): WhatsAppContactsPage {
  const term = normalizeWhatsAppContactQuery(query);
  const scope = createHash('sha256')
    .update(
      JSON.stringify([
        'contacts',
        binding.tenantId,
        binding.riverUserId,
        binding.accountId,
        path,
        term,
      ]),
    )
    .digest('hex');
  const after = decodeContactCursor(cursor, scope);
  return withWhatsAppContactsSource(path, (database) => {
    requireColumns(database, 'contacts', ['phone', 'updated_at']);
    const projection = whatsAppContactProjection(database);
    const needle = term.toLowerCase();
    const digits = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, '') : '';
    database.function('contact_matches', { deterministic: true }, (value) =>
      typeof value === 'string' && value.toLowerCase().includes(needle) ? 1 : 0,
    );
    database.function('contact_name_matches', { deterministic: true }, (value) =>
      typeof value === 'string' &&
      !technicalName.test(value.trim()) &&
      value.trim().length > 0 &&
      value.toLowerCase().includes(needle)
        ? 1
        : 0,
    );
    database.function('contact_phone_matches', { deterministic: true }, (value) =>
      digits.length > 0 && typeof value === 'string' && value.replace(/\D/g, '').includes(digits)
        ? 1
        : 0,
    );
    database.function('contact_jid_phone_matches', { deterministic: true }, (value) => {
      const match = typeof value === 'string' ? /^(\d+)@s\.whatsapp\.net$/.exec(value) : null;
      return digits.length > 0 && match?.[1].includes(digits) ? 1 : 0;
    });
    const searchable = [...namePriority.filter((key) => key !== 'alias').map((key) => `c.${key}`)];
    if (projection.join) searchable.push('a.alias');
    database.function('contact_has_human_name', { deterministic: true }, (value) =>
      typeof value === 'string' && value.trim().length > 0 && !technicalName.test(value.trim())
        ? 1
        : 0,
    );
    const hasHumanName = searchable.map((field) => `contact_has_human_name(${field})`).join(' OR ');
    const rows = database
      .prepare(
        `SELECT c.jid,c.phone,c.updated_at,${projection.names},${projection.aliasTimestamp},
        CASE WHEN instr(c.phone,char(0))>0 THEN 1 ELSE 0 END AS invalid_phone_text
      FROM contacts c ${projection.join}
      WHERE (c.jid LIKE '%@s.whatsapp.net' OR (c.jid LIKE '%@lid'
        AND length(substr(c.jid,1,length(c.jid)-4))>0
        AND substr(c.jid,1,length(c.jid)-4) NOT GLOB '*[^0-9]*'))
        AND (${hasHumanName} OR c.jid LIKE '%@s.whatsapp.net')
        AND (? IS NULL OR c.jid COLLATE BINARY > ?)
        AND (? = '' OR ${searchable.map((field) => `contact_name_matches(${field})`).join(' OR ')}
          OR (c.jid LIKE '%@s.whatsapp.net' AND (contact_matches(c.jid)
            OR contact_matches(c.phone) OR contact_phone_matches(c.phone)
            OR contact_jid_phone_matches(c.jid)))
          OR (c.jid LIKE '%@lid' AND lower(c.jid)=lower(?)))
      ORDER BY c.jid COLLATE BINARY LIMIT 101`,
      )
      .all(after ?? null, after ?? null, term, term);
    const contacts = rows.map((row) => contactFromRow(row, binding.accountId));
    if (new Set(contacts.map((contact) => contact.id)).size !== contacts.length)
      throw new FoundationError('WHATSAPP_CONTACT_SOURCE_INVALID');
    const items = contacts.slice(0, pageSize);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor:
        contacts.length > pageSize
          ? Buffer.from(JSON.stringify({ v: 1, scope, id: last.id })).toString('base64url')
          : null,
      sourceReadAt: new Date().toISOString(),
    };
  });
}

export function readWhatsAppContactSource(
  path: string,
  accountId: string,
  id: string,
): WhatsAppContact {
  if (!whatsappContactId.safeParse(id).success)
    throw new FoundationError('WHATSAPP_CONTACT_ID_INVALID');
  return withWhatsAppContactsSource(path, (database) => {
    requireColumns(database, 'contacts', ['phone', 'updated_at']);
    const projection = whatsAppContactProjection(database);
    const rows = database
      .prepare(
        `SELECT c.jid,c.phone,c.updated_at,${projection.names},${projection.aliasTimestamp},
        CASE WHEN instr(c.phone,char(0))>0 THEN 1 ELSE 0 END AS invalid_phone_text
      FROM contacts c ${projection.join} WHERE c.jid=?`,
      )
      .all(id);
    if (rows.length === 0) throw new FoundationError('WHATSAPP_CONTACT_NOT_FOUND');
    if (rows.length !== 1) throw new FoundationError('WHATSAPP_CONTACT_SOURCE_INVALID');
    return contactFromRow(rows[0], accountId);
  });
}

export async function readWhatsAppContacts(
  store: WhatsAppSourceStore,
  binding: WhatsAppBinding,
  query?: string,
  cursor?: string,
): Promise<WhatsAppContactsPage> {
  const path = canonicalWhatsAppSource(binding);
  await store.verifySource(binding, binding.accountId, path);
  return readWhatsAppContactsSource(path, binding, query, cursor);
}
