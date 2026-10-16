import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  WhatsAppContact,
  ContactSourceLink,
  ContactInteraction,
  ContactInteractionsPage,
} from 'librechat-data-provider';
export type {
  ContactSourceLink,
  ContactInteraction,
  ContactInteractionsPage,
} from 'librechat-data-provider';
import type { WhatsAppOwner } from '../whatsapp/types';
import { whatsappContactId } from '../whatsapp/contacts';
import { FoundationError } from '../foundation/types';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !value.includes('\0'));
const ownerSchema = z.object({ tenantId: id, riverUserId: id });
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const sourceText = z.string().refine((value) => !value.includes('\0'));
const descriptor = z
  .object({
    id: whatsappContactId,
    accountId: id,
    source: z.literal('whatsapp'),
    scope: z.literal('personal'),
    names: z
      .object({
        alias: sourceText.optional(),
        system_name: sourceText.optional(),
        full_name: sourceText.optional(),
        push_name: sourceText.optional(),
        business_name: sourceText.optional(),
        first_name: sourceText.optional(),
      })
      .strict(),
    displayName: sourceText.optional(),
    nameSource: z
      .enum(['alias', 'system_name', 'full_name', 'push_name', 'business_name', 'first_name'])
      .optional(),
    phone: sourceText.optional(),
    updatedAt: timestamp,
  })
  .strict();

interface ContactRow {
  contact_id: string;
  account_id: string;
  source_jid: string;
}

interface InteractionRow {
  interaction_id: string;
  contact_id: string;
  account_id: string;
  chat_id: string;
  message_id: string;
  at: string;
}

interface InteractionSourceRow {
  message_id: string;
  chat_id: string;
  source_message_id: string | null;
  source_chat_id: string | null;
  source_at: string | null;
  at: string | null;
  removed: boolean;
}

const pageSize = 50;
const pageTimestamp = timestamp.refine((value) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value),
);
const interactionUUID = z
  .string()
  .uuid()
  .regex(/^[0-9a-f-]{36}$/);
const cursorSchema = z
  .object({
    v: z.literal(1),
    scope: z.string().regex(/^[0-9a-f]{64}$/),
    at: pageTimestamp,
    id: interactionUUID,
  })
  .strict();

function decodeCursor(cursor: string | undefined, cursorScope: string) {
  if (cursor === undefined) return null;
  if (typeof cursor !== 'string' || cursor.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(cursor))
    throw new FoundationError('CONTACTS_CURSOR_INVALID');
  try {
    const bytes = Buffer.from(cursor, 'base64url');
    const parsed = cursorSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (
      bytes.toString('base64url') !== cursor ||
      !parsed.success ||
      parsed.data.scope !== cursorScope
    )
      throw new FoundationError('CONTACTS_CURSOR_INVALID');
    return parsed.data;
  } catch {
    throw new FoundationError('CONTACTS_CURSOR_INVALID');
  }
}

/** Preserves sub-millisecond precision when comparing the payload with PostgreSQL's timestamp. */
function timestampKey(value: string | null): string | null {
  if (!timestamp.safeParse(value).success || value === null) return null;
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? '';
  if (fraction.length > 6) return null;
  return new Date(value).toISOString().slice(0, 19) + '.' + fraction.padEnd(6, '0') + 'Z';
}

type Authorize = (client: PoolClient) => Promise<void>;
const contactColumns = 'contact_id,account_id,source_jid';
const interactionColumns = `interaction_id,contact_id,account_id,chat_id,message_id,
  to_char(source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`;

function scope(owner: WhatsAppOwner, accountId: string): string[] {
  if (!ownerSchema.safeParse(owner).success) throw new FoundationError('CONTACTS_INVALID_OWNER');
  if (!id.safeParse(accountId).success) throw new FoundationError('CONTACTS_INVALID_ACCOUNT');
  return [owner.tenantId, owner.riverUserId, accountId];
}

function contact(row: ContactRow): ContactSourceLink {
  if (
    !z.string().uuid().safeParse(row.contact_id).success ||
    !id.safeParse(row.account_id).success ||
    !whatsappContactId.safeParse(row.source_jid).success
  )
    throw new FoundationError('CONTACTS_SOURCE_LINK_INVALID');
  return {
    contactId: row.contact_id,
    accountId: row.account_id,
    jid: row.source_jid,
    source: 'whatsapp',
    scope: 'personal',
  };
}

/** Callable persistence foundation only: no routes, permissions, bootstrap startup, or source enrichment is wired here. */
export class ContactsRegistry {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(
    run: (client: PoolClient) => Promise<T>,
    authorize?: Authorize,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      if (authorize) await authorize(client);
      const result = await run(client);
      if (authorize) await authorize(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw Object.assign(new FoundationError('CONTACTS_ROLLBACK_FAILED'), {
          errors: [error, rollbackError],
        });
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  /** Explicit additive bootstrap; requires the existing WhatsApp schema and performs no source migration. */
  async bootstrap(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('leaf_contacts.bootstrap'))");
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS leaf_contacts;
        CREATE TABLE IF NOT EXISTS leaf_contacts.contacts (
          contact_id uuid PRIMARY KEY,
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          account_id text NOT NULL,
          source_jid text COLLATE "C" NOT NULL CHECK (source_jid ~ '^[0-9]+@(s[.]whatsapp[.]net|lid)$'),
          UNIQUE (tenant_id,river_user_id,account_id,source_jid),
          UNIQUE (tenant_id,river_user_id,account_id,contact_id),
          FOREIGN KEY (tenant_id,river_user_id,account_id)
            REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS leaf_contacts.interactions (
          interaction_id uuid PRIMARY KEY,
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          account_id text NOT NULL,
          contact_id uuid NOT NULL,
          chat_id text COLLATE "C" NOT NULL,
          message_id text COLLATE "C" NOT NULL,
          source_timestamp timestamptz NOT NULL,
          UNIQUE (tenant_id,river_user_id,account_id,chat_id,message_id),
          FOREIGN KEY (tenant_id,river_user_id,account_id,contact_id)
            REFERENCES leaf_contacts.contacts (tenant_id,river_user_id,account_id,contact_id) ON DELETE CASCADE,
          FOREIGN KEY (tenant_id,river_user_id,account_id,chat_id,message_id)
            REFERENCES leaf_whatsapp.messages ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS contacts_interactions_page
          ON leaf_contacts.interactions
          (tenant_id,river_user_id,account_id,contact_id,source_timestamp DESC,interaction_id DESC);
      `);
    });
  }

  private async account(client: PoolClient, values: string[]): Promise<void> {
    const result = await client.query<{ canonical_source_ref: string | null }>(
      `SELECT canonical_source_ref FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR SHARE`,
      values,
    );
    if (result.rows.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const canonical = result.rows[0].canonical_source_ref;
    if (
      typeof canonical !== 'string' ||
      !canonical ||
      canonical.includes('\0') ||
      !isAbsolute(canonical)
    )
      throw new FoundationError('CONTACTS_SOURCE_ACCOUNT_UNVERIFIED');
  }

  /** Caller must first readWhatsAppContactSource from the owned canonical binding; descriptors are never request-body proof. */
  async registerWhatsApp(
    owner: WhatsAppOwner,
    accountId: string,
    sourceContact: WhatsAppContact,
    authorize?: Authorize,
  ): Promise<ContactSourceLink> {
    const values = scope(owner, accountId);
    const parsed = descriptor.safeParse(sourceContact);
    if (!parsed.success || parsed.data.accountId !== accountId)
      throw new FoundationError('CONTACTS_SOURCE_DESCRIPTOR_INVALID');
    return this.transaction(async (client) => {
      await this.account(client, values);
      await client.query(
        `INSERT INTO leaf_contacts.contacts (tenant_id,river_user_id,account_id,source_jid,contact_id)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,river_user_id,account_id,source_jid) DO NOTHING`,
        [...values, parsed.data.id, randomUUID()],
      );
      return this.readLink(client, [...values, parsed.data.id]);
    }, authorize);
  }

  private async readLink(client: PoolClient, values: string[]): Promise<ContactSourceLink> {
    const result = await client.query<ContactRow>(
      `SELECT ${contactColumns} FROM leaf_contacts.contacts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_jid=$4 FOR SHARE`,
      values,
    );
    if (result.rows.length !== 1) throw new FoundationError('CONTACTS_SOURCE_LINK_NOT_FOUND');
    if (result.rows[0].account_id !== values[2] || result.rows[0].source_jid !== values[3])
      throw new FoundationError('CONTACTS_SOURCE_LINK_INVALID');
    return contact(result.rows[0]);
  }

  /** Returns only the exact registered link, never cached names/phone or a substitute for a removed source contact. */
  async readWhatsApp(
    owner: WhatsAppOwner,
    accountId: string,
    jid: string,
    authorize?: Authorize,
  ): Promise<ContactSourceLink> {
    const values = scope(owner, accountId);
    if (!whatsappContactId.safeParse(jid).success)
      throw new FoundationError('CONTACTS_INVALID_JID');
    return this.transaction(async (client) => {
      await this.account(client, values);
      return this.readLink(client, [...values, jid]);
    }, authorize);
  }

  async listWhatsAppInteractions(
    owner: WhatsAppOwner,
    accountId: string,
    jid: string,
    cursor?: string,
    authorize?: Authorize,
  ): Promise<ContactInteractionsPage> {
    const values = scope(owner, accountId);
    if (!whatsappContactId.safeParse(jid).success)
      throw new FoundationError('CONTACTS_INVALID_JID');
    const cursorScope = createHash('sha256')
      .update(JSON.stringify(['contacts-interactions', ...values, jid]))
      .digest('hex');
    const after = decodeCursor(cursor, cursorScope);
    return this.transaction(async (client) => {
      await this.account(client, values);
      const link = await this.readLink(client, [...values, jid]);
      const result = await client.query<InteractionRow>(
        `SELECT ${interactionColumns} FROM leaf_contacts.interactions
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND contact_id=$4
           AND ($5::timestamptz IS NULL OR (source_timestamp,interaction_id) < ($5::timestamptz,$6::uuid))
         ORDER BY source_timestamp DESC,interaction_id DESC LIMIT 51 FOR SHARE`,
        [...values, link.contactId, after?.at ?? null, after?.id ?? null],
      );
      if (result.rows.length > pageSize + 1)
        throw new FoundationError('CONTACTS_INTERACTION_SOURCE_INVALID');
      if (result.rows.length === 0) return { items: [], nextCursor: null };
      const captured = await client.query<InteractionSourceRow>(
        `SELECT message_id,chat_id,removed,payload->'id' AS source_message_id,
          payload->'chatId' AS source_chat_id,payload->'timestamp' AS source_at,
          to_char(source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM leaf_whatsapp.messages
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4
           AND message_id=ANY($5::text[]) FOR SHARE`,
        [...values, jid, result.rows.map((row) => row.message_id)],
      );
      const sources = new Map(captured.rows.map((row) => [row.message_id, row]));
      if (sources.size !== captured.rows.length || captured.rows.length !== result.rows.length)
        throw new FoundationError('CONTACTS_INTERACTION_SOURCE_INVALID');
      let previous = after;
      const items = result.rows.map((row): ContactInteraction => {
        const message = sources.get(row.message_id);
        if (
          row.contact_id !== link.contactId ||
          row.account_id !== accountId ||
          row.chat_id !== jid ||
          !id.safeParse(row.message_id).success ||
          !interactionUUID.safeParse(row.interaction_id).success ||
          !pageTimestamp.safeParse(row.at).success ||
          !message ||
          message.removed !== false ||
          message.chat_id !== jid ||
          message.source_message_id !== row.message_id ||
          message.source_chat_id !== jid ||
          message.at !== row.at ||
          timestampKey(message.source_at) !== row.at ||
          (previous &&
            (row.at > previous.at || (row.at === previous.at && row.interaction_id >= previous.id)))
        )
          throw new FoundationError('CONTACTS_INTERACTION_SOURCE_INVALID');
        previous = { v: 1, scope: cursorScope, at: row.at, id: row.interaction_id };
        return {
          interactionId: row.interaction_id,
          contactId: row.contact_id,
          accountId: row.account_id,
          chatId: row.chat_id,
          messageId: row.message_id,
          timestamp: row.at,
          source: 'whatsapp',
          scope: 'personal',
        };
      });
      const last = items[pageSize - 1];
      return {
        items: items.slice(0, pageSize),
        nextCursor:
          items.length > pageSize
            ? Buffer.from(
                JSON.stringify({
                  v: 1,
                  scope: cursorScope,
                  at: last.timestamp,
                  id: last.interactionId,
                }),
              ).toString('base64url')
            : null,
      };
    }, authorize);
  }

  async addWhatsAppInteraction(
    owner: WhatsAppOwner,
    accountId: string,
    contactId: string,
    chatId: string,
    messageId: string,
    authorize?: Authorize,
  ): Promise<ContactInteraction> {
    const values = scope(owner, accountId);
    if (
      !z.string().uuid().safeParse(contactId).success ||
      !whatsappContactId.safeParse(chatId).success ||
      !id.safeParse(messageId).success
    )
      throw new FoundationError('CONTACTS_INTERACTION_INVALID');
    return this.transaction(async (client) => {
      await this.account(client, values);
      const selected = await client.query<ContactRow>(
        `SELECT ${contactColumns} FROM leaf_contacts.contacts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND contact_id=$4 FOR SHARE`,
        [...values, contactId],
      );
      if (selected.rows.length !== 1) throw new FoundationError('CONTACTS_SOURCE_LINK_NOT_FOUND');
      if (selected.rows[0].account_id !== accountId || selected.rows[0].contact_id !== contactId)
        throw new FoundationError('CONTACTS_SOURCE_LINK_INVALID');
      if (contact(selected.rows[0]).jid !== chatId)
        throw new FoundationError('CONTACTS_INTERACTION_CHAT_MISMATCH');
      const reference = [...values, chatId, messageId];
      const captured = await client.query<{
        source_message_id: string;
        source_chat_id: string;
        source_at: string;
        at: string;
      }>(
        `SELECT payload->'id' AS source_message_id,payload->'chatId' AS source_chat_id,
          payload->'timestamp' AS source_at,
          to_char(source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
           AND chat_id=$4 AND message_id=$5 AND NOT removed AND source_timestamp IS NOT NULL FOR SHARE`,
        reference,
      );
      if (captured.rows.length !== 1) throw new FoundationError('CONTACTS_MESSAGE_SOURCE_MISSING');
      const message = captured.rows[0];
      if (
        message.source_message_id !== messageId ||
        message.source_chat_id !== chatId ||
        !pageTimestamp.safeParse(message.at).success ||
        timestampKey(message.source_at) !== message.at
      )
        throw new FoundationError('CONTACTS_MESSAGE_SOURCE_INVALID');
      await client.query(
        `INSERT INTO leaf_contacts.interactions
         (tenant_id,river_user_id,account_id,chat_id,message_id,contact_id,source_timestamp,interaction_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8)
         ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id) DO NOTHING`,
        [...reference, contactId, message.at, randomUUID()],
      );
      const result = await client.query<InteractionRow>(
        `SELECT ${interactionColumns} FROM leaf_contacts.interactions WHERE tenant_id=$1 AND river_user_id=$2
         AND account_id=$3 AND chat_id=$4 AND message_id=$5 FOR SHARE`,
        reference,
      );
      const row = result.rows[0];
      if (
        result.rows.length !== 1 ||
        row.contact_id !== contactId ||
        row.at !== message.at ||
        row.account_id !== accountId ||
        row.chat_id !== chatId ||
        row.message_id !== messageId ||
        !z.string().uuid().safeParse(row.interaction_id).success
      )
        throw new FoundationError('CONTACTS_INTERACTION_SOURCE_CONFLICT');
      return {
        interactionId: row.interaction_id,
        contactId,
        accountId,
        chatId,
        messageId,
        timestamp: row.at,
        source: 'whatsapp',
        scope: 'personal',
      };
    }, authorize);
  }
}
