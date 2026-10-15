# Community Contacts local directory verification — 8 October 2026

## Acceptance boundary

This continuation adds the PMS-backed local Community directory next to existing
Personal/WhatsApp Contacts. It is source and automated-test acceptance, **not
deployment, native-user live MCP authorization or browser performance acceptance**.
Wiki profiles and Google contacts are not connected by this continuation. The
existing PMS tool returns bounded Group users/roles, not a certified full resident
or Manage House/Manage Unit directory; no missing residents, relationships or
identity links are invented.

## Implementation

- `packages/api/src/leaf/contacts/archive.ts`: additive local PostgreSQL table
  `leaf_contacts.leaf_contact_community_snapshots`, scoped by tenant, native user
  and exact Group. Strict source descriptor validation, authorization at both
  ends of the transaction, stale overwrite rejection and rollback propagation.
- `directory.ts`: authenticated local GET `/groups/:groupId` and explicit
  same-origin POST `/groups/:groupId/sync`. Page opening never fetches PMS.
  Session identity is rechecked; failed source reads cannot return cached success.
- `runtime.ts`: uses existing native auth, protected LEAF cookie, Login Bridge,
  `MODULE__PMS` read scope and existing community MCP read client. No direct PMS
  SQL, other project's environment, alternate permission registry or identity merge.
- `foundation/service.ts`: narrow backward-compatible optional SQL connection
  on `createScope`. The Contacts archive passes its transaction connection,
  avoiding nested pool acquisition and saturation waits. Existing callers still
  receive their own transaction. Caller rollback also rolls back its new scope.
- Community UI/hook and common Contacts header: English Personal/Community
  switch, explicit Group choice, local name/email/phone/role search, details,
  source timestamp, truthful bounded coverage and explicit Sync feedback.
  Session/group retirement aborts requests and removes old scoped caches.
  Sidebar opener remains available in either tab. Unwired Wiki action is absent.
- Only the exact `CONTACTS_COMMUNITY_NOT_FOUND` 404 means no local snapshot;
  a generic/unmounted-route 404 remains an error instead of being disguised.

## Verification plan and results

Run serially with Node heap capped at 2048 MB; no coverage or JUnit output.
The sole SQL target is the existing isolated `leaf_foundation_test` database on
127.0.0.1:55439 as `leaf_test`. Tests verify database/user and delete only their
uniquely named tenant rows. No production/community business rows were imported.

Backend command from repository root:

```powershell
$env:LEAF_CONTACTS_PG_TEST='1'
$env:LEAF_FOUNDATION_PG_TEST='1'
node --max-old-space-size=2048 .codex-temp/leaf-contacts-runtime-20261007/test-directory.cjs
```

Final backend result: **5 suites, 79 tests PASS, zero skipped**, 4.535 seconds.
Includes archive 37 tests, HTTP 8 tests, runtime wiring 6 tests, single-connection
real Foundation/archive/factory integration 6 tests and existing Foundation PostgreSQL
regression 22 tests. Synthetic fixtures are test inputs, not live permissions.
Independent original backend review: 45 tests and six additional probes passed;
the runtime/transaction repair was subsequently independently rerun at the
76-test stage, with two additional real-PG probes. The reviewer subsequently
independently passed the final **79 backend and 59 frontend tests** on the frozen
repair; F1 sidebar and F2 nested connection acquisition are closed at module level.

Focused backend TypeScript and ESLint passed after fixture repair. Initial
combined run had 75 passes and one failure: the test used an endpoint path that
the real MCP client correctly rejected. It was corrected to the allowed
`/pms/mcp/ai-tools` path without weakening endpoint validation. Two initial
TypeScript fixture errors (`Array.at` library support and Request cast) were
corrected. Jest reports pre-existing individual-project reporter option warnings;
they are not hidden test failures.

Frontend command from **client cwd**:

```powershell
node --max-old-space-size=2048 ../.codex-temp/leaf-contacts-runtime-20261007/test-community-ui.cjs
```

Before the generic-404 regression addition, parent and independent reviewer each
passed all 58 tests across hook, Community and Contacts Page suites. Independent
review also verified nine invalid numeric-ID/limit/timestamp descriptors reject.
Final parent result: **3 suites, 59 tests PASS, zero skipped**, 25.358 seconds.
Final focused frontend/backend TypeScript and scoped ESLint passed. The first
59-test run correctly rejected an outdated Community component fixture carrying
only a generic 404; that fixture now carries the exact backend missing-snapshot
error code. The implementation's stricter failure classification was retained.
The new actual-factory test initially had three untyped test-middleware callback
parameters; adding its explicit RequestHandler type fixed focused TypeScript.

Single-connection factory tests use actual Login Bridge context SQL, canonical
Foundation scope and archive SQL. Three concurrent GET requests succeed, explicit
POST sync succeeds, a stale cookie returns 401 and revoked membership returns 403.
Only native authentication middleware and the external MCP response are synthetic
test boundaries; this does not prove an actual user's native login or source grant.
Caller-owned denied scope audits roll back with the caller transaction; router
failure telemetry remains independent. Existing advisory-lock serialization and
scope/audit writes remain, so avoiding nested pool acquisition is not a measured
500 ms performance guarantee.

Earlier runner failures are retained: repository-root frontend invocation had
alias resolution failures; client cwd fixed this. Old arbitrary Group fixtures
and an old assertion that Community should not exist were updated to the actual
canonical source contract and new UI. These were not production data repairs.

## Independent review and remaining gates

`directory-review.md` is owned by the independent reviewer. Its sidebar-opener
finding was repaired in the shared header and tested across tab changes.
The additional nested-pool issue was found by parent source inspection and
covered with real `max: 1` transaction tests before handoff.

The Community factory is now imported and mounted in the shared source
`login/runtime.ts` under `/contacts` (source checked 15 October 2026). This does
not prove that the active service candidate contains the mount or that a real
native user can access it. A coherent backend/frontend candidate is still
required. No service was restarted, canonical pin changed or browser launched
for this source check. No <=500 ms claim has been made. Actual login/session
rejection, authorized user sync, tab/search/drawer/mobile behavior and measured
refresh/navigation remain deployment gates.

## Code integrity compliance

- Skill: code-integrity-no-fabrication, leaf-repo-governance, leaf-test-plan.
- Task Summary: source-level Community directory persistence, HTTP, UI and QA.
- Files Changed: archive/directory/runtime and specs; narrow Foundation scope
  connection reuse; Community hook/components/specs; Contacts Page/spec; English
  keys; current-phase checklist, verification and deployment handoff.
- Fabrication Risk Removed: canonical source IDs/Group/time/coverage validated;
  no inferred person, resident relation or guessed Wiki filename.
- Hidden Fallback Removed: missing MCP endpoint, failed sync, unmounted route and
  rejected source descriptors remain explicit failures.
- Silent Error Handling Removed: transaction/rollback failures propagate; source
  errors do not publish refreshed success.
- Cosmetic Reframing: module tests are not deployment, login or browser proof.
- Required Field Handling: numeric safe canonical IDs, unique rows/roles,
  canonical millisecond UTC timestamp, source limit <=200 and exact Group.
- Source Evidence Handling: provenance retained; earlier live service-token parser
  replay is not reused as current native-user authorization acceptance.
- Fail-Closed Behavior: retired sessions/groups cannot restore caches or perform
  scoped writes; revoked rights reject; no second permission universe.
- Physical Deletion Evidence: no production deletion; exact isolated test-tenant
  cleanup only. Unwired Wiki action removed from the UI, not cosmetically enabled.
- Source-Code Inspection Evidence: archive, router, runtime, Foundation scope,
  bridge context, existing MCP client, hook, Community/Page and test sources read.
- Search Evidence: bounded searches of scope/auth, bridge client reuse, query
  retirement, source fields, missing/error classification and existing mount.
- Tests Added/Updated: real PG archive/router/single-pool tests, runtime wiring,
  frontend contract/session/navigation tests and generic-404 regression.
- Blocking Issues: coordinated candidate activation and actual native-user visible acceptance.
- Remaining Risks: source coverage is bounded; Wiki and Google not connected;
  full workspace build and actual UI timing not certified here.
- Release Decision: parent and independent module verification PASS; source
  changes ready for coordinated integration. Deployed feature acceptance remains pending.

## Focused continuation check — 15 October 2026

Current-source inspection confirms `packages/api/src/leaf/login/runtime.ts`
imports and mounts `createCommunityContactsRuntime` under `/contacts`; its
factory reuses the native LEAF identity, protected session cookie, and existing
`MODULE__PMS` / `MODULE__VISITOR` read scopes. The exact-unit resident path stays
bounded and does not claim complete House/member enumeration.

Focused source tests on the current checkout: **4 backend suites / 91 tests
PASS** (`community`, `residents`, `resident-http`, and Contacts runtime), plus
**1 frontend suite / 7 tests PASS** (Community component). The first frontend
invocation used an incorrect relative Jest path and started no tests; the
corrected invocation passed. These tests do not verify a logged-in native user
against the activated service or replace full-candidate/browser acceptance.

An isolated three-part candidate was built from the current checkout under
`D:\LIN_RD\_tmp\LibreChat\leaf-contacts-candidate-20261015`:

- Frontend Vite production build: PASS (18.70 seconds); post-build static assets
  copied. Full frontend `tsc --noEmit`: PASS.
- API `tsdown` bundle with declarations: PASS (1.381 seconds).
- Data-provider CJS/ESM bundles and declaration-only TypeScript build: PASS.
- No `dist` output was written back into the repository. Services, canonical
  pins and browser sessions were not touched.

Selected artifact SHA-256 values (these identify outputs, not a frozen source
manifest or deployed pair):

| Artifact | SHA-256 |
| --- | --- |
| frontend `index.html` | `F3C4DD0182EEC8C0105C39C94D41058FB1ADBF0E9F07EAECE30226335C9FDF7B` |
| frontend `sw.js` | `854FED15D74FBBF8988A92982C279A916A00BDDFF3FEE717FD2BF5A99D4EC1FC` |
| frontend `manifest.webmanifest` | `0F67B1555F98A50E694AE92D4D5DEA15C437D72C225423C527B35980DF2A19AF` |
| API `index.cjs` | `4EC0B35208E6F2E4E1A6418010CC61AF6077A7C6631506CEB825635CFB1971D5` |
| API `index.d.cts` | `5F447EA4846C5E62486B6521436D3ABBA7425D9536E1703389DD5ADF2E87BC1F` |
| data-provider `index.js` | `E16684EB7A5395FF9ED91FACF32494851084FF7758E80AC807A0BC647E79B1B9` |
| data-provider `index.mjs` | `A2840A63B71C81999EB21501A6AA76C2670DD74CB9035FE967A7EA80E88DB38B` |

Build warnings remain visible: Vite reported one ambiguous utility class, a
dependency's direct `eval`, chunks above 1.5 MB, and public icon globs absent
when the service worker precache was generated. Post-build copied the public
assets, but did not regenerate/revalidate the precache. These artifacts are
therefore build-verified only; deployment-owner source freeze, canonical
preflight and visible acceptance remain open.

## 2026-10-15 live-service identity probe

Read-only checks against `http://127.0.0.1:33090` returned HTTP 200 and the
`LibreChat` page title. Its first frontend bundle was
`assets/index.DNWOHc8g.js`; the isolated candidate built above references
`assets/index.DwMcEJaH.js`. The bundle identities do not match, so this probe
does not establish that the isolated candidate is deployed. An unauthenticated
GET to `/api/auth/leaf/contacts/groups/764` returned HTTP 401. That confirms
unauthenticated access is rejected, but does not prove the route is mounted or
verify allow/deny behavior for an actual native user. No contact data was read;
no browser or service was controlled.
