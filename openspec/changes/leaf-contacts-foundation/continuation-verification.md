# Contacts continuation verification — 2026-10-07

## Delivery boundary

The running canonical frontend remains the previously deployed version. The
existing visible Chrome session is signed in; its sidebar does not yet contain
Contacts. This is not a Contacts acceptance pass. No login credentials,
environment settings, startup pins, or running services were changed here.

The WhatsApp implementation owner is still resolving forwarding/receiver-lock
and compatibility issues. Do not activate a whole-client candidate containing
that intermediate work. Coordination remains with the existing single canonical
deployment owner, not a second startup path.

Independent work proceeds on local contact/source-reference persistence and PMS
source validation. No direct PMS SQL, other-project environment files, guessed
LEAF user IDs, or name/phone identity merges are used.

## Verified local persistence foundation

`contacts/registry.ts` adds two owner-scoped PostgreSQL tables: an exact local
Contact UUID/source link and captured-message interaction references. This
combines the WhatsApp-only contact and source-link identity in one row; it is
not a duplicate phonebook or a guessed cross-source person mapping.

`contacts/service.ts` verifies the existing owner, account and canonical SQLite
source, reads the exact contact from that source, and only then calls the
registry. Request-body contact descriptions are not proof. Session fences run
around asynchronous source reads and transaction authorization. Interactions
require the exact direct JID and an existing nonremoved captured message; their
time comes from that message, not from a model or a caller.

The new tables contain no contact names, phones, email addresses or copied
message bodies. Source identity and interaction references deduplicate; foreign
owners, missing claims/links/messages, changed source bindings and late session
failure do not become successful records.

The foundation is **not mounted into runtime/API/UI yet**. No production
migration, automatic contact registration, community relationship import,
Google import or Wiki write was performed. Bootstrap and data changes in this
turn occurred only in `leaf_foundation_test` after database and role validation,
using random synthetic test tenants. Test account deletion cascaded the new
test records; cleanup was checked, without deleting customer data.

## PMS response evidence now available

The existing signed-in visible Chrome chat contained a prior
`leaf_get_group_users` result for Group 764, with source read time
`2026-10-05T16:54:42.613Z`, explicit limit 20 and
`completeness: bounded_source_response`. Its content is a JSON array with
`id_user`, `legalname`, `email`, `phonenumber`, and `roles` containing `id_role`
and `role_name`. Phone values include empty strings and null; they must not
be replaced with invented numbers. The tool details were collapsed again
after inspection. No personal values are copied into this document.

This is a historical real tool response, **not a fresh MCP call or proof of
the complete resident population**. It clears the unknown field-shape gap for
that Group-user response only. House-member, complete retrieval, per-person Wiki
mapping and current authorization/source freshness are separate validation gates.

## Confirmed source problems and fixes

1. `work/community-tools.ts`: a text `Error: denied` or a JSON
   `{"success":false}` response could be returned in a success wrapper. These
   now fail explicitly. Malformed or unrecognized `find_houses` content no
   longer becomes an empty successful result. The documented existing house
   line format, explicit empty `[]`, and Group filtering remain supported.
   Houses are registered only after the entire response is validated.
2. `mcp/tools.ts`: vendor-contact preflight checked `id_vendor` but not the
   returned `id_group`. It now requires the requested vendor and the authorized
   Group on the same row. Missing, null, and foreign Group values prevent the
   subsequent vendor-contact request. This reuses the existing authorization
   chain; it does not add another permission system.

## Automated evidence

### Independent review and repair follow-up

The independent `continuation-review.md` reproduced four defects beyond the
passing 379-test baseline: contact deletion during final authorization,
community JSON `ok:false`, unrecognized/mixed `get_houses` output, and a later
standalone MCP failure line. Its blocked verdict is retained as historical
evidence, not overwritten by the implementer.

The parent repaired the source-contact transaction fence and later-line MCP
failure detection. Eight new real PostgreSQL/SQLite timing tests remove the
exact source contact at each registration/read/interaction authorization
boundary; new read/write failure cases preserve ordinary field values such as
`Address: Error: Road`. The parent rerun passed three suites / 279 tests.
The separate community worker repaired JSON `ok:false` detection and validates
all `get_houses` rows before publishing any house authorization. Explicit source
`[]` remains a successful empty result, while absent/unknown/mixed failure output
is rejected; old legal house authorization is not replaced by failed output.
Its 118 tests include 62 additional cases. Before the repair, the expanded spec
had 47 failures and 71 passes. One later failure was a reused failure fixture
for the subsequent legal member read; explicit per-call fixtures corrected it.

The parent rerun passed **five suites / 456 tests, zero failures or skips**:
59 registry, 15 service, 14 real combined service/PG, 250 MCP and 118 community.
There are 21 real isolated PostgreSQL cases, including the eight new late-source
removal regressions. The new independent reviewer is checking all four repairs;
Its reported independent rerun also passed **456 tests**, with zero failures or
skips, plus **79 direct probes**; none of the four original defects reproduced.
The separate `continuation-fix-review.md` records scoped PASS and verified zero
fixture rows, removed temporary SQLite fixtures, closed pools and all nine frozen
hashes. All implementation and review sub-agents are now closed. These results
are source-level repair evidence, not production wiring
or visible-page acceptance.

The re-read verifies the exact source contact at authorization boundaries; it
does not claim an atomic transaction across SQLite and PostgreSQL.

Frozen parent repair SHA-256 (paths relative to `packages/api/src/leaf/`):

| File | SHA-256 |
| --- | --- |
| `contacts/service.ts` | `85E0812A2B3ADD9E4222A0F1EB6FFD2D82572D71450752241BBE1EAFD847384B` |
| `contacts/servicePostgres.spec.ts` | `90C435538A163CE52EDAAE24C47DD3A2F385ACF82CA24B50BF2A6F9B8C3B5161` |
| `mcp/tools.ts` | `C06910C56AE026CD43C4E9FBB92CFABC3EA22DF994E0D1E5D99435A695108C18` |
| `mcp/tools.spec.ts` | `F023D227ECA5DB5DDE8BA33792DE6443F4E7127DE8E494F5A8B5BD0DF93D4B8C` |
| `work/community-tools.ts` | `1DE890FC7E3BBB058FE94458AA02EC26C2F48FD4D84F10643FA48E163E794D73` |
| `work/community-tools.spec.ts` | `076B5004CC93661AE5B11FA3955837470EAA9862FA4DA0434D509F54807A0981` |

All nine implementation/spec files passed the final scoped TypeScript, ESLint
(`--max-warnings 0`) and Prettier checks after both workers' fixes were integrated.
No currently running app database or service was changed by these checks.

### Baseline before independent findings

Parent rerun, serial Jest with coverage disabled and a 2 GB heap:

- `community-tools.spec.ts`: 56 passed.
- `mcp/tools.spec.ts`: 243 passed, including three new vendor-Group regressions.
- Source-validation subtotal: **299 passed, zero failed, zero skipped**.
- `contacts/registry.spec.ts`: 59 passed (52 input/transaction fixtures,
  seven real isolated PostgreSQL tests).
- `contacts/service.spec.ts`: 15 passed (real SQLite, transaction port doubles).
- `contacts/servicePostgres.spec.ts`: six passed (real PostgreSQL plus SQLite,
  complete source-to-reference path, service reconstruction, deduplication,
  source removal, message removal and late-session rollback).
- Combined parent rerun: **five suites, 379 passed, zero failed or skipped**.
- Scoped TypeScript: zero diagnostics, using `tsconfig.continuation.json`.
- ESLint and Prettier: pass after the fixes below.

Recorded attempts: the first service test run had 14 passes and one failure
because Windows would not rename an open synthetic SQLite file (`EBUSY`). The
fixture now closes its own connection before simulating source disappearance;
the unchanged fail-closed assertion then passed. Formatting initially failed
for the new vendor regression block and was corrected. A standalone Jest
assertion in cleanup triggered ESLint; cleanup now throws an explicit error
if the synthetic tenant still has records. None of these failures was hidden
or relabeled as a pass.

These tests use explicit synthetic MCP response fixtures, not newly captured
live resident/vendor responses. Earlier Contacts UI/SQLite results remain in
`phase-one-verification.md` and the frozen independent `contacts-review.md`.
They are not counted as new browser or deployment evidence.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; leaf-repo-governance; leaf-test-plan.
- Task Summary: continue Contacts delivery while protecting the running login
  and unfinished parallel WhatsApp implementation.
- Files Changed: `work/community-tools.ts`, its spec; `mcp/tools.ts`, its spec;
  new `contacts/registry.ts`, `registry.spec.ts`, `service.ts`, `service.spec.ts`,
  `servicePostgres.spec.ts`; this evidence file and the delivery checklist.
  An ignored scoped TypeScript configuration was added for verification.
- Fabrication Risk Removed: malformed house-search output no longer means an
  empty search result; an unverified vendor Group no longer means owned contact.
- Hidden Fallback Removed: skipping unidentified house-search lines.
- Silent Error Handling Removed: known source failure text/JSON now throws.
- Cosmetic Reframing Removed: source failures do not become success wrappers.
- Required Field Handling: vendor ID and Group must both match; house IDs keep
  their existing same-run, same-Group verification. Owner, account, exact JID,
  Contact UUID and source message IDs are validated before persistence.
- Source Evidence: existing executable readers, tests and checked-in catalog;
  the supplied API inventory was read as documentation, not as a runtime or
  permission grant. A prior real Group-user tool result was inspected in the
  visible signed-in session. No new live contact population is claimed.
- Fail Closed: reject missing/foreign vendor scope and malformed search content
  before fetching members or authorizing a house.
- Physical Deletion: obsolete skip-line behavior replaced; no user data deleted.
- Source Content Inspection: current source files inspected directly, including
  untracked files for which `git diff` has no output.
- Search Evidence: bounded searches for vendor, houses, members, source errors,
  route mounts and registry callers; no broad Codex JSONL scan.
- Tests: repaired source passed 456 focused tests, including 21 real isolated PostgreSQL tests
  and the real SQLite source path; they are not native-login acceptance.
- Blocking: whole-client deployment cannot include unapproved intermediate
  WhatsApp work. No runtime changes attempted.
- Remaining Risks: real PMS contact response contracts, Wiki person mapping,
  persistence runtime/API/UI wiring, community relationships, deployed UI and
  <=500 ms visible feedback remain gates. No stable full-release source freeze
  was announced by the parallel WhatsApp owner at this record's update.
- Release Decision: scoped source-validation fixes pass; not a full Contacts
  deployment/acceptance declaration.
- Browser Cleanup: no browser process or tab created; existing visible session
  preserved.
