# Independent Community Contacts Directory Review

Date: 8 October 2026 (Asia/Singapore).

## Scope and decision

Backend module review PASS: no confirmed blocking defect found in the four frozen files. This is not runtime, native-user authorization, frontend, remote MCP or browser acceptance. Frontend review awaits its separate freeze. The reviewer edited only this report; no implementation, configuration, service, credential, build or browser changes.

Read completely: repository AGENTS.md and CLAUDE.md; code-integrity-no-fabrication, leaf-test-plan and leaf-repo-governance skills; archive.ts, archive.spec.ts, directory.ts, directory.spec.ts, community.ts and the supplied test-directory.cjs runner. Memory supplied account-isolation context, not current runtime evidence.

## Verification plan

- Success: exact tenant/native-owner/Group isolation; invalid source or revoked authorization must not write or return cached success; retain source coverage and provenance; reject stale overwrite.
- Required integration: run both suites serially against the expressly isolated PostgreSQL database; inspect SQL and cleanup scope first.
- Additional adversarial checks: concurrent old/new saves, precommit revocation, changed session, aborted request event, oversized source response.
- Manual/runtime checks: deferred to deployment owner; no 500 ms UI or actual login claim.
- Regression/release trigger: any failure, changed freeze hash, data leakage, stale overwrite or failure-as-success blocks module release.

## Frozen versions

The initial freeze was revoked by the parent for a flat status helper and formatting. Its 45-test pass (2.468 s) is retained as historical evidence only. The replacement freeze was reread and retested:

| File under packages/api/src/leaf/contacts | SHA256 |
| --- | --- |
| archive.ts | 91DC3275A211D3C5C87F5DB99E6084B928B0BCAFF99DD6B14786462FFE269ED2 |
| archive.spec.ts | 98E515CFCEEC08CC572E49FA720D7B27D03ED2837BBBE64A7DB2D68D19E13A6D |
| directory.ts | BCA6B9F2752FCBB2E4C6A08EDF9DF234A8888953B429B4E97B4152C42EA70D80 |
| directory.spec.ts | 76DA8CCEA2D4D12C26C86FD0241F035FF43B0CE26FACC9E77B9E1515DACBC130 |

Hashes remained identical after final tests and lint.

## Actual checks

Command: set LEAF_CONTACTS_PG_TEST=1 for the test process, then `node --max-old-space-size=2048 .codex-temp/leaf-contacts-runtime-20261007/test-directory.cjs`.

Replacement freeze: **2 suites, 45 tests PASS, zero skipped/failed, 2.049 s**. Archive: 37; HTTP directory: 8. Tests use actual PostgreSQL and actual Express/Supertest. Source responses and authorization callbacks are explicitly synthetic controlled inputs, not real native sessions or MCP SDK evidence.

Independent ESLint command on all four files: zero diagnostics. Independent TypeScript/Prettier checks were not run; parent results are not relabeled as reviewer evidence.

Additional inline probes imported actual TypeScript implementations through Babel; no probe files were created. Actual PostgreSQL database and role were asserted before writes. Six behavioral probes passed on the initial version, whose business logic is unchanged by the final status-helper extraction:

1. Concurrent stale and current saves: stale promise rejects CONTACTS_ARCHIVE_STALE_SNAPSHOT; final JSONB equals the newer snapshot.
2. Revocation at save's second authorization callback: transaction rejects; exact previously persisted version remains.
3. Session changes after source read: actual HTTP responds 401, no items and zero owned rows.
4. An aborted event emitted on the actual Express request during source read: 401 and zero writes. This exercises the abort guard, not a physical disconnected-browser/network test.
5. Session changes at the fifth context evaluation (save precommit): 401 and zero writes.
6. Source response containing 201 users at limit 200: 503, no items and zero writes.

Probe cleanup verified zero rows for each exact UUID tenant. Suite cleanup uses exact test-created tenant_id predicates. No DROP/TRUNCATE, unscoped DELETE, or existing business-data mutation was found. Bootstrap creates only the stated schema/table if missing; it is not a production migration execution claim.

## Findings and integration conditions

No confirmed P1/P2 backend defect found. The caller must supply real authenticated context and existing Group authorization; the test callbacks do not prove that wiring. readSource receives the authorized Group but has no AbortSignal parameter: request abort blocks persistence/response, not guaranteed cancellation of the in-flight remote read. The production source port must remain bounded by its own timeout/body limit.

reportFailure is synchronous and assumed nonthrowing; a throwing telemetry callback would interrupt error response handling. Verify the actual runtime callback at mount time. No such runtime was inspected or claimed here.

The supplied runner emits Jest configuration warnings about coverageReporters/reporters in project configuration. Tests still exit zero with all 45 executed; this is not a warning-free runner claim. Frontend, route mounting, native permission callbacks, source delivery and latency remain unverified.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; leaf-test-plan; leaf-repo-governance.
- Task Summary: independent frozen backend review and serial isolated PostgreSQL verification.
- Files Changed: this report only.
- Fabrication Risk Removed: no implementation edits; verified IDs are preserved and Group/owner boundaries enforced.
- Hidden Fallback Removed: no edit; source failure test rejects sync instead of returning archived success; explicit local GET is not represented as refresh.
- Silent Error Handling Removed: no edit; original transaction failures rethrow, rollback failure preserves both errors and discards connection; telemetry caller condition disclosed above.
- Cosmetic Reframing / Euphemistic Wrapping Removed: none introduced; module pass is separate from unverified runtime and frontend acceptance.
- Required Field Handling: strict descriptor validation reconstructed through actual source parser; bounded count/bytes and canonical IDs/timestamps; invalid source prevents writes.
- Source Evidence Handling: JSONB keeps provenance/coverage; synthetic tests are explicitly labeled, not claimed as live source evidence.
- Fail-Closed Behavior: authorization before work and before commit, changed session/abort rejection, source failure and stale-write rejection observed.
- Physical Deletion Evidence: no deletion task; own test rows cleaned with tenant predicates and probe zero-row checks. No production rows removed.
- Source-Code/Content Inspection Evidence: complete archive transaction/schema/validation/upsert/read; complete directory auth/origin/lifecycle/error path; both suites and parser/runner.
- Search Evidence: bounded rg over four files for fallback, catch, COALESCE, return null/true, cached, default, ignore, DELETE, UPDATE, DROP and TRUNCATE. Remaining catches rethrow/report failures; UPDATE/DELETE are guarded upsert or exact test-tenant operations; fallback is explanatory comment only.
- Tests Added / Updated: no suite edits; reran 45 existing tests; six independent inline probes plus exact cleanup assertions.
- Blocking Issues: none confirmed for frozen backend module; overall release not accepted before real wiring/frontend/runtime verification.
- Remaining Risks: runtime native auth, nonthrowing telemetry, remote cancellation/limits, browser/UI behavior and latency not verified here.
- Release Decision: PASS for frozen backend modules only; overall deployment/feature acceptance BLOCKED pending integration and frontend/runtime evidence.

## Frontend preliminary inspection (freeze withdrawn)

Parent explicitly withdrew the frontend freeze while aligning numeric IDs, the 200 maximum and canonical millisecond UTC timestamps, and removing an unwired Wiki-button test expectation. No frontend suite was run against this changing state. A validator-only inline probe observed the current edited schema rejecting a nonnumeric user ID, limit 201, noncanonical timestamp and 201 items; this is not frozen-version acceptance. Source inspection found session-generation keys, retirement guards, abort controllers and exact query/mutation cleanup; these still need frozen test verification.

### F1 — P2: Community removes the Contacts sidebar navigation control

Observed in Page.tsx: the only `setSidebarOpen(true)` button is inside AccountContacts (Personal branch). ContactsWorkspace conditionally replaces that entire component with CommunityGroups. CommunityGroups has no navigation button or shared Contacts heading. UnifiedSidebar.tsx's small-screen branch places its MobileHeader inside an offscreen, inert drawer while closed; that header is not an alternative visible opener.

Thus selecting Community removes the Contacts page's explicit sidebar opener on a small screen. The user can switch back to Personal, but should not have to change contact scope to navigate. Move the existing header/navigation action to a shared workspace header (or provide the same real action in Community), and add a page-level regression asserting that the navigation action remains after selecting Community and invokes the sidebar callback. This is code-path evidence, not a visible-browser timing test. Frontend acceptance remains BLOCKED pending repair or demonstrated alternate accessible opener and final-freeze tests.

## Final frontend repair verification

The parent issued a new explicit frontend freeze after repairs. This section supersedes the preliminary frontend block, while preserving the initial finding and withdrawn-freeze history.

### Freeze hashes

Paths relative to client/:

| File | SHA256 |
| --- | --- |
| src/data-provider/Leaf/communityContacts.ts | 18ADE20E5DBF384FC3F865C1EE8F84164347229B95933360E56E60204244174E |
| src/data-provider/Leaf/communityContacts.spec.tsx | A3C8039BD7EED0F6BB2D09D8079014E4D63DA0650F804A1CA6C53BEA542C70BC |
| src/components/Leaf/Contacts/Community.tsx | E176A47EC6EF896B044F759EB25DA3CAA20E592AD9B6E9E9EF3331E151CBD093 |
| src/components/Leaf/Contacts/__tests__/Community.spec.tsx | E3EAF0593B2CE2EAA2A6DE0400AC869919B2DBCAED8C9A2FF662D597A0A329E9 |
| src/components/Leaf/Contacts/Page.tsx | 04ADE71CE6F5AD4A877E94CF6A85C94F7B20DDDE3712975793658F2F7D7E79FC |
| src/components/Leaf/Contacts/Page.spec.tsx | 1A09EC475E9E6BB3DD7B87DBC55DA12752DE08D17703DB264FA4392B3FE29D9B |
| src/locales/en/translation.json | 9B0EE28B0CC23F831A2E6F1CF001C1C64B1B60D3EF2DD9464C3FC4AD20200868 |

All seven hashes were unchanged after verification.

### Executed evidence

From **client cwd**, executed `node --max-old-space-size=2048 ../.codex-temp/leaf-contacts-runtime-20261007/test-community-ui.cjs`. Result: **3 suites, 58 tests PASS, zero skipped/failed, 23.552 s**, exit zero; process subsequently completed. Tests exercise actual hooks, React Query, session lifecycle, components and shared primitives in jsdom, with controlled Axios HTTP responses. This is not live MCP, native login, actual browser geometry or 500 ms performance evidence.

Coverage inspected: explicit local GET versus explicit sync POST; 404 versus confirmed empty; sync failure remains error without advancing the displayed source timestamp; malformed/foreign/duplicate snapshot rejection; group/logout/unmount cancellation and stale-action rejection; old query/mutation removal; new login generation isolation; local search/detail; Community-to-Personal switching; common navigation button remains available in Community. Source inspection confirms its actual handler calls `setSidebarOpen(true)` outside either conditional branch. The page test clicks this button but its mocked sidebar hook does not assert the callback invocation, so the click test alone is not actual sidebar-open proof.

The shared Contacts heading/opener now belongs to ContactsWorkspace, and the Community branch has a `min-h-0 flex-1 overflow-y-auto` containing scroller. **F1 is resolved at frozen source/component-test level**; real small-screen geometry and drawer operation remain deployment acceptance items.

A separate inline probe evaluated the exact frozen exported validator's source section with real Zod after TypeScript transpilation; no hook or external provider was substituted. One valid canonical descriptor passed. Nine invalid descriptors were rejected: nonnumeric user ID; limit 201; missing millisecond timestamp; 201 items with limit 200; duplicate *numeric* role IDs; foreign numeric row Group; unsafe integer ID; offset timestamp; leading-zero user ID. Duplicate-role input in the suite uses noncanonical role names as IDs and therefore does not isolate duplicate detection; this additional numeric-role probe closes that review gap.

First probe command had a reviewer-authored inline JavaScript syntax error and executed no validation; corrected command passed all ten assertions. The first independent frontend ESLint attempt ran from client cwd and failed TS5012 because project configuration resolved client/client/tsconfig.json. Rerun from repository root on the same six TS/TSX files produced zero diagnostics. Neither command failure required source edits. Independent TypeScript/full-build checks were not run.

English keys used by Community and the common Contacts header exist in canonical translation.json. No unwired Wiki button/link is rendered. An unused Wiki-unavailable translation key/test vocabulary remains, but it is not an executable action or a claim that profiles are connected. Rendering uses existing shared primitives and semantic text/border roles; no added raw palette/CSS was found in inspected components.

### Final decision and compliance update

- Skill: code-integrity-no-fabrication, leaf-test-plan, leaf-repo-governance.
- Task Summary: independent frontend frozen-source/component verification and F1 repair check, following backend review.
- Files Changed: directory-review.md only; implementation/tests/locale were not edited by reviewer.
- Fabrication Risk Removed: no reviewer implementation changes; actual ID/count/timestamp validation observed; synthetic source inputs not reported as business data.
- Hidden Fallback Removed: no edits; failed sync retains its error and visibly dated local data rather than claiming refreshed success.
- Silent Error Handling Removed: no edits; invalid/retired actions reject; first probe/lint failures retained explicitly above.
- Cosmetic Reframing: source/component acceptance is separate from unverified deployment/browser timing.
- Required Field Handling: canonical safe numeric source IDs, maximum 200 and roundtripping millisecond UTC timestamps enforced; expected and row Groups checked.
- Source Evidence Handling: source coverage and sourceReadAt retained; no inferred identity or guessed Wiki link.
- Fail-Closed Behavior: delayed responses cannot restore retired session/group cache; invalid responses cannot publish data; missing snapshot never auto-syncs.
- Physical Deletion Evidence: no deletion task; no frontend business-data writes or reviewer production cleanup.
- Source-Code/Content Inspection Evidence: hook/schema/lifecycle/actions, complete Community rendering, Page workspace/group/personal branches, three exact suites, session source, responsive sidebar source and canonical English keys inspected.
- Search Evidence: bounded search of three implementation files for mock/fallback/catch/cached/default/ignore/success/retired/removeQueries/abort/unsafe/unknown. Remaining default matches are component exports; retire/abort/removeQueries enforce isolation; no fabricated-source fallback found.
- Tests Added / Updated: none by reviewer; executed 58 existing tests and ten independent validator assertions.
- Blocking Issues: F1 resolved; no new confirmed blocking module defect. Runtime mount and actual native authorization still unverified.
- Remaining Risks: live route pairing, native/source authorization, actual drawer/scroll geometry, physical disconnect and 500 ms UX targets need real runtime/browser acceptance; no full build or independent TypeScript result here.
- Release Decision: PASS for frozen backend/frontend modules within this review scope; overall deployed Contacts acceptance remains BLOCKED pending integration and visible-browser evidence.

## New runtime factory read-only review

Reviewed newly added packages/api/src/leaf/contacts/runtime.ts, SHA256 **AE2352917AF60737B2656C12F09EFE5FF7BA6F68C6B8A212A8CBE0D4373DA337**. This factory is not mounted in shared login/runtime in the reviewed state. No restart/build, remote request, credential lookup, database mutation or factory test was performed by the reviewer in this extension. Parent focused tests/TypeScript work are pending and not claimed here.

### Identity and permission wiring observed

- Uses native.requireAuth, waits for readiness, explicitly checks native.isLeafUser, and reads only LEAF_SESSION_COOKIE.
- Resolves cookie together with native.getNativeUserId through bridge.context; bridge.sessionContext verifies a 64-hex session ID, native-user/tenant-bound bridge row, no revocation and expiry. Request-supplied LEAF IDs do not replace this identity.
- Passes an optional transaction client to bridge.context. Directory compares the resulting tenant, River user, LEAF user and session to the original context on revalidation.
- Group permission is the existing foundation rule `{moduleCode: 'MODULE__PMS', capability: 'read'}`, matching leaf_get_group_users' existing community definition; no new grants or parallel permission policy.
- Source is the existing LeafCommunityReadClient, fixed leaf_get_group_users call, explicit Group and limit 200. That client uses the observed tool allowlist and HTTPS endpoint validation, 10-second source timeout and 512 KiB bounded stream. Missing configuration fails COMMUNITY_MCP_NOT_CONFIGURED, not archived sync success. This does not claim Wiki or all-resident integration.

### F2 — P2: transaction authorization borrows a second connection from the same pool

The factory authorize callback discards the fourth `client` argument and calls foundation.createScope(owner, request). archive.transaction has already acquired and retained its PoolClient, started BEGIN and invokes authorize(client), both before work and before COMMIT. LeafFoundation.createScope always calls its private transaction, which independently calls the same configured pool.connect(). The existing login runtime constructs this pool with max 10 and connectionTimeoutMillis 5000.

Consequently, a pool of size one cannot complete even one archive read/save with this callback. With the deployed size ten, ten concurrent requests holding outer archive connections can each wait for a nested connection while none releases its outer connection until authorization returns. This is connection-pool starvation until acquisition timeout, then failed requests, not an infinite PostgreSQL row-lock deadlock claim. The failure path can explain multi-second stalls under concurrency, but no observed browser stall is attributed to this unmounted factory.

createScope also inserts a new scope and audit entries on every authorization; a local archive GET calls it outside the archive plus twice inside, so this is not a read-only permission check. Returned scopes are discarded. Parent should reuse the canonical permission/session checks on the **already supplied transaction client**, retaining the exact existing Group/permission semantics, rather than introducing a new grant system or just increasing pool size/removing revalidation. Do not BEGIN/COMMIT/release a caller-owned transaction in such a helper. Where necessary, extend the canonical foundation API to support that client and add concurrency tests on one/two-connection pools.

Required repair proof: valid read/save with max=1 finishes without second acquisition; simultaneous requests with a deliberately small pool do not exhaust it; permission/session revocation still fails before result/commit; source failure still returns an error. The current synthetic authorize callbacks in the 45 archive/directory tests do not exercise this nested canonical createScope acquisition. A mocked factory scope callback alone would also miss it.

### Factory review decision and compliance

F2 is confirmed by the actual executable caller chain, not a mock or runtime experiment. Factory integration release is **BLOCKED** pending repair and real small-pool regression; prior isolated archive/directory/frontend module passes remain valid but do not cover this new wiring.

Skill: code-integrity-no-fabrication, leaf-test-plan, leaf-repo-governance. Task Summary: read-only canonical identity/permission/factory connection review. Files Changed: this report only. Fabrication Risk Removed / Hidden Fallback Removed / Silent Error Handling Removed: no code edits; no guesses or success wrappers introduced. Cosmetic Reframing: source-confirmed wiring defect explicitly distinguished from unmeasured production symptoms. Required Field Handling / Source Evidence Handling: native cookie/user binding, explicit Group and source bounds inspected. Fail-Closed Behavior: failures reject, but pool starvation makes correct requests fail; no claim that fail-closed alone means smooth operation. Physical Deletion Evidence: none required, no rows/files deleted. Source-Code/Content Inspection: runtime factory, directory/archive callbacks, bridge context/sessionContext, foundation transaction/createScope and existing community definition/client, runtime pool configuration. Search Evidence: bounded rg for createScope, pool.connect, context/client, locks, Pool max/timeout. Tests Added/Updated: none in this extension; no factory regression run. Blocking Issues: F2. Remaining Risks: real permission revocation/transaction locking, runtime mount and browser acceptance after repair. Release Decision: BLOCKED for new factory integration.

## F2 proposed repair assessment

The proposed backward-compatible `createScope(context, request, existingConnection?: SqlConnection)` is appropriate for this blocker. Extracting the existing callback unchanged and choosing `run(existingConnection)` versus `this.transaction(run)` avoids the nested pool acquisition while preserving the same authenticate, Group snapshot and permission logic. Runtime must forward its fourth authorize argument. No alternate permission store/policy is needed.

At inspection time parent changes were already present: service.ts SHA256 **6A554E8D9D4AA3A66890F4A46227BFCBA234F8E60A85438CFD844BB5551F6F90**, runtime.ts **4CE07965EC601B7F1CE7E852288247527375F5566F2524E5C3DB5DF65E5AF09E**. These are observations of parent work in progress, not a new reviewed release freeze or passing regression result. The earlier factory hash no longer describes the current working file.

Conditions for accepting the repair:

1. Caller-owned mode performs no connect/BEGIN/COMMIT/ROLLBACK/release. The outer archive exclusively controls that lifecycle. Default mode preserves existing callers' original lifecycle.
2. Keep the entire original Group/session/permission evaluation and advisory locking; do not omit revalidation to avoid waits.
3. The optional connection must belong to an active caller-owned transaction. A bare autocommit client would lose advisory transaction-lock continuity and make multiple writes non-atomic; document this contract.
4. Returned scope/audit records in caller-owned mode are provisional until the outer transaction commits. A rollback removes them. In particular, a denied-scope audit in that transaction will roll back together with the failed archive operation, unlike the existing standalone createScope denial audit; retain independent failure telemetry, and do not claim the denial audit persisted.
5. Prove max=1 actual factory GET/save and small-pool concurrent requests, fail-closed permission/session cases, rollback of scope/archive rows and unchanged standalone callers with real PostgreSQL. A mocked createScope method cannot establish no nested acquisition.

This removes connection-pool starvation, not every possible permission-check wait: canonical advisory locks still serialize against foundation refresh/logout, and refresh may hold the lock during remote Access work. Scope/audit write overhead also remains. Do not use this repair alone to claim 500 ms page performance.

Design assessment: ACCEPTABLE with the stated transaction contract. F2 test/release status: still BLOCKED pending frozen repair and actual regression evidence. Reviewer implementation edits: none; report only.

## Independent frozen repair verification (2026-10-08)

This section supersedes F2's earlier pending repair/test status, not the unverified deployment acceptance.

Inspected the applied `createScope` callback: caller-owned mode directly runs the original lock/authenticate/Group/permission/scope/audit logic without acquiring, beginning, committing, rolling back or releasing another connection. Default mode still uses the original transaction helper. Runtime forwards the archive's supplied client. The active-transaction contract and provisional audit semantics described above remain applicable.

### Final backend hashes and execution

| File | SHA256 |
| --- | --- |
| packages/api/src/leaf/contacts/runtime.ts | 4CE07965EC601B7F1CE7E852288247527375F5566F2524E5C3DB5DF65E5AF09E |
| packages/api/src/leaf/contacts/runtime.spec.ts | FF63AE5BA67AA43220F84D86593F512909031E24FCAF61A1C1EA7D8F9B719924 |
| packages/api/src/leaf/contacts/scope-transaction.spec.ts | F8841B647E7E4725539D68F046F034CCB15C1519DB5CE76EB97E1BB1C9EF99EE |
| packages/api/src/leaf/foundation/service.ts | 6A554E8D9D4AA3A66890F4A46227BFCBA234F8E60A85438CFD844BB5551F6F90 |
| packages/api/src/leaf/foundation/postgres.spec.ts | 12ECC6EF081A25448911F7FC2711CE98612C6D007DA085F8131D95684094BC77 |

The four earlier archive/directory hashes remain unchanged. Independently executed the exact expanded test-directory.cjs runner from repository root with LEAF_CONTACTS_PG_TEST=1 and LEAF_FOUNDATION_PG_TEST=1, Node heap 2048 MiB, serial execution, no coverage/cache. **5 suites, 76 tests PASS, zero skipped/failed, 3.275 s, exit zero.** Breakdown: archive 37, directory 8, factory wiring 6, real-PG scope transaction 3, existing real-PG foundation regression 22. Jest still emits the previously recorded coverageReporters/reporters configuration warnings.

Factory wiring tests mock directory/identity/foundation/source calls; they prove forwarding and explicit configuration behavior, not real native-cookie login or live MCP. The three scope tests use actual Foundation + Archive and PostgreSQL max=1: save/read complete, caller rollback removes provisional scope, revoked membership denies overwrite. Existing Foundation tests exercise standalone callers, session/identity boundaries, permissions, freshness, denial and concurrent refresh behavior. The corrected runtime endpoint fixture uses the permitted /pms/mcp/ai-tools path. Parent's earlier 75-pass/one-failure endpoint fixture and TSC fixture failures are parent-reported history, not reviewer-executed failures.

Reviewer independently added **two inline actual-PG behavioral probes**, without creating or editing test/source files: max=1 four simultaneous archive saves followed by four simultaneous reads all complete with exact snapshots (156 ms total, synthetic local fixture only); actual Foundation logout then rejects archive read with SESSION_INVALID while retaining the stored snapshot. Actual source modules were TypeScript-transpiled, not replaced by an SDK mock. Remote Access data remains synthetic accessFixture. Probe cleanup uses only its fresh contacts-review-scope UUID tenant; zero remaining rows verified in contacts snapshots and all eight touched Foundation tables; pool closed. Inspected suite cleanup also uses each suite's own UUID tenant predicates; no database-wide DELETE/TRUNCATE/DROP was invoked.

**F2 resolved at source and isolated PostgreSQL regression level.** Actual mounted factory HTTP/native bridge/source acceptance remains unverified. No live browser or 500 ms claim follows from the isolated 156 ms measurement. Parent TSC PASS is reported separately; reviewer did not independently rerun TSC.

### Updated frontend 404 contract: first independent run

Reviewed hook change: only status 404 with error_code CONTACTS_COMMUNITY_NOT_FOUND becomes `missing`; a generic route 404 stays an error. This correctly avoids disguising an unmounted endpoint as absent local data. Frozen hook hash: **2A58A9D73EE38561A5A80ED3F059637C43964F4EC680D7C64803441B0B1539C2**; hook spec: **2B5302C211C2CA28F933FCCAC218CDE62199A6ECA1B70BB2E14E5E64C03890C6**.

Exact client-cwd runner independently produced **58 PASS / 1 FAIL / 59 total, 23.532 s, exit one**. Both hook and Page suites passed. Community component test `loading then 404 displays no snapshot...` still sets missing.response to `{status:404}` without error_code (lines 155-156); actual hook therefore correctly renders the error alert instead of the fixture's expected missing message. This is a confirmed outdated test fixture, not evidence that generic-404 rejection should be weakened. Reported to parent; parent owns fixture repair and next freeze. No reviewer implementation edits. Frontend final combined pass remains pending re-freeze/retest.

Compliance update: skills unchanged; reviewer changed this report only. Required source IDs, bounded snapshot and fail-closed identity/permission semantics are preserved. No hidden SQL/alternate-project fallback or success masking introduced. Tests added/updated by reviewer: none on disk; 76 suite cases and two inline PG probes executed. An optional read of nonexistent temporary babel.config.cjs failed; it was not a required input, and the probes used explicit Babel options on actual source. Release decision: backend repair PASS within the stated test boundary; frontend fixture acceptance pending; deployed Contacts overall still unverified. No build, runtime restart, browser launch, external source request, credential discovery or shared business-data cleanup performed.

## Final independent re-freeze verdict

Parent added active-transaction/provisional-scope-and-audit JSDoc and three actual-factory regression cases, then narrowed the synthetic native callback type to RequestHandler. Final service.ts hash **FAD7A5EBAE5B45953BAE2D8A171903DF6656BCA816EF866D8C26153BB8AED042**; scope-transaction.spec.ts **FAB18F5F97980EF3CC269DB8AC9DDB0A1619292FBAEBE41886C3834EAED4DBFF**. Other backend hashes above remain current.

Reviewer reran the exact serial 2048 MiB backend runner: initial expanded run **79/79 PASS, 6.548 s**; after the final type-annotation freeze, repeated **5 suites, 79/79 PASS, zero skipped/failed, 4.160 s, exit zero**. Breakdown now 37 archive + 8 directory + 6 wiring + 6 real-PG scope/factory + 22 foundation regression. The additional actual-factory tests use real Express/Supertest, actual LoginBridge context SQL, Foundation and Archive on max=1: three concurrent GETs return contacts, explicit POST sync completes through the same connection path, stale cookie returns 401 without contacts, and revoked membership returns 403 without contacts. Native authentication is deliberately synthetic and the remote MCP response is mocked; the seeded protected session is synthetic and unused for decryption. This is not real login, live MCP or production mount evidence. Real session revocation was separately covered by the reviewer's logout probe, not misrepresented as a new factory suite case. Cleanup includes only the suite UUID tenant's bridge_sessions/login_bindings plus its own Foundation/Contacts rows.

Community fixture repair now supplies the exact CONTACTS_COMMUNITY_NOT_FOUND error. Component spec hash **352DC8A819C38EC5197ABF63DFE08A2A7804E9833F9F14FBC90E11CF216AAAF5**; hook and hook-spec hashes remain those in the preceding section. Reviewer reran the exact client-cwd serial runner: **3 suites, 59/59 PASS, zero skipped/failed, 27.974 s, exit zero**. The prior 58/59 failure remains recorded above. Generic route 404 remains an error; the repair changes only the missing-snapshot fixture, not the fail-closed implementation.

**Final F2 decision: RESOLVED / PASS** for frozen code, actual factory-context SQL wiring and isolated small-pool regression. **Frontend module decision: PASS** at actual hook/component jsdom level. No new confirmed blocking defect remains in the scoped frozen modules. Production route mounting, native login, live source permissions and visible-browser latency/drawer acceptance still require implementation-owner integration verification; do not call deployed Contacts complete or claim all pages meet 500 ms.

Final compliance: reviewer owns/edited directory-review.md only; no implementation, test or locale edits. Actual test counts and synthetic boundaries are explicit. No source fallback, guessed IDs, old-success masking or broader permission policy introduced. Parent TSC/lint results remain parent-reported, not independently rerun here. PG test slot is released and reviewer processes/pools completed; no browser was launched and no service/build/restart was performed. One bounded rg used a literal Windows wildcard path and failed; corrected directory search verified the shared login runtime still references createContactsRouter, not the new factory. No runtime mount claim is based on that failed search. Earlier file hashes/results in this report are historical snapshots, superseded where explicitly noted here.
