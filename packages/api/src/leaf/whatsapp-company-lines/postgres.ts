interface PostgresClient {
  query(queryText: string, values?: string[]): Promise<unknown>;
  release(): void;
}

export interface PostgresPool {
  connect(): Promise<PostgresClient>;
}

export const COMPANY_LINE_SCHEMA_BOOTSTRAP = [
  'CREATE SCHEMA IF NOT EXISTS leaf_whatsapp_company',
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.lines (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    line_id uuid NOT NULL,
    display_name text CHECK (display_name IS NULL OR length(btrim(display_name)) > 0),
    created_by_user_id text NOT NULL CHECK (length(btrim(created_by_user_id)) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id)
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.identity_generations (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    generation integer NOT NULL CHECK (generation > 0),
    lifecycle text NOT NULL CHECK (lifecycle IN (
      'pending_verification', 'active', 'disconnected', 'retired'
    )),
    e164_phone_number text,
    provider_account_reference text,
    evidence_source_kind text,
    evidence_source_reference text,
    verified_at timestamptz,
    PRIMARY KEY (tenant_id, line_id, generation),
    FOREIGN KEY (tenant_id, line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id, line_id) ON DELETE RESTRICT,
    CHECK (
      (lifecycle = 'pending_verification'
        AND e164_phone_number IS NULL
        AND provider_account_reference IS NULL
        AND evidence_source_kind IS NULL
        AND evidence_source_reference IS NULL
        AND verified_at IS NULL)
      OR
      (lifecycle IN ('active', 'disconnected', 'retired')
        AND e164_phone_number IS NOT NULL
        AND e164_phone_number ~ '^\\+[1-9][0-9]{1,14}$'
        AND provider_account_reference IS NOT NULL
        AND length(btrim(provider_account_reference)) > 0
        AND evidence_source_kind IS NOT NULL
        AND length(btrim(evidence_source_kind)) > 0
        AND evidence_source_reference IS NOT NULL
        AND length(btrim(evidence_source_reference)) > 0
        AND verified_at IS NOT NULL)
    )
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.identity_generation_events (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    audit_id uuid NOT NULL UNIQUE,
    previous_generation integer NOT NULL CHECK (previous_generation > 0),
    next_generation integer NOT NULL CHECK (next_generation = previous_generation + 1),
    changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, line_id, audit_id),
    FOREIGN KEY (tenant_id, line_id, previous_generation)
      REFERENCES leaf_whatsapp_company.identity_generations
        (tenant_id, line_id, generation) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, line_id, next_generation)
      REFERENCES leaf_whatsapp_company.identity_generations
        (tenant_id, line_id, generation) ON DELETE RESTRICT
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_identity_generation_history_lookup
    ON leaf_whatsapp_company.identity_generation_events
      (tenant_id, line_id, occurred_at DESC, audit_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_one_current_generation
    ON leaf_whatsapp_company.identity_generations (tenant_id, line_id)
    WHERE lifecycle <> 'retired'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_current_phone_unique
    ON leaf_whatsapp_company.identity_generations (tenant_id, e164_phone_number)
    WHERE lifecycle IN ('active', 'disconnected')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_provider_account_unique
    ON leaf_whatsapp_company.identity_generations (tenant_id, provider_account_reference)
    WHERE lifecycle IN ('active', 'disconnected')`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.staff_profiles (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    staff_profile_id uuid NOT NULL,
    display_name text NOT NULL CHECK (length(btrim(display_name)) > 0),
    platform_user_id text CHECK (
      platform_user_id IS NULL OR length(btrim(platform_user_id)) > 0
    ),
    status text NOT NULL CHECK (status IN ('active', 'inactive')),
    created_by_user_id text NOT NULL CHECK (length(btrim(created_by_user_id)) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, staff_profile_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_staff_platform_user_unique
    ON leaf_whatsapp_company.staff_profiles (tenant_id, platform_user_id)
    WHERE platform_user_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_assignment_events (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    sequence_number bigint NOT NULL CHECK (sequence_number > 0),
    audit_id uuid NOT NULL UNIQUE,
    previous_staff_profile_id uuid,
    assigned_staff_profile_id uuid,
    changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, line_id, sequence_number),
    FOREIGN KEY (tenant_id, line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id, line_id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, previous_staff_profile_id)
      REFERENCES leaf_whatsapp_company.staff_profiles (tenant_id, staff_profile_id)
      ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, assigned_staff_profile_id)
      REFERENCES leaf_whatsapp_company.staff_profiles (tenant_id, staff_profile_id)
      ON DELETE RESTRICT
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_assignment_history_lookup
    ON leaf_whatsapp_company.line_assignment_events
      (tenant_id, line_id, sequence_number DESC)`,
] as const;

const BOOTSTRAP_LOCK_KEY = 'leaf-whatsapp-company-lines:schema-bootstrap:v1';

/** Creates only the isolated metadata schema; it does not migrate legacy records or create lines. */
export async function bootstrapWhatsAppCompanyLineSchema(pool: PostgresPool): Promise<void> {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      BOOTSTRAP_LOCK_KEY,
    ]);
    for (const statement of COMPANY_LINE_SCHEMA_BOOTSTRAP) {
      await client.query(statement);
    }
    await client.query('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (!transactionStarted) {
      throw error;
    }
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'WhatsApp company-line schema bootstrap and rollback both failed',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}
