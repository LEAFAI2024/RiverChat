# Fixed Special Agent conversations

Staff Agent and Operating Agent use the existing native agent catalog and role-based resource grants. They do not define additional tools or models. Marketplace and pinned entries open a server-resolved fixed conversation.

```mermaid
sequenceDiagram
  participant UI as Marketplace / pinned agent
  participant API as Authenticated resolve route
  participant ACL as Scoped role + Agent VIEW
  participant SQL as LEAF conversation bindings
  participant Native as Native conversation store
  UI->>API: Agent ID + selected Group scope
  API->>ACL: Same access contract as generation
  API->>SQL: Find user + agent + scope binding
  opt First use
    API->>SQL: Capture authorized immutable Group scope
    API->>Native: Save with platform model spec + agent identity
    API->>Native: Verify saved ID and owner
    API->>SQL: Atomic claim; retain first winner
  end
  API->>ACL: Recheck access
  API->>SQL: Recheck current Group access and binding
  API-->>UI: Fixed conversation ID
  UI->>Native: Load and navigate only if session and scope remain current
```

## Invariants

- Agent identity, platform model specification and conversation scope are separate. Generation restores the saved agent from the server-side binding; a browser-supplied agent ID cannot override model policy.
- Binding key: tenant, authenticated native user, saved Agent ID, normalized complete Group scope. Selecting a different Group changes the conversation, not the agent. Returning to the original Group reopens the original history.
- Opening and executing an agent share the request-scoped role reader and native Agent resource authorization. Knowing an ID does not grant access.
- Shared capabilities come from the platform-generated base agent. Specialist instructions supply the role. Saved delegation graphs are rejected until managed delegation is supported.
- Concurrent creation retains the first committed winner. Only a known losing candidate may be removed. An ambiguous publication failure never triggers deletion of a potentially published conversation.
- A truthy native persistence error is not success. Expected saved ID and ownership are verified before publishing a binding.
- Master and fixed Special conversations reject ordinary archive and deletion operations. Ordinary LEAF chats retain archive support; unscoped bulk operations remain denied. This does not introduce a retention/deletion policy for administrators.
- Session revocation, changed Group selection, a newer assistant selection or leaving the route cancels pending frontend navigation. Fixed conversations retain normal message pagination; no full-history model injection or separate memory store is introduced.

## Presentation

Pinned assistants appear above Projects. Missing agent avatars use existing face artwork: Staff is happy, Operating is playful, Master remains neutral. An existing uploaded avatar takes precedence. End-user avatar customization and Marketplace commercial details remain subsequent work.

## Validation and rollout

Focused backend coverage includes managed model ownership, unauthorized/revoked access, scope separation, first-winner claims, persistence failures, deletion and archive protection. Frontend coverage includes fixed entry, cancelled navigation, marketplace entry, Master menu and default avatar differences.

The new `leaf_foundation.personal_agent_chats` table is created through the existing transactional bootstrap. No conversation migration, destructive data cleanup or automatic enrollment of every employee is performed. Staff/Operating remain governed by native catalog grants and user selection.

BB2 owns integration and deployment. A committed candidate is not a deployed version. Live employee-account acceptance must cover both agents, two successive messages, reopen, Group A → B → A, restored original history, shared-tool authorization and Master regression. Retain the previous image for rollback; the additive binding table may remain when rolling code back.

### Candidate verification, 2026-11-08

- Backend: six focused suites, 118 passed, one pre-existing skipped case. Includes runtime, model policy, fixed-conversation route/store and archive guards.
- Frontend: six focused suites, 78 passed. Includes fixed-entry cancellation, Marketplace, sidebar, Master menu, avatar rendering and managed-model turn construction.
- Provider typecheck and builds of provider, API and frontend passed. Scoped ESLint and import sorting passed.
- Full API/client typechecks were executed and remain non-green in unchanged modules (Email, Contacts, handoff, schedules and cross-workspace path aliases, among others). The final logs contain no errors in this batch's changed modules. This is not a clean full-repository typecheck.
- Lighthouse: Windows shell/preload path quoting fixed in the Lighthouse configuration. The isolated harness then starts but global setup cannot find its `Sign up` link, including with isolated domain and native-login flags supplied. No performance result was obtained. Its failure must not be counted as a passing gate or as proof of an application performance regression. Keep formal release pending this verification; a coordinator-managed isolated candidate can be used to diagnose and run actual acceptance without replacing the working service.
- Evidence logs are under `D:/LIN_RD/_tmp/k-special-*`; disposable frontend output is outside the repository at `D:/LIN_RD/_tmp/LibreChat/k-special-fixed/frontend-dist-final`.
- Exact-head review of the first candidate found a reload-before-Group-switch race. The follow-up awaits the original conversation identity before selecting a destination; failed or mismatched identity reads do not imply Master. Three focused frontend suites passed 23 tests for this change. The initial `origin/dev` scan included 2,219 historical changed files and was explicitly stopped; scoped checks must not be reported as that full scan passing.
