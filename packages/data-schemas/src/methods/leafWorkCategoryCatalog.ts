export type LeafWorkCategoryJsonValue =
  | null
  | boolean
  | number
  | string
  | LeafWorkCategoryJsonValue[]
  | { [key: string]: LeafWorkCategoryJsonValue };

export interface LeafWorkCategoryClient {
  query<Row extends object = object>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(): void;
}

export interface LeafWorkCategoryPool {
  connect(): Promise<LeafWorkCategoryClient>;
}

export interface LeafWorkCategoryRecord {
  kind: 'main' | 'subcategory';
  id: number;
  mainCategoryId: number;
  sourceGroupId: string;
  name: string;
  isObsolete: boolean;
  revisionNumber?: string;
  sourcePayload: LeafWorkCategoryJsonValue;
}

export interface LeafWorkCategorySnapshot {
  tenantId: string;
  groupId: string;
  sourceSha256: string;
  sourceReadAt: string;
  apiRevisions: Array<string | number>;
  records: LeafWorkCategoryRecord[];
}

export interface LeafWorkCategorySource {
  sourceSha256: string;
  sourceReadAt: Date | string;
  apiRevisions: Array<string | number>;
}

export interface LeafWorkCategoryCatalogState {
  sourceSha256: string;
  lastSyncAt: Date | string;
}

export interface LeafWorkCategorySearchRows {
  records: Array<{
    kind: 'main' | 'subcategory';
    id: string;
    mainCategoryId: string;
    mainCategoryName: string;
    sourceGroupId: string;
    name: string;
    isObsolete: boolean;
    revisionNumber: string | null;
    sourcePayload: Record<string, unknown>;
  }>;
  source: LeafWorkCategorySource | null;
}

const workCategorySchema = `CREATE TABLE IF NOT EXISTS leaf_foundation.work_category_snapshots (
  tenant_id text NOT NULL,
  group_id text NOT NULL,
  source_sha256 char(64) NOT NULL,
  source_read_at timestamptz NOT NULL,
  source_tool text NOT NULL CHECK (source_tool='get_main_category'),
  api_revisions jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,group_id,source_sha256)
)`;

/** PostgreSQL persistence boundary for versioned, Group-scoped PMS Work Order categories. */
export class LeafWorkCategoryCatalogStore {
  constructor(private readonly pool: LeafWorkCategoryPool) {}

  async bootstrap(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(workCategorySchema);
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_category_entries (
        tenant_id text NOT NULL,
        group_id text NOT NULL,
        source_sha256 char(64) NOT NULL,
        record_kind text NOT NULL CHECK (record_kind IN ('main','subcategory')),
        category_id bigint NOT NULL,
        main_category_id bigint NOT NULL,
        source_group_id text NOT NULL,
        category_name text NOT NULL,
        is_obsolete boolean NOT NULL,
        revision_number text,
        source_payload jsonb NOT NULL,
        PRIMARY KEY (tenant_id,group_id,source_sha256,record_kind,category_id),
        FOREIGN KEY (tenant_id,group_id,source_sha256)
          REFERENCES leaf_foundation.work_category_snapshots(tenant_id,group_id,source_sha256)
          ON DELETE CASCADE
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS work_category_entries_search
        ON leaf_foundation.work_category_entries
          (tenant_id,group_id,source_sha256,is_obsolete,category_name)`);
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_category_catalog_state (
        tenant_id text NOT NULL,
        group_id text NOT NULL,
        source_sha256 char(64) NOT NULL,
        last_sync_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id,group_id),
        FOREIGN KEY (tenant_id,group_id,source_sha256)
          REFERENCES leaf_foundation.work_category_snapshots(tenant_id,group_id,source_sha256)
      )`);
    } finally {
      client.release();
    }
  }

  async getState(tenantId: string, groupId: string): Promise<LeafWorkCategoryCatalogState | null> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        source_sha256: string;
        last_sync_at: Date | string;
      }>(
        `SELECT source_sha256,last_sync_at FROM leaf_foundation.work_category_catalog_state
         WHERE tenant_id=$1 AND group_id=$2`,
        [tenantId, groupId],
      );
      const row = result.rows[0];
      return row ? { sourceSha256: row.source_sha256, lastSyncAt: row.last_sync_at } : null;
    } finally {
      client.release();
    }
  }

  async saveSnapshot(snapshot: LeafWorkCategorySnapshot): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO leaf_foundation.work_category_snapshots
         (tenant_id,group_id,source_sha256,source_read_at,source_tool,api_revisions)
         VALUES ($1,$2,$3,$4,'get_main_category',$5::jsonb)
         ON CONFLICT (tenant_id,group_id,source_sha256) DO NOTHING`,
        [
          snapshot.tenantId,
          snapshot.groupId,
          snapshot.sourceSha256,
          snapshot.sourceReadAt,
          JSON.stringify(snapshot.apiRevisions),
        ],
      );
      if (snapshot.records.length > 0) {
        await client.query(
          `INSERT INTO leaf_foundation.work_category_entries
           (tenant_id,group_id,source_sha256,record_kind,category_id,main_category_id,
            source_group_id,category_name,is_obsolete,revision_number,source_payload)
           SELECT $1,$2,$3,r.record_kind,r.category_id,r.main_category_id,
                  r.source_group_id,r.category_name,r.is_obsolete,r.revision_number,r.source_payload
           FROM jsonb_to_recordset($4::jsonb) AS r(
             record_kind text,category_id bigint,main_category_id bigint,source_group_id text,
             category_name text,is_obsolete boolean,revision_number text,source_payload jsonb
           )
           ON CONFLICT (tenant_id,group_id,source_sha256,record_kind,category_id) DO NOTHING`,
          [
            snapshot.tenantId,
            snapshot.groupId,
            snapshot.sourceSha256,
            JSON.stringify(
              snapshot.records.map((record) => ({
                record_kind: record.kind,
                category_id: record.id,
                main_category_id: record.mainCategoryId,
                source_group_id: record.sourceGroupId,
                category_name: record.name,
                is_obsolete: record.isObsolete,
                revision_number: record.revisionNumber ?? null,
                source_payload: record.sourcePayload,
              })),
            ),
          ],
        );
      }
      await client.query(
        `INSERT INTO leaf_foundation.work_category_catalog_state
         (tenant_id,group_id,source_sha256,last_sync_at)
         VALUES ($1,$2,$3,clock_timestamp())
         ON CONFLICT (tenant_id,group_id) DO UPDATE SET source_sha256=EXCLUDED.source_sha256,
          last_sync_at=EXCLUDED.last_sync_at`,
        [snapshot.tenantId, snapshot.groupId, snapshot.sourceSha256],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async search(
    tenantId: string,
    groupId: string,
    query: string,
  ): Promise<LeafWorkCategorySearchRows> {
    const values = [tenantId, groupId, `%${query.replace(/[\\%_]/g, '\\$&')}%`];
    const client = await this.pool.connect();
    try {
      const entries = await client.query<{
        record_kind: 'main' | 'subcategory';
        category_id: string;
        main_category_id: string;
        main_category_name: string;
        source_group_id: string;
        category_name: string;
        is_obsolete: boolean;
        revision_number: string | null;
        source_payload: Record<string, unknown>;
      }>(
        `SELECT e.record_kind,e.category_id,e.main_category_id,m.category_name AS main_category_name,
                e.source_group_id,e.category_name,
                e.is_obsolete,e.revision_number,e.source_payload
         FROM leaf_foundation.work_category_catalog_state s
         JOIN leaf_foundation.work_category_entries e
           ON e.tenant_id=s.tenant_id AND e.group_id=s.group_id AND e.source_sha256=s.source_sha256
         JOIN leaf_foundation.work_category_entries m
           ON m.tenant_id=e.tenant_id AND m.group_id=e.group_id AND m.source_sha256=e.source_sha256
          AND m.record_kind='main' AND m.category_id=e.main_category_id
         WHERE s.tenant_id=$1 AND s.group_id=$2 AND e.category_name ILIKE $3
           AND e.is_obsolete=false AND m.is_obsolete=false
         ORDER BY e.is_obsolete ASC,e.category_name ASC,e.record_kind ASC,e.category_id ASC`,
        values,
      );
      const metadata = await client.query<{
        source_sha256: string;
        source_read_at: Date | string;
        api_revisions: Array<string | number>;
      }>(
        `SELECT v.source_sha256,v.source_read_at,v.api_revisions
         FROM leaf_foundation.work_category_catalog_state s
         JOIN leaf_foundation.work_category_snapshots v
           ON v.tenant_id=s.tenant_id AND v.group_id=s.group_id AND v.source_sha256=s.source_sha256
         WHERE s.tenant_id=$1 AND s.group_id=$2`,
        values.slice(0, 2),
      );
      const metadataRow = metadata.rows[0];
      return {
        records: entries.rows.map((row) => ({
          kind: row.record_kind,
          id: row.category_id,
          mainCategoryId: row.main_category_id,
          mainCategoryName: row.main_category_name,
          sourceGroupId: row.source_group_id,
          name: row.category_name,
          isObsolete: row.is_obsolete,
          revisionNumber: row.revision_number,
          sourcePayload: row.source_payload,
        })),
        source: metadataRow
          ? {
              sourceSha256: metadataRow.source_sha256,
              sourceReadAt: metadataRow.source_read_at,
              apiRevisions: metadataRow.api_revisions,
            }
          : null,
      };
    } finally {
      client.release();
    }
  }
}
