## Corrected target: independent Number, Company, PMS/LEAF Project, and User directories — 2026-10-24

This is the active completion checklist and supersedes the earlier assumption that a company line is owned/assigned beneath one Project or employee. Existing checked tasks below remain historical evidence for work already performed; they do not complete this corrected model. None of the items in this section is marked complete by the source baseline alone.

- [ ] Keep separate stable-ID registries/directories for Numbers, Companies, Projects, and Users. Persist Project records returned from trusted PMS/LEAF sync by `(tenant_id, group_id)`, with source name and successful sync time; reuse the canonical system User identity. Do not model a Number as owned by a Project, Company, administrator, or User.
- [ ] Define and persist explicit, audited Company↔Number, Project↔Company, and Project↔Number relationships; source User↔Project membership from PMS/LEAF; add administrator-managed current User↔Number assignment with reassignment history. Permit multiple Numbers per User and multiple Project links per Number without cloning its identity or archive.
- [ ] Reconcile PMS/LEAF Project synchronization, including source names/metadata and removed or stale Group behavior. Only a complete authoritative directory sync can mark Projects removed; a single User's partial membership response must not do so. WhatsApp administration must not invent Projects.
- [ ] Define the shared integration-resource contract: stable internal ID, integration type, provider identity/reference, protected credential/connection reference, and independent source-data identity. Keep provider resources independent of Company, User, and LEAF Project; add optional audited many-to-many resource links to each. Keep WhatsApp current User↔Number pairing assignment distinct from generic resource links.
- [ ] Define the LEAF Project context contract across Email, Calendar, Documents, and WhatsApp: distinguish LEAF Group ID from LibreChat chat-Project ID; let administrators explicitly configure Project→Company→resource or direct Project→resource paths; resolve WhatsApp through independent direct Project↔Number links; configure Project switching in the UI; pass trusted selected-Group/resource context into backend and MCP calls; preserve resource identities/data; and fail closed without inferring an ambiguous path or falling back to the previous Project's resource.
- [ ] Build privileged APIs for Company/Number create, list, edit, and link management; persisted Project list/detail; canonical User list with Projects/roles/Number assignments; and audited Number reassignment. Ordinary-user endpoints cannot mutate registries, links, assignments, or policy.
- [ ] Build real system-administration pages: Company list/name editing; multi-row Number registry with registration, identity/status, Number policy, current User, and assignment history; Project list/details with PMS sync status, Company and Number links; User list showing canonical identity, role, Projects, and assigned Numbers.
- [ ] Keep Company official names separate from Number operational labels. Verify that renaming a Company does not rename a Number or LEAF Project, and that legacy test labels are not silently promoted to Company names.
- [ ] Keep User Role as the WhatsApp capability gate and add an administrator-managed, tenant-configurable access policy that selects the additional relationship/membership facts required for each action. Do not treat Company/Project/Number links or User↔Project membership as product-wide access defaults. Unset or ambiguous policy fails closed. Require current User↔Number assignment as an additional pairing check. Reconcile existing per-user line grants/assignee history as historical evidence, not current policy or Number ownership.
- [ ] Decide and configure WhatsApp archive/search visibility when one Number is linked to several Projects; do not default to full cross-Project sharing or isolation. Decide Document ownership separately; Project/resource association alone is not ownership.
- [ ] Keep Number identity/generation, provider session, archive, receive/daily-summary/time-zone policy, analysis, and backup on the Number. Enforce one effective policy/session/archive even when the Number is linked to multiple Projects; do not represent Project links as message partitions.
- [ ] Reduce the ordinary WhatsApp page to the admin-resolved Number/status, required chat work, and a short-lived QR only when pairing is needed and the user's role permits it. Remove personal account choice and user-controlled Company/Project/Number/policy settings.
- [ ] Verify Project sync persistence/idempotence/partial-response behavior; User/Project/Number directory views; audited User reassignment; add/edit/list/reload; relinking; same-Number reuse across Projects; multiple Numbers per Project and User; role revocation; each supported tenant access-policy configuration and unset-policy denial; pairing assignment/identity/failure/retry; and shared-history access with isolated data and sessions.
- [ ] Verify that changing Project switches Company-linked Email/Calendar/Document resources and independently linked WhatsApp Numbers; verify shared and distinct Numbers across Projects, and that UI, backend, and MCP reject stale or client-forged Project/resource context without falling back to the previous Project.
- [ ] Inventory existing records and map Company/Number/LEAF Project relationships from verified evidence. Preserve IDs and history; quarantine ambiguous records; do not infer Company links from labels or migrate production records without a reviewed mapping and rollback receipt.
- [ ] Run focused Jest suites, changed-workspace `npx tsc --noEmit`, scoped import sorting, OpenSpec validation, and required startup/auth/message-loading Lighthouse checks. Obtain independent review of the exact candidate, then integrate a scoped API/Admin batch and provide the user a testable version. No real-account pairing, production send, service restart, or production deployment is implied by source acceptance.

## Earlier company-line implementation checklist (historical evidence)

The checked items below document source work for prior line-assignment and project workflow scopes. The corrected independent-entity requirements above are the active product target; do not treat historical checkmarks or old single-assignee grants as proof that the new Company/Number/Project model is delivered.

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
