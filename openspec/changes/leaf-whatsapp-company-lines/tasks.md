## Execution order confirmed 2026-10-16

The user deferred actual isolated phone pairing until an authorized test number/operator is
available, and deferred continuous-analysis requirements/implementation until its detailed
contract is decided. Those two gates remain unchecked. Proceed with the other source and
verification work; this does not authorize guessed identity, production migration without
verified mapping, or formal runtime operations without deployment coordination/writer fencing.

## Revised company policy and project workflow (source implementation in progress)

The checked items below record work completed for the earlier single-assignee design. They do not establish project membership, multiple current users, administrator policy, or user-side pairing. Do not deploy the earlier admin patch as the revised experience without completing this section and the paired release gate.

2026-10-23 source update: Group/line grants, durable phone enrollment and reset,
policy persistence, receiver reconciliation, company summaries, and simplified
user screens have been implemented in the task worktree. Source tests cover
handover, revoked access, old QR/evidence rejection, summary repair and bounded
retries. The revised administration patch replaces the single-assignee editor.
The unchecked acceptance items remain gates until final checks, exact-head review,
paired integration and the user's authorized live test are recorded. No real
phone was paired and no production service was deployed or restarted.

- [x] Confirm LEAF Group ID as the project key and current `leaf_foundation.memberships` as the authenticated membership source; use tenant/Group/line association keys while keeping the archive keyed once by tenant/line/generation.
- [ ] Add administrator-managed project-to-line associations, one default company line per project, multiple current user grants, and audited handover/revocation. Preserve existing assignment history and line data while explicitly reconciling old single-assignee records.
- [ ] Add explicit WhatsApp use/read/pair controls to the system administration User Role editor and enforce those grants together with current project membership and line grants at API and data boundaries, including offboarding and in-flight pairing.
- [ ] Persist one tenant/line receiving, daily-summary, and time-zone policy with safe defaults, revision checks, and audit. Define how the existing interface-only `WhatsAppCompanyPolicy` is used rather than treating it as implementation.
- [ ] Add administrator-only policy read/write API and a functional policy editor to the pinned administration patch; build it with the matching API. Ordinary users must not gain a policy write path through legacy connection or summary endpoints.
- [ ] Apply persisted line policy to receiver lifecycle and company-line summary scheduling/generation independent of which user is signed in. Verify that disabled receiving and summaries cannot be restarted by ordinary requests.
- [ ] Create a line-scoped, role/grant-checked pairing flow: a short-lived QR appears on the authorized user's page, simultaneous attempts for one line are serialized, and provider identity is verified before activation. Reuse the verified connection on later visits.
- [ ] Reduce the ordinary settings page to the assigned number, brief read-only policy/connection status, and a QR only when pairing is needed. Remove ordinary personal-account selection and receiver, summary, and time-zone controls from the company workflow without deleting legacy archives.
- [ ] Resolve the administered default company line automatically in the WhatsApp work page; show a concise administrator-contact state for missing or ambiguous access, and retain authorized chat operations.
- [ ] Verify administrator edits/readback, role and project grant boundaries, multiple authorized users, one line across several projects, handover without data movement, pairing failure/retry/revocation, and effective receiver/summary behavior using isolated data and sessions.
- [ ] Run focused Jest suites, changed-workspace `npx tsc --noEmit`, scoped import sorting, OpenSpec validation, and required startup/auth/message-loading Lighthouse checks. Obtain independent review of the exact candidate, then commit a scoped batch for BB integration. No real account pairing, production send, service restart, or deployment is part of source-only acceptance.

## 1. Earlier identity and access foundation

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

- [ ] Inventory current WhatsApp data scopes and identify records that can be mapped using verified source evidence; the newer read-only observation below supersedes the earlier unreferenced-store count. Source A SQLite could not be opened read-only, and neither source has verified company ownership or a phone-to-line mapping.
  - [x] Add and test a hash-pinned offline SQLite schema/count inspector with explicit gaps and no migration authority; 10 isolated SQLite regressions pass. No production snapshot has been inspected with this tool.
- [x] Count the nine known PostgreSQL source tables in a repeatable-read, read-only transaction; keep every result incomplete while external contact/media stores are excluded.
- [x] Return explicit missing-table/scope-column gaps and mark provider contacts, provider media, and attachment files as not inventoried; never represent a gap as zero records.
- [x] Persist validated inventory gaps in the append-only migration ledger and expose them through the tenant-scoped review API.
- [x] Reject a ledger candidate that claims a complete inventory while listing missing source tables, scope columns, or external stores. The pure migration and fingerprint-comparison suites pass 30 tests; the store suite could not load in this original worktree because its pre-existing `../foundation/types` import is absent here, so store-level revalidation remains unproven in this checkout.
- [x] Render saved inventory gaps in a read-only administration view; focused API contract tests pass, and the isolated pinned-source admin candidate passes UI tests, TypeScript checking, and client/SSR builds. Deployment and browser acceptance remain in the paired-release gate.
- [x] Persist bounded, append-only migration-ledger and quarantine metadata and expose a tenant-scoped review list without returning message bodies or verified identity proofs.
- [x] Enforce inventory-source read-only state at mutation boundaries: reject capture/sync and manual sends for any inventoried legacy account until migration is separately authorized; retain legacy reads, on-demand media retrieval, and derived analysis.
- [ ] Migrate chats, messages, contacts, attachments, preferences, summaries, analysis state, and source references to tenant/line/generation ownership.
  - [x] Produce a source/schema-based field map for the observed legacy and existing company-line tables, with explicit missing-field and storage gaps in `migration-field-map-20261016.md`. This is a mapping review only; no rows were imported or classified as company-owned.
  - [x] Add a line/generation-scoped contact pagination primitive with current-assignment or authorized company-admin reads; verify unassigned-line data retention in isolated PostgreSQL.
  - [x] Connect company contacts to exact company-chat navigation. `a20088cc26894f0444f037d59346c953887977a3` adds the Contacts page; `d48bfbffdfb2dfe0fcd70c7b10a00b84981dac6a` routes company accounts through the line-scoped chat resolver while preserving the personal resolver. The Contacts page tests passed 22/22 and company provider/UI/direct-link tests passed 18/18. This closes the source-level contact route task; paired release and visible browser acceptance remain open.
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
  - [x] Add an exact legacy-scope, read-only PostgreSQL fingerprint primitive for the nine known tables; five real isolated PostgreSQL regressions verify same-count changes, tenant scoping, duplicate multiplicity, schema changes and stable serialization. This is original-source comparison tooling, not source-to-target equivalence or production rollback proof.
  - [x] Add a pure offline comparison for two validated original-source fingerprint receipts. It rejects mismatched scopes, malformed or contradictory nine-table receipts, detects same-count hash changes, and reports schema gaps as unverified. Five focused source tests pass; no live source was read for this addition.
  - [x] Add a read-only, generation-scoped fingerprint for the seven existing target tables and a strict offline receipt comparator. Their receipts explicitly deny inventory completeness, migration equivalence, and write authorization. Nine mock-PostgreSQL source tests and a focused TypeScript check pass; no real target PostgreSQL fingerprint or source-to-target equivalence run has occurred.
- [x] Complete source review and independent QC before any production migration or service activation; the scoped independent review found no proven high/medium-severity tenant-isolation, identity, or offboarding defect. Remaining analysis, legacy-source, and operational release gates stay open.

## Deferred follow-up (not a release gate for this change)

- WhatsApp-to-Task/Work Order source links, case ownership/reassignment, and AI handoff are excluded by the product decision on 2026-10-14. Define their source and responsibility contracts in a separate proposal before implementation; no direct WhatsApp-to-Task workflow is enabled here.

## Observed-source update 2026-10-16

See observed-inventory-20261016.md for the newer read-only evidence. Two current registry scopes match two store roots; the older unreferenced-root observation above is superseded. Source B has 3,296 SQLite messages, 3,564 contacts and 24 present media files with matching recorded lengths; checksums and ownership remain unverified. Source A fails readonly SQLite open with SQLITE_CANTOPEN; this is not an empty-source result. User cannot yet confirm either source's company ownership, so no migration mapping or production ledger write is authorized.

The paired source is now committed, with typed host integration and restored exact deployed baseline dependencies/contracts/routes. Canonical quality checks passed at 6fb144d (13 suites/181 tests); later baseline repairs require final-source revalidation. Full image and isolated startup/shutdown acceptance remain open. External coordination draft and build history are in D:/LIN_RD/\_tmp/LibreChat/whatsapp-company-lines-takeover-20261016. User authorized coordination only; actual writer fence requires a concrete reviewed execution approval.

## Offline scope check — 2026-10-16

The five original-worktree source-only suites for identity parsing, legacy inventory, SQLite
snapshot inspection, migration decisions and nine-table fingerprint comparison passed 63/63
tests. The original worktree lacks a pre-existing `../foundation/types` import required by its
migration-store suite, so that suite cannot run in this checkout. The paired LibreChat API
candidate has that baseline: eight scoped inventory/migration/fingerprint suites passed 88/88
tests, and three existing company-line host/admin/HTTP suites passed 41/41 tests. These are
source-level checks, with mock PostgreSQL coverage for the new target fingerprint. No build,
production service, or live source was touched for this offline update.

The remaining migration task cannot be completed from the observed counts alone. Current target
storage has chats, messages, contacts and chat preferences, but no complete target contract for
attachment bytes/references, legacy summaries or persisted analysis results. Source A's SQLite
archive could not be read under the read-only constraints; source B's media lengths, but not
checksums, were observed. Neither source has confirmed company ownership or a verified
source-to-line/generation binding. No record-level migration or source-to-target equivalence is
claimed. The field map records the missing target columns and transformation rules. The current
company-line account listing also returns fixed off/default settings and revision zero, so it
cannot prove preservation of legacy account settings. Defining result/model/open-matter behavior
remains deferred by the user.

Pairing requires an authorized isolated number. Formal backup/restore and migration verification
require a separately approved writer fence and coherent snapshot. The paired release requires
its own integration and deployment acceptance; no source-only test closes those gates. The paired
candidate now mounts the existing company-line admin router at
`/api/admin/whatsapp-company-lines` in the main server entry. Static syntax and scoped
host/admin/HTTP tests passed; the route has not been exercised through a running server.

## Candidate reconciliation — 2026-10-21

The three offline-audit commits were reapplied to the current LibreChat candidate in an isolated
worktree. A migration-store test conflict was resolved by retaining the candidate's additional
inventory-gap regression. Six scoped suites passed 66/66 tests after reconciliation. The new
PostgreSQL fingerprint integration suite remains unverified in this candidate because the local
Docker engine was unavailable; its earlier source-only receipt does not establish this run.
ESLint passed for the added TypeScript paths. This change only adds offline inventory,
fingerprint, and comparison tools plus evidence; it does not migrate records or establish
source ownership, a phone binding, or approval for a writer fence.
