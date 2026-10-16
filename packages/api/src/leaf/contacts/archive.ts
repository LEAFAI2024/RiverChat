import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import type { CommunityContactsSnapshot } from 'librechat-data-provider';
import type { WhatsAppOwner } from '../whatsapp/types';
import { FoundationError } from '../foundation/types';
import { parseCommunityContacts } from './community';

const ownerId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const ownerSchema = z.object({ tenantId: ownerId, riverUserId: ownerId });
const sourceId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const contactSchema = z
  .object({
    source: z.literal('pms'),
    scope: z.literal('community'),
    groupId: sourceId,
    leafUserId: sourceId,
    legalName: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    roles: z.array(z.object({ roleId: sourceId, name: z.string() }).strict()),
  })
  .strict();
const snapshotSchema = z
  .object({
    sourceTool: z.literal('get_users_by_group'),
    groupId: sourceId,
    sourceReadAt: z.string(),
    sourceLimit: z.number().int().positive().max(200),
    coverage: z.literal('bounded_source_response'),
    items: z.array(contactSchema).max(200),
  })
  .strict();

type Authorize = (client: PoolClient) => Promise<void>;

/** Reconstructs the source parser input, then rejects any lossy or unsupported descriptor. */
function validateSnapshot(
  input: CommunityContactsSnapshot,
  groupId: string,
): CommunityContactsSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new FoundationError('CONTACTS_ARCHIVE_SNAPSHOT_INVALID');
  const data = parsed.data;
  if (data.groupId !== groupId || data.items.some((item) => item.groupId !== groupId)) {
    throw new FoundationError('CONTACTS_GROUP_MISMATCH');
  }
  const validated = parseCommunityContacts(
    {
      sourceTool: data.sourceTool,
      groupId: data.groupId,
      sourceReadAt: data.sourceReadAt,
      completeness: data.coverage,
      limit: data.sourceLimit,
      content: [
        JSON.stringify(
          data.items.map((item) => ({
            id_user: Number(item.leafUserId),
            ...(item.legalName !== undefined ? { legalname: item.legalName } : {}),
            ...(item.email !== undefined ? { email: item.email } : {}),
            ...(item.phone !== undefined ? { phonenumber: item.phone } : {}),
            roles: item.roles.map((role) => ({
              id_role: Number(role.roleId),
              role_name: role.name,
            })),
          })),
        ),
      ],
    },
    groupId,
  );
  if (!isDeepStrictEqual(data, validated))
    throw new FoundationError('CONTACTS_ARCHIVE_SNAPSHOT_INVALID');
  return validated;
}

function scope(owner: WhatsAppOwner, groupId: string, authorize: Authorize): string[] {
  if (!ownerSchema.safeParse(owner).success) throw new FoundationError('CONTACTS_INVALID_OWNER');
  if (!sourceId.safeParse(groupId).success) throw new FoundationError('CONTACTS_GROUP_INVALID');
  if (typeof authorize !== 'function') throw new FoundationError('CONTACTS_AUTHORIZATION_REQUIRED');
  return [owner.tenantId, owner.riverUserId, groupId];
}

/** Local bounded snapshots only; read is not a remote refresh or failure fallback. */
export class CommunityContactsArchive {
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
        throw Object.assign(new FoundationError('CONTACTS_ARCHIVE_ROLLBACK_FAILED'), {
          errors: [error, rollbackError],
        });
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async bootstrap(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('leaf_contact_community_snapshots.bootstrap'))",
      );
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS leaf_contacts;
        CREATE TABLE IF NOT EXISTS leaf_contacts.leaf_contact_community_snapshots (
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          group_id text NOT NULL CHECK (group_id ~ '^[1-9][0-9]*$'),
          snapshot jsonb NOT NULL CHECK (
            jsonb_typeof(snapshot) = 'object'
            AND snapshot->>'groupId' = group_id
            AND snapshot->>'sourceTool' = 'get_users_by_group'
            AND snapshot->>'coverage' = 'bounded_source_response'
          ),
          PRIMARY KEY (tenant_id, river_user_id, group_id)
        );
      `);
    });
  }

  async save(
    owner: WhatsAppOwner,
    snapshot: CommunityContactsSnapshot,
    authorize: Authorize,
  ): Promise<CommunityContactsSnapshot> {
    const groupId = snapshot?.groupId;
    const keys = scope(owner, groupId, authorize);
    const validated = validateSnapshot(snapshot, groupId);
    const payload = JSON.stringify(validated);
    return this.transaction(async (client) => {
      const result = await client.query(
        `
        INSERT INTO leaf_contacts.leaf_contact_community_snapshots (tenant_id,river_user_id,group_id,snapshot)
        VALUES ($1,$2,$3,$4::jsonb)
        ON CONFLICT (tenant_id,river_user_id,group_id) DO UPDATE SET snapshot=EXCLUDED.snapshot
        WHERE leaf_contact_community_snapshots.snapshot->>'sourceReadAt' <= EXCLUDED.snapshot->>'sourceReadAt'
        RETURNING group_id
      `,
        [...keys, payload],
      );
      if (result.rowCount !== 1) throw new FoundationError('CONTACTS_ARCHIVE_STALE_SNAPSHOT');
      return validated;
    }, authorize);
  }

  async read(
    owner: WhatsAppOwner,
    groupId: string,
    authorize: Authorize,
  ): Promise<CommunityContactsSnapshot> {
    const keys = scope(owner, groupId, authorize);
    return this.transaction(async (client) => {
      const result = await client.query<{ snapshot: CommunityContactsSnapshot }>(
        `
        SELECT snapshot FROM leaf_contacts.leaf_contact_community_snapshots
        WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 FOR SHARE
      `,
        keys,
      );
      if (result.rows.length === 0) throw new FoundationError('CONTACTS_COMMUNITY_NOT_FOUND');
      if (result.rows.length !== 1) throw new FoundationError('CONTACTS_ARCHIVE_ROW_INVALID');
      return validateSnapshot(result.rows[0].snapshot, groupId);
    }, authorize);
  }
}
