-- Proposed migration only. Apply through an explicitly approved migration workflow.
CREATE TABLE leaf_foundation.rc_assignment_events (
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('create', 'assign')),
  account_id text NOT NULL,
  project_id text NOT NULL,
  actor_id text NOT NULL,
  from_user_id text,
  to_user_id text,
  expected_version integer,
  resulting_version integer NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, request_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id)
);
