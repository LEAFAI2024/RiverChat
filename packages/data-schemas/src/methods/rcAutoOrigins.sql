-- Explicit operator-run migration. Do not execute from application startup.
-- Back up and verify recovery before applying; never infer legacy account origins.
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration', 0));
CREATE TABLE IF NOT EXISTS leaf_foundation.rc_auto_origins (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  account_id text NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id)
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'leaf_foundation.rc_auto_origins'::regclass
      AND contype = 'p'
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (tenant_id, account_id)'
  ) THEN
    RAISE EXCEPTION 'RC_AUTO_ORIGINS_SCHEMA_MISMATCH';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = 'leaf_foundation.rc_auto_origins'::regclass
      AND i.indisunique AND i.indnkeyatts BETWEEN 1 AND 3
      AND ARRAY(
        SELECT a.attname::text FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, pos)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
        WHERE k.pos <= i.indnkeyatts ORDER BY a.attname::text
      ) <@ ARRAY['project_id', 'tenant_id', 'user_id']::text[]
  ) THEN
    RAISE EXCEPTION 'RC_AUTO_ORIGINS_SCHEMA_MISMATCH';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS rc_auto_origins_owner
  ON leaf_foundation.rc_auto_origins (tenant_id, project_id, user_id);
COMMIT;
