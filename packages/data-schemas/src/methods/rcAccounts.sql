-- Proposed migration only. Apply through an explicitly approved migration workflow.
CREATE TABLE leaf_foundation.rc_accounts (
  tenant_id text NOT NULL,
  id text NOT NULL,
  project_id text NOT NULL,
  holder_id text,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (tenant_id, id)
);
