# Contacts API and detail integration — 2026-10-07

## Scope and acceptance plan

This continuation connects the already verified WhatsApp source-ID registry to
the existing native/LEAF login runtime and the English Contacts detail page.
It does not introduce a parallel permission system, copy private message bodies,
infer identity from names or phone numbers, connect directly to PMS SQL, or mark
PMS/Wiki/Google as implemented.

Construction is split between the parent (HTTP routes, native runtime mount,
shared DTOs and integration tests), a registry/service agent (keyset pagination)
and a frontend agent (detail/history requests, lifecycle tests). A separate QA
agent owns `integration-review.md`, with no implementation write ownership.
The shared checkout and existing WhatsApp/deployment work must be preserved.

Required acceptance:

1. Resolve a stable local contact ID from an exact existing owned WhatsApp
   account/JID through native authentication and the current LEAF bridge session.
2. Read only explicitly recorded, still-valid captured-message references;
   validate their current owner/account/chat/message/timestamp. This is not a
   promise of full live WhatsApp chat history.
3. Page more than 50 records with a scoped keyset cursor, including equal
   timestamps. Page size is not a total contact or interaction limit.
4. Reject foreign owner/account, invalid origin/body/cursor, revoked session,
   changed binding, removed source contact/message and corrupt references.
   Errors must not become successful empty data or persisted unauthorized rows.
5. Show selected contact information immediately; load history independently.
   Reject late responses after logout, account/contact changes or unmount;
   preserve exact-source WhatsApp navigation and explicit retry/error states.
6. Run real isolated PostgreSQL/SQLite and mounted native-runtime tests serially,
   plus frontend lifecycle tests. Verify scoped fixture cleanup. Independent QA
   must recheck frozen source hashes and reproduced findings.
7. Build and activate only a coordinated coherent backend/frontend candidate
   through the authoritative startup path, then test the visible user-controlled
   browser. Visible response feedback target is <=500 ms; cold data arrival and
   remote/AI response times must be measured separately, not renamed as feedback.

## Implementation status

- Shared contact-link/interaction DTOs added without duplicating source bodies.
- Contacts HTTP routes and narrow existing native-runtime mount added.
- Schema initialization is lazy on authorized Contacts requests; it does not
  become a new login/startup dependency or await WhatsApp receiver recovery.
- Scoped TypeScript validation passed before the final source freeze.
- Registry pagination is frozen: scoped 50+1 keyset traversal, including 103-row
  and equal-timestamp cases, current captured-source verification and explicit
  cursor/source failures.
- Parent integration run passed **7 suites / 537 tests / 0 failures / 0 skips**
  in **11.052 seconds**. Suite counts: registry 93, service 26, servicePostgres
  24, HTTP 24, native runtime 2, MCP tools 250, community tools 118. Of these,
  7 registry, 24 servicePostgres, 24 HTTP and one native-runtime case use the
  real isolated PostgreSQL fixture. This is source integration, not browser
  acceptance. Scoped TypeScript and parent-owned ESLint checks also passed.
- The first run had 534 passes and two HTTP fixture-expectation failures:
  a nonexistent replacement SQLite path correctly returned source-unavailable
  503, not binding-conflict 409. The fixture now provides an actual alternative
  SQLite file for the conflict test, and a separate regression retains the
  unavailable-path rejection. No source failure or authorization check was
  weakened to obtain the pass.
- Frontend construction is frozen. Independent post-fix source integration
  verification passed; final deterministic cache-cleanup assertion retest is
  recorded separately below. Full deployment/browser acceptance is still open.
- No candidate has been activated by this continuation. Current browser acceptance
  and the <=500 ms target are not yet verified.

## Verification boundaries

All new real database tests use the existing identity-guarded isolated fixture
`127.0.0.1:55439 / leaf_foundation_test / leaf_test`, not the application database
or remote PMS SQL. Test credentials are fixture-only. Native bridge tests use
the actual mounted runtime with a synthetic local login source, not proof of a
current production/Chrome login. No test browser process has been launched.

The existing four-finding continuation review and post-fix report remain
historical evidence. Their pass does not substitute for this integration review,
deployment or user-visible acceptance.

## Frozen parent source hashes

| File | SHA-256 |
| --- | --- |
| `packages/api/src/leaf/contacts/http.ts` | `BC020194793BA249A422C1A77B3714256EE0FAE90EB7206276DDD70DF016699F` |
| `packages/api/src/leaf/contacts/http.spec.ts` | `D7DBBB2287D27849361C7A34371172A3B4F446F9C574B2D2118A9CF5752799E1` |
| `packages/api/src/leaf/login/runtime.ts` | `9838C86075FB76ECB0A2489E54A45F80709BFCC6934FF9DA8778CE80EC9BBAAD` |
| `packages/api/src/leaf/login/runtime.spec.ts` | `67F6161CFD1D01B097CFE17B1EF49400EE38F85C00B754A06AB241B2BE549988` |
| `packages/data-provider/src/contacts.ts` | `11BAA2E5D36371B2B697763E22D70A1683E0C63259B6614A596BFB936F4960B5` |

## Coordinated deployment boundary

The existing WhatsApp window was notified of the narrow native-runtime import
and `/contacts` mount before final freeze. Its earlier candidate predates this
mount. The deployment owner's current candidate acceptance reports both source
drift and independently bundled `FoundationError` identity losing original error
codes. Therefore this continuation does not activate a stale whole frontend or
construct a second startup path. The source integration pass cannot certify
cross-module class identity in an overlay artifact. A coherent frozen candidate,
actual artifact-level error tests and visible UI acceptance are still required.

## Independent findings and parent repairs

IC-01 was independently reproduced with real isolated PostgreSQL/SQLite after
the initial 537-test pass: interaction recording used JSON text extraction and
did not validate the original payload timestamp. A missing/mismatching timestamp,
numeric JSON ID, or capture-supported nine-digit fractional timestamp could
produce a saved reference that the stricter history read subsequently rejected.
The initial pass is retained as historical evidence, not described as sufficient.

The write now reads typed JSON IDs and the actual payload timestamp, then checks
the same timestamp evidence as history **before** INSERT. Contacts interaction
references currently support source timestamps with zero through six fractional
digits, matching PostgreSQL microsecond precision. More than six digits are
explicitly rejected as `CONTACTS_MESSAGE_SOURCE_INVALID`; the original captured
message remains untouched. This repair does not silently round the source value
or change the existing capture schema. Broader source precision support is not
claimed. Missing/mismatching timestamps and numeric IDs also leave no interaction.

Seven scripted and four real-PG regressions were added. Parent post-fix run:
**7 suites / 548 passed / 0 failed / 0 skipped**, **12.027 seconds**. Registry is
100, service 26, servicePostgres 28, HTTP 24, native runtime 2, MCP tools 250,
community tools 118. The independent original report is retained; its reviewer
has been asked to repeat the four probes and final frozen suites.

IC-02 is repaired in the frontend source: default rows show actual timestamps,
the WhatsApp source and exact-contact Open WhatsApp action; internal reference
IDs and original source names remain accessible in collapsed source details.
No message body or interaction title was invented to improve the display.
Frontend construction-agent run passed 137 scoped tests. The test asserting
synchronous initial rendering was renamed to remove an unmeasured 500 ms claim.
Real visible-browser timing remains unverified.

Final repair hashes superseding the earlier registry freeze:

| File | SHA-256 |
| --- | --- |
| `contacts/registry.ts` | `7116ACB7ABBF80A13C26AB6942991FE8908F9B823A30553D5745783EEF68C993` |
| `contacts/registry.spec.ts` | `D99613106F04E64CE586EB62CECED2D08D522E8C1195514A353B7917497288F0` |
| `contacts/servicePostgres.spec.ts` | `7455CD97F74446796719934943DFEFD637BFA0AA297B2197AFA5036AAF4D6AD0` |
| `Leaf/contactReferences.ts` | `2300CEAB9B68523C65B0344E8EA23E9921063E6B962353275069F3AD9D809B1D` |
| `Leaf/contactReferences.spec.tsx` | `2D6A3D1B410A87F04C4AA0B8BEAEB17D3CED3551AFB03E6909782F5732E2A70D` |
| `Contacts/Detail.tsx` | `E6514498C0EDFAD8656AAB1199A30457EAA6DF85DAA3611BF15FA7724AB202B9` |
| `Contacts/Page.tsx` | `E50C42A428799DBE84A0272D51E51339E49587DD3010AC75736318C02E311B34` |
| `Contacts/Page.spec.tsx` | `7335A56D17B551213AC56BE473374347CFBC9B0203410DA8A061C9AA0F522218` |
| `Contacts/__tests__/References.spec.tsx` | `E1C5E90948110A9FFA30F171C8E5A218C36A59A91520FAFE0E388A691546B6E6` |

The shared English translation file may contain parallel WhatsApp edits. Its
whole-file hash is not a claim of Contacts ownership over those unrelated keys.

## Parent frontend regression run

Final corrected run: **7 suites / 170 passed / 0 failed / 0 skipped**, **60.101
seconds**. Counts: Contacts source hook 51, references hook 57, Contacts Page 18,
detail/reference UI 11, exact-contact navigation helper 12, existing WhatsApp
workspace-default 18 and WhatsApp navigation 3. All use synthetic scoped HTTP
fixtures and real React/React Query behavior, not a live backend/browser session.
They cover encoded exact-source navigation, immediate rendering before resolve,
error/retry, pagination, corrupt/cyclic/duplicate results, logout/unmount and
account/contact/user changes including late A→B→A responses.

The first parent frontend invocation had 152 passing tests in six real suites
but failed overall because the supplied seventh test pathname did not exist.
The source inventory identified `WhatsApp/workspace-default.spec.tsx`; the final
seven-suite run uses that actual path. No test was removed or weakened, and the
initial failed invocation is not included in the final pass total.

The final parent backend/frontend total is **14 suites / 718 passed**; repeated
construction-agent, initial or independent runs are not added to this total.
Final scoped ESLint, Prettier and API TypeScript checks passed. A separate
frontend dependency-graph TypeScript check is recorded separately below.

No running service, startup pin, environment or user browser session was changed
by the parent; the source runtime mount was edited as described above. The two
construction agents and independent reviewer have finished and were closed.
The independent reviewer verified both implementation repairs and the final
test-quality repair. No browser process was created for these automated checks.

## Remaining type/build contract gates

The first narrow frontend TypeScript configuration omitted existing global
client declarations, causing two `inert` attribute diagnostics. Loading the
repository's actual `client/src/**/*.d.ts` removed those two harness errors;
no React source or synthetic declaration was added to hide them.

With the actual standard package declarations, the corrected check **exits 1
with six dependency diagnostics and zero owned Contacts diagnostics**:

- `client/src/data-provider/Notebook/queries.ts`: lines 11, 34, 43, 70 and 71
  refer to NotebookFilters, list arguments, category/deletion methods and the
  deletion mutation key absent in the currently resolved provider `dist` types.
  The current provider source already exports these contracts. Declaration
  artifact/source consistency still needs the shared build owner.
- `client/src/hooks/AuthContext.tsx:256` supplies refresh retry/retryDelay;
  `client/src/data-provider/Auth/mutations.ts:111` accepts a MutationOptions type
  lacking those properties even though its executable hook spreads the options.
  That type-contract correction belongs to the authentication/quality owner.

A further diagnostic probe applied the exact current Vite source aliases only
in compiler memory, without changing runtime or project config. It **also exited
1**, with 20 dependency diagnostics: source-barrel default-type imports,
already-loaded auth declaration augmentation collisions, existing `never`
diagnostics and the refresh-options mismatch. This is not a successful whole
frontend type-check and is not proof of twenty new Contacts defects. Exact
locations and the differing package/source compiler modes were relayed through
the authorized WhatsApp window to the sole deployment/quality owner. No casts,
suppression, fabricated types or unrelated source edits were used for a pass.

## Test-quality repair and independent acceptance

Independent final frozen-source review passed **548 backend/native + 170
canonical-client tests**, with seven real-database repair probes. Original
IC-01/IC-02 findings and failed earlier runs remain in `integration-review.md`.
The probes show all four invalid/unsupported source cases rejected before INSERT
with zero interactions and untouched captured sources; three valid source
controls remain recordable/readable.

The review also reproduced a timing-sensitive assertion in an alternative
focused harness: logout left briefly recreated disabled, data-free query shells
until zero-duration garbage collection ran. The test now verifies **immediate
absence of cached data**, then uses bounded `waitFor` to require **zero cache
entries**, while retaining no-history-GET, no-rendered-data and locked-session
checks. No product code or failure/privacy requirement was weakened. Parent
focused two-suite retest passed **68/68**, 9.244 seconds; final canonical and
independent repeat results are recorded separately: parent final canonical run
passed **7 suites / 170 tests / 0 failed / 0 skipped**, **52.315 seconds**, on
the repaired frozen test. Independent final retests passed twice in the focused
configuration (**68/68**, **9.505** and **9.429 seconds**) and again in the
canonical client configuration (**170/170**, **54.058 seconds**), all with
zero failures or skips. The reviewer confirmed 13 frontend file hashes remained
unchanged across these runs, including the final repaired test hash below.

Final `Contacts/__tests__/References.spec.tsx` SHA-256, superseding the table's
earlier test-only freeze:
`F3E47160354B38C4CE9DA961EDCE279B09B650A826A050571E5ACF27027D5B2D`.

## Code Integrity Compliance Report

- **Skill:** code-integrity-no-fabrication, repository governance and test planning.
- **Task Summary:** integrate exact WhatsApp Contacts references/history through
  existing native authentication; independently reproduce and repair two findings.
- **Files Changed:** Contacts HTTP and tests; registry/write validation and tests;
  service/history and tests; shared Contacts DTO; narrow login runtime mount and
  test; frontend contactReferences hook/test, Contacts Page/Detail/tests; only
  English Contacts locale keys; this evidence, tasks and deployment handoff.
  A separate community-contract inventory records the live catalog read and
  read-only Wiki sidecar audit; it does not mark those integrations implemented.
  Isolated compiler configurations live under the existing Contacts temp directory.
- **Fabrication Risk Removed:** numeric JSON IDs cannot be admitted via coercion;
  missing/mismatching/unsupported source timestamps cannot create unreadable records.
- **Hidden Fallback Removed:** none introduced; no name/phone identity guess, old
  source substitution, duplicate private body or remote SQL route.
- **Silent Error Handling Removed:** source/HTTP errors reject explicitly, not
  successful empty history; rollback failure retains both errors.
- **Cosmetic Reframing / Euphemistic Wrapping Removed:** removed an unmeasured
  500 ms claim from a test name; failed probes/checks remain recorded. Source
  integration pass is not full-release or actual-browser acceptance.
- **Required Field Handling:** strict body/query/owner/account/JID/UUID/cursor and
  typed captured-source evidence validated before writes and before returning pages.
- **Source Evidence Handling:** exact native owner/cookie context, canonical owned
  SQLite contact and captured message references; no inferred LEAF user/profile links.
- **Fail-Closed Behavior:** checked revoked sessions, foreign scopes, bad
  origin/body/cursor, removed/mismatched sources and retired lifetimes reject
  explicitly; late client results are not displayed. Authorization is checked
  before COMMIT, not claimed atomic against an abort arriving during COMMIT.
- **Physical Deletion Evidence:** no user data or unrelated code deleted. Removed
  the unsupported timing claim, not its correctness tests. Synthetic test fixtures
  were cleaned with exact isolated ownership checks.
- **Source-Code/Content Inspection Evidence:** read API/registry/service transaction
  bodies, actual source reader/store/binding logic, native runtime and tests, UI
  hook/detail/page/lifecycle tests, actual source and declaration contract callers.
- **Search Evidence:** bounded rg over these sources/tests/DTO/docs for catch,
  fallback/default/mock/unknown/previous/coalesce/null/success-wrapper patterns.
  Remaining nulls represent absent cursor/optional UI or validation rejection;
  test mocks are explicitly synthetic; no production-success fabrication identified.
- **Tests Added / Updated:** source/API/native integration, 103-record keyset
  pagination/ties, late-source/session rejection, eleven IC-01 regressions, UI
  lifecycle/provenance/disclosure tests and deterministic logout cleanup assertions.
- **Blocking Issues:** full frontend type/declaration contract gate; coherent
  paired artifact/error-class identity; actual deployed-browser acceptance.
- **Remaining Risks:** current history is explicit registered references, not all
  past communication; supported Contacts time precision is 0–6 fractional digits;
  community relationships/PMS/Wiki/Google and live latency remain unimplemented or
  unverified. SQLite and PostgreSQL are not a single atomic cross-store transaction.
- **Release Decision:** scoped source integration pass; **full release blocked**.
