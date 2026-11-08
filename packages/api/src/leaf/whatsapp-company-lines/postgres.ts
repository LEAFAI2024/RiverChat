import {
  WHATSAPP_COMPANY_POLICY_SCHEMA,
  WHATSAPP_COMPANY_ACCESS_SCHEMA,
  WHATSAPP_COMPANY_ENROLLMENT_SCHEMA,
  WHATSAPP_COMPANY_ENROLLMENT_ATTEMPT_SCHEMA,
  WHATSAPP_COMPANY_SUMMARY_SCHEMA,
  WHATSAPP_COMPANY_REGISTRY_SCHEMA,
  WHATSAPP_COMPANY_USER_PREFERENCES_SCHEMA,
  WHATSAPP_COMPANY_CALL_SCHEMA,
  WHATSAPP_COMPANY_CALL_INDEX,
  WHATSAPP_COMPANY_CALL_STATUS_SCHEMA,
} from '@librechat/data-schemas';

export interface PostgresQueryResult<Row extends object = object> {
  rows: Row[];
  rowCount: number | null;
}

export interface PostgresClient {
  query<Row extends object = object>(
    queryText: string,
    values?: unknown[],
  ): Promise<PostgresQueryResult<Row>>;
  release(error?: Error | boolean): void;
}

export interface PostgresPool {
  connect(): Promise<PostgresClient>;
}

/** Preserves both failures without requiring ES2021 AggregateError runtime support. */
export class PostgresTransactionRollbackError extends Error {
  readonly transactionError: unknown;
  readonly rollbackError: unknown;

  constructor(message: string, transactionError: unknown, rollbackError: unknown) {
    super(message);
    this.name = 'PostgresTransactionRollbackError';
    this.transactionError = transactionError;
    this.rollbackError = rollbackError;
  }
}

export const COMPANY_LINE_SCHEMA_BOOTSTRAP: readonly string[] = [
  'CREATE SCHEMA IF NOT EXISTS leaf_whatsapp_company',
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.lines (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    line_id uuid NOT NULL,
    display_name text CHECK (display_name IS NULL OR length(btrim(display_name)) > 0),
    created_by_user_id text NOT NULL CHECK (length(btrim(created_by_user_id)) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id)
  )`,
  WHATSAPP_COMPANY_POLICY_SCHEMA,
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
    identity_observed_at timestamptz,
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
  WHATSAPP_COMPANY_CALL_SCHEMA,
  WHATSAPP_COMPANY_CALL_INDEX,
  WHATSAPP_COMPANY_CALL_STATUS_SCHEMA,
  `ALTER TABLE leaf_whatsapp_company.identity_generations
    ADD COLUMN IF NOT EXISTS identity_observed_at timestamptz`,
  `ALTER TABLE leaf_whatsapp_company.identity_generations
    ADD COLUMN IF NOT EXISTS verified_by_user_id text`,
  `ALTER TABLE leaf_whatsapp_company.identity_generations
    ADD COLUMN IF NOT EXISTS verification_reference text`,
  `DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'company_line_identity_confirmation_required'
        AND conrelid = 'leaf_whatsapp_company.identity_generations'::regclass
    ) THEN
      ALTER TABLE leaf_whatsapp_company.identity_generations
        ADD CONSTRAINT company_line_identity_confirmation_required CHECK (
          (lifecycle = 'pending_verification'
            AND identity_observed_at IS NULL
            AND verified_by_user_id IS NULL
            AND verification_reference IS NULL)
          OR
          (lifecycle IN ('active', 'disconnected', 'retired')
            AND identity_observed_at IS NOT NULL
            AND verified_by_user_id IS NOT NULL
            AND length(btrim(verified_by_user_id)) > 0
            AND verification_reference IS NOT NULL
            AND length(btrim(verification_reference)) > 0)
        ) NOT VALID;
    END IF;
  END $$`,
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
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.offboarded_platform_users (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    platform_user_id text NOT NULL CHECK (length(btrim(platform_user_id)) > 0),
    audit_id uuid NOT NULL UNIQUE,
    changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, platform_user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.staff_profile_events (
    tenant_id text NOT NULL,
    staff_profile_id uuid NOT NULL,
    audit_id uuid NOT NULL,
    changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0),
    source_kind text NOT NULL CHECK (source_kind IN ('administrator', 'pms')),
    source_reference text NOT NULL CHECK (length(btrim(source_reference)) > 0),
    previous_display_name text,
    display_name text NOT NULL CHECK (length(btrim(display_name)) > 0),
    previous_platform_user_id text,
    platform_user_id text,
    previous_status text CHECK (previous_status IS NULL OR previous_status IN ('active', 'inactive')),
    status text NOT NULL CHECK (status IN ('active', 'inactive')),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, staff_profile_id, audit_id),
    FOREIGN KEY (tenant_id, staff_profile_id)
      REFERENCES leaf_whatsapp_company.staff_profiles (tenant_id, staff_profile_id)
      ON DELETE RESTRICT
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_staff_profile_history_lookup
    ON leaf_whatsapp_company.staff_profile_events
      (tenant_id, staff_profile_id, occurred_at DESC, audit_id)`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.admin_audit_events (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    audit_id uuid NOT NULL,
    action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.-]{2,127}$'),
    resource_id text NOT NULL CHECK (length(btrim(resource_id)) > 0),
    changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, audit_id)
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_admin_audit_resource_lookup
    ON leaf_whatsapp_company.admin_audit_events
      (tenant_id, resource_id, occurred_at DESC, audit_id)`,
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
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.analysis_work_items (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    work_item_id char(64) NOT NULL CHECK (work_item_id ~ '^[0-9a-f]{64}$'),
    pipeline_id text NOT NULL CHECK (length(btrim(pipeline_id)) > 0),
    source_kind text NOT NULL CHECK (source_kind IN ('message', 'active_matter')),
    source_id text NOT NULL CHECK (length(btrim(source_id)) > 0),
    source_revision text NOT NULL CHECK (length(btrim(source_revision)) > 0),
    operation text NOT NULL CHECK (operation IN ('upsert', 'remove')),
    source_observed_at timestamptz NOT NULL,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'processing', 'completed', 'failed')),
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_worker_id text,
    lease_token uuid,
    lease_expires_at timestamptz,
    completed_at timestamptz,
    last_error_code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation, work_item_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation)
      REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
      ON DELETE RESTRICT,
    CHECK (
      (state = 'processing' AND lease_worker_id IS NOT NULL AND lease_token IS NOT NULL
        AND lease_expires_at IS NOT NULL)
      OR
      (state <> 'processing' AND lease_worker_id IS NULL AND lease_token IS NULL
        AND lease_expires_at IS NULL)
    ),
    CHECK ((state = 'completed') = (completed_at IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_analysis_work_ready
    ON leaf_whatsapp_company.analysis_work_items (tenant_id, available_at, created_at)
    WHERE state IN ('queued', 'processing')`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.source_state (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    source_cursor bigint NOT NULL DEFAULT -1 CHECK (source_cursor >= -1),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation),
    FOREIGN KEY (tenant_id, line_id, identity_generation)
      REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
      ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.source_scan_state (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    scan_id uuid NOT NULL,
    last_source_cursor bigint NOT NULL DEFAULT -1 CHECK (last_source_cursor >= -1),
    completed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation),
    FOREIGN KEY (tenant_id, line_id, identity_generation)
      REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
      ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.chats (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    chat_id text COLLATE "C" NOT NULL CHECK (length(btrim(chat_id)) > 0),
    title text CHECK (title IS NULL OR length(btrim(title)) > 0),
    is_group boolean NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation, chat_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation)
      REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
      ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.messages (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    chat_id text COLLATE "C" NOT NULL,
    message_id text COLLATE "C" NOT NULL CHECK (length(btrim(message_id)) > 0),
    source_timestamp timestamptz,
    source_cursor bigint NOT NULL CHECK (source_cursor >= 0),
    payload jsonb,
    removed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation, chat_id, message_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation, chat_id)
      REFERENCES leaf_whatsapp_company.chats
        (tenant_id, line_id, identity_generation, chat_id) ON DELETE RESTRICT,
    CHECK ((removed AND payload IS NULL AND source_timestamp IS NULL)
      OR (NOT removed AND payload IS NOT NULL AND source_timestamp IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_messages_page
    ON leaf_whatsapp_company.messages
      (tenant_id, line_id, identity_generation, chat_id, source_timestamp DESC, message_id DESC)
    WHERE NOT removed`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_chats_recent
    ON leaf_whatsapp_company.chats (tenant_id, line_id, identity_generation, chat_id)`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.contacts (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    chat_id text COLLATE "C" NOT NULL,
    contact_id text COLLATE "C" NOT NULL CHECK (length(btrim(contact_id)) > 0),
    observed_name text CHECK (observed_name IS NULL OR length(btrim(observed_name)) > 0),
    observed_name_at timestamptz,
    observed_name_message_id text COLLATE "C",
    first_seen_at timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL,
    last_source_message_id text COLLATE "C" NOT NULL,
    PRIMARY KEY (tenant_id, line_id, identity_generation, chat_id, contact_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation, chat_id)
      REFERENCES leaf_whatsapp_company.chats
        (tenant_id, line_id, identity_generation, chat_id) ON DELETE RESTRICT
  )`,
  `ALTER TABLE leaf_whatsapp_company.contacts
    ADD COLUMN IF NOT EXISTS observed_name_at timestamptz`,
  `ALTER TABLE leaf_whatsapp_company.contacts
    ADD COLUMN IF NOT EXISTS observed_name_message_id text COLLATE "C"`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.chat_preferences (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    chat_id text COLLATE "C" NOT NULL,
    pinned boolean NOT NULL DEFAULT false,
    daily_summary_enabled boolean NOT NULL DEFAULT false,
    voice_transcription_enabled boolean NOT NULL DEFAULT false,
    read_timestamp timestamptz,
    read_message_id text COLLATE "C",
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation, chat_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation, chat_id)
      REFERENCES leaf_whatsapp_company.chats
        (tenant_id, line_id, identity_generation, chat_id) ON DELETE RESTRICT
  )`,
  `ALTER TABLE leaf_whatsapp_company.chat_preferences
    ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false`,
  `ALTER TABLE leaf_whatsapp_company.chat_preferences
    ADD COLUMN IF NOT EXISTS read_timestamp timestamptz`,
  `ALTER TABLE leaf_whatsapp_company.chat_preferences
    ADD COLUMN IF NOT EXISTS read_message_id text COLLATE "C"`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.analysis_checkpoints (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    identity_generation integer NOT NULL CHECK (identity_generation > 0),
    pipeline_id text NOT NULL CHECK (length(btrim(pipeline_id)) > 0),
    checkpoint_version bigint NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
    source_cursor text,
    coverage_started_at timestamptz,
    coverage_through timestamptz,
    processed_work_count bigint NOT NULL DEFAULT 0 CHECK (processed_work_count >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, line_id, identity_generation, pipeline_id),
    FOREIGN KEY (tenant_id, line_id, identity_generation)
      REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
      ON DELETE RESTRICT,
    CHECK (coverage_through IS NULL OR coverage_started_at IS NULL
      OR coverage_through >= coverage_started_at)
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.legacy_migration_ledger (
    snapshot_id char(64) PRIMARY KEY CHECK (snapshot_id ~ '^[0-9a-f]{64}$'),
    ledger_entry_id text NOT NULL CHECK (length(btrim(ledger_entry_id)) > 0),
    ledger_version integer NOT NULL CHECK (ledger_version > 0),
    source_tenant_id text NOT NULL CHECK (length(btrim(source_tenant_id)) > 0),
    source_river_user_id text NOT NULL CHECK (length(btrim(source_river_user_id)) > 0),
    source_account_id uuid NOT NULL,
    source_id text NOT NULL CHECK (length(btrim(source_id)) > 0),
    source_record_counts jsonb NOT NULL CHECK (jsonb_typeof(source_record_counts) = 'array'),
    inventory_gaps jsonb NOT NULL DEFAULT '[]'::jsonb
      CHECK (jsonb_typeof(inventory_gaps) = 'array'),
    inventory_completeness text NOT NULL CHECK (inventory_completeness IN ('complete', 'incomplete')),
    disposition text NOT NULL CHECK (disposition IN ('eligible', 'quarantined')),
    quarantine_reasons jsonb NOT NULL CHECK (jsonb_typeof(quarantine_reasons) = 'array'),
    identity_evidence_status text NOT NULL CHECK (identity_evidence_status IN
      ('missing', 'ambiguous', 'unverified', 'verified')),
    identity_evidence_reference text,
    verified_identity_evidence jsonb,
    target_line_id uuid,
    target_identity_generation integer,
    target_phone_number text,
    evidence_reference text,
    source_read_only boolean NOT NULL DEFAULT true CHECK (source_read_only),
    migration_write_authorized boolean NOT NULL DEFAULT false CHECK (NOT migration_write_authorized),
    inventoried_by_user_id text NOT NULL CHECK (length(btrim(inventoried_by_user_id)) > 0),
    observed_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (ledger_entry_id, observed_at),
    CHECK (
      (disposition = 'eligible' AND identity_evidence_status = 'verified'
        AND target_line_id IS NOT NULL AND target_identity_generation IS NOT NULL
        AND target_phone_number IS NOT NULL AND evidence_reference IS NOT NULL
        AND jsonb_array_length(quarantine_reasons) = 0)
      OR
      (disposition = 'quarantined' AND target_line_id IS NULL
        AND target_identity_generation IS NULL AND target_phone_number IS NULL
        AND evidence_reference IS NULL AND jsonb_array_length(quarantine_reasons) > 0)
    )
  )`,
  `ALTER TABLE leaf_whatsapp_company.legacy_migration_ledger
    ADD COLUMN IF NOT EXISTS inventory_gaps jsonb NOT NULL DEFAULT '[]'::jsonb
      CHECK (jsonb_typeof(inventory_gaps) = 'array')`,
  `ALTER TABLE leaf_whatsapp_company.legacy_migration_ledger
    ADD COLUMN IF NOT EXISTS verified_identity_evidence jsonb`,
  `DO $$
  DECLARE
    existing_definition text;
  BEGIN
    SELECT pg_get_constraintdef(oid) INTO existing_definition
      FROM pg_constraint
      WHERE conname = 'company_line_migration_verified_quarantine_evidence'
        AND conrelid = 'leaf_whatsapp_company.legacy_migration_ledger'::regclass;
    IF existing_definition IS NOT NULL
      AND position('verified_identity_evidence' IN existing_definition) = 0 THEN
      ALTER TABLE leaf_whatsapp_company.legacy_migration_ledger
        DROP CONSTRAINT company_line_migration_verified_quarantine_evidence;
      existing_definition := NULL;
    END IF;
    IF existing_definition IS NULL THEN
      ALTER TABLE leaf_whatsapp_company.legacy_migration_ledger
        ADD CONSTRAINT company_line_migration_verified_quarantine_evidence CHECK (
          (disposition = 'eligible'
            AND (verified_identity_evidence IS NULL
              OR jsonb_typeof(verified_identity_evidence) = 'object'))
          OR
          (disposition = 'quarantined' AND (
            (identity_evidence_status = 'verified'
              AND jsonb_typeof(verified_identity_evidence) = 'object')
            OR
            (identity_evidence_status <> 'verified' AND verified_identity_evidence IS NULL)
          ))
        ) NOT VALID;
    END IF;
  END $$`,
  `ALTER TABLE leaf_whatsapp_company.legacy_migration_ledger
    VALIDATE CONSTRAINT company_line_migration_verified_quarantine_evidence`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.legacy_migration_quarantine (
    snapshot_id char(64) PRIMARY KEY,
    review_state text NOT NULL DEFAULT 'read_only' CHECK (review_state = 'read_only'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (snapshot_id)
      REFERENCES leaf_whatsapp_company.legacy_migration_ledger (snapshot_id) ON DELETE RESTRICT
  )`,
  `CREATE INDEX IF NOT EXISTS whatsapp_company_legacy_migration_source_lookup
    ON leaf_whatsapp_company.legacy_migration_ledger
      (source_tenant_id, source_account_id, observed_at DESC)`,
  ...WHATSAPP_COMPANY_ACCESS_SCHEMA,
  ...WHATSAPP_COMPANY_REGISTRY_SCHEMA,
  WHATSAPP_COMPANY_ENROLLMENT_ATTEMPT_SCHEMA,
  WHATSAPP_COMPANY_ENROLLMENT_SCHEMA,
  ...WHATSAPP_COMPANY_SUMMARY_SCHEMA,
  WHATSAPP_COMPANY_USER_PREFERENCES_SCHEMA,
] as const;

const BOOTSTRAP_LOCK_KEY = 'leaf-whatsapp-company-lines:schema-bootstrap:v1';

/** Creates only the isolated metadata schema; it does not migrate legacy records or create lines. */
export async function bootstrapWhatsAppCompanyLineSchema(pool: PostgresPool): Promise<void> {
  const client = await pool.connect();
  let transactionStarted = false;
  let discard: Error | boolean | undefined;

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
      discard = rollbackError instanceof Error ? rollbackError : true;
      throw new PostgresTransactionRollbackError(
        'WhatsApp company-line schema bootstrap and rollback both failed',
        error,
        rollbackError,
      );
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
