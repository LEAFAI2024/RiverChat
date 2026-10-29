-- Proposed upgrade migration. Apply only through the reviewed migration workflow.
BEGIN;

ALTER TABLE leaf_foundation.rc_conversation_bindings
  ADD COLUMN creation_token uuid;

COMMIT;
