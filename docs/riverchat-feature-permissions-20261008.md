# RiverChat feature permissions — implementation and verification

Date: 2026-10-08. This record distinguishes source verification from deployment.

> Historical snapshot only. The `3080` administration API port and the separate
> `33090` acceptance frontend mentioned below were observations from this
> 2026-10-08 verification, not the supported current service mapping. The
> repository's current runtime guide documents the formal local ports as API
> `33080`, web `33090`, and administration `3050`; it does not assert that those
> services are currently running or healthy. See
> [the runtime guide](../infrastructure/runtime/README.md) and
> [the source-checked runtime baseline](native-runtime-baseline-20261008.md).

## Product scope

The existing Role > Permissions editor gains Tasks, Work Orders, To-Do List,
Notebook, WhatsApp, Contacts, Calendar and Email. Each has USE, READ, CREATE,
UPDATE and DELETE. Calendar and Email remain explicitly unavailable in both
the editor and backend. Exposing a permission does not implement a missing
operation.

Application role permission controls feature availability. Existing LEAF
Login, Group membership, Access Right and document/account ownership still
control identity and data scope. No alternate Group permission system is added.

Direct URLs and API calls must not bypass disabled modules. Notebook AI save
and search tools must honor the same role permissions. Read-only users must
not be offered mutation controls. Work Order references must not trigger Task
queries when Task access is absent.

## Defaults and rollout

Missing or malformed role bits deny access. Implemented ADMIN blocks are
seeded enabled; USER blocks are seeded disabled. Explicit stored values survive
initialization and restart. Custom roles receive no implicit grants. Assign
intended module permissions explicitly before switching a user-facing release.

No real user role assignments or production permission writes were performed
while preparing this change.

The admin panel is a separate upstream repository. The durable patch and
deployment requirements are in `infrastructure/admin-panel/README.md` and
`riverchat-features.patch`, pinned to upstream commit
`64bc4b6151894b080694f5953f7b31aa99bc2cc4`. Both added test files are included.
Reverse application validation passed against the prepared source.

The observed admin service uses Docker API port 3080, while the acceptance
frontend on 33090 is a separate release. Do not treat those as a verified pair.
No running frontend, API or admin service was switched in this verification.

## Verified checks

| Check | Result |
| --- | --- |
| Shared permission schema and default-role Jest suites | 32 passed |
| Admin role input validation Jest suite | 100 passed |
| Real Mongo role persistence and initialization Jest suite | 72 passed |
| FeatureAccess, Todos, Notebook, Work Order UI suites | 158 passed |
| Unified sidebar Jest suite | 15 passed |
| Separate admin registry and actual Click UI panel Vitest suites | 16 passed |
| Backend feature gates, mounted wrappers, runtime ports and Notebook tool suites | 69 passed |
| WhatsApp account settings switch regression suite | 9 passed |
| Frontend TypeScript no-emit check | passed |
| Separate admin TypeScript no-emit check | passed |
| Focused backend source-mapped TypeScript no-emit check | passed |
| New feature helpers/tests and FeatureAccess focused ESLint | passed |
| Separate admin production client and SSR build | passed |

Tests ran with one worker and bounded heaps. Admin dependencies were installed
with Bun 1.3.11 and the upstream frozen lockfile. An initial npm installation
failed on upstream peer resolution; no force override was used. An initial
panel import loaded server session code; direct imports fixed that dependency
and the final 16 tests passed without server secret substitutions.

The checks above contain 471 passing tests; repeated runs are not counted twice.
The focused backend check uses current shared provider source and the actual
source INotebook type alongside existing compiled schema declarations. A direct
all-source mapping was invalid because packages use different `~/*` aliases;
it is not a full-repository or rebuilt-release verification. Unified artifacts
and paired runtime/browser acceptance must be verified before declaring this
change released. Existing server
authorization and source dates issues are not made successful by this record.

The separate admin production build generated client `access-DIoguy3D.js` and
SSR `access-BU4GGCSo.js`. The durable patch SHA-256 is
`2DFC80FA832E79C7E294BEFF3427E9ED20EDF389FD52F9909F36AE8FBA0F6E77`.
These are build artifacts, not proof that the running container was updated.

Generic configured MCP servers/custom actions can expose equivalent external
operations outside the server-owned LEAF ports. This change does not classify
or claim to enforce every arbitrary tool. Existing amenities booking tools retain
their original MODULE__AMENITIES and approval checks rather than being incorrectly
treated as the planned Calendar module. See the backend features README.

No browser was created or launched. All main-window test, install and build
processes finished; existing user-controlled browsers and services were left intact.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication; karpathy-guidelines.

Task Summary: Add existing-app role management for eight RiverChat modules;
enforce implemented-module access without replacing LEAF data authorization.

Files Changed: Shared `packages/data-provider/src/permissions.ts`, `roles.ts`
and tests; Mongo `packages/data-schemas/src/schema/role.ts`, `types/role.ts`
and role-method tests; `packages/api/src/admin/roles.ts` and tests; new
`packages/api/src/leaf/features` gates/tests and related runtime/tool wiring;
frontend FeatureAccess/routes/sidebar, Notebook/Todos/Work Order action gates
and tests; English denial text; isolated admin role types/catalog/panel/English
labels/tests exported in the durable infrastructure patch.

Fabrication Risk Removed: No fabricated business data introduced. Role grants
must be explicit booleans; truthy strings do not authorize operations.

Hidden Fallback Removed: No role-lookup failure grants access. Missing lookup
dependencies must return an explicit failure, not an administrator bypass.

Silent Error Handling Removed: New authorization failures retain explicit
denial/unavailable error codes. Existing unrelated error paths were not claimed
as repaired.

Cosmetic Reframing / Euphemistic Wrapping Removed: No failed release or missing
runtime pairing is represented as successful deployment.

Required Field Handling: Missing feature blocks/bits deny; strict admin patch
validation rejects unknown new-module action keys and malformed values.

Source Evidence Handling: Official installed admin image revision, actual role
schema, current role methods, executable route/tool callers and source tests.

Fail-Closed Behavior: Disabled/missing features do not mount protected pages;
read-only controls and submit guards prevent mutation; planned modules deny.

Physical Deletion Evidence: No destructive user-data deletion requested or
performed. Generated patch replacement preserves both test files.

Source-Code/Content Inspection Evidence: Inspected role initialization,
permission update/cache paths, role-editor transports and switches, direct
routes, Work Order TaskLinks/assignee/submit handlers, Notebook AI tools,
runtime ownership/Group checks and transcription integration.

Search Evidence: Searched new authorization helpers and admin validation for
fallback, catch, return true/null and success responses; catches in the new
helper produce explicit failure. Existing admin validation null returns mean
no validation error, not a fabricated business result. Existing successful
admin responses follow writes; unrelated existing logic was not removed.

Tests Added / Updated: Missing/malformed block denial, forged input rejection,
planned-module denial, readonly actions, role loading, cross-module routes,
query suppression, real Mongo persistence and explicit revocation across
restart, actual admin switch behavior and preservation of existing bits.

Blocking Issues: Paired backend/frontend/admin release and visible-browser
acceptance remain incomplete. Full rebuilt backend artifacts still require
verification; focused type checks are not a substitute.

Remaining Risks: Existing users may lose newly gated features unless an admin
explicitly assigns intended roles before rollout. The admin service must point
at the selected backend/database. Production bundle size warnings remain.

Release Decision: blocked pending rebuilt backend verification and paired deployment
with live acceptance; source/test progress is not deployment completion.
