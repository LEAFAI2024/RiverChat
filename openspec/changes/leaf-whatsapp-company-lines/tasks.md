## 1. Identity and access model

- [ ] Integrate the pinned WhatsApp provider's read-only linked-device identity observation into company-line pairing; source review alone is not runtime verification.
- [x] Define tenant-owned WhatsApp line, identity generation, staff profile, and assignment/audit contracts.
- [x] Add administrative user/staff and WhatsApp line views with manual maintenance and assignment in the pinned admin-panel source patch.
- [x] Add a usable first-line registration flow and include the WhatsApp patch in the reproducible external build sequence.
- [ ] Build, test, and deploy the paired administration/API release; the source patch has not been built or activated.
- [ ] Enforce line-scoped tenant authorization independently of employee assignment; revoke old assignee access on handover.
- [x] Before authenticated platform-user account deletion, deactivate linked staff profiles and revoke their line assignments transactionally; fail closed when tenant identity or the company-line store is unavailable.
- [x] Apply the same fail-closed offboarding behavior to maintenance/CLI deletion paths and verify that personal-data cleanup cannot run first.
- [x] Serialize staff-profile linking/updates with platform-user offboarding to prevent a concurrent link from surviving account deletion.

## 2. Data and analysis migration

- [ ] Inventory current WhatsApp data scopes and identify records that can be mapped using verified source evidence.
- [x] Count the nine known PostgreSQL source tables in a repeatable-read, read-only transaction; keep every result incomplete while external contact/media stores are excluded.
- [ ] Surface missing tables/scope columns and inventory provider contact/media stores and attachment files as explicit gaps; a gap must never be represented as zero records.
- [x] Persist bounded, append-only migration-ledger and quarantine metadata and expose a tenant-scoped review list without returning message bodies or verified identity proofs.
- [ ] Enforce quarantine read-only behavior at all legacy message, attachment, contact, and send paths; ledger flags alone do not enforce it.
- [ ] Migrate chats, messages, contacts, attachments, preferences, summaries, analysis state, and source references to tenant/line/generation ownership.
- [ ] Make continuous analysis independent of assignment, with durable incremental cursors for new/changed records and open matters.
- [x] Add idempotent company-line analysis work-item and checkpoint storage primitives; no running model worker or scheduling/summary policy is implied.
- [ ] Ensure backup/restore includes unassigned line data and derived analysis; verify user deletion cannot cascade-delete company data.
- [ ] Preserve task/source provenance while allowing responsibility to be reassigned independently of the originating or sending WhatsApp line.

## 3. Verification and rollout

- [ ] Add isolated PostgreSQL tests for assignment, offboarding, unassigned-line analysis, tenant isolation, line separation, identity-generation rollover, and migration quarantine.
- [x] Add source-level contract/unit tests for identity, inventory decisions, ledger validation/persistence, line data, and analysis-queue primitives.
- [ ] Run the database integration suite against an explicitly isolated PostgreSQL test database; skipped integration tests are not acceptance.
- [ ] Test idempotent incremental analysis, source removals/edits, backup/restore, and reassignment of an in-progress case.
- [ ] Produce per-line pre/post migration counts and rollback evidence without changing live accounts during tests.
- [ ] Complete source review and independent QC before any production migration or service activation.
