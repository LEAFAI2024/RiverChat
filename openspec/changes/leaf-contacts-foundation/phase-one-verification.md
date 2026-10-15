# Contacts phase-one verification — 7 October 2026

## Delivery scope

Phase one reads the existing account-owned WhatsApp contact source, exposes an
English Contacts workspace, and opens the exact locally captured conversation.
It does not create another WhatsApp address book or merge people by name/phone.
PMS community contacts, verified Wiki profiles, Google OAuth and persistent
cross-source relationship/interaction records are not implemented by this phase.

## Parent checks completed

- Final post-remediation run: **5 suites, 106 tests passed** (Contacts 69,
  contact-chat 12, Workspace 18, sidebar 7). These supersede overlapping
  earlier frontend counts below. Current parent ESLint on hook, hook tests,
  Workspace and its tests returned zero errors/warnings.
- Worker backend final frozen report: **11 suites, 228 tests passed**;
  scoped TypeScript zero diagnostics and ESLint zero warnings. Independent
  reviewer reran source/group/isolated HTTP: **96 passed**; these are subsets,
  not additive totals.
- Independent supplemental review reproduced two additional failures:
  a URL account transition committed the prior conversation, and an exported
  refetch could request after unmount. Permanent parent tests reproduced both
  before fixing (2 failed, 1 passed). URL selection now resolves synchronously;
  layout-effect retirement guards requests, responses and retained refetch.
  Both permanent regressions pass in the final run. Independent final retest:
  **99/99 passed**, including supplemental no-stale-DOM, unmounted-refetch and
  late-response-cache checks. Scoped QA passes; deployment/shared-WA coordination
  and visible acceptance remain outside that verdict.

- Contacts frontend and hook: worker reported 69 passing tests, zero scoped
  TypeScript/ESLint diagnostics. Parent independently ran those two suites plus
  the exact-contact hook: **3 suites, 79 tests passed**, coverage disabled.
- Exact-contact hook validates missing account/target, duplicate or empty URL
  parameters, wrong returned ID, logout races and retained refetch after switching
  accounts. Invalid/refreshed-away targets cannot issue a request.
- Workspace Contacts navigation: **3 tests passed, 14 unrelated tests skipped**
  using the client Jest configuration. Cases are exact nonpreferred owned
  account, foreign account with no automatic fallback/sync, and no captured
  conversation with an actionable message and no outbound send.
- Subsequent complete Workspace suite: **17 tests passed**, after updating its
  synthetic fixture to the new owner's separate `/chats/preferred` contract.
  No production validator was weakened. Parent contact-chat and sidebar suites
  passed separately (10 and 7 tests). Targeted ESLint on the five parent-owned
  hook/navigation files returned no errors or warnings after formatting and
  memoizing effect dependencies.
- Contact-link request plus existing live-read cancellation: an earlier scoped
  run passed **23 tests**. These overlap the counts above and are not added to
  them as unique tests.
- Canonical startup `start-leaf-chat.ps1 -CheckOnly` passed for the **existing**
  runtime. It neither started nor deployed Contacts.

## Real SQLite read, separate from HTTP authorization

Read-only probe of the account's canonical local `wacli.db`; only aggregates were
logged. The probe compared cursor traversal against a SQLite source count.

| Measurement | Observed |
| --- | ---: |
| Direct personal contacts | 3,450 |
| Cursor pages | 35 |
| Named contacts | 2,284 |
| Opaque LID contacts | 974 |
| Full traversal | 89.9 ms |
| Slowest page | 11.0 ms |
| Nonmatching / matching search reads | 6.4 / 6.8 ms |

This is one local measurement, not a browser SLA, an authorized HTTP test, or a
production throughput benchmark. The probe used a separately compiled reader
before the final current-name-search changes; those require a fresh candidate.
No contact names, phone numbers, message contents or credentials were logged.

Fresh final reader (`reader-v2/contacts.cjs`) repeated the canonical source probe:
**3,450 direct contacts, 35 pages, 2,284 named, 974 opaque LIDs; total 91.7ms,
slowest page 7.9ms, both search probes 7.8ms**. No duplicates, cursor loops,
source-count shortfall or invented LID phone were observed. This still is a
local reader measurement, not HTTP/browser performance acceptance.

## Earlier failures, not hidden

- Independent reviewer first found two failing cases: debounce cancellation and
  SQLite NUL handling (101 passed / 2 failed). Workers remedied both; final
  independent backend retest passed (96 tests), as recorded above.
- Initial parent runs with the root/client Jest configs were misconfigured and
  one enabled coverage exhausted its 2 GB limit. One subsequent owned test
  process was stopped to prevent another coverage allocation. Corrected runs
  disable coverage and run serially; no application process was killed.
- Existing WhatsApp broad component tests also failed while another authorized
  window introduced a required preference contract. Its owner is separating the
  new preferred-chat contract from ordinary chat reads. Broad regression results
  were not represented as passing before that coordinated publication. The final
  Workspace suite above passed against the separated contract; unrelated WA
  component suites are not thereby claimed to pass.
- The focused LEAF config cannot execute the full Workspace fixture because it
  lacks `window.matchMedia`; the client config executed the three Contacts cases.
- A retained React Query refetch followed its observer to a new account in a new
  parent test. An explicit exported-refetch lifetime guard fixed this; the
  subsequent 10-test hook suite passed.
- First isolated frontend build failed after transforming 9,562 modules:
  `WhatsApp/ReadPosition.tsx` imports `compareReadPositions`, which the concurrent
  preference hook did not export. The exact blocker was sent to that window's
  owner; its files were not overwritten. The new build output is not activated.
  Existing runtime files, launcher pins and browser authentication were unchanged.

## Release gates

Backend and fresh `frontend-dist-v3` isolated builds succeeded; the v3 pinned
resolver imported `createLeafRuntime` successfully. `artifacts-v3.json` records
288 output files (SHA256 manifest
`A25110439ECEBE2C4A7FE0E7C66DFF5F935303F2DBDC603EFC1685E37EA058E3`).
The prior v2 frontend predates the two edge fixes and is not approved for release.
Vite still warns about large chunks, `vm-browserify` eval and one existing
ambiguous easing class; a successful build is not evidence of resolved app-wide
performance or security issues.

The other authorized WhatsApp implementation window is still changing its
shared Conversation/ReadPosition/Selection/runtime code. This candidate includes
an intermediate snapshot of that work and must not be activated without a
coordinated freeze/rebuild. The parent requested one deployment owner and supplied
the frozen Contacts paths/tests. No canonical pins, runtime environment, service
processes, browser login, real contact rows or source records were changed.

- Final independent backend/HTTP/name-search review and actual tests: passed.
- Immutable isolated backend/frontend candidates; coordinate one runtime
  activation with the other WhatsApp implementation window.
- Visible desktop/mobile Contacts, search/load-more/details/open-conversation,
  refresh/back/account-switch and UI-feedback timing checks.
- Preserve the existing authentication/session pins and source ownership.

No deployment, visible Contacts acceptance, PMS/Wiki completion, or universal
500 ms UI performance claim is made by this document.

## Code Integrity Compliance Report

### Skill

`code-integrity-no-fabrication`, `leaf-repo-governance`, `leaf-test-plan`.

### Task Summary

Implement and verify WhatsApp-first Contacts source/UI/name/navigation foundation;
retain existing source ownership, authentication and historical message payloads.

### Files Changed

- `packages/data-provider/src/contacts.ts`, shared export in `src/index.ts`.
- `packages/api/src/leaf/whatsapp/contacts.ts`, Contacts hunks in `http.ts`,
  shared current-name/search hunks in `store.ts`, bounded group lookup `groups.ts`.
- Backend `contacts.spec.ts`, `contactsHttp.spec.ts`, `groups.spec.ts`,
  `searchPostgres.spec.ts`, `chronologicalSortPostgres.spec.ts`,
  `recentSortingPostgres.spec.ts`.
- `client/src/components/Leaf/Contacts/{Page.tsx,Detail.tsx,index.ts,Page.spec.tsx}`.
- `client/src/data-provider/Leaf/{contacts.ts,contacts.spec.tsx,contactChat.ts,contactChat.spec.tsx}`;
  scoped live-read cancellation hunk in `whatsapp.ts`.
- `client/src/components/Leaf/WhatsApp/{Workspace.tsx,Workspace-default.spec.tsx}`;
  test router wrappers in `components.spec.tsx`.
- Contacts-only route/sidebar hunks in `client/src/routes/index.tsx`,
  `hooks/Nav/useUnifiedSidebarLinks.ts`, its `__tests__/useUnifiedSidebarLinks.spec.tsx`,
  `components/UnifiedSidebar/UnifiedSidebar.tsx`, `ExpandedPanel.tsx`, and English locale keys.
- OpenSpec proposal/tasks/verification/review and this report; isolated local
  build configurations/resolvers/manifests under `.codex-temp/leaf-contacts-runtime-20261007`.

These are scoped hunks in a dirty shared checkout, not ownership of every other
change to those files. No stage/commit/reset/clean was performed.

### Fabrication Risk Removed

Technical JIDs are not human names; opaque LID digits are not phones. Missing
captured conversations do not acquire invented timestamps or chat records.

### Hidden Fallback Removed

URL target/account is exact and verified against owned accounts; invalid/foreign
links cannot silently open the preferred account. An old conversation/cache does
not stand in for a new contact/account or expired session.

### Silent Error Handling Removed

Source/schema/cursor/name failures surface as failure, not an empty successful
snapshot. Exported refetch cannot bypass missing-target or retired-lifetime guards.

### Cosmetic Reframing / Euphemistic Wrapping Removed

Earlier test/build failures and current nondeployment are explicitly recorded.
No partial source snapshot, undeployed UI or untested integration is labeled done.

### Required Field Handling

Owner/account/contact IDs, valid cursor scope, source schema, real timestamps and
returned exact target are checked. Optional absent names/phones stay absent;
absence labels are presentation text, not replacement stored data.

### Source Evidence Handling

Original per-source names/name source and updated/read timestamps are preserved.
Current names are read from the existing SQLite source; historical message payloads
remain unchanged. Real-source probe logs only aggregate counts/timings.

### Fail-Closed Behavior

Malformed input/source, account mismatch, logout, target transition and unmount
block reads/restoration. Contacts does not send messages or create identity links.

### Physical Deletion Evidence

No source/customer records or legacy project directories were deleted. Prior unsafe
enable/refetch conditions were replaced in source; no disabled alternate bypass kept.

### Source-Code/Content Inspection Evidence

Inspected actual Contacts SQL/schema/resolver/cursor functions, shared types,
HTTP account guards, store current-name/search logic, group batching, query lifecycle,
URL/account selection, list/detail rendering, sidebar callers, frozen runtime export,
PMS community callers/catalog and Wiki path/profile guards. Not names/comments alone.

### Search Evidence

Scoped `rg` searched fabrication/default/cache/catch/legacy/success-wrapper terms
and patterns in Contacts server/client/shared types, UI/tests and OpenSpec content.
Remaining matches are test mocks, real UI placeholders, explicit empty optional-name
objects, malformed-link `null`, conditional nonrendering, and session cache cleanup.
No production fabricated contact/phone/profile/success wrapper was observed in the
scoped paths. PMS source-error/path gaps are recorded in the independent review,
not certified fixed by this phase.

### Tests Added / Updated

Backend worker 228 passes; independent backend 96 passes. Parent final frontend
106 passes; independent scoped frontend 99 passes. Counts overlap and must not be
summed as unique coverage. Real-source full 3,450-contact traversal passed.
Final pinned candidate import passed; visible/live HTTP acceptance not performed.
One final parent command first used a wrong sidebar test path: 4 suites/99 tests
passed, one suite failed ENOENT; corrected actual `__tests__` path yielded 5/106.

### Blocking Issues

Runtime activation awaits shared WhatsApp source freeze and one coordinated
deployment; candidate contains intermediate other-window work. No authorization
to overwrite that window's unfinished implementation is inferred from QA passing.

### Remaining Risks

Visible desktop/mobile timings, refresh/navigation/login continuity, full deployment,
PMS/Wiki live source contracts and persistent relationship/interaction records,
Google OAuth. Broad unrelated app quality is not certified. Build warnings remain.
No new/hidden browser process was created; existing visible Chrome was preserved.

### Release Decision

**BLOCKED for activation/visible acceptance; scoped code and automated QA PASS.**
Do not claim the full Contacts proposal, 500ms browser target or deployment complete.
