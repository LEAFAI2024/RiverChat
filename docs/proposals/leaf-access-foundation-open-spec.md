# OpenSpec Proposal: LEAF RiverChat Login, Group Scope, and Offline Access Foundation

## Current authorization clarification — 2026-09-29

The user confirmed that the formal endpoint is fixed disabled_only, with an optional return_mode marker; valid empty modules mean no reported denial. The exact scalar actions.disabled all means all agreed, not all denied. Source fields are preserved without synthesized modes or role aliases. All three Group 764 accounts now pass local Management read evaluation; business writes remain unimplemented/blocked. See [current contract and evidence](../../openspec/changes/leaf-access-foundation/all-contract-correction.md); older observations are historical, not deployed resource/AWS acceptance.

## Proposal metadata

- Proposal ID: `leaf-riverchat-access-foundation-v2`
- Status: Accepted for implementation; formal login and deployment acceptance pending
- Owner: LEAF / RiverChat integration
- Implementation boundary: LEAF AI Control Plane, RiverChat adapter, and isolated UI integration
- Supersedes: `leaf-access-foundation-v1` decisions for login, Group selection, storage, and refresh lifecycle
- Related architecture: [River Chat x LEAF Technical Integration Architecture](../riverchat-leaf-technical-integration-architecture.md)
- Related login design: [LEAF Login Bridge Architecture](./leaf-login-bridge-architecture.md)
- Access inventory: `D:\LIN_RD\LEAF\API & MCP\MCP\AI MCP\api_mcp.md`
- Permission evidence: `D:\LIN_RD\LEAF\API & MCP\permissions\permissions_flat.csv`
- Formal Access Right MCP endpoint: `http://18.140.20.20:80/api/mcp`

This document is the architecture background for the accepted login and access foundation. The executable OpenSpec under `openspec/changes/leaf-access-foundation/` governs current requirements and records actual acceptance evidence. No unit-test result establishes formal LEAF or AWS readiness.

---

## 1. Final decisions

### 1.1 Login

RiverChat receives a LEAF Login Page through a server-side Login Bridge. The Login Bridge is included in this proposal, not deferred.

- Users authenticate with their own LEAF account.
- The LEAF credential and opaque session token remain server-side.
- RiverChat receives its normal native session.
- A shared Access Right key is never used as a user's login identity.

### 1.2 Database and persistence

The new LEAF AI Control Plane uses PostgreSQL as its durable shared database.

- PostgreSQL is the source of truth for LEAF identity bindings, group membership, access snapshots, group scopes, sync state, and audit records.
- AWS replicas share the same PostgreSQL database.
- The process-local file store is not used in production or multi-instance AWS deployment.
- The existing LibreChat native persistence remains an existing platform dependency and is not silently migrated by this proposal. Any full MongoDB-to-PostgreSQL migration requires a separate proposal. No new LEAF control-plane state may depend on the process-local file store.

### 1.3 Group switching

The RiverChat page provides a Group Switch. It changes the current chat context; it does not create or modify LEAF groups or permissions.

- Group membership and rights originate from LEAF Backend.
- RiverChat displays only groups present in the synchronized membership snapshot.
- Group switching normally reads the local validated snapshot and does not call Access Right MCP for every switch or message.
- The selected Group context is persisted for the account and restored on the next login.

### 1.4 All Group

RiverChat provides a virtual `All Group` room when the user's LEAF scope permits cross-group analysis.

- `All Group` is a virtual scope, not a new LEAF authorization group.
- It contains an explicit set of already-authorized groups or sub-groups.
- A manager may select `KL`, `Selangor`, `Penang`, or all of them, subject to the synchronized LEAF scope.
- All Group analysis must consider every selected group, not only the last selected individual Group.
- A model cannot add an arbitrary group ID to an All Group scope.

### 1.5 Offline-first behavior

Offline-first means that ordinary operation does not call LEAF or Access Right MCP for every action. A local encrypted cache contains the latest validated identity, membership, access snapshot, group hierarchy, and permitted working data.

- Group switching can work from the local cache.
- Read, analyze, and draft actions may use cached data.
- New live data is unavailable while the relevant service is unreachable.
- High-risk and side-effecting actions require a fresh online check and are unavailable when it cannot be completed.
- A completely disconnected browser cannot reach an AWS-hosted RiverChat server or cloud model unless a separate local runtime/PWA deployment exists. That is outside this OpenSpec; this proposal guarantees offline use of synchronized LEAF data, not an entirely disconnected AWS application.

### 1.6 Refresh and permission change

The foundation includes refresh lifecycle behavior now:

- first login;
- application open and return to foreground;
- at least once every 24 hours;
- manual Refresh;
- reconnect;
- high-risk action recheck.

The formal Access Right MCP catalog currently exposes `health_check`, `sum_numbers`, `list_modules`, `get_user_access`, and `check_module_access`. It exposes no Access Right change webhook, invalidation endpoint, event subscription, or push notification. The existing `/sop/webhook` route is for SOP reindexing, not Access Right changes.

Therefore the system does not depend on a global Access Right push event. A permission change is detected on the next scheduled or explicit refresh, or before a high-risk action.

---

## 2. Objective

Build the smallest reliable foundation that allows a LEAF user to:

1. log into RiverChat through LEAF;
2. restore that user's cloud data after logout and later login;
3. switch between authorized Group Chat Rooms without a remote permission call for every operation;
4. use an All Group virtual room for selected multi-group analysis;
5. continue read/analyze/draft work from synchronized local data when LEAF services are temporarily unavailable;
6. keep identity, group scope, permission, and user data separated between users;
7. expose later MCP business tools only after the access foundation is ready.

The foundation is a control boundary. It is not the task, SOP, report, or execution layer.

---

## 3. Target architecture

```text
Browser
  |
  v
AWS RiverChat Login Page
  |
  v
LEAF Login Bridge
  |
  v
LEAF AI Control Plane
  |-- Login/session binding
  |-- Group and role context
  |-- Access snapshot and scope resolver
  |-- Cloud sync and audit
  |-- PostgreSQL
  |-- Local encrypted cache/outbox for the current device
  |
  v
Formal LEAF Access Right MCP
http://18.140.20.20:80/api/mcp
  |
  v
RiverChat adapter and Group Room UI
  |
  v
RiverChat conversation and later business MCP tools
```

The Control Plane is the only component that handles LEAF login credentials, Access Right synchronization, user-to-group scope, and cloud persistence. The browser and model never provide their own authoritative `user_id`, `group_id`, role, or permission values.

This does not mean that every conversation calls the network. The validated local snapshot supplies the normal decision context. The server-side adapter still prevents the browser or model from expanding that context.

---

## 4. Login and account lifecycle

### 4.1 Initial login

```text
Open RiverChat
    |
    v
LEAF Login Bridge
    |
    v
Validate LEAF account and session
    |
    v
Bind leaf_user_id to RiverChat user
    |
    v
Read Groups, roles, hierarchy, and access rights
    |
    v
Write PostgreSQL and build local encrypted cache
    |
    v
Create Group Rooms and permitted All Group rooms
    |
    v
Start chat
```

The first login on a device requires connectivity to the Login Bridge and Access Right source. A user with an existing valid local cache may continue using cached data when the remote services are temporarily unavailable, subject to freshness and action policy.

### 4.2 Logout

Logout must:

- invalidate the RiverChat session;
- clear the current user from the active UI context;
- remove or lock the current user's local cache key and working session;
- preserve the user's durable PostgreSQL data;
- preserve cloud-backed RiverChat data according to the existing RiverChat account policy.

Logout must not delete the user's cloud conversations, memory, Group Scope, or access history.

If the user is offline with pending data, the data remains in an account-separated encrypted pending area. A different user cannot read it. The original user can upload it after logging in again and reconnecting. The UI must show that the data is pending rather than claiming that it is already stored in the cloud.

### 4.3 User switching on one device

The same browser and computer may be reused by different users. Separate browsers are not required.

```text
User A login -> A cache and A cloud scope
User A logout -> A session ends and A local working context is locked/cleared
User B login -> B cache and B cloud scope
User B sees no A data
User A login again -> A data is restored from PostgreSQL
```

No user may be identified only by a browser-supplied `user_id` or by the last user's local state.

---

## 5. Group Room and All Group behavior

### 5.1 Individual Group Rooms

Each authorized LEAF Group is represented as a separate RiverChat context:

```text
RiverChat
  |-- KL
  |-- Selangor
  |-- Penang
  `-- All Group
```

The room context determines which synchronized data, memory, task results, and later MCP reads are relevant. It does not grant a right that is absent from the Group's Access Snapshot.

### 5.2 Group hierarchy

The inspected membership contract provides flat Group IDs, not a verified hierarchy. This foundation therefore uses flat IDs. If LEAF later provides authoritative parent/child relationships, the Control Plane may store those relationships. The following is only a future illustration, not a current source fact:

```text
Malaysia
  |-- KL
  |-- Selangor
  `-- Penang
```

A Group may represent a community, region, project collection, or another LEAF-defined scope. Preserve source IDs; do not infer hierarchy or entitlements from display names. Hierarchy references elsewhere in this background document are conditional, not part of the verified foundation contract.

### 5.3 All Group virtual scope

An All Group room has a scope definition:

```json
{
  "scope_type": "group_set",
  "group_ids": ["KL", "SELANGOR", "PENANG"],
  "scope_version": "scope-20260928-001"
}
```

The scope is valid only when:

- every selected Group belongs to the user's synchronized membership;
- every selected Group has a usable Access Snapshot;
- the user's role and policy permit multi-group analysis;
- the selected scope has not expired or been revoked.

An All Group question must be evaluated across all selected Groups. A later MCP adapter may fan out to each Group or use a supported aggregate query, but it must not silently reduce the request to one Group.

### 5.4 Local switching

Switching from KL to Selangor, or from Selangor to All Group, should be a local context operation whenever the required snapshot and cached data already exist. It must not call the remote Access Right MCP merely to change the visible room.

If the required Group is not cached, the room is marked `SYNC_REQUIRED`. When offline it cannot be used for LEAF data access; when online it can request a scoped refresh.

---

## 6. Cloud persistence and local cache

### 6.1 PostgreSQL Control Plane tables

The implementation must represent these logical records in PostgreSQL:

#### `leaf_identity`

```text
leaf_user_id
river_chat_user_id
tenant_id
binding_status
last_verified_at
created_at
updated_at
```

#### `leaf_login_session`

```text
session_id
leaf_user_id
river_chat_user_id
encrypted_leaf_session_reference
status
issued_at
expires_at
last_validated_at
revoked_at
```

The raw LEAF token must not appear in browser storage, prompts, URLs, ordinary logs, or MCP arguments.

#### `leaf_group_membership`

```text
leaf_user_id
leaf_group_id
group_name
parent_group_id
membership_status
effective_from
effective_to
source_updated_at
snapshot_version
```

#### `leaf_access_snapshot`

```text
leaf_user_id
leaf_group_id
package_id
role_id
role_name
module_permissions
feature_permissions
captured_at
source_release_version
source_payload_hash
snapshot_version
freshness_status
```

Because the upstream source does not provide a dependable Release Version, use an internal version such as:

```text
AR-{UTC timestamp}-{payload hash}
```

`source_release_version` may remain null. `captured_at` and `source_payload_hash` are mandatory.

#### `leaf_scope_definition`

```text
scope_id
leaf_user_id
scope_type
group_ids
name
is_all_group
created_at
updated_at
```

#### `leaf_sync_job`

```text
sync_id
leaf_user_id
trigger
started_at
completed_at
status
snapshot_versions
error_code
```

#### `leaf_access_audit`

Record login, group refresh, scope change, denial, stale data, revocation, high-risk recheck, logout, and pending-sync events. Never record passwords, raw tokens, or complete sensitive payloads.

### 6.2 Local encrypted cache

The local cache is account-separated and contains only what is needed for offline operation:

- current user binding;
- authorized Group membership and hierarchy;
- access snapshots;
- saved Group Scope definitions;
- permitted cached working data;
- pending outbox records;
- local cache version and last sync time.

The local cache must be locked or cleared when the user logs out. A cache belonging to another account must never be mounted as the current user merely because it exists on the device.

### 6.3 Multi-instance AWS behavior

```text
AWS RiverChat Instance A --+
AWS RiverChat Instance B ---+--> PostgreSQL Control Plane
AWS RiverChat Instance C --+
```

PostgreSQL provides the shared durable state. The implementation must not share a process-local directory between replicas. Sync jobs require an idempotency key and a database lock or equivalent lease so that concurrent replicas do not corrupt snapshots or duplicate writes.

---

## 7. Synchronization lifecycle

### 7.1 Triggers

| Trigger | Required behavior |
|---|---|
| First login | Build identity, membership, hierarchy, and access snapshots |
| Application open | Start a refresh attempt; use a fresh cache immediately when available |
| Return to foreground | Start an idempotent refresh attempt |
| Daily schedule | Refresh each active user's or registered account's required Groups at least once per 24 hours |
| Manual Refresh | Run an explicit foreground refresh and show the result |
| Reconnect | Refresh before resuming queued remote operations |
| High-risk action | Perform online permission/freshness recheck before execution |

### 7.2 State model

```text
NO_SESSION
  -> AUTHENTICATING
  -> SYNCING
  -> READY
  -> OFFLINE_USING_CACHE
  -> STALE
  -> SYNCING
  -> REVOKED
  -> LOGGED_OUT
```

Rules:

- Missing identity, membership, or snapshot fails closed for LEAF data.
- A failed refresh does not silently replace a valid snapshot with empty data.
- A valid cached snapshot may support read/analyze/draft work while marked offline or stale according to policy.
- A stale or offline snapshot cannot authorize high-risk or side-effecting actions.
- A Group or All Group room with incomplete required snapshots cannot claim complete analysis.

### 7.3 No global permission push dependency

The current formal Access Right MCP catalog has no permission-change event or webhook. The system therefore treats refresh triggers as the detection mechanism. If LEAF later adds a signed invalidation event, it may be added as an optimization, but it is not a prerequisite for this foundation.

---

## 8. Access and capability model

The local snapshot is the normal decision input. The model and browser are not authorization authorities.

```text
Authenticated LEAF identity
  + selected Group/All Group scope
  + role and position
  + module and feature permissions
  + snapshot freshness
  + action policy
  = allow or deny
```

Capability classes remain separate:

| Class | Examples | Offline policy |
|---|---|---|
| Read | Read permitted task, Group data, or SOP | Cached data allowed |
| Analyze | Compare selected Groups or Projects | Cached data allowed if complete |
| Draft | Prepare report, email, or form | Allowed locally; sync later |
| Submit | Submit form or work update | Online recheck required |
| Approve | Approve an email, report, or request | Online recheck and audit required |
| Execute | Send, assign, book, close, or escalate | Online recheck and explicit policy required |

No role name such as `Manager` alone grants All Group access. All Group availability comes from the synchronized LEAF membership and permission policy.

---

## 9. RiverChat integration boundary

### 9.1 Login Bridge

The Login Bridge is a trusted server-side integration. It must produce or connect to a normal RiverChat session without exposing the LEAF token to the browser or model.

The exact implementation may use the existing RiverChat OIDC path or a thin host adapter, but the following are mandatory:

- HTTPS in AWS;
- secure, httpOnly, same-site session cookies;
- state, nonce, and PKCE protections where the chosen flow supports them;
- server-side secret management;
- persistent PostgreSQL-backed binding and audit;
- no browser-supplied identity header as authority;
- logout and expiry propagation.

### 9.2 Group UI

The Group Switch and All Group selector are UI controls. They may change only the requested scope. The server-side adapter validates the requested scope against the cached membership and snapshot. The UI does not decide whether the request is allowed.

The UI must display:

- current user;
- current Group or All Group scope;
- online/offline state;
- last successful sync time;
- stale or incomplete data warning;
- pending sync count.

### 9.3 MCP boundary

Business MCP tools are not part of the initial login foundation. When added, they must receive scope from the server-side context rather than arbitrary model arguments.

The formal Access Right MCP endpoint is configured as:

```text
http://18.140.20.20:80/api/mcp
```

Its service credential is stored as a server secret. It is not a browser credential and not a user identity.

---

## 10. In scope

- AWS RiverChat Login Page.
- LEAF Login Bridge.
- User binding and session lifecycle.
- PostgreSQL-backed LEAF AI Control Plane.
- Per-user cloud data restoration.
- Account-separated local encrypted cache.
- Multi-user logout/login behavior on the same browser or device.
- Group Chat Rooms.
- Group Switch.
- Group hierarchy and membership snapshot.
- All Group virtual room and selectable authorized sub-groups.
- Access snapshot versioning and timestamping.
- App-open, foreground, daily, manual, reconnect, and high-risk refresh behavior.
- Offline read/analyze/draft behavior.
- Pending outbox and reconnect handling.
- Audit records.
- Read-only foundation acceptance tests.

## 11. Out of scope

- Task, work-order, SOP, report, attendance, notification, WhatsApp, or scheduling business tools.
- Side-effecting MCP implementation.
- Full RiverChat MongoDB-to-PostgreSQL migration.
- A new generic RiverChat authentication framework.
- Dependence on an unverified Access Right global webhook.
- Completely disconnected browser operation against a remote AWS server.
- Model-controlled group or permission expansion.
- Automatic HR, salary, promotion, or personnel decisions.

---

## 12. Acceptance criteria

### Login and account isolation

- User A can log in with a LEAF account and restore A's cloud data.
- User A can log out; User B can log in on the same device and cannot see A's data.
- User A can log in again and recover A's cloud data.
- LEAF tokens never appear in browser storage, prompts, URLs, normal logs, or MCP arguments.

### Group scope

- The Group Switch lists only Groups returned by the LEAF membership snapshot.
- Switching Group does not call Access Right MCP when a valid local snapshot exists.
- A Group Room reads only its own scope.
- All Group can include multiple authorized Groups and analyses all of them.
- A Group not in the membership snapshot cannot be added by the browser or model.
- An incomplete All Group scope cannot be reported as a complete analysis.

### Offline behavior

- Read, analyze, and draft work can continue from valid cached data while LEAF services are unavailable.
- High-risk and side-effecting actions are blocked offline.
- Pending offline data remains account-separated and is uploaded after reconnect.
- Reconnect does not duplicate pending writes.

### Storage and replicas

- New LEAF Control Plane state is stored in PostgreSQL.
- Two AWS application instances can read the same account and snapshot state.
- The process-local file store is not required for production.
- Concurrent refreshes are idempotent and cannot mix users or Groups.

### Refresh

- Login, app open, foreground return, daily timer, manual Refresh, reconnect, and high-risk action checks are observable in audit data.
- A failed refresh does not silently erase a valid previous snapshot.
- The system works without a global Access Right webhook.

---

## 13. Implementation workstreams

1. **Control Plane contract**
   - Define PostgreSQL records, status transitions, snapshot versioning, and audit events.

2. **Login Bridge**
   - Implement server-side LEAF login, RiverChat binding, logout, expiry, and token protection.

3. **Snapshot and cache**
   - Implement Access Right synchronization, local encrypted cache, freshness policy, and offline outbox.

4. **Group Room context**
   - Implement Group Switch, Group hierarchy, All Group virtual scope, and incomplete-data status.

5. **RiverChat adapter**
   - Expose only the validated identity and scope context to later MCP tools.

6. **Acceptance tests**
   - Test multiple users, multiple Groups, All Group, logout/login, offline use, reconnect, stale snapshots, and two AWS replicas.

No business MCP tool is added until these workstreams pass the foundation acceptance criteria.

---

## 14. Risks and controls

| Risk | Control |
|---|---|
| LEAF has no upstream release version | Use internal snapshot version, capture time, and payload hash |
| Access Right endpoint drift | Treat `/api/mcp` from the formal key as the configured endpoint and verify it in integration tests |
| No global permission push | Use scheduled, open, foreground, manual, reconnect, and high-risk refreshes |
| User switch on one device leaks data | Invalidate session and lock/clear account-separated local cache |
| Process-local storage diverges across replicas | Use PostgreSQL and database-backed idempotency/leases |
| Offline permission becomes stale | Permit cached read/analyze/draft only; block high-risk actions |
| All Group silently omits a sub-group | Require complete selected snapshots and show incomplete state |
| Model invents a Group or role | Build scope from authenticated membership; ignore arbitrary model authority fields |
| Current RiverChat uses an existing database model | Keep the Control Plane PostgreSQL-specific; handle any full database migration separately |

---

## 15. Rollback

- Disable the LEAF Login Bridge and adapter configuration.
- Disable Group Room and All Group integrations.
- Revoke affected server-side LEAF sessions.
- Preserve PostgreSQL audit data for investigation unless a separate retention policy requires removal.
- Restore RiverChat to its previous login and MCP configuration.
- Do not reset, clean, or overwrite unrelated working-tree changes.

Rollback must not delete unrelated RiverChat conversations, Projects, Memory, or user accounts.

---

## 16. Implementation handoff requirements

Before editing code, the implementation window must report:

- exact Control Plane and RiverChat adapter boundary;
- exact files to add or modify;
- PostgreSQL migration and connection ownership;
- Login Bridge session and secret handling;
- local cache and outbox protection;
- Group Switch and All Group UI boundary;
- test matrix and acceptance commands;
- treatment of the current dirty working tree.

The implementation must stop and report if it would require:

- changing RiverChat core authentication without a separate approval;
- putting a LEAF token in the client or model context;
- using process-local file storage in AWS;
- allowing a model or browser to expand scope;
- claiming live Access Right behavior not demonstrated by the formal endpoint.
