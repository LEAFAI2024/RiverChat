import type { PostgresPool } from './postgres';
import { PostgresTransactionRollbackError } from './postgres';
import type { LegacyWhatsAppInventoryGap, LegacyWhatsAppInventoryRecord } from './migration';
import { WhatsAppCompanyLineError } from './types';

interface LegacyScopeRow {
  tenant_id: string;
  river_user_id: string;
  account_id: string;
}

interface LegacyTableCatalogRow {
  table_name: string;
  column_name: string;
}

interface LegacyCountRow {
  record_count: string;
}

interface LegacyTablePlan {
  readonly recordKind: string;
  readonly tableName: string;
}

const legacyTablePlan: readonly LegacyTablePlan[] = [
  { recordKind: 'accounts', tableName: 'accounts' },
  { recordKind: 'chats', tableName: 'chats' },
  { recordKind: 'messages', tableName: 'messages' },
  { recordKind: 'chat_preferences', tableName: 'preferences' },
  { recordKind: 'connections', tableName: 'connections' },
  { recordKind: 'summary_preferences', tableName: 'summary_preferences' },
  { recordKind: 'daily_summaries', tableName: 'daily_summaries' },
  { recordKind: 'manual_sends', tableName: 'manual_sends' },
  { recordKind: 'uploads', tableName: 'uploads' },
];

const requiredScopeColumns = ['tenant_id', 'river_user_id', 'account_id'] as const;
const opaqueId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

function parseCount(value: unknown): number {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const count = Number(value);
  if (!Number.isSafeInteger(count)) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  return count;
}

/**
 * Counts only PostgreSQL-owned legacy rows. Contact names, message bodies, and local wacli
 * contact/media stores are deliberately not read. Since those external stores are not included,
 * every returned inventory is marked incomplete and remains ineligible for migration.
 */
export async function inventoryLegacyWhatsAppSources(
  pool: PostgresPool,
  tenantId: string,
): Promise<readonly LegacyWhatsAppInventoryRecord[]> {
  if (!opaqueId(tenantId)) throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');

  const client = await pool.connect();
  let transactionStarted = false;
  let discard: Error | boolean | undefined;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionStarted = true;
    const catalogResult = await client.query<LegacyTableCatalogRow>(
      `SELECT table_name,column_name FROM information_schema.columns
        WHERE table_schema='leaf_whatsapp' AND table_name = ANY($1::text[])
        ORDER BY table_name,column_name`,
      [legacyTablePlan.map(({ tableName }) => tableName)],
    );
    const columnsByTable = new Map<string, Set<string>>();
    for (const row of catalogResult.rows) {
      if (!row || !opaqueId(row.table_name) || !opaqueId(row.column_name)) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      const columns = columnsByTable.get(row.table_name) ?? new Set<string>();
      columns.add(row.column_name);
      columnsByTable.set(row.table_name, columns);
    }

    const sourceScopes = new Map<string, { readonly scope: LegacyScopeRow; registered: boolean }>();
    let unscopedSourceExists = false;
    for (const plan of legacyTablePlan) {
      const columns = columnsByTable.get(plan.tableName);
      if (!columns || requiredScopeColumns.some((column) => !columns.has(column))) {
        unscopedSourceExists = true;
        continue;
      }
      const scopeResult = await client.query<LegacyScopeRow>(
        `SELECT DISTINCT tenant_id,river_user_id,account_id FROM leaf_whatsapp.${plan.tableName}
          WHERE tenant_id=$1 ORDER BY river_user_id,account_id`,
        [tenantId],
      );
      if (!Array.isArray(scopeResult.rows)) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      for (const scope of scopeResult.rows) {
        if (
          !scope ||
          scope.tenant_id !== tenantId ||
          !opaqueId(scope.river_user_id) ||
          typeof scope.account_id !== 'string' ||
          !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(scope.account_id)
        ) {
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        }
        const key = JSON.stringify([scope.tenant_id, scope.river_user_id, scope.account_id]);
        const existing = sourceScopes.get(key);
        if (existing) {
          if (plan.tableName === 'accounts') existing.registered = true;
        } else {
          sourceScopes.set(key, {
            scope,
            registered: plan.tableName === 'accounts',
          });
        }
      }
    }
    if (sourceScopes.size === 0 && unscopedSourceExists) {
      throw new WhatsAppCompanyLineError('LEGACY_SOURCE_SCOPE_UNAVAILABLE');
    }

    const inventory: LegacyWhatsAppInventoryRecord[] = [];
    const orderedScopes = [...sourceScopes.values()].sort(
      (left, right) =>
        left.scope.river_user_id.localeCompare(right.scope.river_user_id) ||
        left.scope.account_id.localeCompare(right.scope.account_id),
    );
    for (const { scope, registered } of orderedScopes) {
      const sourceRecordCounts: { recordKind: string; recordCount: number }[] = [];
      const inventoryGaps: LegacyWhatsAppInventoryGap[] = [
        { source: 'provider_contacts', reason: 'external_store_not_inventoried' },
        { source: 'provider_media', reason: 'external_store_not_inventoried' },
        { source: 'attachment_files', reason: 'external_store_not_inventoried' },
      ];
      if (!registered) {
        inventoryGaps.push({
          source: 'leaf_whatsapp.accounts',
          reason: 'source_scope_unregistered',
        });
      }
      for (const plan of legacyTablePlan) {
        const columns = columnsByTable.get(plan.tableName);
        if (!columns) {
          inventoryGaps.push({
            source: `leaf_whatsapp.${plan.tableName}`,
            reason: 'source_table_missing',
          });
          continue;
        }
        const missingColumns = requiredScopeColumns.filter((column) => !columns.has(column));
        if (missingColumns.length > 0) {
          inventoryGaps.push({
            source: `leaf_whatsapp.${plan.tableName}`,
            reason: 'scope_columns_missing',
            missingColumns,
          });
          continue;
        }
        const result = await client.query<LegacyCountRow>(
          `SELECT count(*)::text AS record_count FROM leaf_whatsapp.${plan.tableName}
            WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
          [scope.tenant_id, scope.river_user_id, scope.account_id],
        );
        if (!Array.isArray(result.rows) || result.rows.length !== 1) {
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        }
        sourceRecordCounts.push({
          recordKind: plan.recordKind,
          recordCount: parseCount(result.rows[0].record_count),
        });
      }

      // These are intentionally not counted as zero: their local stores are outside this PG read.
      inventory.push({
        sourceScope: {
          tenantId: scope.tenant_id,
          riverUserId: scope.river_user_id,
          accountId: scope.account_id,
          sourceId: 'leaf_whatsapp.postgres.v1',
        },
        sourceRecordCounts,
        inventoryCompleteness: 'incomplete',
        inventoryGaps,
      });
    }

    await client.query('COMMIT');
    transactionStarted = false;
    return inventory;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw new PostgresTransactionRollbackError(
          'WhatsApp legacy inventory and rollback both failed',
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
