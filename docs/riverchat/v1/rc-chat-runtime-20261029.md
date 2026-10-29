# RC chat runtime — 2026-10-29

Base `0c2d9d7ec60ad55e77e4d6bb9d110e4b9eea388b`; branch `codex/rc-chat-runtime-20261029`. Work in progress; not connected, committed, integrated or deployed.

The candidate `packages/api/src/leaf/rc/conversation.ts` checks a fresh active-RC selection, trusted conversation binding, tenant, project, source provenance, assignment version and session. It is not a runtime consumer and does not establish transactional fencing or authorize subsequent operations. BB conveyed the user's decision that work RC may be transferred to B, subject to B's LEAF permissions; the candidate no longer requires the source user to equal the current holder. Existing native conversation ownership still restricts access, so this is not an implemented transfer or expanded runtime access.

Focused Jest from `packages/api`: `node ../../node_modules/jest/bin/jest.js --runInBand --no-coverage --testResultsProcessor D:/LIN_RD/_worktrees/LibreChat/rc-chat-runtime-20261029/config/junit.cjs src/leaf/rc/conversation.spec.ts` — **9 passed** using mocked stores and synthetic values. The test does not exercise real PostgreSQL, valid UUID handling, HTTP, browser, actual history, or live authorization.

`NODE_OPTIONS=--max-old-space-size=6144 node ../../node_modules/typescript/bin/tsc --noEmit` from `packages/api` — **failed** with existing API and borrowed dependency/dist/alias diagnostics. No baseline comparison has been executed; this is not a typecheck pass. The focused Jest and tsc processes exited; no formal data or service was touched.

Independent review identified release blockers: history/search/pagination and message/stream paths remain group-scoped rather than RC-scoped; assignment and session checks are not fenced with subsequent operations; the proposed binding schema is not installed; its foreign key conflicts with `releaseNew` compensation; implementing transferred-holder access needs scoped native conversation authorization; and the candidate tests do not use the real storage contract. The mocked `conversation-a` identifier is not a UUID and must not be used as real-store evidence. The reassignment test was added after the recorded 9-test run and has not been executed. Do not mount or deploy this candidate until those paths and tests are completed.

The task uses an ignored `node_modules` junction to an existing worktree with the same lockfile; preserve it and any ignored Jest output until the batch is resolved. The original Memory worktrees and WIP remain separate.

## Latest focused checks

Files added in this worktree: `packages/api/src/leaf/rc/conversation.ts`, `conversation.spec.ts`, `conversation.postgres.spec.ts`, and this progress record. No tracked schema or runtime file was changed. The verifier is still an unconnected candidate, not a delivery.

On an isolated disposable PostgreSQL 17 container, with synthetic users, sessions, two RCs in the same project and the proposed binding SQL, the command `node ../../node_modules/jest/bin/jest.js --runInBand --no-coverage --testResultsProcessor D:/LIN_RD/_worktrees/LibreChat/rc-chat-runtime-20261029/config/junit.cjs src/leaf/rc/conversation.spec.ts src/leaf/rc/conversation.postgres.spec.ts` passed 13 tests in 2 suites. The actual store supplies binding data; project authorization and request context in this test are synthetic. This does not verify HTTP, LEAF authorization, transferred native ownership, or stream enforcement. One passing test deliberately confirms the unresolved foreign-key error `23503` during `releaseNew`; it does not establish that compensation is fixed.

`node ../../node_modules/typescript/bin/tsc --noEmit --project D:/LIN_RD/_records/LibreChat/rc-chat-runtime-20261029/focused-tsconfig.json` passed for the narrowly configured candidate, not the full workspace. The earlier full workspace check failed and has no baseline comparison.

## Runtime wiring candidate — 2026-10-29

Added RC selection validation/binding in `captureConversation`, selected-binding verification for existing chat requests, source-owner-scoped compensation, and the Group-intersected RC restriction to `createLeafHistory`. With no RC selection, RC-bound IDs are excluded from history; a selected RC request sees only its bound IDs that are also Group-authorized. A mismatched creator cannot release another user's binding. The restriction is rechecked before publishing native history results. The runtime does **not** auto-create the binding table: `rcConversations.sql` is a proposed migration requiring the existing reviewed migration workflow.

Changed paths: `packages/api/src/leaf/login/runtime.ts`, `packages/api/src/leaf/login/history.ts`, `packages/api/src/leaf/login/history.spec.ts`, `packages/api/src/leaf/rc/{conversation.ts,conversation.spec.ts,conversation.postgres.spec.ts,history.ts,history.spec.ts}`, `packages/data-schemas/src/methods/rcConversations{.ts,.spec.ts}`, and this progress file.

Checks after these edits:

- `npx jest --config packages/data-schemas/jest.config.mjs --runInBand --coverage=false packages/data-schemas/src/methods/rcConversations.spec.ts` — **6 passed**.
- `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false packages/api/src/leaf/login/history.spec.ts packages/api/src/leaf/rc/history.spec.ts packages/api/src/leaf/rc/conversation.spec.ts packages/api/src/leaf/rc/conversation.postgres.spec.ts` — **35 passed, 4 skipped**. The PostgreSQL suite skipped because no isolated test DB URL was configured.
- `git diff --check` — passed.
- `npm run build --workspace=packages/data-schemas` — blocked: local worktree dependency tree has no `tsdown` executable; the failed clean removed only ignored `packages/data-schemas/dist` output. No source files were removed.
- `npx jest ... runtime.spec.ts --testNamePattern='RC selection runtime wiring'` — unable to load the newly added data-schemas export because the test resolves the stale package build; a temporary Jest mapping attempt also failed on package-internal aliases and the temporary config was removed.

Independent reviewer found that a newly written RC binding could remain orphaned if `LeafConversationStore.capture` then failed; `captureConversation` now attempts source-owner-scoped compensation on that failure, including uncertain create commit outcomes. It retains the authenticated actor from the creation attempt, and `releaseNew` locks/checks the binding source and returns whether cleanup was permitted; failed compensation is surfaced to safe diagnostics. Added unit coverage for same-source release and mismatched-source refusal. The reviewer also identified an unbounded ID-list cost on every history authorization and that no client path sends the RC selection headers yet; both remain open and block a usable, cost-bounded end-to-end delivery.

Updated checks:

- `npx jest --config packages/data-schemas/jest.config.mjs --runInBand --coverage=false packages/data-schemas/src/methods/rcConversations.spec.ts` — **8 passed**.
- `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false packages/api/src/leaf/login/history.spec.ts packages/api/src/leaf/rc/history.spec.ts packages/api/src/leaf/rc/conversation.spec.ts packages/api/src/leaf/rc/conversation.postgres.spec.ts` — **35 passed, 4 skipped**; isolated PostgreSQL integration remains skipped without its guarded URL.
- `npx tsc --noEmit -p packages/api/tsconfig.json --pretty false` — default Node heap exhausted around 4 GB. Re-run with `NODE_OPTIONS=--max-old-space-size=6144` completed with errors, including stale generated data-schemas declarations that omit current RC exports/types, existing alias/ambient type failures, and a changed runtime helper-name error that was then corrected. It is not a green API typecheck; re-run after an available package build or focused type configuration.
- `npm run sort-imports -- <11 changed TS paths>` — sorter completed and adjusted the two files it found unsorted.
- `npx prettier --write <changed TS paths>` — blocked because `prettier-plugin-tailwindcss` is missing from the linked dependencies; no formatting was applied by this command.
- `git diff --check` — passed after the latest edits.
- The unit/PostgreSQL Jest commands above were rerun after removing runtime auto-DDL and adjusting the isolated fixture: **8 data-schemas unit tests and 35 API tests passed; 4 PostgreSQL integration tests remained skipped**.
- After the compensation return-value and no-binding safety refinements, the data-schemas unit suite is **9/9 passed**, API focused suites **35 passed / 4 PostgreSQL skipped**, scoped import sorting passed, and `git diff --check` passed. No PostgreSQL service or browser path was exercised.

Not yet proven: actual runtime start against the deployed RC schema, Mongo/API create/list/message/search/stream end-to-end enforcement, browser RC selector transport, reassignment handover to a different native Mongo owner, real isolated PostgreSQL after the latest compensation change, full typecheck, subagent quality review, commit or BB integration. This is not an integrated or deployed fix.

An independently reviewed `ON DELETE CASCADE` experiment was reverted: deleting a parent could otherwise silently remove provenance even when a native conversation exists. Next: establish a narrowly authorized, race-safe creation/compensation lifecycle and enforce RC scope at every actual read/write/stream boundary, including the transferred holder; do not ship the verifier as complete or delete its uncommitted work until a safe handoff exists.

## Same-group history boundary

The same Jest command above was rerun after adding an actual PostgreSQL test, with a fresh isolated synthetic database: 14 tests passed in 2 suites. One test demonstrates that the existing `LeafConversationStore.readableIds` returns both RC A and RC B conversations for the same user and project. This is a passing regression reproduction of the existing gap, not a successful isolation acceptance test. The synthetic PostgreSQL container and its own anonymous volume were removed after the run.

Independent read-only review found the selector currently holds its choice in component state rather than propagating RC identity to conversation, message and generation transports. History remains Group-scoped, and native Mongo retrieval remains owner-scoped; an RC handover to a different user cannot be made functional merely by accepting a binding. Streaming and mutation paths need explicit coverage. BB confirmed the integration base remains `0c2d9d7ec60ad55e77e4d6bb9d110e4b9eea388b` and no concurrent edits in this worktree.

## Candidate RC-scoped lookup (not integrated)

Modified `packages/data-schemas/src/methods/rcConversations.ts` to add `listForActor`, a point-in-time candidate list restricted by tenant, RC, project, assignment version, holder, membership and session. It does not authorize a later Mongo operation and cannot itself ensure a stream or response remains authorized after the transaction. Live LEAF access must be checked by its consumer. It deliberately includes historical bindings after a valid RC transfer; native Mongo ownership still prevents use by the new holder.

After this change the same isolated PostgreSQL Jest command passed 15 tests in 2 suites. In addition to same-project RC separation, synthetic user B has a distinct identity and session; the test transfers RC A to B, checks the old holder and stale version are rejected, and verifies session revocation returns no candidate list. The FK compensation failure remains an intentionally reproduced issue. Schema fixtures are simplified, not production migration verification. Isolated container `1825808ec249` and its anonymous volume were removed and verified absent.

An independent reviewer identified unresolved post-commit authorization races and a possible concurrent cross-tenant identity insertion around `NOT EXISTS`. Neither was addressed by the point-in-time lookup; do not expose it as an authorization guarantee or wire it into a production path without resolving those boundaries. The focused `tsc --noEmit` command documented above passed after this change; the full workspace typecheck was not repeated. No commit or delivery has been made.

## History restriction candidate

Changed `packages/api/src/leaf/login/history.ts` and `history.spec.ts`; added `packages/api/src/leaf/rc/history.ts` and `history.spec.ts`. The candidate composes a mandatory RC restriction with the existing Group-readable IDs before native queries, fails closed when an installed restriction returns no result, and compares a scope identifier as well as the resulting IDs before publication. Tests include a switch with an unchanged empty ID set and a failed missing restriction. This dependency is not wired into runtime: existing history remains Group-scoped and RC isolation is not complete. The intersection also intentionally cannot surface A-created native conversations to transferred holder B; that needs its own owner authorization implementation.

`node ../../node_modules/jest/bin/jest.js --runInBand --no-coverage --testResultsProcessor D:/LIN_RD/_worktrees/LibreChat/rc-chat-runtime-20261029/config/junit.cjs src/leaf/login/history.spec.ts src/leaf/rc/history.spec.ts` passed 19 tests in 2 suites. These are Express/injected-dependency tests, not a real service or browser acceptance. The earlier synthetic PostgreSQL suite was rerun after deduplicating the SQL, passing 15 tests; its first attempt failed because the new container was still initializing and a second attempt passed after readiness. Current history diff still awaits focused typecheck and final review.

## Compensation race follow-up — 2026-10-29

Fixed the same-owner concurrent-create race found by independent review. Fresh RC bindings record a `creation_token`; create compensation deletes only the row whose tenant, owner, conversation ID, and token all match while holding the binding row lock. The voice-bootstrap rollback path carries the original request token in a request-scoped `WeakMap`; it no longer rereads a possibly newer token by conversation ID. Legacy bindings may have a null token and are never eligible for token-based cleanup. The proposed upgrade SQL adds a nullable column only (no backfill or table rewrite); neither the base schema nor the upgrade SQL has been applied to any live database.

Current focused checks:

- `npx jest --config packages/data-schemas/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/data-schemas/src/methods/rcConversations.spec.ts` — **11/11 passed**, including a same-owner/different-token refusal case and null-token legacy binding rejection.
- `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/api/src/leaf/login/history.spec.ts packages/api/src/leaf/rc/conversation.spec.ts packages/api/src/leaf/rc/history.spec.ts packages/api/src/leaf/rc/conversation.postgres.spec.ts` — **35 passed; 5 PostgreSQL cases skipped** because the guarded isolated database URL is unavailable.
- `npx tsc --noEmit --pretty false -p packages/data-schemas/tsconfig.json` — **failed** with existing API ambient/type errors, package alias errors, and existing `replaceAll` lib mismatch. The initial run also found three `.at()` usages in the changed tests; those were replaced with indexed access. Re-run remains needed.
- `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --pretty false -p packages/api/tsconfig.json` — **failed**, including broad existing/stale package declaration and alias diagnostics; in particular the linked generated data-schemas declarations do not expose current source exports. This is not a pass and no baseline comparison was run.
- Import sorting passed for the four touched TypeScript files; `git diff --check` passed.

Independent follow-up review confirmed the token comparison fixes the identified cleanup races, and flagged that backfilling a non-null UUID could lock/rewrite an existing table. The migration was narrowed to a nullable add-column with no backfill; independent re-review of this adjustment is pending. No PostgreSQL runtime is available to verify row-lock behavior or apply the SQL. The client still has no authoritative RC ID/version propagated from its preview selector to generation/history/message requests; BB is coordinating the owning CORE contract. This candidate is **not yet end-to-end usable, committed, integrated, or deployed**. No formal data or production service was touched.

## Current continuation record (2026-10-29)

This section supersedes earlier counts above where they differ. Current worktree remains `D:\LIN_RD\_worktrees\LibreChat\rc-chat-runtime-20261029`, branch `codex/rc-chat-runtime-20261029`, base `0c2d9d7ec60ad55e77e4d6bb9d110e4b9eea388b`. All intended changes remain uncommitted and not integrated. Shared checkout and live services were not modified by this batch.

### Changes now present

- Runtime capture validates an active RC selection and binds a new conversation to an RC/project/version. Existing RC-bound generation requests are checked against stored provenance and current assignment/project access. RC history is restricted; unselected users exclude RC-bound IDs.
- Creation compensation now uses a per-request UUID token to avoid deleting a competing successful binding. Unbound Group cleanup locks the conversation parent before checking binding and deleting.
- Proposed schema adds nullable `creation_token`; proposed upgrade SQL adds it nullable, preserving old bindings. No migration was applied.
- Per the V1 identity/scope requirements, RC conversation history is source-user scoped: changing the RC holder does not disclose the previous holder's personal conversation. Shared work instructions/results must flow through the explicit authorized handoff/work record path; an RC/Group selection alone does not publish arbitrary conversation text.
- Client RC selector remains preview-only and does not yet send active RC ID/version with chat requests. This is the current critical end-to-end gap; no RC browser test is claimed.

### Latest checks

- `npx jest --config packages/data-schemas/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/data-schemas/src/methods/rcConversations.spec.ts` — 13/13 passed.
- `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/api/src/leaf/login/history.spec.ts packages/api/src/leaf/rc/conversation.spec.ts packages/api/src/leaf/rc/history.spec.ts packages/api/src/leaf/rc/conversation.postgres.spec.ts` — 35 passed; 6 PostgreSQL integration tests skipped because `LEAF_TEST_DATABASE_URL` is not configured.
- `npm run sort-imports -- <10 changed TS paths>` — all 10 already sorted.
- `git diff --check` — passed.
- `npx tsc --noEmit --pretty false -p packages/data-schemas/tsconfig.json` — failed on broader existing diagnostics, including `Request.user` ambient declarations, handoff typing, and unrelated `replaceAll` target diagnostics. This is not a clean typecheck.
- Independent subagent review found the cross-holder history exposure risk; the data-schema query and single-conversation verifier now require the current actor to match source provenance. The reassignment test now asserts that the new holder cannot read the old holder's chat. The latest source was reviewed read-only; PostgreSQL and browser behavior remain unverified.

### Remaining work / next action

1. Finish client tab-local RC selection propagation through create/send, then restore bound selection on conversation reload. Server authorization remains authoritative; stale selection must fail closed.
2. Complete API and data-schemas TypeScript checks using the correct linked package declarations or a supported build; do not mark the current workspace checks green.
3. Run the PostgreSQL integration suite against an explicitly isolated disposable database; validate old-schema upgrade, same-project RC separation, A-to-B reassignment, A revocation, B missing-project denial, and race-safe compensation. Keep the 8 GiB host limit in mind; no global memory setting changed.
4. Add/verify the browser flow on the RC-enabled candidate: select RC, create chat, refresh/reopen and continue, switch RC and reject cross-RC access. The current restored 33090 live image is the prior version and is not evidence for this candidate.
5. Re-run independent QC on the exact final diff. Only then commit exact paths and hand SHA, branch, tests, typecheck status and blockers to BB for integration. Do not deploy from this worktree.

No test database, production record, formal deployment or browser session was changed in this continuation.

### Follow-up since the current continuation record

- The API RC selection resolver now accepts `leafRoom.rcSelection: { id, version }` as the captured request hint and rejects malformed, stale, or conflicting body/header selections. The backend still resolves the authenticated actor and assignment and checks live project access. Runtime uses the same captured `leafRoom` body to decide whether this is an RC-scoped request.
- Additional tests: `packages/api/src/leaf/rc/active.spec.ts` now covers body selection and stale/mismatched values; the private-conversation verifier rejects a different source user.
- The PostgreSQL suite was run against a dedicated disposable PostgreSQL 17 container with 1 GiB memory and CPU limit, bound only to loopback port 55439 as required by `postgres-test-guard.ts`. First run exposed test contamination: the reassignment scenario mutated the synthetic RC holder/session for later tests. `beforeEach` now restores that synthetic state. Rerun: `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/api/src/leaf/rc/conversation.postgres.spec.ts` — **6/6 passed**. The disposable container was stopped and confirmed removed. No existing RiverChat database was used.
- Latest API focused unit run: `npx jest --config packages/api/jest.config.mjs --runInBand --coverage=false --runTestsByPath packages/api/src/leaf/rc/active.spec.ts packages/api/src/leaf/rc/conversation.spec.ts packages/api/src/leaf/rc/history.spec.ts packages/api/src/leaf/login/history.spec.ts` — **49/49 passed**. Data-schemas unit suite remains **13/13 passed**.
- The agent QC review's source-user exposure finding is addressed in candidate-history selection and single-chat verification under V1's per-user private-memory rule. Explicit work handoff remains a separate authorized work record; RC/Group placement does not publish private chat text.
- Client selector wiring is still in progress in a disjoint frontend batch; no RC UI/browser acceptance or integrated RC release yet. Full API typecheck is currently running; the prior data-schemas full typecheck failed on unrelated workspace diagnostics and is not green.

### Continuation: reload authorization and exact backend checks

- Added a PostgreSQL integration assertion for conversation reload when tab-local RC headers are absent. It verifies the persisted binding can recover the candidate RC only while the current actor/session, holder, assignment version, and project access remain valid; reassignment causes rejection. This is not a cross-user conversation transfer.
- Re-ran isolated PostgreSQL 17 suite on loopback port 55439 against synthetic `leaf_foundation_test`: **6/6 passed**. Container `rc-memorycore-test-20261029` was stopped; `docker ps -a --filter name=rc-memorycore-test-20261029` returned no container.
- Re-ran focused API Jest: **52/52 passed**. Data-schemas focused Jest: **13/13 passed**. Scoped import sorting reported all 12 TS paths already sorted. `git diff --check` passed.
- Confirmed the existing RC selector API already exists at the RC runtime route: `GET /accounts` returns assigned RC `id`, project id, human-readable `projectName`, and assignment `version`. Project label is read by `rcAccounts.listForHolder` from `leaf_foundation.projects.source_name`; selection is validated on the server for each operation. No duplicate list endpoint was added.
- Privacy boundary remains: prior owner's RC chat is not automatically readable by a newly assigned holder. Removing the source-user restriction would expose personal conversation content; the current data model has no explicit per-conversation shared-work consent/handoff flag. This backend batch therefore preserves private ownership and hands this limitation to BB for product-scope tracking.
- No browser/client acceptance, full typecheck, production data access, or deployment was performed. Client UI remains owned by G. This candidate is not yet integrated or deployed.
- Independent source review found that one denied project could make the full RC selector list unavailable. `verifyRcProjects` now omits explicit denials while preserving infrastructure failures; `/accounts` validates and returns only accessible assignments. Mixed allowed/denied, empty, and service-failure cases are covered. Reviewer found no issue in the fix or tests.
- After this adjustment, focused API Jest is **72/72 passed**, data-schemas Jest **13/13 passed**, focused `rcConversations.ts` TypeScript check passed, scoped import sorting passed, and `git diff --check` passed. Prettier could not run because this worktree's linked `node_modules` lacks `prettier-plugin-tailwindcss`. Full workspace typecheck is not green; browser/client acceptance remains unverified.
- Re-ran full API typecheck with `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --pretty false -p packages/api/tsconfig.json`. It fails on broad existing workspace diagnostics and stale `packages/data-schemas/dist` declarations which omit exports already present in `packages/data-schemas/src/index.ts` (`createRcConversationStore`, `RcConversationBinding`, newer `RcAccountStore` methods, and assignment writer exports). It also found an unsafe Express `Request` test cast in this batch; fixed in follow-up and reran that test (15/15 passed). Rebuilding package output is blocked because the linked worktree `node_modules` has no `tsdown`; no package install or generated output mutation was attempted.
- Product clarification received: personal memories/preferences/chats must persist with the signed-in user across RC switching, while site/RC work conversations remain scoped to RC plus permissions. This batch protects old-owner conversations from cross-user exposure; it does not claim the personal/work chat UX is complete. Current selected-RC history include semantics may hide unbound personal conversations, and server-persisted RC preference is not implemented; those contracts are with BB/G, with no new schema or client work in this batch.

### Follow-up: server-persisted RC selection preference

This follow-up adds `GET /api/auth/leaf/rc/accounts/selection` and `PUT /api/auth/leaf/rc/accounts/selection`. One accessible RC is returned as `auto`; multiple accessible RCs require a previously saved user selection or return `required`. A saved selection is accepted only when the tenant, current holder, assignment version, signed-in session, and current project access still match. Each chat operation continues to perform its own authorization; this preference is not an access grant. The preference is keyed by tenant and River user, so switching RC does not change personal account identity.

`packages/data-schemas/src/methods/rcSelectionPreferences.sql` is a proposed migration only. It has not been applied to any persistent environment. Old chats remain owned by their original user and are not classified or injected into RC work context by this batch. The separate personal/work chat lanes and client Settings selector remain incomplete and must not be described as delivered until their owning UI batch is integrated and tested.

Display-label gap: current metadata provides only `projectName` (from the Group/project `source_name`) as a human-readable label; it has no RC-assignment-specific display name. The API's `id`/`projectId` are machine identifiers needed for internal selection and must not be shown as user-facing labels. If a user has multiple RC assignments for the same project, `projectName` alone cannot distinguish them. This is a product/schema gap; do not invent a persistent label or expose the technical IDs as a workaround.

Memory/chat policy status: the RC-bound conversation path is separately authorized and bound by RC; existing unbound conversations remain owner-scoped and are not auto-injected into RC work history. The runtime does not yet classify all chats or MemoryCore/Tencent records into explicit personal versus work lanes, nor does this preference API implement that separation. Treat personal/work memory isolation as incomplete.

Validation on the current batch: API focused Jest (`active`, `conversation`, `history`, `login/history`, `personal`, `runtime`) passed **87 tests**; data-schemas `rcAccounts.spec.ts` passed **14 tests**. The selection migration and SQLite/PostgreSQL store logic passed **7 tests** in `conversation.postgres.spec.ts` against a disposable PostgreSQL 17 container bound only to loopback port 55439 with a 1 GiB memory / 1 CPU limit; it was stopped and removed after the run. Focused TypeScript checks passed for `personal.spec.ts` and `rcAccounts.ts`; the complete API typecheck remains failed on existing broad workspace diagnostics and stale generated data-schemas declarations, so this is not a full-workspace typecheck pass. Scoped import sorting and `git diff --check` passed. Prettier could not run because the linked dependency tree is missing `prettier-plugin-tailwindcss`. Independent read-only subagent review found no remaining actionable issue after the selected-assignment race check was added. No persistent database, production data, or formal deployment was touched.
