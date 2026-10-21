import { createHash } from 'node:crypto';
import { Pool } from 'pg';

const tables = [
  'accounts',
  'chats',
  'messages',
  'preferences',
  'connections',
  'summary_preferences',
  'daily_summaries',
  'manual_sends',
  'uploads',
];
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
function storeReference(value: string, file: boolean): string {
  if (typeof value !== 'string' || !/^(?:\/|[a-z]:[\\/])/i.test(value))
    throw new Error('REGISTRY_PATH_INVALID');
  const parts = value.replace(/\\/g, '/').split('/').filter(Boolean);
  if (file) parts.pop();
  const name = parts.pop();
  if (!name) throw new Error('REGISTRY_PATH_INVALID');
  return hash(name);
}

async function inspect(): Promise<void> {
  if (!process.env.LEAF_DATABASE_URL) throw new Error('REGISTRY_CONFIGURATION_REQUIRED');
  const pool = new Pool({
    connectionString: process.env.LEAF_DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 3000,
    options: '-c default_transaction_read_only=on -c statement_timeout=15000',
  });
  const client = await pool.connect().catch(async (error: Error) => {
    await pool.end();
    throw error;
  });
  let transactionOpen = false;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionOpen = true;
    await client.query("SET LOCAL statement_timeout='15s'");
    const readOnly = await client.query("SELECT current_setting('transaction_read_only') AS value");
    if (readOnly.rows[0]?.value !== 'on') throw new Error('REGISTRY_READ_ONLY_REQUIRED');
    const catalog = await client.query<{ table_name: string; column_name: string }>(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='leaf_whatsapp'",
    );
    const schemas = new Map<string, Set<string>>();
    for (const row of catalog.rows) {
      const columns = schemas.get(row.table_name) ?? new Set<string>();
      columns.add(row.column_name);
      schemas.set(row.table_name, columns);
    }
    const counts: {
      table: string;
      status: string;
      scopes:
        | { reference: string; accountReference: string; ownerReference: string; count: string }[]
        | null;
    }[] = [];
    for (const table of tables) {
      const columns = schemas.get(table);
      if (
        !columns ||
        ['tenant_id', 'river_user_id', 'account_id'].some((column) => !columns.has(column))
      ) {
        counts.push({ table, status: 'schema_gap', scopes: null });
        continue;
      }
      const result = await client.query<{
        tenant_id: string;
        river_user_id: string;
        account_id: string;
        count: string;
      }>(
        `SELECT tenant_id,river_user_id,account_id,count(*)::text AS count FROM leaf_whatsapp.${table} GROUP BY tenant_id,river_user_id,account_id LIMIT 101`,
      );
      if (result.rows.length > 100) throw new Error('REGISTRY_SCOPE_LIMIT_EXCEEDED');
      counts.push({
        table,
        status: 'counted',
        scopes: result.rows.map((row) => ({
          reference: hash(JSON.stringify([row.tenant_id, row.river_user_id, row.account_id])),
          accountReference: hash(row.account_id),
          ownerReference: hash(row.river_user_id),
          count: row.count,
        })),
      });
    }
    const accounts = await client.query<{
      account_id: string;
      source_account_ref: string;
      canonical_source_ref: string | null;
    }>(
      'SELECT account_id,source_account_ref,canonical_source_ref FROM leaf_whatsapp.accounts LIMIT 101',
    );
    const connections = await client.query<{
      account_id: string;
      store_path: string;
      authenticated: boolean;
      desired_running: boolean;
    }>(
      'SELECT account_id,store_path,authenticated,desired_running FROM leaf_whatsapp.connections LIMIT 101',
    );
    if (accounts.rows.length > 100 || connections.rows.length > 100)
      throw new Error('REGISTRY_SCOPE_LIMIT_EXCEEDED');
    await client.query('ROLLBACK');
    transactionOpen = false;
    process.stdout.write(
      `${JSON.stringify({
        observedAt: new Date().toISOString(),
        counts,
        schemas: [...schemas].map(([table, columns]) => ({ table, columns: [...columns].sort() })),
        additionalTables: [...schemas.keys()].filter((table) => !tables.includes(table)).sort(),
        accounts: accounts.rows.map((row) => ({
          accountReference: hash(row.account_id),
          storeReference: storeReference(row.source_account_ref, false),
          storeMatchesExpectedRoot:
            row.source_account_ref === `/app/data/whatsapp/${row.account_id}`,
          canonicalMatchesExpectedRoot:
            row.canonical_source_ref === `/app/data/whatsapp/${row.account_id}/wacli.db`,
          canonicalStoreReference:
            row.canonical_source_ref === null
              ? null
              : storeReference(row.canonical_source_ref, true),
        })),
        connections: connections.rows.map((row) => ({
          accountReference: hash(row.account_id),
          storeReference: storeReference(row.store_path, false),
          storeMatchesExpectedRoot: row.store_path === `/app/data/whatsapp/${row.account_id}`,
          authenticated: row.authenticated,
          desiredRunning: row.desired_running,
        })),
        inventoryComplete: false,
        migrationWriteAuthorized: false,
        identityVerified: false,
        postgresSnapshotCoherent: true,
        crossStoreSnapshotCoherent: false,
      })}\n`,
    );
  } finally {
    try {
      if (transactionOpen) await client.query('ROLLBACK');
    } finally {
      client.release();
      await pool.end();
    }
  }
}

void inspect().catch((error: Error) => {
  const errorCode = /^REGISTRY_[A-Z_]+$/.test(error.message)
    ? error.message
    : 'REGISTRY_INSPECTION_FAILED';
  process.stderr.write(`${JSON.stringify({ success: false, write_allowed: false, errorCode })}\n`);
  process.exitCode = 1;
});
