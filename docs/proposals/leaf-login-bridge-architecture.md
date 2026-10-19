# Proposal: LEAF Login Bridge Architecture

## Proposal metadata

- Proposal ID: `leaf-login-bridge-v1`
- Status: Proposed; not implemented
- Phase: 0B architecture and implementation handoff
- Owner: LEAF / River Chat integration
- Recommended option: Option A, external Login Bridge as an OIDC facade, plus a minimal post-auth binding adapter
- Source evidence:
  - [`docs/riverchat-leaf-technical-integration-architecture.md`](../riverchat-leaf-technical-integration-architecture.md)
  - [`docs/proposals/leaf-access-foundation-open-spec.md`](./leaf-access-foundation-open-spec.md)
  - `D:\LIN_RD\LEAF\API\LeafLoginAPI.pdf`
  - `D:\LIN_RD\LEAF\API\AI MCP\api_mcp.md`
- Important limitation: the live Access Right response schema and a production Login Bridge have not been verified

### Source-state clarification (2026-10-18)

The current workspace contains a direct LEAF credential route at `/api/auth/leaf/login`; it uses the server-side `LeafLoginBridge` and then issues the normal River native session ([router](../../packages/api/src/leaf/login/http.ts), [bridge](../../packages/api/src/leaf/login/bridge.ts), [native-session wiring](../../api/server/services/leaf.js)). This is not the recommended external OIDC facade in Option A and does not prove deployment acceptance. The external OIDC issuer/callback design remains proposed and unverified. Option B below proposes a separate host-adapter route family; it must not be confused with, or silently reuse, the existing direct LEAF login route.

---

## 1. Objective and scope

This proposal defines the smallest architecture that can let a LEAF user enter River Chat through a trusted LEAF login flow and receive a normal River Chat native session, while preserving the existing River authentication behavior.

The target outcome is:

```text
LEAF login
    -> verified LEAF principal
    -> River identity binding
    -> existing River native JWT/session/refresh cookie
    -> server-side LEAF foundation state and access gate
```

The LEAF identity and access foundation remains responsible for LEAF identity, group membership, Access Right refresh, snapshots, scope, audit, and fail-closed decisions. The River native session remains responsible for River authentication.

### In scope

- LEAF top-level login entry into River Chat.
- A trusted `leaf_user_id` to `river_chat_user_id` binding.
- Tenant authority and cross-tenant binding rules.
- River native JWT, Mongo session, refresh cookie, logout, and expiry interaction.
- A versioned external Login Bridge contract.
- A minimal River host adapter only where the plugin boundary cannot provide the required binding callback.
- Access Right `pending`, `expired`, and `revoked` behavior at the capability boundary.
- Integration tests, rollback, and upgrade compatibility requirements.

### Non-goals

This proposal does not:

- Replace River Chat local login.
- Change existing Google, Facebook, GitHub, OpenID, LDAP, or other existing OAuth behavior.
- Change River JWT signing keys or signing semantics.
- Make a LEAF token a River JWT, refresh token, browser token, or model-visible credential.
- Add a generic plugin authentication extension to the plugin loader.
- Expose login, password exchange, or token refresh as an MCP tool.
- Change River conversations, Memory, Projects, Agent execution, or existing user/tenant behavior globally.
- Decide the final user provisioning policy.
- Decide that a LEAF group is a River tenant.
- Claim that the live Access Right response schema is known or that a production Access Right adapter exists.
- Add LEAF business tools, task tools, SOP tools, report tools, or side-effecting MCP tools.

---

## 2. Confirmed evidence and current call paths

### 2.1 River authentication and native session

Confirmed source paths:

- [`api/server/index.js`](../../api/server/index.js) initializes Passport and mounts `/oauth` and `/api/auth`.
- [`api/server/routes/auth.js`](../../api/server/routes/auth.js) provides the existing `/login`, `/refresh`, and `/logout` routes.
- [`api/server/routes/oauth.js`](../../api/server/routes/oauth.js) provides the existing OAuth/OIDC routes and callbacks.
- [`api/server/controllers/auth/LoginController.js`](../../api/server/controllers/auth/LoginController.js) expects Passport to have populated `req.user` before creating the native login response.
- [`api/server/controllers/auth/oauth.js`](../../api/server/controllers/auth/oauth.js) handles the existing OAuth success path.
- [`api/server/services/AuthService.js`](../../api/server/services/AuthService.js) contains `setAuthTokens()`, which creates or reuses the River session, creates the refresh token, sets the httpOnly cookies, and returns the native JWT response.
- [`packages/data-schemas/src/methods/user.ts`](../../packages/data-schemas/src/methods/user.ts) signs the River JWT with the configured River JWT secret and the existing user claims.
- [`api/server/controllers/AuthController.js`](../../api/server/controllers/AuthController.js) refreshes the River native session from the River refresh cookie. It does not revalidate LEAF foundation state.
- [`api/server/middleware/requireJwtAuth.js`](../../api/server/middleware/requireJwtAuth.js) requires a River JWT or the existing supported authentication path. It does not trust an arbitrary external user header.
- [`client/src/hooks/AuthContext.tsx`](../../client/src/hooks/AuthContext.tsx) consumes the existing `{ token, user }` login response and sets the River Authorization header.

The existing native session is therefore reusable only after River has a verified `req.user`. A reverse proxy cannot safely manufacture that user by injecting an arbitrary header, and it must not receive or copy the River JWT signing secret.

### 2.2 River OIDC path

The existing OpenID/OIDC path uses River's configured strategy and callback. A standards-compliant external Bridge can therefore present itself as the configured OIDC provider, allowing River to continue through its existing callback and native token creation path.

This is an architectural reuse proposal, not a statement that the Bridge exists or that the current deployment has been configured for it.

### 2.3 Tenant context

[`packages/api/src/middleware/preAuthTenant.ts`](../../packages/api/src/middleware/preAuthTenant.ts) supports a controlled `X-Tenant-Id` path when `TRUST_TENANT_HEADER=true`. The middleware validates the header but does not independently discover the tenant from a browser-supplied value.

This existing tenant mechanism must not be extended into a general trusted-user-header mechanism. A browser, model, or unverified proxy must not choose `userId`, `tenantId`, group, or role.

### 2.4 Plugin and MCP boundary

Confirmed plugin paths:

- [`packages/api/src/plugins/deployment.ts`](../../packages/api/src/plugins/deployment.ts) discovers deployment plugins.
- [`packages/api/src/plugins/load.ts`](../../packages/api/src/plugins/load.ts) loads plugin manifests, skills, MCP servers, and hooks.
- [`packages/api/src/plugins/mcp.ts`](../../packages/api/src/plugins/mcp.ts) starts stdio MCP servers with plugin-root and plugin-data environment values.
- [`api/server/services/initializeMCPs.js`](../../api/server/services/initializeMCPs.js) merges plugin MCP servers into the application MCP configuration.
- [`packages/api/src/plugins/hooks.ts`](../../packages/api/src/plugins/hooks.ts) provides Agent execution hooks, not an Express authentication callback.

The current plugin process does not receive the River request's `req.user`, and the current MCP configuration does not provide a user-bound authentication callback. Therefore a plugin-only implementation cannot complete the post-auth `river_chat_user_id` binding.

### 2.5 LEAF Login API

The available LEAF API documentation describes form-based API calls and an opaque `session_token`:

- `/user/login` accepts `app_secret`, `user_email`, and `user_password`.
- `/user/view` validates the opaque session and returns user details.
- `/user/group` returns group membership data.
- `/user/reset-token` returns a new opaque session token.
- `status_code` distinguishes success, authorization failure, and invalid request.

The documented API does not provide a verified OIDC discovery, authorization-code, callback, userinfo, or standard refresh-token contract. The Login Bridge must therefore translate the LEAF login flow into a separate, standards-compliant OIDC facade. It must not pretend that LEAF itself is an OIDC provider.

### 2.6 Access Right evidence boundary

`D:\LIN_RD\LEAF\API\AI MCP\api_mcp.md` is an inventory and source note. It is not a sufficient authorization contract for this proposal. The live Access Right response schema, freshness semantics, error semantics, and group-to-right mapping remain unverified.

The bridge and host adapter must treat Access Right state as `pending` until a separately verified adapter contract exists. No default allow, inferred right, previous snapshot, or catalog membership may be used as authorization evidence.

---

## 3. Option A — external Login Bridge as OIDC facade (recommended)

### 3.1 Boundary

The Login Bridge is a separate trusted service or control-plane component. It owns the LEAF credential exchange and the server-side LEAF session state. River sees only a normal OIDC provider contract.

> Deployment prerequisite, not yet verified: the current River Chat deployment has not been confirmed to support all Bridge requirements, including OIDC discovery, issuer and audience validation, JWKS retrieval/rotation, nonce validation, PKCE behavior, and the registered redirect URI. This proposal must not be read as confirmation that the Bridge can be deployed directly against the current deployment.

```text
Browser
  -> River /oauth/openid
  -> Login Bridge authorization endpoint
  -> Bridge-hosted LEAF login
  -> LEAF Login API (server-to-server)
  -> Bridge short-lived authorization code
  -> River existing OIDC callback
  -> existing River setAuthTokens()
  -> River native session
```

The opaque LEAF token must remain inside the Bridge or a server-side foundation locker. It must not appear in the authorization URL, browser storage, River prompt, MCP arguments, or ordinary logs.

### 3.2 Login flow

1. The user selects the existing River OpenID login entry.
2. River redirects to the configured Bridge authorization endpoint.
3. The Bridge displays its own CSRF-protected LEAF login form.
4. The Bridge calls LEAF `/user/login` server-side.
5. The Bridge validates the returned identity through `/user/view` and reads membership through `/user/group`.
6. The Bridge stores the opaque LEAF token in encrypted server-side state with a bounded expiry and key version.
7. The Bridge creates a short-lived, single-use authorization code bound to client, redirect URI, state/nonce context, and the verified LEAF principal.
8. River exchanges the code through the existing OIDC callback path.
9. River resolves or provisions the River user according to the explicit identity-mapping policy.
10. The existing River OIDC callback completes the existing `setAuthTokens()` path, creates a fresh native session and httpOnly refresh cookie for this login, and follows the existing redirect path. This is not a new Bridge login JSON contract.
11. A post-auth binding adapter records or verifies `leaf_user_id ↔ river_chat_user_id` and attaches the server-side foundation context.

The Access Right state may remain `pending` after login. Authentication success must not be represented as authorization readiness.

### 3.3 Why the post-auth binding adapter is still required

The Bridge knows the verified LEAF principal before River creates or resolves the River user. The Bridge cannot safely invent the final River `_id` before River completes the callback.

The adapter therefore needs a trusted post-auth event or callback containing a verified River identity and the already-verified LEAF principal. A suggested logical input is:

```json
{
  "riverChatUserId": "<verified River user id>",
  "tenantId": "<verified tenant context>",
  "leafPrincipal": {
    "issuer": "<bridge issuer>",
    "subject": "<stable opaque leaf subject>",
    "leafUserId": "<verified LEAF user id>",
    "verifiedAt": "<timestamp>",
    "expiresAt": "<timestamp>"
  }
}
```

This callback must be authenticated server-to-server. It must not accept a client-supplied `riverChatUserId`, `leafUserId`, group, role, or tenant.

### 3.4 River native JWT, refresh, and cookie behavior

Option A deliberately reuses the existing River OAuth callback and `setAuthTokens()` implementation. The Bridge does not:

- sign a River JWT;
- receive `JWT_SECRET` or `JWT_REFRESH_SECRET`;
- create a River refresh cookie;
- replace the River Mongo session;
- return a LEAF token as the River token.

For this Bridge login path, the callback must establish a new native River session. It must not accept or reuse an attacker-controlled refresh cookie, browser session, or pre-existing native session as the source of the authenticated identity. Browser-supplied `userId`, `riverChatUserId`, `leafUserId`, or `tenantId` remains rejected or ignored as an authority input. Whether the existing `setAuthTokens()` behavior needs an additive session-rotation control must be verified before host wiring; this proposal does not claim that verification is complete.

River remains the issuer of the native River session. The Bridge remains the issuer of the OIDC assertion/code used to reach that session.

### 3.5 Logout, expiry, reset, and revoke

The two session domains remain separate:

| Event | River native session | LEAF foundation / Bridge | Required result |
|---|---|---|---|
| River logout | Revoke or destroy River session using existing behavior | Revoke or clear foundation state through an approved adapter | No LEAF capability remains usable from the logged-out River context |
| River refresh | Refresh only River JWT/session | Do not assume LEAF is refreshed | LEAF capability checks still validate foundation state |
| LEAF token expiry | May remain valid until native expiry unless host integration forces logout | Mark expired, delete/disable encrypted token, clear snapshots, revoke scopes | LEAF capabilities deny immediately; no stale authorization |
| LEAF reset-token | Existing River session is not automatically proof of new LEAF state | Replace/revalidate foundation token and snapshots | Old foundation state is invalidated or marked pending |
| LEAF revoke | Existing River session behavior is independent | Mark foundation state revoked and clear usable scopes | LEAF capabilities fail closed |
| Access Right pending | River login may remain valid | No usable access snapshot | Business capability denies with explicit pending status |
| Access Right expired | River login may remain valid | Snapshot is unusable | Capability denies; refresh is required |
| Access Right revoked | River login may remain valid | Snapshot and selected scopes are revoked | Capability denies and audit records the reason |

For immediate River logout on LEAF expiry, a separately approved host session hook is required. The current plugin boundary cannot force River's native session to disappear by itself.

---

## 4. Option B — minimal approved host adapter (fallback)

Option B is the fallback when an external OIDC Bridge is not acceptable or cannot be deployed.

### 4.1 Route and implementation boundary

If Option B is selected, add a separate host-adapter route family, for example:

```text
/api/auth/leaf/bridge/login
/api/auth/leaf/bridge/logout
/api/auth/leaf/bridge/status
```

These are proposed routes only; the existing direct LEAF credential route remains `/api/auth/leaf/login`. The Option B host adapter does not implement the Option A external OIDC facade.

- `/api` remains thin wiring.
- New backend logic belongs in `packages/api` TypeScript.
- Existing `/api/auth/login`, `/api/auth/refresh`, `/api/auth/logout`, and `/oauth/*` behavior remains unchanged.
- No LEAF credential or authorization logic is added to the client.
- The adapter calls a trusted server-side foundation/control-plane contract, not an MCP tool with credentials in arguments.

### 4.2 Flow

1. The client submits LEAF credentials only to the dedicated server-side route.
2. Tenant context is derived from an approved trusted source.
3. The adapter performs LEAF identity bootstrap through the approved foundation/control plane.
4. A verified binding resolver resolves the River user; the client cannot supply the binding.
5. The adapter calls the existing `setAuthTokens()` path for the resolved River user.
6. The client receives the existing River authentication response shape.
7. LEAF capability requests continue through foundation identity, snapshot, scope, and fail-closed checks.

### 4.3 Risks and constraints

Option B creates a River host integration point and must define how the host calls the foundation without breaking the current plugin process boundary. It must not:

- send passwords or opaque tokens through MCP;
- import plugin implementation code directly into core auth without an approved contract;
- create a general-purpose plugin authentication API;
- silently auto-link by email;
- allow `tenantId`, `leafUserId`, or `riverChatUserId` from the browser to control identity.

Option B should be implemented only after a versioned server-to-server adapter contract, error model, and regression test plan are approved.

---

## 5. Identity mapping and tenant authority decisions

This proposal intentionally does not choose the final policy. The following are decisions required before implementation.

### 5.1 Mapping policy options

#### Option M1: pre-provisioned mapping

An operator or approved provisioning process creates the mapping before login. Login succeeds only when the verified LEAF principal maps to exactly one River user in exactly one permitted tenant context.

Advantages:

- smaller account-takeover surface;
- no silent account creation;
- explicit tenant ownership;
- easier rollback and audit.

Blocking conditions:

- missing mapping;
- multiple mappings;
- tenant mismatch;
- changed issuer or subject;
- disabled River user.

#### Option M2: controlled provisioning

The Bridge or host adapter may create a River user only under an explicitly approved provisioning policy with deterministic tenant assignment, unique external identity, and auditable ownership.

Required decisions include:

- who is allowed to provision;
- whether email is merely an attribute or part of a verified mapping;
- which provider/external identity fields are used;
- how collisions are handled;
- how deprovisioning works;
- whether provisioning is synchronous or requires approval.

No implementation may infer this policy from existing fields alone.

### 5.2 Tenant authority rules

- The browser is not a tenant authority.
- The model is not a tenant authority.
- A caller-supplied `tenantId` is not trusted.
- An arbitrary `X-Tenant-Id` header is not trusted.
- A LEAF group is not automatically a River tenant.
- LEAF group membership is not proof of tenant ownership.
- Tenant must come from an approved deployment context, verified Bridge claim, or explicit authoritative mapping.
- A tenant mismatch must fail closed before a binding or session is accepted.

---

## 6. Versioned Bridge contract v1 draft

This is a contract draft, not a production schema. It contains sanitized claims only and must never contain an LEAF password or opaque LEAF token.

### 6.1 Issuer and protocol requirements

The Bridge must provide a standard OIDC facade with:

- HTTPS endpoints;
- issuer discovery;
- authorization endpoint;
- token endpoint;
- JWKS endpoint;
- userinfo endpoint only if required by the River strategy;
- registered redirect URI validation;
- authorization code expiry and single use;
- state and nonce binding;
- PKCE where supported by the existing River client configuration;
- issuer and audience validation;
- key rotation with an overlap policy.

### 6.2 Sanitized principal claims

Suggested `leaf-login-bridge.v1` claims:

```json
{
  "iss": "https://<approved-bridge-origin>",
  "sub": "<stable-opaque-leaf-principal>",
  "aud": "<registered-river-client>",
  "iat": 0,
  "exp": 0,
  "nonce": "<oidc-bound-value>",
  "leaf_user_id": "<verified-leaf-user-id>",
  "email": "<verified-email-attribute>",
  "name": "<verified-display-name>",
  "tenant_id": "<only-if-authoritative-and-approved>",
  "bridge_contract": "leaf-login-bridge.v1",
  "leaf_verified_at": "<timestamp>"
}
```

Claim rules:

- `sub` must be stable, opaque, and issuer-scoped.
- `leaf_user_id` may be included only when verified by the Bridge and accepted by the host mapping policy.
- `tenant_id` must not be included merely because a browser requested it or because a LEAF group exists.
- Group, role, module, document, and action rights are not login claims. They belong to the foundation/access contract.
- No password, `app_secret`, opaque `session_token`, refresh token, private key, or River signing secret may appear in claims.
- Claims are evidence of Bridge authentication, not an Access Right grant.

### 6.3 Post-auth binding input

The host binding adapter should accept only a server-authenticated message containing:

```json
{
  "contract": "leaf-login-binding.v1",
  "river_chat_user_id": "<resolved-by-River>",
  "tenant_id": "<resolved-by-trusted-host-context>",
  "leaf_issuer": "<verified-bridge-issuer>",
  "leaf_subject": "<verified-opaque-sub>",
  "leaf_user_id": "<verified-leaf-id>",
  "verified_at": "<timestamp>",
  "expires_at": "<timestamp>",
  "request_id": "<correlation-id>"
}
```

The adapter must reject missing, ambiguous, expired, issuer-mismatched, tenant-mismatched, or duplicate-conflicting mappings.

### 6.4 Error and status model

The external contract should expose stable statuses without leaking credentials or internal secrets:

| Code | Meaning | Required behavior |
|---|---|---|
| `LEAF_AUTHORIZATION_FAILED` | LEAF rejected the credential or session | Deny; do not create binding or native session |
| `LEAF_IDENTITY_UNVERIFIED` | `/user/view` or identity validation did not complete | Deny; foundation remains pending |
| `LEAF_MEMBERSHIP_UNVERIFIED` | group membership was unavailable or malformed | Deny affected capability; do not fabricate membership |
| `BINDING_REQUIRED` | no approved mapping exists | Deny until policy resolves mapping |
| `BINDING_CONFLICT` | more than one or inconsistent mapping exists | Deny and require review |
| `TENANT_MISMATCH` | verified identity and tenant context disagree | Deny and audit |
| `ACCESS_PENDING` | identity exists but Access Right snapshot is not ready | River auth may remain valid; LEAF capability denies |
| `ACCESS_EXPIRED` | snapshot freshness is no longer valid | Deny until verified refresh |
| `ACCESS_REVOKED` | foundation revoked the usable scope | Deny and clear selected scope |
| `SESSION_EXPIRED` | LEAF foundation session expired | Clear token/snapshot/scope and deny LEAF capability |
| `BRIDGE_CODE_REPLAYED` | authorization code was reused | Deny and audit security event |
| `BRIDGE_ASSERTION_INVALID` | issuer, audience, nonce, signature, or expiry failed | Deny and do not bind |
| `BRIDGE_UNAVAILABLE` | Bridge dependency unavailable | No default allow; return blocked status |
| `ACCESS_SOURCE_NOT_CONFIGURED` | verified Access Right source is absent | Keep pending; deny capability |

No error may be converted into a successful login with a warning. Authentication, binding, and authorization state must remain explicit.

---

## 7. Threat model and controls

| Threat | Control | Failure behavior |
|---|---|---|
| CSRF on Bridge login or callback | CSRF token, SameSite policy, state validation, redirect URI allowlist | Reject request; do not issue code |
| Authorization-code replay | Short expiry, single-use store, client/redirect binding | `BRIDGE_CODE_REPLAYED`; audit |
| Nonce or state substitution | Bind nonce/state to the browser login transaction and verify at callback | Reject assertion |
| PKCE downgrade or mismatch | Require configured PKCE behavior where supported; verify code challenge | Reject exchange |
| Credential leakage | Server-side form submission; redaction in logs; no prompt/MCP/browser storage | Block any path exposing credential |
| LEAF opaque-token leakage | Encrypted locker only; no URL, cookie, prompt, MCP argument, or ordinary log | Revoke/clear compromised state |
| Cross-tenant binding | Trusted tenant authority; exact mapping; reject mismatch | `TENANT_MISMATCH` |
| Email-only account takeover | Explicit M1/M2 mapping policy; no implicit email link | `BINDING_REQUIRED` or `BINDING_CONFLICT` |
| Forged River JWT | River alone owns JWT signing; Bridge never receives signing secret | Reject non-River token |
| Forged principal header | Do not trust arbitrary user headers; authenticate server-to-server adapter | Reject request |
| Model-selected group/role | Group/scope comes from foundation and authoritative selection rules | Deny invalid scope |
| Access Right default allow | `pending`, missing, malformed, stale, or failed snapshot denies | Fail closed |
| Rate abuse and credential stuffing | Login rate limiter, Bridge rate limiter, bounded retries, audit | Reject and throttle |
| Replay of binding callback | Request ID, expiry, authenticated channel, idempotent exact-match handling | Reject conflict/replay |
| Key rotation failure | JWKS validation and documented overlap; no silent fallback | Reject assertion |
| Log correlation leakage | Use request IDs; redact passwords, tokens, codes, claims not needed for audit | Blocked if redaction cannot be guaranteed |
| Logout desynchronization | Explicit logout contract and foundation revoke/clear step | LEAF capability remains denied until state is cleared |

The Bridge must not be placed in front of River as a generic header injector. A reverse proxy may route traffic, but it is not automatically a trusted River identity issuer.

---

## 8. Session and authorization state machine

```text
NO_LEAF_SESSION
    -> LEAF_IDENTITY_VERIFIED
    -> RIVER_BINDING_VERIFIED
    -> RIVER_NATIVE_SESSION
    -> ACCESS_PENDING
    -> ACCESS_READY
    -> ACTIVE_SCOPE

Any of the following transitions to a denied foundation state:

LEAF token expiry/reset/revoke
Access Right refresh failure
Malformed or stale snapshot
Tenant mismatch
Binding conflict
Scope expiry or revocation
Bridge assertion failure
```

Rules:

- `RIVER_NATIVE_SESSION` does not imply `ACCESS_READY`.
- `ACCESS_PENDING` does not grant any LEAF business capability.
- `ACCESS_READY` does not grant a scope unless the selected scope is explicitly validated.
- A stale, partial, malformed, or unavailable snapshot cannot be reused as current authorization evidence.
- River refresh does not silently promote LEAF state.
- LEAF session expiry clears or invalidates encrypted token state, snapshots, and selected scopes according to the foundation contract.

---

## 9. Acceptance and integration test matrix

The following tests are required before production login integration. They are acceptance requirements, not evidence that the tests already exist.

### Bridge protocol tests

| Scenario | Expected result |
|---|---|
| OIDC discovery and JWKS | Contract is reachable and issuer/audience are exact |
| Valid LEAF login | One short-lived code; no credential/token leakage |
| Invalid LEAF credential | Explicit authentication failure; no code; no River session |
| LEAF `/user/view` failure | Identity unverified; no binding |
| LEAF group response malformed | Membership unverified; no fabricated group |
| Code replay | Rejected and audited |
| Expired code | Rejected |
| Wrong redirect URI/client | Rejected |
| Wrong state/nonce/PKCE | Rejected |
| Invalid signature/issuer/audience | Rejected |
| Key rotation overlap | Only configured valid keys accepted |
| Rate limit exceeded | Throttled/rejected without leaking credential status |

### River integration tests

| Scenario | Expected result |
|---|---|
| Bridge callback resolves an approved mapping | Existing River native JWT/session/refresh cookie path is used |
| Missing mapping | `BINDING_REQUIRED`; no silent email link |
| Conflicting mapping | `BINDING_CONFLICT`; no native session for that flow |
| Tenant mismatch | `TENANT_MISMATCH`; no binding |
| Session fixation attempt | Callback creates a fresh native session; attacker-controlled refresh cookie/session and browser-supplied user/tenant values cannot select identity |
| Existing local login | Behavior unchanged |
| Existing non-LEAF OAuth provider | Behavior unchanged |
| `/api/auth/refresh` | Refreshes River only; does not imply LEAF authorization |
| `/api/auth/logout` | Existing River logout remains valid; foundation cleanup follows the approved contract |
| Native River JWT signed by Bridge | Must be impossible without River signing secret |

### Foundation and Access Right tests

| Scenario | Expected result |
|---|---|
| Access status pending | River auth may exist; LEAF capability denied |
| Access source unavailable | Pending/blocked; no default allow |
| Access response malformed | Snapshot rejected and previous unusable state is not treated as current |
| Partial group refresh | Atomic fail-closed behavior according to foundation contract |
| Expired LEAF token | Token/snapshot/scope invalidated; capability denied |
| LEAF reset-token | Old foundation state cannot authorize a later call |
| Revoked scope | Capability denied and audit written without secrets |
| Multi-group selection | Only explicitly selected and verified groups are in scope |
| Group-specific right | Right from one group is not reused for another group |
| Model-supplied group or role | Ignored as authority or rejected |

### Security and regression tests

- No password, `app_secret`, opaque token, code, private key, or River signing secret appears in browser storage, prompt, MCP arguments, normal logs, or error payloads.
- OIDC callback session fixation is rejected: the callback creates a fresh native session and does not accept an attacker-controlled refresh cookie/session or browser-supplied user/tenant as identity.
- Cross-tenant identity cannot be bound by changing a client field or header.
- Existing auth route tests remain green.
- Login failure never returns a successful native session response.
- Access failure never returns `allow` or an equivalent success status.
- Logout and expiry behavior is observable through sanitized audit events.

---

## 10. Minimal required host diff

The exact implementation diff is not approved. The minimum expected host-side change, if Option A is selected, is:

1. Configure a trusted Bridge issuer in the existing River OIDC integration.
2. Add one authenticated post-auth binding callback or equivalent host adapter hook.
3. Reuse the existing `setAuthTokens()` path; do not create a second JWT/session implementation.
4. Add a foundation status/capability gate for LEAF operations.
5. Add explicit logout/expiry cleanup integration if immediate synchronization is required.
6. Add focused integration and regression tests.

If Option B is selected instead:

1. Add a dedicated `/api/auth/leaf/*` route family.
2. Put logic in `packages/api` TypeScript and keep `/api` wiring thin.
3. Define a versioned, authenticated server-to-server foundation contract.
4. Reuse `setAuthTokens()` and existing River cookie/session behavior.
5. Leave existing local login and OAuth routes unchanged.
6. Add the same binding, tenant, lifecycle, security, and regression tests.

No implementation should modify `requireJwtAuth` to trust arbitrary headers, copy River signing secrets, or expose the plugin's opaque token through MCP.

---

## 11. Rollback and upgrade plan

### Rollback

- Disable the Bridge issuer or the dedicated LEAF adapter feature flag.
- Revoke Bridge authorization codes and active Bridge sessions.
- Revoke or clear foundation-owned encrypted LEAF session state, snapshots, and scopes for affected users.
- Remove only the foundation-owned binding records if the binding was created by the approved feature.
- Restore prior River MCP/auth configuration.
- Keep existing River users, conversations, Memory, Projects, and unrelated sessions intact.
- Do not reset, clean, or overwrite unrelated working-tree changes.

### Upgrade compatibility

- Keep the Bridge contract versioned; reject unknown major versions.
- Maintain issuer, audience, subject, and tenant mapping compatibility during key rotation.
- Treat LEAF API changes as Bridge/control-plane changes where possible.
- Keep River native session creation on the existing host path.
- Add migration tests for every change to identity mapping or tenant authority.
- Never silently reinterpret an old claim or map an unknown group/tenant to a default.
- If a contract cannot be verified after upgrade, fail closed and keep Access status pending.

---

## 12. Explicit blockers and decisions required

Implementation is blocked until the following are decided and recorded:

1. Identity mapping policy: pre-provisioned mapping or controlled provisioning.
2. Authoritative tenant source and conflict behavior.
3. Whether the Bridge may maintain the LEAF foundation locker or must call a separate control plane.
4. The authenticated post-auth binding callback mechanism.
5. Whether LEAF expiry only denies LEAF capability or also forces River native logout.
6. The verified Access Right response schema and freshness/revocation contract.
7. OIDC client capabilities currently enabled in the River deployment, including discovery, nonce, and PKCE behavior.
8. Audit retention and redaction requirements for Bridge, host, and foundation events.
9. Production deployment boundary, TLS termination, rate limiting, and secret ownership.

Until these blockers are resolved:

- no additional production route for the Option B host adapter should be added before its blockers are resolved; the existing direct LEAF login route is not evidence that the proposed adapter is deployed;
- no live Access Right schema should be invented;
- no browser or MCP token exchange should be introduced;
- no existing River authentication behavior should be changed.

---

## 13. Recommendation and implementation slices

The recommended implementation sequence is:

1. Approve the identity and tenant mapping policy.
2. Define and review `leaf-login-bridge.v1` and `leaf-login-binding.v1`.
3. Build an isolated reversible Bridge prototype against a test River OIDC configuration.
4. Verify code, nonce, state, PKCE, issuer, audience, key rotation, rate limit, and redaction behavior.
5. Define the post-auth binding adapter and Access status gate without exposing business MCP tools.
6. Add integration tests before production host wiring.
7. Implement the smallest approved Option A host callback; choose Option B only if Option A is rejected.
8. Run rollback and upgrade drills before enabling the feature for real users.

The Phase 0A plugin-first foundation remains valid for identity and access state. The missing capability is the trusted handoff from a completed River authentication callback to the foundation binding. That handoff must be implemented as a narrowly scoped, explicitly approved host/control-plane contract rather than as a generic plugin auth feature or an MCP login tool.
