/** Additive migration; bootstrap serializes replicas and records the schema version. */
export const bootstrapSQL = `
CREATE SCHEMA IF NOT EXISTS leaf_foundation;
CREATE TABLE IF NOT EXISTS leaf_foundation.migrations (
  version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS leaf_foundation.identities (
  tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
  email text NOT NULL, name text NOT NULL, verified_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, river_user_id), UNIQUE (tenant_id, leaf_user_id)
);
CREATE TABLE IF NOT EXISTS leaf_foundation.rc_accounts (
  tenant_id text NOT NULL, id text NOT NULL, project_id text NOT NULL, holder_id text,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE IF NOT EXISTS leaf_foundation.rc_selection_preferences (
  tenant_id text NOT NULL, river_user_id text NOT NULL, rc_id text NOT NULL,
  version integer NOT NULL CHECK (version >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, river_user_id),
  FOREIGN KEY (tenant_id, river_user_id)
    REFERENCES leaf_foundation.identities (tenant_id, river_user_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rc_id)
    REFERENCES leaf_foundation.rc_accounts (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS leaf_foundation.identity_leases (
  tenant_id text NOT NULL, leaf_user_id text NOT NULL, generation bigint NOT NULL,
  PRIMARY KEY (tenant_id,leaf_user_id)
);
CREATE TABLE IF NOT EXISTS leaf_foundation.sessions (
  tenant_id text NOT NULL, river_user_id text NOT NULL, session_hash text NOT NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  PRIMARY KEY (tenant_id, river_user_id, session_hash),
  FOREIGN KEY (tenant_id, river_user_id) REFERENCES leaf_foundation.identities
);
CREATE TABLE IF NOT EXISTS leaf_foundation.memberships (
  tenant_id text NOT NULL, river_user_id text NOT NULL, group_id text NOT NULL,
  name text NOT NULL, roles jsonb NOT NULL, verified_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, river_user_id, group_id),
  FOREIGN KEY (tenant_id, river_user_id) REFERENCES leaf_foundation.identities
);
CREATE TABLE IF NOT EXISTS leaf_foundation.projects (
  tenant_id text NOT NULL, group_id text NOT NULL,
  source_name text NOT NULL, source_scope text NOT NULL DEFAULT 'membership_observation'
    CHECK (source_scope IN ('membership_observation','authoritative_directory')),
  first_observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, group_id)
);
CREATE TABLE IF NOT EXISTS leaf_foundation.project_services (
  tenant_id text NOT NULL, group_id text NOT NULL, service_key text NOT NULL,
  enabled boolean NOT NULL, updated_by_user_id text,
  service_config jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, group_id, service_key)
);
ALTER TABLE leaf_foundation.project_services
  ADD COLUMN IF NOT EXISTS service_config jsonb;
ALTER TABLE leaf_foundation.project_services
  ALTER COLUMN updated_by_user_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS leaf_foundation.project_assistant_assignments (
  tenant_id text NOT NULL,
  group_id text NOT NULL,
  river_user_id text NOT NULL,
  assistant_id text NOT NULL,
  assigned boolean NOT NULL,
  enabled boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  updated_by_user_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, group_id, river_user_id, assistant_id),
  CHECK (NOT enabled OR assigned)
);
CREATE TABLE IF NOT EXISTS leaf_foundation.project_assistant_assignment_events (
  event_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  group_id text NOT NULL,
  river_user_id text NOT NULL,
  assistant_id text NOT NULL,
  previous_assigned boolean,
  previous_enabled boolean,
  assigned boolean NOT NULL,
  enabled boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  changed_by_user_id text NOT NULL,
  reason text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS project_assistant_assignment_events_scope
  ON leaf_foundation.project_assistant_assignment_events
    (tenant_id, group_id, river_user_id, assistant_id, occurred_at DESC);
CREATE TABLE IF NOT EXISTS leaf_foundation.snapshots (
  tenant_id text NOT NULL, river_user_id text NOT NULL, group_id text NOT NULL,
  payload jsonb, payload_hash text, version text, captured_at timestamptz,
  status text NOT NULL CHECK (status IN ('ready','revoked','invalid')),
  last_error text, last_attempt_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, river_user_id, group_id),
  FOREIGN KEY (tenant_id, river_user_id, group_id) REFERENCES leaf_foundation.memberships,
  CHECK (status <> 'ready' OR (payload IS NOT NULL AND payload_hash IS NOT NULL AND version IS NOT NULL AND captured_at IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS leaf_foundation.scopes (
  tenant_id text NOT NULL, river_user_id text NOT NULL, scope_id text NOT NULL,
  definition jsonb NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, river_user_id, scope_id),
  FOREIGN KEY (tenant_id, river_user_id) REFERENCES leaf_foundation.identities
);
CREATE TABLE IF NOT EXISTS leaf_foundation.rooms (
  tenant_id text NOT NULL, river_user_id text NOT NULL,
  definition jsonb NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, river_user_id),
  FOREIGN KEY (tenant_id, river_user_id) REFERENCES leaf_foundation.identities
);
CREATE TABLE IF NOT EXISTS leaf_foundation.jobs (
  tenant_id text NOT NULL, river_user_id text NOT NULL, job_id text NOT NULL,
  request_hash text NOT NULL, reason text NOT NULL,
  started_at timestamptz NOT NULL, completed_at timestamptz, result jsonb,
  PRIMARY KEY (tenant_id, river_user_id, job_id),
  FOREIGN KEY (tenant_id, river_user_id) REFERENCES leaf_foundation.identities
);
CREATE TABLE IF NOT EXISTS leaf_foundation.audits (
  audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL, river_user_id text NOT NULL, session_hash text NOT NULL,
  event text NOT NULL, group_id text, error_code text, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS leaf_foundation.social_room_revocations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL, river_user_id text NOT NULL, group_id text NOT NULL,
  revoked_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','complete')),
  cursor_room_id text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  UNIQUE (tenant_id, river_user_id, group_id, revoked_at),
  CHECK ((status = 'complete') = (completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS leaf_foundation_sessions_expiry ON leaf_foundation.sessions (expires_at);
CREATE INDEX IF NOT EXISTS leaf_foundation_audit_owner ON leaf_foundation.audits (tenant_id, river_user_id, occurred_at);
CREATE INDEX IF NOT EXISTS leaf_foundation_social_room_revocations_due
  ON leaf_foundation.social_room_revocations (available_at, lease_until, id)
  WHERE status <> 'complete';
INSERT INTO leaf_foundation.migrations (version) VALUES (1) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (2) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (3) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (4) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (5) ON CONFLICT DO NOTHING;
DO $$
BEGIN
  IF to_regclass('leaf_foundation.rc_conversation_bindings') IS NOT NULL THEN
    -- Existing rows have no trustworthy native owner; leave NULL and exclude them from history.
    ALTER TABLE leaf_foundation.rc_conversation_bindings
      ADD COLUMN IF NOT EXISTS storage_owner_id text;
    INSERT INTO leaf_foundation.migrations (version) VALUES (6) ON CONFLICT DO NOTHING;
  END IF;
END $$;
INSERT INTO leaf_foundation.migrations (version) VALUES (7) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (8) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (9) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (10) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.migrations (version) VALUES (11) ON CONFLICT DO NOTHING;
INSERT INTO leaf_foundation.social_room_revocations (tenant_id, river_user_id, group_id, revoked_at)
SELECT tenant_id, river_user_id, group_id, revoked_at
FROM leaf_foundation.memberships
WHERE revoked_at IS NOT NULL
ON CONFLICT (tenant_id, river_user_id, group_id, revoked_at) DO NOTHING;
`;
