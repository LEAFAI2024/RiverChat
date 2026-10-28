-- Proposed migration only. Legacy account origins must not be inferred.
CREATE TABLE IF NOT EXISTS leaf_foundation.rc_auto_origins (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  account_id text NOT NULL,
  PRIMARY KEY (tenant_id, project_id, user_id),
  UNIQUE (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id)
);
