# Independent WhatsApp number, company, project, and user registries

## Why

The current proposal treats WhatsApp numbers mainly as company lines assigned beneath a project. That does not match the confirmed business model: a number can be reused across projects, associated with different companies, and assigned to a different current user over time. Projects come from the PMS/LEAF API and need a durable local directory for administration. Staff turnover must not change number identity or move its history. The ordinary user's Settings page also exposes controls that belong to system administration.

## Product decision — corrected 2026-10-24

The system has four core business directories plus independent integration resource registries:

1. **WhatsApp Number** — a durable number/line registry entry with its own stable ID, verified WhatsApp identity and generation, provider connection, history, and number-level receive/summary/time-zone policy.
2. **Company** — a separately registered company with its own stable ID and editable official name.
3. **Project** — a project synchronized from the PMS/LEAF API and persisted as a local source mirror. Its LEAF Group ID is the stable project key; WhatsApp administration does not create or rename source projects.
4. **User** — an existing system user, shown with synchronized Project memberships and User Role. The administration view uses the canonical system user identity; it does not create a second login/user record.

These entities are not nested ownership records. Optional relationship records connect Company↔resource, Project↔resource, and User↔resource by IDs; synchronized membership connects User↔LEAF Project; an administrator-managed current-use assignment connects User↔WhatsApp Number and retains reassignment history. These links may be many-to-many. One User may have multiple Numbers, and one Number may be linked to multiple Projects. The WhatsApp current-use assignment identifies the staff member responsible for pairing/handset use; it does not make that User the owner of its session, policy, archive, or analysis. Relationships do not themselves grant access or establish a default policy. An administrator edits relationships and assignments in system administration. A Project detail workflow may select resources for each integration. A Number's display label is distinct from the Company's official name.

## Project context across integrations

The selected PMS/LEAF Group ID is the user's integration context switch. It is distinct from LibreChat chat Projects and their `projectId`. When a User changes LEAF Project, the app resolves the Email account(s), Calendar(s), Document resource(s), and WhatsApp Number(s) through explicitly configured links for that Project. For example, Project A may link to Company A and resolve Company A's Email/Calendar resources, while Project B links to Company B and resolves different resources. WhatsApp Numbers are linked directly to Projects independently of the Company link: the Projects may use different Numbers, or the same Number may be linked to both. Users do not choose arbitrary provider accounts from personal settings; system administrators configure the relationship path and policy.

Email, Calendar, Document, and WhatsApp resources each have independent internal IDs, provider identity/auth references, and source data. Project, Company, and User relationships are optional many-to-many links. For each integration, the administrator explicitly configures whether Project resolution follows a Project→Company→resource link or a direct Project→resource link. WhatsApp Number resolution uses the direct Project↔Number link and remains independent of Project↔Company. Missing or ambiguous mappings fail closed; the app must not infer a path from names or choose a user's arbitrary account. A link is not ownership or access by itself. Do not infer Document ownership, which remains a separate product decision. Project switching selects configured integration context; it never copies, transfers, or silently falls back to a resource from the previous Project. UI, backend APIs, and MCP operations must receive the selected LEAF Group context from trusted server-side state and enforce the tenant's configured access policy plus User Role actions. A single global provider URL/iframe does not satisfy per-Project account switching.

## What Changes

- Add or adapt independent Company and WhatsApp Number registries; persist a local Project directory from verified PMS/LEAF sync results; use the canonical system User directory and synchronized Project membership. Persist audited Project↔Company, Project↔Number, and current User↔Number relationships. Do not represent Company as a LEAF tenant, treat a Number as owned by a Project/user/admin, or create a duplicate Number record for each Project.
- Store each synchronized Project by tenant and LEAF Group ID, including its source name, last successful observation/sync time, and active/stale/removed state when the source provides authoritative evidence. Project sync is idempotent. A user-scoped membership response may add/update a Project but cannot by itself mark other Projects removed. Never hard-delete a Project with saved WhatsApp relationships because it was absent from one user's response.
- Keep verified identity generations, the provider session, the conversation archive, and the effective receive/daily-summary/time-zone policy on the Number. Re-linking a Number changes relationship facts that a tenant policy may use; it does not automatically grant/revoke access or move, copy, reset, or partition that Number's history.
- Build actual system-administration list and edit flows: Company list/name editing; Number list/registration/identity/policy/status and current user assignment; persisted PMS/LEAF Project list/details with source sync status, Company and Number linking; and a User list with their Projects, role, and current Number assignments. Support several Numbers in one Project and reuse of a Number across Projects. Keep old test labels from being presented as official Company names.
- Keep independent provider resource registries and optional Company/User/LEAF Project-to-resource links for Email, Calendar, Documents, and WhatsApp. On LEAF Project switch, resolve each integration from the selected Group's saved links and enforce the same configured tenant policy in UI, backend APIs, and MCP calls. Deliver non-WhatsApp providers through their owning integration batches; this WhatsApp batch must not claim that a global URL or iframe implements the cross-Project context contract.
- Always require the WhatsApp capability granted to the user's User Role. Each tenant explicitly configures which additional relationships or membership facts authorize each data action; do not assume Project membership plus Project↔Number link as a universal policy. An unset or ambiguous access policy fails closed. The administrator-managed current User↔Number assignment determines who may perform a pairing step; it does not transfer data ownership. A role grants capability but does not allow policy changes. System administrators manage Number registration, optional relationships, access policy, receive/summary/time-zone policy, user assignment, and audit history.
- Keep the ordinary WhatsApp page small: show the Number(s) allowed by the tenant's configured access policy and connection state, allow a QR scan only when pairing is needed, the current User↔Number assignment matches, and the user's role permits it, and retain necessary chat work. Do not expose personal-account selection or user-controlled receiver, summary, time-zone, access, or company-number policy.
- Enforce relationship, role, policy, and tenant checks in APIs and data access. Client-side hiding is not authorization. Pairing is serialized per Number and provider identity must match the intended verified Number before activation.
- Preserve historical records under the Number identity through staff turnover and relationship changes. Inventory and explicitly map existing Company/Number/Project data before migration; never infer official Company identity from a display label or fabricate missing relationships.

## Shared-number behavior and trade-off

A Number linked to multiple Projects is still one WhatsApp identity, one provider session, one receiver policy, and one archive. Project links do not create project-specific copies. Each tenant configures which authorized users can reach the archive and whether/how message history is visible in each Project context; the link itself is not an access grant. Cross-Project search/history visibility must be configured or separately confirmed, and this proposal does not default to either full sharing or isolation. Project-specific history partitioning requires a verified source-attribution rule.

## Scope Boundaries

- Email, Documents, Calendar, and WhatsApp are independent integration/resource registries. This WhatsApp proposal does not decide or infer ownership of Documents or attach resources to Company, Project, or User by default. Cross-integration links and authorization remain separately configurable; document ownership requires its own product decision.
- This proposal does not authorize automatic WhatsApp replies, message-selection handoff to AI, automatic Task creation, or sending from a different number.
- It does not add a WhatsApp-to-Task/Work Order source link or case-reassignment workflow. AI/Task handoff, case ownership, and cross-system provenance require a separate product and source-contract proposal.
- Analysis continuity is required, but this proposal does not select a model, prompt, report format, or schedule. Analysis must be incremental over new/changed source records and active unresolved work; it must not resend the complete historical archive on every run.
- Project synchronization continues to use the PMS/LEAF source and Group ID. Persist the synchronized directory locally; Company and Number registration/linking are not Project creation. Missing projects from a partial/user-scoped sync are not deletions.
- Disconnecting a phone stops live capture; it does not stop analysis or backup of data already persisted. New live messages cannot be captured while the provider session is disconnected.
- Existing WhatsApp records must not be deleted as part of identity migration, relationship edits, or employee offboarding.
- A provider session is a Number-level resource. Pairing attempts for one Number must be serialized and tied to its approved identity generation.
- No real-account pairing, production send, production migration, service restart, or deployment is implied by this proposal.

## Impact

- Independent registry and relationship contracts, policy, audit, and authorization under `packages/api/src/leaf/whatsapp-company-lines`; PostgreSQL schema and access queries.
- Number identity, provider connection, receiver, summary, account resolution, and HTTP policy enforcement under `packages/api/src/leaf/whatsapp`.
- Shared API contracts, services, and query/cache keys under `packages/data-provider` and `client/src/data-provider/Leaf`.
- System-administration Company, Number, User, and synchronized Project list/detail/editor flows in `infrastructure/admin-panel`, built against the matching API version.
- Role-gated, minimal user pairing/status and authorized chat operations in `client/src/components/Nav/Settings/Connections.tsx` and `client/src/components/Leaf/WhatsApp`.
- Non-destructive inventory, explicit relationship mapping, backup/restore, and rollback evidence for existing data.

## Delivery State

This is a corrected target model, not a statement that the full workflow is implemented. The reviewed source baseline `c33fcb97a48291138d20710bda89734d0925f7f9` has a tenant-scoped Number/line registry, identity generations, line-level policy storage, Project/LEAF Group-to-line associations, grants, audit events, inventory, and analysis/backup primitives. The current uncommitted working tree adds a local Project mirror populated only from verified user-membership responses, an independent Company registry and ID-based Company/Project/Number relationship APIs, direct audited User↔Number assignments, and corresponding Company/Project/User/Number screens in the paired admin patch. The Project list still reflects observed membership sync and is not a complete PMS/LEAF directory. Runtime access still applies a fixed Project-membership/Number-link rule; the tenant-configurable access-policy editor and enforcement described above are not implemented. Existing checked items in `tasks.md` are evidence for earlier scoped work; they do not complete this corrected entity model.

No migration of live data, WhatsApp pairing, production send, or production deployment is claimed. Existing ownership and source mappings remain subject to inventory and verification.
