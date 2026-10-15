# Contacts integration deployment handoff — 2026-10-07

## Scope and owner coordination

The Contacts implementation window does not own canonical startup pins or the
parallel WhatsApp implementation. The WhatsApp window has been notified to relay
the narrow integration to the sole deployment owner. Do not deploy the earlier
Contacts `frontend-dist-v3`: it lacks this integration and includes an earlier
unaccepted whole-workspace WhatsApp state.

## Required source in the next coherent candidate

- `packages/data-provider/src/contacts.ts`: shared source-link/history DTOs.
- `packages/api/src/leaf/contacts/{http,registry,service}.ts`: exact-source API,
  source-ID persistence and scoped history paging.
- `packages/api/src/leaf/login/runtime.ts`: only the new Contacts import and
  `/contacts` mount are owned by this continuation. Preserve all other changes.
- Existing Contacts SQLite reader/name policy in
  `packages/api/src/leaf/whatsapp/contacts.ts` and the already added WhatsApp
  contact read/chat HTTP routes must be present in the same candidate.
- `client/src/data-provider/Leaf/{contacts,contactReferences,contactChat}.ts`;
  `client/src/components/Leaf/Contacts/{Page,Detail,index}.tsx/ts`; existing
  Contacts sidebar/router entries and English `com_ui_contacts_*` strings.
  Use actual file extensions, not the brace notation literally.

Final hashes and exact test counts are in `integration-verification.md` and
the independent `integration-review.md`. Confirm the final frontend freeze
before building. Hash source and generated artifacts before and after build.

## Runtime invariants

1. Keep the existing native authentication and LEAF bridge cookie admission.
   Personal WhatsApp contacts reuse current account ownership, not a new Group
   permission layer. Community sources still need their existing Group rights.
2. Reuse the existing application PostgreSQL pool. Contacts schema bootstrap is
   additive and lazy on an authorized Contacts request; it is not part of login
   startup and does not await receiver recovery.
3. Preserve exact account/canonical source ownership. Do not infer identity from
   name/phone, duplicate WhatsApp private bodies, or introduce remote PMS SQL.
4. Do not treat independently bundled error classes as identical. A candidate
   overlay must preserve the original known error code through the actual native
   bridge and router, without accepting arbitrary unverified error-shaped data.
   A monolithic source test cannot certify this artifact boundary.
5. Keep the existing authoritative `start-leaf-chat.ps1` lifecycle. This change
   must not introduce another launcher, switch unrelated service ports, alter
   user sessions solely for testing, or repurpose production/test databases.

## Required actual-candidate checks before activation

- Native unauthenticated/stale-cookie requests fail explicitly, not HTML 200,
  redirect loops or a blank loading page.
- `/api/auth/leaf/contacts/accounts/:accountId/contacts/:encodedJid/resolve`
  accepts only `{}` from the configured origin; repeated resolution is stable.
- Its `GET .../interactions?cursor` returns exact scoped records or explicit
  errors; denied writes produce no rows. Cross-module revoked-session errors
  retain their original code/status in the actual candidate.
- Existing WhatsApp Contacts read/name policy and exact conversation navigation
  still work in the same backend/frontend pair.
- Existing authentication, Notebook, To-Do, Tasks and WhatsApp owner acceptance
  remain green. Do not substitute Contacts tests for the other owner's gates.

## Visible UI acceptance after activation

Use only an existing visible user-controllable browser. Navigate to Contacts,
search, select A/B, go back, open the exact WhatsApp conversation, refresh,
switch available accounts and test mobile-width keyboard/back behavior. Verify
immediate feedback <=500 ms separately from history/network completion.
No internal IDs/name diagnostic blocks should dominate the normal page: their
source references must remain available in collapsed details. Record the
actually served frontend/backend hashes with the timings and observed states.

PMS community/Wiki verified profile links and Google are not yet implemented by
this continuation and must not be advertised as live.

## Community directory continuation — 8 October 2026

Source-only PMS Community directory is now implemented; see
`directory-verification.md` and `directory-review.md`. The previous statement
above remains historically correct for that earlier WhatsApp-only continuation,
but must not be read as the current source implementation inventory.

Include `contacts/{community,archive,directory,runtime}.ts`, shared
`packages/data-provider/src/communitycontacts.ts`, Community UI/hook, updated
Contacts Page and English keys. Include the narrow optional transaction connection
on `foundation/service.ts#createScope`; omitting it can cause nested-pool waits.

The narrow mount has now been added in source to existing `login/runtime.ts`,
preserving the Personal Contacts mount. This is **not** evidence that the active
backend candidate contains it. The deployment owner must include and verify it
in the next coherent candidate:

```typescript
import { createCommunityContactsRuntime } from '../contacts/runtime';
// Inside createLeafRuntime, using its existing pool/ready/bridge/foundation:
router.use('/contacts', createCommunityContactsRuntime({
  pool, ready, bridge, foundation, native: options,
  publicOrigin: publicOrigin.origin,
}));
```

The Community `/groups/:groupId` routes do not overlap existing Personal
`/accounts/:accountId` routes. Opening Community performs a local GET only;
Sync explicitly invokes authorized `get_users_by_group` through the existing MCP
adapter. Its <=200 bounded result is not a claim of a full resident list.
Resident/unit contacts require a separate `get_houses` then `get_house_members`
flow under existing `MODULE__VISITOR` read rights, using only House IDs verified
for that Group in the same run. This snapshot does not implement or count those
resident relationships.
Both UI and runtime must come from the same candidate; an unmounted route must
show an error, not "no saved contacts". Validate actual native cookie admission,
Group denial, local reread, source failure, account/session changes and normal
Personal/WhatsApp operation. Wiki profile and Google integration remain pending.

Source mount verification on 8 October 2026: focused native bridge/runtime and
Community PostgreSQL suites passed (4 suites, 22 tests) with
`LEAF_CONTACTS_PG_TEST=1` against the isolated `leaf_foundation_test` database.
Unauthenticated read was rejected, an authorized Group without a local snapshot
returned an explicit not-found result, and a non-member Group was denied. These
checks do not substitute for candidate hashing, canonical startup or visible UI
acceptance.

## Community authorization-cache review — 8 October 2026

Independent QA found that the Community browser query previously used an
unbounded `staleTime`, so a Group read-right revocation could leave a saved
contact snapshot visible in an open tab without another request. The query now
rechecks its local authorization route every 60 seconds while active, and on
window focus/network reconnect. It hides the prior snapshot while a recheck
is pending and after a denied/error response. This bounds, but cannot eliminate,
the interval between a remote permission change and the next recheck. A
permission-denial regression test was added. The page labels its data as a
saved, non-live source snapshot. This browser cache policy is separate from
the PMS source capture age; no PMS freshness guarantee is claimed.

Updated Contacts frontend tests passed 3 suites/60 tests. An isolated frontend
bundle was built at `.codex-temp/leaf-contacts-backend-20261008/frontend-dist-v2`;
an isolated provider and producer bundle were also built in that directory.
They are **not** a pinned, accepted backend/frontend pair and are **not** active.
The canonical `start-leaf-chat.ps1 -CheckOnly` currently fails because the
active v7 source checkpoint for `packages/data-provider/src/whatsappSelection.ts`
does not match the shared current source. Do not weaken that pin, overwrite
the WhatsApp source, or restart the live service on this basis. First reconcile
the shared source with its owner, then freeze/hash the complete new provider,
backend, and frontend candidate, pass actual-candidate tests and startup
preflight, and only then perform visible Contacts acceptance.

Follow-up check on 8 October: `whatsappSelection.ts` is now absent from the
shared source tree, and other data-provider files also differ from the v7
checkpoint. The canonical `-CheckOnly` reports
`LEAF_CHECK_ONLY_RESOLVER_PREFLIGHT_FAILED`; the nested resolver reports a
provider source manifest mismatch. The live process manifest still names the
v7 backend and v12 frontend. This is broader drift, not a Contacts-only hash.
Re-running the current source tests passed 5 backend suites/79 tests against
the isolated PostgreSQL test database and 3 frontend suites/60 tests.
The Community page now displays an explicit access-recheck status while its
prior snapshot is withheld. A page-level focus/403 regression check was added;
the current frontend result is 3 suites/61 tests, with scoped lint and client
TypeScript passing. These passes remain source-level evidence only.

Acceptance plan for the next deployment candidate:

1. Freeze the shared source with its owning windows; build fresh isolated
   provider/backend/frontend artifacts and record their hashes. Do not reuse
   the prior isolated frontend bundle after further source changes.
2. Run the 79 backend and 61 frontend focused tests, scoped TypeScript/lint,
   exact candidate module-resolution/auth/Group-denial checks, then canonical
   `-CheckOnly` without source-pin bypass.
3. Start through the single canonical launcher; verify unauthenticated denial,
   current authorized Group local read, denied Group, explicit Sync, Personal
   WhatsApp Contacts, and visible navigation in the existing browser.
4. Roll back to the pinned prior pair if startup readiness, native login,
   Group authorization, Contacts read, or existing WhatsApp regresses. A
   failed preflight is a stop condition, not a reason to edit the old pins.

## Bounded resident lookup continuation — 8 October 2026

The live PMS MCP `tools/list` was read without printing resident personal data.
At `/pms/mcp/ai-tools`, `get_houses`, `get_house_members`, and
`find_house_members` advertise a maximum `limit` of 50 and no cursor/offset.
For Group 764, `get_houses(id_group="764", limit=50)` returned exactly 50
rows. This does **not** prove there are exactly 50 houses; it hits the source
ceiling. A single verified house read showed that `find_house_members` includes
`ID`, `id_house`, `Name`, `Phone`, `Owner`, and `Tenant`. These observations are
source-shape evidence, not proof of full resident coverage.

New source-only Contacts code adds an on-demand exact-unit resident lookup at
`GET /api/auth/leaf/contacts/residents/groups/:groupId?unitId=...` and the
English **Residents by unit** section. It uses native LEAF identity and
`MODULE__VISITOR` read permission, separately from the existing
`MODULE__PMS` Group-role contact snapshot. Each request constructs a fresh
`LeafCommunityReadClient`, verifies the exact unit belongs to the authorized
Group, then uses that same client's verified House ID for member lookup.
Unknown, ambiguous, cross-Group, malformed, duplicate, or wrong-House rows
fail closed. The result is explicitly labelled `bounded_source_response` with
`sourceLimit: 50`; it is not saved as a complete directory. The browser clears
the resident result on focus, reconnect, session change, or after 60 seconds.

Focused backend tests passed 4 suites/142 tests, including the new resident
parser/HTTP tests and existing community tool tests. The entire Contacts backend
test path passed 13 suites/439 tests with isolated PostgreSQL enabled. The Contacts Community
UI and resident response validation passed 2 suites/14 tests; the broader
Contacts frontend regression passed 6 suites/131 tests. Client TypeScript,
full API TypeScript, and scoped ESLint passed after the final frontend effect
adjustment and concurrent shared type repairs; rerun them as part of candidate
verification. None of these are running-candidate
or visible-browser acceptance. The owner of the canonical launcher must freeze
and include this exact source pair, re-run tests/build/preflight, and perform
authorized/denied/live UI checks before release.

Full automatic resident synchronization remains **blocked by the current MCP
contract**, not by a local 50-item UI setting. The PMS MCP owner needs a
Group-scoped, permission-governed paginated House list and paginated members
per House, with stable IDs, total/next cursor or explicit completion markers,
and consistent Group/House references. Do not enumerate prefixes, guess House
IDs, or call `id_house=all` to simulate full coverage.
