## 1. Identity and access model

- [x] Add the strict linked-device JID parser and injectable identity-confirmation contract; invoking the pinned provider binary/session remains unverified.
- [ ] Verify identity pairing against the pinned provider binary and an isolated test session; read-only status confirmed the v0.20.0 `{ success, data, error }` envelope and showed the configured binding is unauthenticated, so no linked identity has been verified.
- [x] Define tenant-owned WhatsApp line, identity generation, staff profile, and assignment/audit contracts.
- [x] Add administrative user/staff and WhatsApp line views with manual maintenance and assignment in the pinned admin-panel source patch.
- [x] Add the first-line registration UI source patch and document its reproducible external build sequence; host API integration, deployment, and browser acceptance remain in the paired-release gate.
- [ ] Build, test, and deploy the paired administration/API release; the pinned admin candidate's Bun 1.3.11 frozen install and local Docker image build pass. On 2026-10-15, the candidate's actual CI command (`bun run test`, not forced `bun --bun`) passed 26 files/817 tests after adding synthetic API URL test environment values, correcting the create-line response fixture, and adding the unlinked staff-profile path. The final focused rerun passed 3 files/33 tests; `tsc --noEmit`, zero-warning ESLint, and client/SSR build passed. Independent review fixes restored the documented API URL fallback and allowed an audited staff profile without a platform login. The forced Bun/Vitest 4.1.9 execution still reproduces `z.object` being undefined in `refresh.ts`, but is not the workflow's test command. On the same date, the current shared API source passed 11 focused non-PostgreSQL suites/163 tests, TypeScript checking, and an isolated package build (9 bundles/4 declarations); this is not a frozen clean-checkout result. The admin candidate patches remain uncommitted and paired API/admin integration, deployment, and browser acceptance remain open.
- [x] Implement and test tenant-scoped company-line administration, assignment, and offboarding authorization primitives; existing legacy WhatsApp read/capture routes are not fully switched to line scope.
- [x] Before authenticated platform-user account deletion, deactivate linked staff profiles and revoke their line assignments transactionally; fail closed when tenant identity or the company-line store is unavailable.
- [x] Apply the same fail-closed offboarding behavior to maintenance/CLI deletion paths and verify that personal-data cleanup cannot run first.
- [x] Serialize staff-profile linking/updates with platform-user offboarding to prevent a concurrent link from surviving account deletion.

## 2. Data and analysis migration

- [ ] Inventory current WhatsApp data scopes and identify records that can be mapped using verified source evidence; current metadata-only runtime inventory found 2 accounts/connections, 1 operator binding, 2 SQLite/session stores, and 1 unreferenced store entry, but SQLite schemas/media paths and identity mappings remain unverified and relocation stays fail-closed.
- [x] Count the nine known PostgreSQL source tables in a repeatable-read, read-only transaction; keep every result incomplete while external contact/media stores are excluded.
- [x] Return explicit missing-table/scope-column gaps and mark provider contacts, provider media, and attachment files as not inventoried; never represent a gap as zero records.
- [x] Persist validated inventory gaps in the append-only migration ledger and expose them through the tenant-scoped review API.
- [x] Render saved inventory gaps in a read-only administration view; focused API contract tests pass, and the isolated pinned-source admin candidate passes UI tests, TypeScript checking, and client/SSR builds. Deployment and browser acceptance remain in the paired-release gate.
- [x] Persist bounded, append-only migration-ledger and quarantine metadata and expose a tenant-scoped review list without returning message bodies or verified identity proofs.
- [x] Enforce inventory-source read-only state at mutation boundaries: reject capture/sync and manual sends for any inventoried legacy account until migration is separately authorized; retain legacy reads, on-demand media retrieval, and derived analysis.
- [ ] Migrate chats, messages, contacts, attachments, preferences, summaries, analysis state, and source references to tenant/line/generation ownership.
  - [x] Add a line/generation-scoped contact pagination primitive with current-assignment or authorized company-admin reads; verify unassigned-line data retention in isolated PostgreSQL.
  - [x] Reject stale ordered message/removal batches before writes and retain the earliest observed contact timestamp; verify stale tombstone replay, same-cursor tombstone retention, and out-of-order capture in isolated PostgreSQL. Preserve the source reader's zero-cursor removal sentinel only when the matching session holds the account advisory lock.
- [ ] Make continuous analysis independent of assignment, with durable incremental cursors for new/changed records and open matters; capture currently enqueues changed/removed messages transactionally and claims are assignment-independent, but there is no production consumer, persisted analysis-result contract, or active-matter producer. Per-chat summaries and voice transcription remain opt-in and default off.
- [x] Add idempotent company-line analysis work-item and checkpoint storage primitives; no running model worker or scheduling/summary policy is implied.
- [x] Include all company-line source and derived-state tables in the native backup snapshot and isolated restore-comparison contract.
- [x] Verify company-line PostgreSQL dump/restore with unassigned line data, and verify offboarding revokes staff access without deleting company messages or analysis work.
- [ ] Run the paired native runtime backup/restore verifier under an operator-provided production-writer fence; isolated schema restore is not a substitute for this release operation.

## 3. Verification and rollout

- [x] Add isolated PostgreSQL tests for staff assignment/access revocation, offboarding concurrency, and unassigned-line analysis-work claims.
- [x] Add isolated PostgreSQL coverage for persisted migration-quarantine enforcement against the exact legacy source scope.
- [x] Verify PostgreSQL identity-generation rollover retains the previous phone generation's messages without mixing them into the pending next generation.
- [x] Add isolated PostgreSQL tests for tenant isolation across company lines, including colliding line, provider, chat, and message identifiers.
- [x] Add source-level contract/unit tests for identity, inventory decisions, ledger validation/persistence, line data, and analysis-queue primitives.
- [x] Run the focused company-line and relevant WhatsApp PostgreSQL integration suites against a task-owned isolated PostgreSQL 17 test database: 18 suites, 212 tests passed, 0 skipped. The temporary loopback-only test container is removed after the final run.
- [x] Verify PostgreSQL capture idempotence, source removals and edited-message revisions without duplicate work items.
- [x] Compare all 17 company-line table row counts and ordered fingerprints after an isolated PostgreSQL dump/restore containing an unassigned line, message, and analysis item.
- [ ] Produce per-line pre/post migration counts and rollback evidence without changing live accounts during tests.
- [x] Complete source review and independent QC before any production migration or service activation; the scoped independent review found no proven high/medium-severity tenant-isolation, identity, or offboarding defect. Remaining analysis, legacy-source, and operational release gates stay open.

## Deferred follow-up (not a release gate for this change)

- WhatsApp-to-Task/Work Order source links, case ownership/reassignment, and AI handoff are excluded by the product decision on 2026-10-14. Define their source and responsibility contracts in a separate proposal before implementation; no direct WhatsApp-to-Task workflow is enabled here.
