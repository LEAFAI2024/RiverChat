## 1. Identity and access model
- [ ] Verify the pinned WhatsApp provider exposes a trustworthy connected-account phone identity without inspecting or logging private message content or session secrets.
- [ ] Define tenant-owned WhatsApp line, identity generation, staff profile, and assignment/audit contracts.
- [ ] Add administrative user/staff and WhatsApp line views with manual maintenance and assignment.
- [ ] Enforce line-scoped tenant authorization independently of employee assignment; revoke old assignee access on handover.

## 2. Data and analysis migration
- [ ] Inventory current WhatsApp data scopes and identify records that can be mapped using verified source evidence.
- [ ] Add a non-destructive migration ledger and quarantine path for ambiguous legacy bindings.
- [ ] Migrate chats, messages, contacts, attachments, preferences, summaries, analysis state, and source references to tenant/line/generation ownership.
- [ ] Make continuous analysis independent of assignment, with durable incremental cursors for new/changed records and open matters.
- [ ] Ensure backup/restore includes unassigned line data and derived analysis; verify user deletion cannot cascade-delete company data.
- [ ] Preserve task/source provenance while allowing responsibility to be reassigned independently of the originating or sending WhatsApp line.

## 3. Verification and rollout
- [ ] Add isolated PostgreSQL tests for assignment, offboarding, unassigned-line analysis, tenant isolation, line separation, identity-generation rollover, and migration quarantine.
- [ ] Test idempotent incremental analysis, source removals/edits, backup/restore, and reassignment of an in-progress case.
- [ ] Produce per-line pre/post migration counts and rollback evidence without changing live accounts during tests.
- [ ] Complete source review and independent QC before any production migration or service activation.
