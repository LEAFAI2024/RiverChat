-- Proposed migration only. Apply through an explicitly reviewed migration workflow.
CREATE TABLE leaf_foundation.rc_selection_preferences (
  tenant_id text NOT NULL,
  river_user_id text NOT NULL,
  rc_id text NOT NULL,
  version integer NOT NULL CHECK (version >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, river_user_id),
  FOREIGN KEY (tenant_id, river_user_id)
    REFERENCES leaf_foundation.identities (tenant_id, river_user_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rc_id)
    REFERENCES leaf_foundation.rc_accounts (tenant_id, id) ON DELETE CASCADE
);
