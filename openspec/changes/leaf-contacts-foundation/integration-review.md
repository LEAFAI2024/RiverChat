# Independent Contacts integration review

Date: 2026-10-07. Reviewer owns this report only; implementation belongs to the parent and construction agents.

## Release decision

**Frozen source integration scope: PASS. Full release: BLOCKED. IC-01 and IC-02 are repaired and independently verified using the canonical test configurations.** Latest completed independent result: **14 suites, 718 tests passed, 0 failed, 0 skipped** (548 backend/native + 170 frontend), plus seven real-database repair probes. The parent's test-only cache-cleanup timing repair is independently verified in both focused and canonical configurations below. Earlier failed focused-harness runs are retained. Frontend validation, coherent deployment artifact and visible-browser acceptance remain outstanding. This is not a deployed-feature, browser-performance, PMS, Wiki or full-release acceptance report.

## Initial findings (retained original evidence)

### IC-01 — Interaction write validates less source evidence than its corresponding read (P2, reproduced with actual PostgreSQL and SQLite)

`packages/api/src/leaf/contacts/registry.ts`, `addWhatsAppInteraction`, selects `payload->>'id'`, `payload->>'chatId'` and the relational `source_timestamp`. It does not select or validate `payload.timestamp`. In contrast, `listWhatsAppInteractions` selects JSON values without text coercion and requires `timestampKey(payload.timestamp)` to equal the relational timestamp.

Consequently a persisted message with a missing, malformed or inconsistent payload timestamp can be accepted by the interaction POST and leave an interaction that the GET rejects. Text extraction also coerces numeric JSON IDs, whereas the read compares the actual JSON value against a string. This finding is not a claim that normal capture currently writes corrupt rows: normal capture validates its message schema. It is an inconsistency at the new source-reference persistence boundary, which already promises corruption rejection.

Required repair at initial review: validate the same exact typed ID/chat/timestamp evidence before inserting the interaction. Regressions must show that corrupt or missing evidence produces no persisted interaction. Preserve source precision explicitly rather than inventing a timestamp. **Disposition: repaired and independently verified below.**

An independent adversarial process exercised actual `WhatsAppStore`, `ContactsRegistry` and `ContactsReferenceService` implementations, loaded directly through Babel TypeScript transformation, with real isolated PostgreSQL and a task-created SQLite contact. Database and role were checked before any fixture creation. All four probes reproduced the defect:

| Probe | Write result | Read result | Persisted interactions |
| --- | --- | --- | --- |
| Payload timestamp removed | ACCEPTED | CONTACTS_INTERACTION_SOURCE_INVALID | 1 |
| Payload timestamp differs by one second | ACCEPTED | CONTACTS_INTERACTION_SOURCE_INVALID | 1 |
| Numeric JSON ID `123`, relational ID string `123` | ACCEPTED | CONTACTS_INTERACTION_SOURCE_INVALID | 1 |
| Normal capture accepts `2026-10-07T01:02:03.123456789Z` | ACCEPTED | CONTACTS_INTERACTION_SOURCE_INVALID | 1 |

The last probe needs no corruption: the existing capture schema accepts nine fractional digits and PostgreSQL rounds to microseconds, while the new read explicitly rejects more than six fractional digits. There is therefore a source-supported input that the new persistence path accepts and subsequently cannot read. The expected remedy must declare a consistent supported precision across capture/write/read, not silently replace a business timestamp.

Fixture cleanup was verified: accounts=0, contacts=0, interactions=0 for the exact synthetic tenant; the unique temporary SQLite directory was removed. No production data or source contact files were touched.

### IC-02 — Main contact/history UI exposes internal identifiers instead of useful interaction information (P2, source-confirmed; frontend still under construction)

`client/src/components/Leaf/Contacts/Detail.tsx` currently places the contact JID in the primary detail description and places message ID/chat JID in every ordinary interaction row. The user has explicitly rejected engineer-only diagnostic content on ordinary pages. These opaque IDs do not tell the user what happened and provide no action by themselves.

Required repair at initial review: keep source identifiers in an explicitly expandable source/technical-details area, not the default view. Keep actual timestamps and the existing exact-contact Open WhatsApp action visible. Do not invent message bodies or titles just to make a row look useful. Validate disclosure keyboard access and immediate detail rendering. **Disposition: source corrected and canonical frontend automated tests passed; actual-browser keyboard/paint timings remain a deployment acceptance item.**

## Repair verification — IC-01

The parent froze a narrow repair to the registry write and its scripted/actual-database tests. The write now selects typed JSON primitives with `->`, includes `payload.timestamp` and checks the exact microsecond timestamp comparison before INSERT. Contacts explicitly supports 0–6 fractional digits; a captured timestamp with more precision is rejected for Contacts references. The original captured source remains unchanged; the reviewer observed no silent rounding or source rewrite by the repair.

Independently reran the same seven-suite backend/native command after parent released the PostgreSQL lease: **7 suites passed, 548 tests passed, 0 failed, 0 skipped**, 13.282 seconds Jest time. The change added eleven regressions relative to the initial 537-test run; these are final counts, not cumulative totals.

Independently reran the original four adversarial probes and three valid-source controls through the actual service/registry, actual isolated PostgreSQL and actual temporary SQLite contact:

| Probe | Write result after repair | Persisted interactions | Read rows |
| --- | --- | --- | --- |
| Payload timestamp removed | CONTACTS_MESSAGE_SOURCE_INVALID | 0 | 0 |
| Payload timestamp differs by one second | CONTACTS_MESSAGE_SOURCE_INVALID | 0 | 0 |
| Numeric JSON ID versus relational string ID | CONTACTS_MESSAGE_SOURCE_INVALID | 0 | 0 |
| Nine fractional digits, normal capture accepted | CONTACTS_MESSAGE_SOURCE_INVALID | 0 | 0 |
| Whole seconds | ACCEPTED | 1 | 1 |
| Three fractional digits | ACCEPTED | 1 | 1 |
| Six fractional digits with `+08:00` offset | ACCEPTED | 1 | 1 |

The valid controls additionally verified repeat registration returns the same interaction and the GET equals the recorded reference. The valid source values and the unsupported nine-digit captured timestamp remained byte-identical in the original payload. Exact synthetic-tenant cleanup again verified accounts=0, contacts=0, interactions=0, and the validated unique temporary SQLite directory was removed. Probe process exited 0; no PostgreSQL test process remains active.

Frozen backend source/test hashes before and after the repaired suite/probes remained equal. Changed hashes:

| File | SHA-256 after IC-01 repair |
| --- | --- |
| registry.ts | 7116ACB7ABBF80A13C26AB6942991FE8908F9B823A30553D5745783EEF68C993 |
| registry.spec.ts | D99613106F04E64CE586EB62CECED2D08D522E8C1195514A353B7917497288F0 |
| servicePostgres.spec.ts | 7455CD97F74446796719934943DFEFD637BFA0AA297B2197AFA5036AAF4D6AD0 |

All other backend hashes remained as recorded for the first frozen run below.

## Frontend verification and failures retained

Source inspection confirms the repaired Detail uses initially closed native `details` elements for JIDs, message IDs, source-name variants and provenance detail. Recorded rows retain real time, WhatsApp source and an exact-contact Open WhatsApp action. The source-details key is account/contact-scoped, preventing one contact's disclosure state from carrying to another. The prior unmeasured 500 ms assertion was removed from the test name.

The first independent frontend seven-suite invocation used `src/components/Leaf/jest.config.cjs` (the focused Contacts harness) and the actual inventoried file paths. It **failed**: 5 suites passed, 2 failed; 151 tests passed, 1 failed, 152 ran, 17.867 seconds. Failures were:

- WhatsApp `workspace-default.spec.tsx` could not load because `window.matchMedia` was absent in that focused configuration. The canonical client configuration loads the existing `test/setupTests.js` browser polyfills.
- Contacts `References.spec.tsx` test `logout rejects late resolve with no history GET and clears every owned cache row` expected zero cache entries but observed two disabled, data-undefined entries awaiting zero-duration garbage collection. No confirmed data or unexpected history GET was exposed. This does not establish a privacy leak, but the immediate zero-row assertion is not reliably demonstrated in the focused harness.

A separate two-suite rerun using the same focused harness reproduced the second failure: 1 suite passed, 1 failed; 67 tests passed, 1 failed, 10.064 seconds. No implementation or test assertion was edited by this reviewer. These failures are retained, not erased by a later pass.

The reviewer then independently ran the seven real-path suites with the canonical client `jest.config.cjs`, which supplies the actual existing browser polyfills and module mappings:

```powershell
node --max-old-space-size=2048 ../node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --coverage=false --cache=false --runTestsByPath src/data-provider/Leaf/contacts.spec.tsx src/data-provider/Leaf/contactChat.spec.tsx src/data-provider/Leaf/contactReferences.spec.tsx src/components/Leaf/Contacts/Page.spec.tsx src/components/Leaf/Contacts/__tests__/References.spec.tsx src/components/Leaf/WhatsApp/navigation.spec.tsx src/components/Leaf/WhatsApp/workspace-default.spec.tsx
```

Working directory: `client`. Result: **7 suites passed, 170 tests passed, 0 failed, 0 skipped**, 58.775 seconds Jest time. IC-02 default-collapsed identifiers, disclosure click/toggle, source traceability and reset on contact switch passed. Actual-hook tests also covered exact navigation, pending resolve/history, errors and explicit retry, duplicate/cyclic pages, account/contact/user switches, logout/unmount and late responses. The synchronous render tests do not measure actual browser milliseconds.

The focused harness's missing polyfill is a configuration mismatch for the additional WhatsApp workspace suite, not a product defect. Its repeated immediate zero-cache-entry failure shows timing sensitivity of that assertion; the observed entries contained no data and no history GET was issued. Do not claim deterministic immediate zero-entry cleanup from that harness. The canonical run passes the same test, but the alternative-harness failure remains an explicit test-quality limitation, not evidence of a confirmed runtime data leak and not silently labelled successful.

Minor read-only inventory/hash commands also failed on incorrectly assumed file extensions or a doubled `client/` prefix; actual inventory corrected those commands before further testing. They are not code failures. The parent's earlier wrong-path test invocation was also reported as failed and is not counted in this review's final pass total.

Frontend frozen source/test hashes were captured and confirmed unchanged after both canonical verification and the focused-harness retries:

| File | SHA-256 |
| --- | --- |
| contactReferences.ts | 2300CEAB9B68523C65B0344E8EA23E9921063E6B962353275069F3AD9D809B1D |
| contactReferences.spec.tsx | 2D6A3D1B410A87F04C4AA0B8BEAEB17D3CED3551AFB03E6909782F5732E2A70D |
| contacts.ts | 0BC9981C13A6D1F7CA30ECB1559827D7E63305039D0AB9650DE5CEF5A53942CD |
| contacts.spec.tsx | 0EF5FE521A919BAA78C19178A1D6CBECB3AA6A4EE2A4378C80F9C91D56AFD63F |
| contactChat.ts | 2E3677100F7F53FEE12B0C4FE6F46413F6E0FF7181C30C48D1D50CF26698C749 |
| contactChat.spec.tsx | 04213E5CD3C007DF49854DF4099332EC5768CE1A6475C75128BBE556A6157819 |
| Contacts/Detail.tsx | E6514498C0EDFAD8656AAB1199A30457EAA6DF85DAA3611BF15FA7724AB202B9 |
| Contacts/Page.tsx | E50C42A428799DBE84A0272D51E51339E49587DD3010AC75736318C02E311B34 |
| Contacts/Page.spec.tsx | 7335A56D17B551213AC56BE473374347CFBC9B0203410DA8A061C9AA0F522218 |
| Contacts/__tests__/References.spec.tsx | E1C5E90948110A9FFA30F171C8E5A218C36A59A91520FAFE0E388A691546B6E6 |
| WhatsApp/workspace-default.spec.tsx | A880D6F8EB0B4780A43BA13CE19EC66078937B76D7C9E6AA5154BF97216A88B4 |
| WhatsApp/navigation.spec.tsx | D90239AAF544BD3C242EDB2F3BF558BF7EA1A6AD2BD8F55F9FF845E53E35B779 |
| English translation.json | FB7EC272DAC860CD453D81FBFB0520A273BA8AAB1389AB7B741F453F3E82DC3F |

No tests or other helper processes from this review are still running. No browser was created, and no visible-browser session was altered.

### Follow-up test-quality repair — independently verified

The exact repeated failure was `logout rejects late resolve with no history GET and clears every owned cache row`, at the immediate `view.client.getQueryCache().findAll(['leaf-contact-references']).toHaveLength(0)` assertion (expected 0, observed 2 data-free query shells). The reviewer relayed this exact name/assertion to the parent. The parent made a test-only repair that checks every remaining query's data is undefined immediately, then uses bounded `waitFor` for zero cache entries. No-history-GET, no visible source-data and session-lock assertions are retained. After explicit parent freeze, the reviewer independently executed:

```powershell
node --max-old-space-size=2048 ../node_modules/jest/bin/jest.js --config src/components/Leaf/jest.config.cjs --runInBand --coverage=false --cache=false --runTestsByPath src/data-provider/Leaf/contactReferences.spec.tsx src/components/Leaf/Contacts/__tests__/References.spec.tsx
```

Working directory: `client`. **2 suites passed, 68 tests passed, 0 failed, 0 skipped**, 9.505 seconds. The previously failing focused cleanup case now passes without deleting its zero-entry requirement. The reviewer then repeated the exact canonical seven-suite command above: **7 suites passed, 170 tests passed, 0 failed, 0 skipped**, 54.058 seconds. Following the explicit final-freeze hash confirmation, the reviewer repeated the focused two-suite command a second time: **68 passed, 0 failed, 0 skipped**, 9.429 seconds. Both focused repeats pass; this is evidence from two executions, not a guarantee against every possible scheduling interleaving. The 68 focused tests are a subset and are not added to the distinct final 718-test total.

All 13 frontend source/test/locale hashes were identical before and after these three runs. Only `Contacts/__tests__/References.spec.tsx` differs from the earlier table, with frozen SHA-256 **F3E47160354B38C4CE9DA961EDCE279B09B650A826A050571E5ACF27027D5B2D**. The other 12 hashes remain as recorded above. The prior hash and both failed focused runs are retained as historical evidence. This closes the confirmed test-quality timing defect, not the focused harness's missing `matchMedia` setup when misapplied to the additional WhatsApp workspace suite. PostgreSQL was not rerun because this change affects only test assertions, not backend or frontend implementations. All three new test processes exited 0; no reviewer test/helper/browser process remains active.

Across this review there were nine automated-suite invocations (including the failed focused invocations and repeated verification) and two direct real-database diagnostic/repair probe processes. These invocation counts are not unique-test totals. Read-only inventory/hash commands are separate; their earlier path failures remain disclosed above. Exact synthetic database fixture cleanup remains accounts=0, contacts=0, interactions=0, with temporary SQLite files removed as recorded in IC-01.

## Scope limitations (not disguised as success)

- The new GET returns **registered interaction references**, not complete WhatsApp history. `recordInteraction` is currently called by its explicit HTTP POST and tests, not by existing message capture or sending workflows. An empty registered list must not be described as absence of past communication.
- PMS community contacts, verified Wiki profile links, Google contacts, source relationships and outbound/profile-write workflows remain separate uncompleted integration work.
- No runtime activation, startup pin, environment, service restart, browser or remote SQL action has been performed by this reviewer. No browser process has been created.
- The 500 ms target requires visible-browser measurements against the actual deployed candidate. Source and jsdom evidence alone cannot establish that target.
- The parent reports a shared deployment-overlay `FoundationError` class-identity issue. The new HTTP handler uses `instanceof FoundationError`; source-monolithic tests exercise one class identity and do not prove that independently bundled overlays preserve it. Coherent paired artifact/class-identity evidence remains a deployment blocker. No duck-typed fallback is recommended merely to hide that build-boundary failure.
- Parent-reported frontend TypeScript investigation (not independently executed by this reviewer): the initial isolated check **exited 1 with eight diagnostics**, but two came from the harness omitting existing client `*.d.ts` declarations, not eight confirmed code bugs. Including all existing client declarations leaves **six standard package-declaration diagnostics**: five Notebook query diagnostics attributed to stale package/dist types and one AuthContext retry-type diagnostic; none in the owned Contacts files. A subsequent in-memory probe using exact executable Vite source aliases also **failed with 20 diagnostics**, including missing default type exports from source barrels and duplicate already-loaded auth augmentations; none in Contacts. The parent reports exact six paths and probe classifications have been relayed to owners. This reviewer has not independently verified those paths or attribution. Both failed checks and the harness correction remain evidence; neither the corrected standard check nor the alias probe is a full frontend TypeScript pass. Parent-reported scoped API type-check/lint/format success is separate. The unresolved frontend validation/build gate remains a release blocker; no fake declarations, weakened checks or runtime configuration changes are justified by these results.

## Verification plan

- Inspect exact API tenant/user/account/JID/session/body/cursor fences, lazy bootstrap, final authorization and request cancellation.
- Inspect captured-message identity/timestamp/removed state, microsecond pagination and unbounded page continuation.
- Inspect native runtime mount and existing LEAF/native-cookie context, including reuse of the transaction connection.
- Inspect frontend resolve/history sequencing, immediate detail availability, error rather than fabricated empty results, stale account/contact/user/session responses and cleanup.
- After explicit parent notice that PostgreSQL testing is free, run frozen scoped suites serially with a 2048 MB Node heap, coverage disabled and cache disabled. Use only the isolated `leaf_foundation_test` database; verify database/role before fixtures and exact fixture cleanup afterward.
- Record hashes before and after each frozen run. Retain prior review reports unchanged.

## Executed checks so far

1. Read complete AGENTS.md and CLAUDE.md, plus complete `code-integrity-no-fabrication`, `leaf-repo-governance` and `leaf-test-plan` skills.
2. Inspected actual Contacts HTTP/service/registry source, shared DTOs, native runtime mount and runtime integration test, existing WhatsApp source ownership/capture validation, frontend detail/reference hook and their tests.
3. Ran the following **non-PostgreSQL** command independently while parent held the PostgreSQL test lease:

```powershell
node --max-old-space-size=2048 ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --cache=false --runTestsByPath src/leaf/contacts/registry.spec.ts src/leaf/contacts/service.spec.ts
```

Working directory: `packages/api`. Result: **2 suites passed; 112 tests passed, 7 PostgreSQL-gated tests skipped, 0 failures**, 1.854 seconds Jest time. No integration-pass claim is made from this run. The Node experimental SQLite warning was present.

4. After the parent's explicit PostgreSQL lease-release notice, independently executed the seven-suite backend/native integration run serially:

```powershell
$env:LEAF_CONTACTS_PG_TEST='1'
$env:LEAF_TEST_DATABASE_URL='postgresql://leaf_test:isolated_local_test_only@127.0.0.1:55439/leaf_foundation_test'
node --max-old-space-size=2048 ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --cache=false --runTestsByPath src/leaf/contacts/registry.spec.ts src/leaf/contacts/service.spec.ts src/leaf/contacts/servicePostgres.spec.ts src/leaf/contacts/http.spec.ts src/leaf/login/runtime.spec.ts src/leaf/mcp/tools.spec.ts src/leaf/work/community-tools.spec.ts
```

Those environment values were scoped to the test child process; no runtime/configuration environment file was changed. Result: **7 suites passed, 537 tests passed, 0 failed, 0 skipped**, 10.093 seconds Jest time. Native runtime tests exercise their task-owned local TCP proxy, not the canonical production service. Tests completed and no PostgreSQL test process from this run remains active.

5. Independently executed the four real-database probes in IC-01 (exit 0 for the diagnostic script; this is not a correctness pass). Exact fixture cleanup was verified as stated above. No reviewer source implementation edits were made.

6. Bounded residual-risk searches covered Contacts implementation, DTO, frontend hook/detail/page/tests and this report, including mock/default/fallback/cache/legacy/silent/error-wrapper terms and catch/return-null patterns. Remaining matches inspected include test-only synthetic fixtures and HTTP external-call mocks, optional source display fallback, React Query cached lifecycle handling, explicit parse/transaction failure catches and optional no-cursor return-null. No source identity heuristic or successful empty fallback on error was identified. IC-01 remains an actual boundary defect, not a renamed warning.

The five construction-agent files had identical SHA-256 values before and after this run:

| File | SHA-256 |
| --- | --- |
| registry.ts | FC97D76D7E09C6A5C2D416E794775693402D4F7F670E377086A7A5D9D40E07CD |
| service.ts | 14A7EAF2C09301437677BAF1F171EA903470DC7715B93F995791D7C15220F5ED |
| registry.spec.ts | 336C09DFE97BC9E6E9A62C7EBB149BE6CDF9F566614936FD56B951598C8EE66F |
| service.spec.ts | 3BEF182BBB35A855CCDC6F6E7A8A914854D3786553DB4C1021A4882C52E4951C |
| servicePostgres.spec.ts | 81885A65CE89D3C900620B8D0A7C7914F1E1D39010F4E72E24044651C05E3F69 |

Additional source/test SHA-256 values were captured before and after the seven-suite run and remained equal:

| File | SHA-256 |
| --- | --- |
| http.ts | BC020194793BA249A422C1A77B3714256EE0FAE90EB7206276DDD70DF016699F |
| http.spec.ts | D7DBBB2287D27849361C7A34371172A3B4F446F9C574B2D2118A9CF5752799E1 |
| login/runtime.ts | 9838C86075FB76ECB0A2489E54A45F80709BFCC6934FF9DA8778CE80EC9BBAAD |
| login/runtime.spec.ts | 67F6161CFD1D01B097CFE17B1EF49400EE38F85C00B754A06AB241B2BE549988 |
| shared contacts.ts | 11BAA2E5D36371B2B697763E22D70A1683E0C63259B6614A596BFB936F4960B5 |

## Code Integrity Compliance Report

- **Skill:** code-integrity-no-fabrication, with repository governance and executable test planning.
- **Task Summary:** independent source and automated Contacts integration QA.
- **Files Changed:** this report only; no implementation, runtime or configuration changes.
- **Fabrication Risk Removed:** none by this reviewer; parent repaired IC-01 and independent real-database probes now prove invalid source evidence is rejected before persistence.
- **Hidden Fallback Removed:** none by this reviewer. Inspected actual strict DTO/source paths; no name/phone identity merge was found in the new integration.
- **Silent Error Handling Removed:** none by this reviewer. New API errors return failure instead of empty interactions; transaction rollback failure remains explicit.
- **Cosmetic Reframing / Euphemistic Wrapping Removed:** none. Missing integration/deployment evidence is labelled incomplete or blocked.
- **Required Field Handling:** API strict request schemas and registry owner/account/JID/UUID/timestamp validation inspected; IC-01 missing/mismatched/incorrectly typed/unsupported precision evidence now fails before INSERT.
- **Source Evidence Handling:** exact WhatsApp-owned source links and captured-message references inspected; no copied private message bodies in Contacts DTOs or persistence.
- **Fail-Closed Behavior:** owner/session/origin/source/query fences inspected; repaired frozen backend/native suites passed. IC-01 original incorrect admission remains recorded; repair probes independently prove zero invalid writes and unchanged original source.
- **Physical Deletion Evidence:** no product code or user data deletion requested or performed. Only reviewer-owned isolated fixtures were cleaned: exact synthetic tenant accounts/contacts/interactions counts verified zero and the validated unique temporary SQLite directory removed.
- **Source-Code/Content Inspection Evidence:** actual implementations and test bodies read, not filenames alone.
- **Search Evidence:** bounded `rg` searches for interaction callers, timestamp validation, ownership claims, Contacts route/sidebar wiring and the residual-risk terms described above. Test mocks and optional display formatting were classified, not treated as business source evidence.
- **Tests Added / Updated:** none by reviewer; final independently verified 548 backend/native +170 canonical frontend tests, plus seven repaired-source actual-database probes. Earlier 112/537/retry results are not double counted.
- **Blocking Issues:** no unresolved confirmed implementation finding in the frozen Contacts source scope after IC-01/IC-02 repairs; failed frontend dependency-graph type-check, coherent artifact/class-identity and visible runtime acceptance still block release.
- **Remaining Risks:** the focused cleanup timing assertion is repaired and independently verified; the focused harness is still unsuitable for the additional WhatsApp workspace suite without its canonical browser setup. No live/browser latency proof, no complete history integration, no PMS/Wiki/Google acceptance.
- **Release Decision:** frozen source scope pass; full release blocked. Actual operational acceptance is not inferred from green automated tests.
