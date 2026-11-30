# LEAF foundation module

Server-only PostgreSQL control plane. Import `LeafFoundation`, `AccessRightClient`, `hash`, and types from `./foundation`. The Login Bridge supplies trusted identity and session context. This module does not implement login, HTTP routes, browser encryption, local offline models, or resource tools.

```ts
const foundation = new LeafFoundation({ pool, accessClient, cacheMaxAgeMs: 72 * 3600000 });
await foundation.bootstrap();
// The Login Bridge supplies a server-owned identity lease fence.
await foundation.bindSession(context, identity, expiresAt, fence);
await foundation.refresh(context, 'login', { requestId: crypto.randomUUID(), fence });
await foundation.selectRoom(context, { type: 'all-group', groupIds: ['1', '2'] });
await foundation.createScope(context, {
  type: 'all-group',
  groupIds: ['1', '2'],
  permission: { moduleCode: verifiedResourceModuleCode, capability: 'read' },
});
```

## Public contract

- `LeafFoundation({pool, accessClient, now?, cacheMaxAgeMs?})`: structurally typed pg pool, injectable access client and clock. Maximum cache age is explicitly configurable between 1 ms and 72 hours; fresh age is 24 hours, capped by cache validity.
- `bootstrap(): Promise<void>`: additive versioned bootstrap SQL under a transaction-level migration advisory lock. Parent owns the PostgreSQL connection and deployment migration execution.
- `bindSession(context: AuthContext, identity: VerifiedIdentity, expiresAt: Date, fence?: IdentityFence): Promise<void>`: establishes authenticated tenant/account/session binding and replaces authoritative membership. Tokens are never stored here. Empty Login role codes are metadata absence, not denial of MCP retrieval; they do not themselves grant resource rights. Identity rebinding to another LEAF user is forbidden. Production Login Bridge always supplies the server-owned fence; the optional parameter exists for standalone trusted callers, not browser input.
- `refresh(context, reason, {requestId, groupIds?, fence?}): Promise<RefreshResult>`: reasons login/open/foreground/daily/manual/reconnect/high-risk; omitted group IDs refresh all current memberships. Same idempotency key reuses the committed outcome, conflicting input fails, and high-risk replays fail. The caller must generate new keys for new lifecycle attempts. Parent owns event wiring and daily scheduling. Bridge synchronization carries the same identity fence into this transaction.
- `listGroups(context): Promise<GroupState[]>`: membership plus per-group snapshot state; no network call. Revoked memberships are excluded. IDs are LEAF source identifiers, never display names. A malformed, incomplete or hash/identity-mismatched persisted ready snapshot returns INVALID with its error code and no payload, only for that Group. Valid independent Groups remain usable; a scope selecting the invalid Group still rejects.
- `selectRoom(context, {type,groupIds}): Promise<SavedRoom>`: validates membership and cache usability; stores one active conversation room per tenant/account. No module is required and no resource permission is granted.
- `getSavedRoom(context): Promise<SavedRoom|null>`: restores the saved room and recomputes READY/SYNC_REQUIRED/STALE/REVOKED. Null means no saved selection, not an authorization failure.
- `createScope(context, {type,groupIds,permission}): Promise<ScopeResult>`: validates each group's membership, snapshot and exact module/optional feature read permission independently. All selected groups must pass; it never silently trims a scope. The returned version-bound scope is evidence at creation time, not a permanent bearer grant. Resource adapters must re-evaluate it on each operation using cached PostgreSQL snapshots, without calling Access MCP per switch.
- `logout(context): Promise<void>`: invalidates only the authenticated session. Durable account data and room remain. Parent clears browser working data and the corresponding native session.

`AuthContext = {tenantId, riverUserId, leafUserId, sessionId}` must originate from verified server authentication. `VerifiedIdentity = {leafUserId,email,name,memberships:[{groupId,name,roles:string[]}]}` originates from successful LEAF login/view/group retrieval. Do not pass browser-supplied identity as authority. No hierarchy is invented. Parent owns any encrypted LEAF session locker.

## Permission evidence and policy

The configured Access Right MCP endpoint `http://18.140.20.20:80/api/mcp` is allowed over HTTP for this local development deployment; arbitrary public HTTP endpoints remain rejected, and HTTPS remains preferred. HTTP does not encrypt the service credential or request data in transit, so do not use this exception in a production deployment.

Formal inspection of `http://18.140.20.20:80/api/mcp` confirmed the package/module/submodule/category/feature hierarchy. The schema accepts `all`, `submit`, arrays of those tokens, and the exact empty string observed in Group 764 on 2026-09-29. Missing/unknown action tokens reject; original source fields are preserved and canonically hashed for PostgreSQL. Login role codes and MCP roles are separate source fields, not a shared namespace or inferred mapping. Membership and echoed user/Group identity remain required.

The user confirmed that the formal endpoint is fixed to `disabled_only`, even when the optional return_mode marker is omitted. Valid packages with empty modules report no module denials, not zero rights. Omitted modules/features have no reported restriction within the verified resource scope. Unknown explicit modes reject. Original payloads and hashes are preserved; no marker is synthesized. Every selected Group still needs its own valid snapshot. This is an approved endpoint contract, not a rule inferred from an empty response.

The user explicitly confirmed the exact scalar `actions.disabled: "all"` means all agreed. It no longer denies module/descendant reads. Array forms containing all have not received the same confirmation and remain locally blocked; do not infer that their meaning matches the scalar. Parent consent does not override an unresolved child restriction. Unknown/missing action values still fail validation. Resource adapters must map actual operations to verified launched module/feature codes; a deny-list result is not a tool catalog, another package entitlement, or permission to read other users/Groups.

Fresh formal Group 764 reads for all three supplied accounts now pass local Management read evaluation, including user3's scalar all root. Earlier local denial and missing-marker blockers were caused by the former interpretation and are superseded. This is source-client/parser/evaluator evidence, not deployed resource, native-browser or AWS acceptance. Room READY still conveys no authorization by itself. See [confirmed contract and evidence](../../../../../openspec/changes/leaf-access-foundation/all-contract-correction.md).

Read/analyze/draft use independently readable source data as explicit application policy; they do not establish a dedicated LEAF aggregate entitlement. Submit/approve/execute are denied by this foundation, including after a successful high-risk refresh. `check_module_access` only reports module access and is not evidence of action-specific write authorization. Business action adapters are outside this module.

Empty packages means no access for that Group, not proven identity/session revocation. This clears that Group's usable payload. Removed membership and explicit typed `ACCESS_REVOKED` invalidate cached allow. Transport/service-secret failure reports failure while preserving the original snapshot without advancing its timestamp; malformed/ambiguous/mismatched responses invalidate the Group's cached grant. Valid read cache can survive a source outage until the configured limit, never beyond it. A cached scope cannot authorize any side effect.

Formal Login testing found exact blank role codes emitted by LEAF `common.php`. The Login client represents incomplete codes as an empty metadata list while retaining valid identity and memberships; malformed types/whitespace still reject. Since 2026-09-29, every verified membership may retrieve MCP Access Right regardless of Login codes, and no exact cross-API role-code comparison is performed. Login `R4` and MCP `MANAGER` are retained without aliasing. Empty MCP packages, missing MCP roles, wrong identity, ambiguous hierarchy and unknown action tokens still reject.

## PostgreSQL and concurrency

Every operation uses tenant/account/session binding. Durable records are in `leaf_foundation` schema: identities, sessions (session hash only), memberships, snapshots, rooms, scopes, jobs and audits. Each transaction acquires a tenant/account advisory lock, serializing concurrent refresh, membership change, room selection and logout across replicas. Refresh HTTP timeouts are bounded to 15 seconds per Group by default, maximum 30 seconds. Database owners should configure pool, connection and transaction timeouts appropriate for the account's Group count. The authenticated Login Bridge also serializes the upstream membership read, using a separate PostgreSQL lease connection pool. Access payloads are stored server-side and returned only to their authenticated owner for encrypted browser caching; they are not secret credentials and are never client authority. Ordinary audits contain event, group identifier and sanitized error code only. Raw source snapshots should not enter prompts as user authority.

## Native content namespace

`LeafNativeScopeStore` stores the native content namespace in `leaf_foundation.native_scope_bindings` (migration 12) and appends each committed registration to `native_scope_events`. The request reader takes the server-configured business tenant plus the current native User ID, provider, source ID and creation timestamp. It returns a scope only when the persisted row matches that principal and its identity tenant, River user and Leaf user still join to both `identities` and `login_bindings`. A present native User tenant must equal the persisted identity tenant; the current tenant field is recorded for provenance but never selects the native content scope. The returned native scope always comes from the explicit row (`tenant` or `absent`). Missing registration returns no scope; callers must fail closed.

`registerVerifiedLoginScope` is the Login Bridge provisioning writer for named scopes. It validates the durable login binding and records a new verified identity tenant mapping before `bindSession`; an absent identity row during that narrow pre-bind step is allowed only for writing, and the request reader remains closed until `bindSession` creates the identity. The newly provisioned native User must already have the verified tenant; an absent field is treated as a provisioning error. An exact retry is idempotent. Tenantless legacy content uses `importReviewedLegacyScope`, which requires an injected migration-only authorizer, explicit reviewed content-scope evidence, source/receipt digests, distinct reviewer and importer identities, and an expected revision. The hashes preserve provenance but are not approval by themselves. The normal request store has no importer authorizer and no HTTP endpoint accepts scope registrations.

Foundation bootstrap does not copy rows from the operator JSON authority. A reviewed import is an explicit transaction; rows that are absent or conflicting cannot be guessed from a missing User field. Before enabling a DB-only resolver for existing users, operators must inventory coverage and import every verified binding or keep the new resolver disabled until the coverage gap is resolved. The DB migration itself does not modify Mongo content or live data.

## Verification

Migration version 3 adds `identity_leases`, a monotonic server-owned synchronization generation. The Login Bridge advances it while holding its dedicated identity lease; membership/session and snapshot writes validate and lock that generation inside their account transaction. A disconnected or superseded worker cannot restore an older grant after a newer revocation. Connection failure checks also run before commit, and a failed post-issuance login compensates its issued session. This generation is synchronization ownership, not an invented LEAF permission-release version. Standalone callers without a fence do not receive this stale-worker protection.

```powershell
$env:LEAF_FOUNDATION_PG_TEST='1'
$env:LEAF_TEST_DATABASE_URL='<supervisor-issued isolated loopback PostgreSQL URL>'
node node_modules/jest/bin/jest.js --config packages/api/src/leaf/foundation/jest.config.mjs --runInBand
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target es2022 --module commonjs --esModuleInterop --moduleResolution node packages/api/src/leaf/foundation/index.ts packages/api/src/leaf/foundation/migration.spec.ts packages/api/src/leaf/foundation/nativeScope.postgres.spec.ts packages/api/src/leaf/foundation/postgres.spec.ts packages/api/src/leaf/foundation/client.spec.ts packages/api/src/leaf/foundation/permissions.spec.ts
```

PostgreSQL tests use `getIsolatedPostgresTestDatabaseURL` to validate the supervisor-issued `LEAF_TEST_DATABASE_URL` before connecting. The current guard permits only the owned loopback `leaf_foundation_test` database; tests remove only their generated tenant records. Without `LEAF_FOUNDATION_PG_TEST=1` they are visibly skipped. Parent owns driver dependencies and database/container lifecycle. Unit transport fixtures are synthetic and never runtime source authority.
