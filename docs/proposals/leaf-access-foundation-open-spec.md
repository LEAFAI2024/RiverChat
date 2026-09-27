# OpenSpec Proposal: LEAF Identity & Access Foundation

## Proposal metadata

- Proposal ID: `leaf-access-foundation-v1`
- Status: Proposed for implementation
- Owner: LEAF / River Chat integration
- Scope: Phase 0 only
- Implementation boundary: plugin, adapter, or external control-plane layer
- Core River Chat changes: prohibited unless a separately approved thin adapter is proven necessary
- Source inventory: `D:\LIN_RD\LEAF\API\AI MCP\api_mcp.md`
- Product requirements: [LEAF AI Assistant Product Requirements](D:/LIN_RD/LEAF/LibreChat/docs/leaf-ai-assistant-product-requirements.md)
- Technical architecture: [River Chat × LEAF Technical Integration Architecture](D:/LIN_RD/LEAF/LibreChat/docs/riverchat-leaf-technical-integration-architecture.md)

---

## 1. Problem

River Chat cannot safely call LEAF task, SOP, report, notification, or execution tools until the system has a reliable answer to four questions:

1. Who is the authenticated LEAF user?
2. Which LEAF groups is the user currently allowed to access?
3. What role, position, module, document, and action rights apply inside each group?
4. Which single or multi-group scope is active for the current conversation?

The MCP inventory contains both read and side-effecting tools. A tool listed in the catalog is not an authorization grant. The access foundation must therefore be established before exposing business tools to an Agent.

---

## 2. Proposed solution

Create a LEAF Identity & Access Foundation between LEAF Login and River Chat MCP usage.

```text
LEAF Login API
    ↓
Encrypted server-side token locker
    ↓
LEAF user/profile and group membership
    ↓
Access Right MCP / LEAF access sources
    ↓
Local versioned access snapshot
    ↓
Current single-group or multi-group scope
    ↓
Server-side authenticated scope context
    ↓
River Chat plugin / adapter
    ↓
Later task, SOP, report, and action tools
```

The local snapshot is the normal lookup baseline. It reduces remote permission calls before every ordinary tool call. LEAF remains the authority; high-risk actions must apply a freshness policy and may require online revalidation.

---

## 3. Goals

- Authenticate through the LEAF Login API.
- Store the opaque LEAF session token only in an encrypted server-side locker.
- Bind `leaf_user_id` to the River Chat user without exposing the LEAF token to the browser or model.
- Retrieve and persist user group membership with effective dates.
- Retrieve and persist group-specific role / position information.
- Retrieve and persist module, tool, document, and action access.
- Support a selected single-group or explicitly selected multi-group scope.
- Make every later MCP / SOP / API call require a valid scope context.
- Fail closed when identity, group, role, snapshot, or requested capability is missing.
- Provide snapshot version, source timestamp, capture time, freshness state, and audit records.
- Keep implementation outside River Chat core wherever possible.

---

## 4. Non-goals

This proposal does not implement:

- Task or work-order synchronization.
- SOP retrieval or form submission.
- Reports, attendance, notifications, WhatsApp, email, or scheduling.
- Talent profiles, workforce analytics, or skill matching.
- Automatic salary, hiring, promotion, or personnel decisions.
- A replacement for LEAF's authoritative permission service.
- A new River Chat core authentication model.
- A model-controlled arbitrary `group_id` or permission parameter.

Those capabilities can be added only after this foundation passes its acceptance gates.

---

## 5. Logical records

The implementation may choose its physical database, but it must represent these logical records:

### 5.1 `leaf_identity`

```text
leaf_user_id
river_chat_user_id
assistant_profile_id
tenant_id
binding_status
last_verified_at
created_at
updated_at
```

### 5.2 `leaf_session_locker`

```text
leaf_user_id
encrypted_session_token
token_status
issued_at
expires_at
last_validated_at
revoked_at
locker_key_version
```

The raw token must not appear in normal application documents, logs, prompts, URLs, client storage, or tool arguments.

### 5.3 `leaf_group_membership`

```text
leaf_user_id
leaf_group_id
group_name
membership_status
effective_from
effective_to
source_updated_at
snapshot_version
```

### 5.4 `leaf_access_snapshot`

```text
leaf_user_id
leaf_group_id
role_code
position_code
allowed_modules
allowed_tools
allowed_documents
allowed_actions
effective_from
effective_to
source_updated_at
captured_at
snapshot_version
freshness_status
```

### 5.5 `leaf_scope_context`

```text
context_id
leaf_user_id
tenant_id
selected_group_ids
selected_role_context
snapshot_versions
created_at
expires_at
status
```

### 5.6 `leaf_access_audit`

Record login validation, binding, group refresh, snapshot refresh, scope selection, denial reason, expiry, and revocation. Do not record secrets.

---

## 6. Capability decision model

Every downstream capability must pass these layers:

```text
Identity
  + Group scope
  + Role / position
  + Module / document / tool capability
  + Action policy
  + Freshness policy
  = Allow or deny
```

Capability classes are deliberately separate:

| Class | Example | Foundation result |
|---|---|---|
| Read | Read a task or permitted SOP | Allow only inside selected scope |
| Analyze | Summarize group work | Require analysis permission and scoped data |
| Draft | Prepare an email or form | No external side effect |
| Submit | Submit a form or work-order update | Action permission and approval policy |
| Approve | Approve an email or report | Explicit approver right |
| Execute | Send, assign, book, escalate, or close | Online/fresh context and audit |

The model must never be the source of these decisions. It can request a capability; the gateway decides.

---

## 7. Implementation boundary

### Preferred path

- External LEAF Assistant Control Plane or adapter.
- Remote streamable HTTP / SSE MCP only after the scope gateway is in place.
- River Chat plugin configuration and shared Agent templates.
- No changes to River Chat's core auth, Agent execution, tenant model, or existing business data models.

### If a thin River Chat adapter is unavoidable

- New backend behavior belongs in `/packages/api` TypeScript.
- `/api` only wires routes and calls the package.
- Shared contracts belong in `/packages/data-provider` or `/packages/data-schemas` as plain typed objects.
- UI state belongs in an isolated feature using the existing client state rules.
- No LEAF token or business authorization logic is placed in the client.

The implementation must report every touched file and prove that no unrelated River Chat core behavior was changed.

---

## 8. Required flow

1. Receive LEAF login credentials through the approved server-side login flow.
2. Validate the LEAF response and store the token in the encrypted locker.
3. Read the LEAF user identity and group membership.
4. Establish or verify the River Chat user binding.
5. Read group-specific roles and access rights.
6. Normalize the response into a versioned local snapshot.
7. Present the available group scope to the user when more than one group exists.
8. Create a server-side scope context from a validated selection.
9. Expose only a context-aware adapter to later tools.
10. Audit every denial, scope change, refresh, expiry, and revocation.

No task, SOP, report, notification, or write MCP is part of the foundation acceptance test.

---

## 9. Acceptance criteria

### Identity

- Valid LEAF login creates a binding for the correct LEAF user.
- Invalid credentials and invalid/expired tokens fail closed.
- Logout, reset-token, expiry, and revoke invalidate the applicable context.

### Storage

- The session token is encrypted at rest.
- The token does not appear in browser storage, prompts, URLs, ordinary logs, or MCP arguments.
- Group and access snapshots are versioned and timestamped.

### Scope

- A user can see only the groups returned by the authoritative source.
- Single-group selection creates exactly one active group scope.
- Multi-group selection is explicit and auditable.
- An invalid or expired scope cannot be used by a later tool call.

### Authorization

- Missing identity, group, role, snapshot, or requested capability denies the call.
- A capability available in one group is not automatically available in another.
- Read, analyze, draft, submit, approve, and execute are distinguishable.
- The model cannot expand its own group, role, or access fields.

### Boundary

- The implementation is contained in plugin / adapter / control-plane scope.
- River Chat core login, Agent execution, and tenant behavior remain unchanged.
- Focused tests cover token handling, scope isolation, stale snapshots, denial, and audit output.

---

## 10. Quality-review checklist

The independent review window must verify:

- No raw secret or token leakage.
- No prompt-controlled authorization.
- No cross-group data path.
- No default-allow path when the foundation context is missing.
- No access snapshot used beyond its allowed freshness policy.
- No accidental exposure of side-effecting MCP tools.
- No River Chat core files modified without explicit justification.
- No dependency on an unverified live Access Right response shape.
- Correct logout, token expiry, reset, retry, and restored-session behavior.
- Tests and documentation match the actual implementation.

---

## 11. Rollback

- Disable the LEAF plugin / adapter capability registration.
- Revoke or delete the binding and encrypted token records for the affected test user.
- Remove only the foundation-owned storage and configuration.
- Restore River Chat to its prior MCP configuration.
- Do not reset, clean, or overwrite unrelated working-tree changes.

Rollback must not require changing River Chat's core auth or deleting River Chat conversations, Memory, or Projects.

---

## 12. Implementation handoff

The implementation window must begin by reading this proposal and the two linked architecture documents. Before editing, it must report:

- the exact plugin / adapter boundary;
- files it expects to add or touch;
- the chosen secret-locker approach;
- the local snapshot storage approach;
- the test plan;
- any conflict with the current dirty working tree.

It must stop and report if implementation would require modifying River Chat core authentication or bypassing the scope gateway.

