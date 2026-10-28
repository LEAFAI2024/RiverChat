-- Explicit operator-run migration. Do not execute from application startup.
-- Back up and verify recovery before applying; never infer legacy account origins.
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration', 0));
CREATE TABLE IF NOT EXISTS leaf_foundation.rc_auto_origins (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  account_id text NOT NULL,
  PRIMARY KEY (tenant_id, project_id, user_id),
  UNIQUE (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id)
);
COMMIT;
