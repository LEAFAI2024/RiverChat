import { createHash } from 'node:crypto';
import type { PostgresPool } from './postgres';
import { PostgresTransactionRollbackError } from './postgres';

export interface WhatsAppLegacyFingerprintScope {
  readonly tenantId: string;
  readonly riverUserId: string;
  readonly accountId: string;
}

export interface WhatsAppLegacyTableFingerprint {
  readonly table: string;
  readonly status: 'counted' | 'schema_gap';
  readonly count: string | null;
  readonly sha256: string | null;
}

export interface WhatsAppLegacyFingerprintReceipt {
  readonly version: 1;
  readonly scopeSha256: string;
  readonly tables: readonly WhatsAppLegacyTableFingerprint[];
  readonly knownTablesComplete: boolean;
  readonly inventoryComplete: false;
  readonly migrationWriteAuthorized: false;
}

export const LEGACY_WHATSAPP_FINGERPRINT_TABLES = [
  'accounts',
  'chats',
  'messages',
  'preferences',
  'connections',
  'summary_preferences',
  'daily_summaries',
  'manual_sends',
  'uploads',
] as const;
const tables = LEGACY_WHATSAPP_FINGERPRINT_TABLES;
const scopeColumns = ['tenant_id', 'river_user_id', 'account_id'];

/** Fingerprint the original scope for pre-migration/rollback checks; never authorize writes. */
export async function fingerprintWhatsAppLegacyScope(
  pool: PostgresPool,
  scope: WhatsAppLegacyFingerprintScope,
): Promise<WhatsAppLegacyFingerprintReceipt> {
  const values = [scope?.tenantId, scope?.riverUserId, scope?.accountId];
  if (
    values.some(
      (value) =>
        typeof value !== 'string' ||
        !value ||
        value.trim() !== value ||
        value.length > 512 ||
        Array.from(value).some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }),
    )
  ) {
    throw new Error('LEGACY_FINGERPRINT_SCOPE_INVALID');
  }
  const scopeSha256 = createHash('sha256').update(JSON.stringify(values)).digest('hex');
  const client = await pool.connect();
  let started = false;
  let discard: boolean | Error = false;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    started = true;
    const readOnly = await client.query<{ readonly read_only: string }>(
      "SELECT current_setting('transaction_read_only') AS read_only",
    );
    if (readOnly.rows.length !== 1 || readOnly.rows[0].read_only !== 'on') {
      throw new Error('LEGACY_FINGERPRINT_READ_ONLY_REQUIRED');
    }
    await client.query(`SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle='ISO,YMD';
      SET LOCAL IntervalStyle='iso_8601'; SET LOCAL extra_float_digits=3; SET LOCAL bytea_output='hex'`);
    const catalog = await client.query<{
      readonly table_name: string;
      readonly column_name: string;
      readonly udt_schema: string;
      readonly udt_name: string;
      readonly is_nullable: string;
    }>(
      `SELECT table_name,column_name,udt_schema,udt_name,is_nullable FROM information_schema.columns
       WHERE table_schema='leaf_whatsapp' AND table_name=ANY($1::text[])
       ORDER BY table_name,ordinal_position`,
      [[...tables]],
    );
    const columns = new Map<string, Set<string>>();
    const schemas = new Map<string, string[]>();
    for (const row of catalog.rows) {
      if (
        typeof row.table_name !== 'string' ||
        typeof row.column_name !== 'string' ||
        typeof row.udt_schema !== 'string' ||
        typeof row.udt_name !== 'string' ||
        (row.is_nullable !== 'YES' && row.is_nullable !== 'NO')
      ) {
        throw new Error('LEGACY_FINGERPRINT_CATALOG_INVALID');
      }
      const names = columns.get(row.table_name) ?? new Set<string>();
      names.add(row.column_name);
      columns.set(row.table_name, names);
      const schema = schemas.get(row.table_name) ?? [];
      schema.push(JSON.stringify([row.column_name, row.udt_schema, row.udt_name, row.is_nullable]));
      schemas.set(row.table_name, schema);
    }
    const receipts: WhatsAppLegacyTableFingerprint[] = [];
    for (const table of tables) {
      const names = columns.get(table);
      if (!names || scopeColumns.some((column) => !names.has(column))) {
        receipts.push({ table, status: 'schema_gap', count: null, sha256: null });
        continue;
      }
      const relation = await client.query<{ readonly relkind: string }>(
        `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='leaf_whatsapp' AND c.relname=$1`,
        [table],
      );
      if (relation.rows.length !== 1 || !['r', 'p'].includes(relation.rows[0].relkind)) {
        throw new Error('LEGACY_FINGERPRINT_TABLE_REQUIRED');
      }
      await client.query(
        `DECLARE leaf_wa_fingerprint NO SCROLL CURSOR FOR
         SELECT digest FROM (
         SELECT encode(sha256(convert_to(row_to_json(source)::text,'UTF8')),'hex') AS digest
         FROM leaf_whatsapp.${table} AS source
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3) AS hashed
         ORDER BY digest COLLATE "C"`,
        values,
      );
      const digest = createHash('sha256');
      digest.update(
        JSON.stringify(['leaf-whatsapp-legacy-fingerprint', 1, table, schemas.get(table)]),
      );
      let count = 0n;
      for (;;) {
        const page = await client.query<{ readonly digest: string }>(
          'FETCH FORWARD 1000 FROM leaf_wa_fingerprint',
        );
        if (page.rows.length === 0) break;
        for (const row of page.rows) {
          if (typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)) {
            throw new Error('LEGACY_FINGERPRINT_ROW_INVALID');
          }
          digest.update(row.digest);
          count += 1n;
        }
      }
      await client.query('CLOSE leaf_wa_fingerprint');
      receipts.push({
        table,
        status: 'counted',
        count: count.toString(),
        sha256: digest.digest('hex'),
      });
    }
    await client.query('ROLLBACK');
    started = false;
    return {
      version: 1,
      scopeSha256,
      tables: receipts,
      knownTablesComplete: receipts.every((table) => table.status === 'counted'),
      inventoryComplete: false,
      migrationWriteAuthorized: false,
    };
  } catch (error) {
    if (started) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw new PostgresTransactionRollbackError(
          'LEGACY_FINGERPRINT_ROLLBACK_FAILED',
          error,
          rollbackError,
        );
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
