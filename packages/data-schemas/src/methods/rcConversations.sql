-- Proposed migration. Apply only via a reviewed migration workflow.
CREATE TABLE leaf_foundation.rc_conversation_bindings (
  tenant_id text NOT NULL,
  conversation_id uuid NOT NULL,
  rc_id text NOT NULL,
  project_id text NOT NULL,
  source_user_id text NOT NULL,
  storage_owner_id text NOT NULL,
  creation_token uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, conversation_id),
  FOREIGN KEY (tenant_id, rc_id) REFERENCES leaf_foundation.rc_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, source_user_id, conversation_id)
    REFERENCES leaf_foundation.conversations (tenant_id, river_user_id, conversation_id)
);
