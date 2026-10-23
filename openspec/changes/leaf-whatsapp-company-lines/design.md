# Design: independent WhatsApp Number, Company, Project, and User registries

## Objective

Represent WhatsApp Numbers, Companies, PMS/LEAF Projects, system Users, and connected integration resources as separate entities. The selected Project is the user's work context: changing Project resolves the Email accounts, Calendars, Documents, and WhatsApp Numbers configured for that Project. Administrators may link independent resource IDs to Projects and Companies; links do not establish ownership, access, retention, or policy by themselves. A link change can affect access only when a configured tenant policy uses that link as an input. Link changes never reassign or duplicate a resource's identity or source data.

## Authoritative model correction — 2026-10-24

This section supersedes the earlier design assumption that a company line is created beneath a Project or assigned to a staff owner. The confirmed model has four core directories plus independent provider resource registries:

| Entity | Identity and source | Stable identity/state |
| --- | --- | --- |
| WhatsApp Number | Stable internal Number/line ID; verified WhatsApp identity and generation | Provider session, one conversation archive, effective receive/summary/time-zone policy, and Number lifecycle |
| Company | Stable Company ID; administrator-maintained official name | Company registry fields and relationship history |
| Project | LEAF Group ID from PMS/LEAF API, persisted locally on sync | Source Project metadata, source sync state, and source membership references; not a WhatsApp-created record |
| User | Canonical system user ID from the existing identity/auth directory | Existing account identity, User Role, and source-synchronized Project memberships; not a duplicate WhatsApp login |
| Email / Calendar / Document resource | Provider-specific stable resource ID and connection identity | Its own integration connection and source data; Documents ownership is unresolved and is not inferred here |

Persist separate, optional ID-based Company↔Number, Project↔Company, Project↔Number, and Company/User/Project↔integration-resource relationships. Keep the administrator-managed current User↔Number assignment as a separate pairing/use record, with at most one current assigned User per Number and audited reassignment history. Email, Calendar, Document, and WhatsApp resources retain their own stable provider identities. Company/User/Project↔resource links are configurable many-to-many relationships; they do not themselves grant access, transfer ownership, or select a policy. User↔Project membership is sourced from PMS/LEAF and displayed from the synced identity data. A Number can be linked to multiple Companies and Projects, and a User can be assigned multiple Numbers. The current-use assignment identifies the staff member for pairing/use under policy and is not Number ownership. Project rows are read-only as to their source IDs/names. WhatsApp administration does not create or rename source Projects or duplicate canonical system Users.

Persist every verified Project sync result locally by `(tenant_id, group_id)`, including source display name and last successful sync/observation time. A successful complete directory sync can reconcile removed Projects; an individual User's membership response is partial by nature and may only upsert the Projects it contains. It must never mark all other Projects as deleted. Retain removed/stale Project rows and their relationship/audit history; prevent new use according to an explicit source-state policy rather than cascading deletes. Idempotent re-sync of unchanged source data does not create duplicate Project rows or relationship records.

The selected Project is a context selector, not an owner record. A Project may link different Email, Calendar, or Document resources from another Project; WhatsApp Numbers may be reused across Projects or differ by Project. Each integration resource keeps its own stable identity and source data. Switching Project changes which configured resources the UI resolves; it does not copy data, inherit the previous Project's resources, or make the Project/Company/User the resource owner. Each resource is available only when the tenant access policy and User Role authorize it. If a resource is unconfigured or access cannot be resolved, show its empty/not-configured state and do not fall back to another Project's resource.

Do not infer that a Number is owned by a Company, Project, administrator, or user. Do not make a Company's official name from a Number label such as “Company WhatsApp live test.” The Number can have its own optional operational label.

The effective capture/summary/time-zone policy and conversation history are Number-scoped. If one Number is linked to several Projects, those Projects refer to the same session, policy, and full archive. User Role is the capability gate. Each tenant must explicitly configure how its Users, Projects, Companies, Numbers, memberships, and current Number assignments combine to authorize each action. No relationship or membership is a product-wide access default. If no applicable policy is configured or its inputs are unresolved, ordinary data access and pairing fail closed. Project links are not message partitions; a configured policy may expose the same Number archive through multiple Projects, while a future per-Project archive view would require a separately specified source-attribution rule.

User Role grants capability to use WhatsApp and, where configured, request pairing; it does not select a Number or authorize policy edits. An administrator-managed current User↔Number assignment identifies who may pair that Number. Ordinary users see only Numbers authorized by their User Role and the tenant's configured access policy, with concise status and a short-lived QR only when pairing is needed and the pairing action is allowed; no personal account or policy selector is part of the ordinary workflow. System administrators maintain registries, optional relationships, assignments, access policy, pairing administration, and effective Number policy.

The logical entity/relationship contracts above are product requirements. Exact table names and migrations must be reconciled against the current PostgreSQL schema before implementation; do not disguise an existing `line_id` or tenant ID as a Company ID, duplicate the canonical User directory, or treat a User membership list as a complete Project directory.

## Confirmed Current State

- `WhatsAppOwner` and `WhatsAppBinding` include `tenantId` and `riverUserId`; the binding also includes a generated `accountId` and a local source-store path. The binding contract currently has no verified phone-number field.
- Connection creation generates an account UUID and store path under that UUID. Disconnect stops the receiver but does not reset the account store.
- `leaf_whatsapp.accounts`, `chats`, and `messages` include `tenant_id`, `river_user_id`, and `account_id` in their keys and relationships.
- Daily summary preferences and results also use tenant, RiverChat user, and account scope. Contacts are read from the selected account's source store.
- The existing Personal WhatsApp proposal explicitly describes personal user ownership. This new proposal changes the target model for company-managed lines; it does not silently rewrite that existing proposal or claim its current records have been migrated.
- The reviewed company-line source baseline has `lines` keyed by `(tenant_id, line_id)`, identity generations, `line_policies` keyed by `(tenant_id, line_id)`, `project_lines` keyed by `(tenant_id, group_id, line_id)`, `line_grants`, and project-line audit events. This permits the same line ID to be linked to multiple LEAF Groups. It does not provide the target's independent Company registry and all explicit Company↔Number, Project↔Company, and Project↔Number relationship management flows.
- The user confirmed that Project is a LEAF Group ID synchronized from the PMS/LEAF API. Current, non-revoked `leaf_foundation.memberships` rows persist user-scoped Group IDs and names, but they are not an independent, complete Project catalogue. Add a tenant-scoped Project mirror populated by trusted source sync; do not infer deletion from absence in one User's membership response. Project associations use the stable Group ID, not its display name. User Role is a capability check; tenant-configured policy determines which associations or membership facts are required for a data action. Unconfigured or unresolved policy fails closed. The target also needs a separate admin-maintained User↔Number current-use assignment with reassignment history; it must not become data ownership.
- `LEAF_WHATSAPP` already has role permission bits. The ordinary settings page and legacy provider paths contain user/account-oriented behavior that must be reconciled with the Number-owned workflow. Existing line-policy storage is not by itself proof that administrator APIs, receiver reconciliation, summaries, and the UI consistently enforce it.
- The existing `client/src/components/Leaf/Nextcloud/Workspace.tsx` loads deployment-wide `interface.nextcloud.emailUrl` or `filesUrl` values into an iframe; it has no LEAF Project resource lookup. The Email connection settings target one per-user MCP server named `email`, not a Project-resolved provider account. No LEAF Group-scoped resource resolver or Project context passed to those MCP operations was found in this review; Calendar account switching has not been established. LibreChat chat-Project context (`chatProjectContext.projectId`) is a separate identifier from the PMS/LEAF Group ID and must not be reused as if it were the same Project.
- The existing `client/src/components/Leaf/GroupSwitch.tsx` selects a RiverChat room scope, including a multi-Group `all-group` scope, and stores it with conversation context. It is not a single, app-wide LEAF Project selection and cannot be treated as the resource context for Email, Calendar, Documents, and WhatsApp. The WhatsApp workspace currently resolves its account from the current User↔Number assignment and does not receive a selected LEAF Group ID. A distinct authorized Project context must be introduced and passed to each integration before those views or MCP calls can switch resources safely.

These facts are based on local source review, not a live runtime migration or phone-pairing acceptance.

### Legacy inventory boundary

The first source inventory is deliberately a count-only PostgreSQL pass over these nine
`leaf_whatsapp` tables: `accounts`, `chats`, `messages`, `preferences`, `connections`,
`summary_preferences`, `daily_summaries`, `manual_sends`, and `uploads`. Counts are scoped by
`tenant_id`, `river_user_id`, and `account_id` in one repeatable-read, read-only transaction.
Candidate scopes are the union of distinct scope identifiers found in every known table with
the required scope columns, not only rows registered in `accounts`; rows without a matching
account registry entry are counted but receive an explicit `source_scope_unregistered` gap and
remain quarantined. If schema gaps exist but no scope can be established, the inventory fails
closed instead of returning an empty result that could be mistaken for zero data.
The inventory does not inspect message text, contact labels, JIDs, media bytes, or provider
session secrets. Local provider contact/media stores and attachment files are not included in
those counts. Therefore current snapshots are always marked incomplete and cannot authorize a
migration. The inventory endpoint returns explicit per-table gaps for missing tables or scope
columns and marks provider contacts, provider media, and attachment files as not inventoried; a
missing table is not a zero count. Detailed gap reasons are validated, persisted with each
append-only review snapshot, and returned by the tenant-scoped review API. An additive admin-panel
source patch renders the saved counts and gaps through a read-only GET query; it does not trigger
the POST inventory operation. All five patches applied in order to a clean detached worktree at
the pinned commit, and the client/SSR bundles built successfully with a test-only dependency
resolution overlay. The focused server contract tests passed (24/24). The initial mixed-workspace
admin UI/typecheck run exposed React 18/19 type incompatibilities and missing jsdom dependencies;
a later isolated candidate passed typechecking, all 817 UI tests, and client/SSR builds (see
`isolated-acceptance-20261014.md`). Neither result is deployment or browser acceptance.

The ledger stores review metadata and verified identity evidence separately from legacy source
rows. A quarantined row remains in its original protected scope. The runtime write gate checks the
latest snapshot for the exact tenant/user/account scope before legacy capture/sync and manual-send
mutations; quarantined sources are rejected with `WHATSAPP_ACCOUNT_QUARANTINED`, and eligible but
not yet migrated sources remain read-only with `WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY`. Reads,
cached or on-demand media retrieval, and derived analysis remain available because they preserve
evidence and support the confirmed company-data continuity rule. Administrator-enrolled company
lines use the separate verified line/generation path and bypass this legacy-source gate. The
current source inventory is still incomplete, so it neither authorizes migration nor identifies
records for reassignment.

## Entity and relationship contracts

### Independent registries

- **Integration resource contract (shared architecture draft):** each Email, Calendar, Document, and WhatsApp resource has one stable internal `resource_id`, a typed integration kind, provider identity/reference, opaque credential/connection reference, lifecycle/revision, and provider metadata. The WhatsApp Number registry is itself the WhatsApp resource record; do not add a second resource row for each Project or copy its provider identity. Credential references identify protected server-side connection material; access tokens and secrets are not resource metadata.
- **Configurable links:** Company↔resource, Project↔resource, and User↔resource associations are independently configurable many-to-many links with tenant scope, status, purpose, revision, and audit history. The WhatsApp current User↔Number pairing/use assignment remains a distinct, single-current-user operational record. Neither association nor assignment means ownership; configured policy and User Role determine action access. Concrete storage may use typed relation tables to preserve foreign keys rather than one polymorphic table.
- **Project context resolution:** the app submits the selected LEAF Group ID as context, and the backend validates it against trusted synchronized Projects and the caller's role/policy. Backend and MCP adapters resolve provider resource IDs from saved links for that context and return/use only authorized resources. A tool cannot switch context by substituting an arbitrary provider resource ID. Missing links/policy fail closed and never fall back to another Project's account.

- **WhatsApp Number registry:** preserve the stable `line_id`/Number ID, verified E.164 identity evidence, identity generation, lifecycle, provider-session reference, operational label, and timestamps. The phone value is a verified attribute and lookup value, not the sole primary key: numbers can be reassigned, and number text alone never authorizes legacy-data inheritance. Do not persist QR payloads or session secrets as identity evidence.
- **Company registry:** use an independent stable Company ID and editable official display name. Never derive it from `tenant_id`, `line_id`, a Project name, or the Number's operational label.
- **Project registry:** synchronize projects from LEAF using the LEAF Group ID as stable key and retain source/provenance and sync state. WhatsApp administration does not create or silently rename source Projects. A Group name is display text, never an authorization key.
- **User directory:** read canonical system Users and their current User Role; show current PMS/LEAF Project memberships. Do not create duplicate login identities. An admin list can join system Users, synced membership, and WhatsApp assignments for operational review.
- **Relationships:** store Company↔Number, Project↔Company, Project↔Number, and current User↔Number links independently by IDs, with tenant scope, lifecycle/audit metadata, and explicit unlink/relink/reassignment history. User↔Project membership remains sourced from PMS/LEAF. Support the same Number ID in multiple Companies and Projects and multiple Numbers for one Project; allow multiple Numbers per User while enforcing at most one current User per Number. These links are optional configuration inputs and must not clone identity/data or imply ownership or access.
- **Access policy:** always require the authenticated tenant and the User Role action. A tenant-administered policy explicitly selects any additional inputs, such as Project membership, Company/Project/Number links, or current User↔Number assignment, for each supported action. Do not infer the policy from the presence of links, labels, old `line_grants`, or staff-assignment events. Missing/ambiguous policy denies access. Recheck the configured policy and its source facts at API/data boundaries and revoke access when a configured fact changes.
- **Legacy grants:** treat `line_grants` and earlier staff-assignment events as historical evidence to review, not as the current policy or Number ownership. Do not grant access from them unless an administrator explicitly maps them into a configured policy.

### Administration and ordinary user flow

- Administration has distinct Company, Number, User, and persisted/synchronized Project lists/details. The Company editor updates official names and optional Number links. The Number editor registers a Number, handles identity/pairing lifecycle, sets receive/summary/time-zone policy, and shows its Companies, Projects, and current assigned User. The User list shows canonical profile, current role, Projects, and assigned Numbers; an administrator can make a reasoned reassignment. The Project editor shows source/sync status and edits optional Company and Number links. Any default Number behavior is explicit tenant configuration, not inferred from the first linked row.
- Number labels and official Company names are separate fields and views. “Company WhatsApp live test” must not become an official Company name merely because it was an old Number label.
- Ordinary data access requires the authenticated tenant, the User Role action, and every additional fact required by the tenant's configured access policy. Pairing additionally requires the admin-managed current User↔Number assignment and the role's pairing action. Recheck configured policy and trusted source facts at API/data boundaries. Do not put relationship, assignment, or policy writes in ordinary-user endpoints.
- The ordinary page resolves Numbers according to the selected Project and the tenant's configured access policy. It shows concise number/status and the QR only when pairing is needed and the user is permitted to perform that step. It retains necessary chat actions, but has no personal account selection or receive/summary/time-zone controls. A missing or ambiguous policy/assignment fails closed with concise administrator-contact copy.

### Number policy, pairing, and shared history

- One Number has one effective receive, daily-summary, and time-zone policy regardless of how many Companies or Projects link to it. Only system administration changes policy; User Role grants capabilities and never changes policy. Store safe defaults, revision checks, and audited writes. Receiver and summary workers must enforce the persisted Number policy even when no user is signed in.
- One Number has one provider session and one pairing lock. A pairing request is short lived and bound to the Number ID and identity generation. Verify the provider-reported identity against the intended Number before activation; keep conflicting/unavailable identity pending and fail closed. QR scanning does not create a Company, Project, or User Role link or alter configured access policy.
- A shared Number means one full shared archive. All Project links refer to that same data boundary. Whether a caller can view the archive, and whether a configured policy filters it, is decided by the tenant access policy. Project-level filtering requires a verified source message-to-Project attribution contract; without one, do not imply that linking Projects partitions messages.
- Employee offboarding or role change removes access only; it does not delete or move the Number, provider state, messages, summaries, analysis, or backups.

### Company data and work continuity

Email, Calendar, Documents, and WhatsApp integrations resolve provider resources from explicitly configured links for the selected Project and the tenant's access policy. For Company-associated Email, Calendar, or Document resources, an administrator may configure the Project→Company→resource path; direct Project→resource links are also supported. WhatsApp Numbers resolve through direct Project↔Number links independently of the Project↔Company relationship, so a Project change does not implicitly change its Number. The configured path and resulting resource set must be unambiguous; missing or conflicting mappings fail closed. Optional User↔resource links may also be configured independently but do not override the active Project mapping without an explicit policy. The active Project/resource context must be passed to backend and MCP operations from trusted server-side state; a client-supplied Project or provider resource ID cannot override it. A single provider URL embedded in an iframe is not per-Project account switching. Each provider adapter must enforce the same tenant, Project, Company/User/resource-link, User Role, and configured policy boundary for UI, backend, and MCP calls. Documents ownership remains unresolved and must not be inferred by this design.

Chats, participants, contacts, messages, attachment references, summaries, and analysis checkpoints/results are owned by the tenant and Number identity generation. WhatsApp-derived analysis provenance keeps the originating Number generation, chat, message IDs, sender identity as provided by the source, and timestamps.

This change does not create or assign Tasks/Work Orders, link WhatsApp messages to external cases, or implement cross-system case reassignment. AI/Task handoff and case ownership need a separate product and source-contract proposal. Any later integration must preserve immutable originating-line/chat/message provenance and keep case responsibility separate from the WhatsApp line used to send a reply.

## Analysis and Backup

- Persisted Number data remains eligible for continuous, incremental analysis regardless of whether any role-authorized user can currently access it or the WhatsApp receiver is connected.
- Use durable per-Number/source cursors and idempotent processing. Process new or changed messages and active unresolved matters; corrections, removals, and explicit re-analysis update affected results without reprocessing the entire archive on every run.
- The analysis worker uses a tenant-scoped service identity and records source references, model/config version, coverage, and processing time. It does not require an employee's login to remain active.
- Include Number source data and derived analysis plus current registry relationships in the company backup and restore contract. User role or Project/Company relinking must not cascade-delete or transfer these records.
- Live capture is an independent provider capability: a disconnected session cannot deliver messages that have not reached the local store. Existing records and open work continue through analysis/backup.
- Retention or permanent erasure is an explicit company data-governance operation, separate from user access or relationship changes.

## Lifecycle Rules

1. **Initial setup:** synchronize the Project from LEAF; create or select independent Company and Number records; optionally persist Company↔Number, Project↔Company, and Project↔Number links; configure the tenant's access policy and the Number policy in administration. Assign an eligible User to the Number for pairing. That User scans a short-lived QR only when pairing is needed. Verify provider-reported identity before activation or data association. If evidence is unavailable or conflicts, keep the Number unverified and do not merge data.
2. **Project/Company reassignment:** add or remove relationship rows by stable IDs with audit history. Keep Number identity, policy, provider session, history, analysis, and backups unchanged. A relink does not clone or transfer the archive.
3. **Employee handover:** update the administrator-managed current User↔Number assignment and any configured User Role or membership inputs. The assignment controls who may pair/use the handset under the configured policy; it is not data ownership. Keep the same Number identity and persisted data; continue analysis while no user satisfies the configured access policy.
4. **Different number:** create a separate Number ID and isolated identity-generation/data scope. Do not copy contacts or history implicitly.
5. **Retirement or number/identity replacement:** close the old identity generation and preserve it under the applicable company data-governance policy. Create a new Number or generation for replacement identity. Carrying history forward requires an explicit, audited migration decision.
6. **Project synchronization:** persist the verified PMS/LEAF Project list by LEAF Group ID, source name, and sync time. User-scoped membership responses may update observed Projects but do not constitute complete-directory deletion evidence. A complete source sync may mark absent Projects stale/removed; retain them and their links for review rather than cascading deletes. WhatsApp administration cannot fabricate source Projects.

## Migration and Rollout

- Inventory every existing WhatsApp account/source store and its current tenant/user scope without reading message bodies for identity inference. Separately inventory existing Company records/labels, LEAF Groups, Number IDs, and their current links.
- Add/adapt independent Company and Number registries, a persisted PMS/LEAF Project mirror, canonical User directory views, and Project sync metadata. Reconcile existing `(tenant_id, group_id, line_id)` rows as candidate Project↔Number links, not proof of Company↔Number or Project↔Company relationships. Reconcile `line_grants` and earlier single-assignee events as access evidence, not current User↔Number assignment or Number ownership.
- Create explicit, auditable Project↔Company and Project↔Number links and administrator-managed User↔Number assignments using reviewed stable IDs. Never infer official Company identity or current User assignment from old Number labels or grants.
- Establish verified phone-to-source evidence through supported provider session metadata and an administrator review step after authorized user pairing. Do not infer a phone from labels, chat names, JIDs of contacts, or the current RiverChat user.
- Migrate only records with unambiguous source-to-line evidence. Preserve original IDs and row counts; quarantine ambiguous records in their current protected scope until reviewed.
- Keep data queries, analysis jobs, backup manifests, attachments, and cache keys on Number/identity-generation scope. Add authorization tests proving tenant-configured access policy and User Role changes alter access but do not change data ownership or create project-specific archive copies.
- Roll out independently registered records and reviewed relationships with pre/post counts, backup/restore verification, analysis-cursor checks, and rollback evidence. Do not delete old records or re-pair real accounts as part of source-only implementation.

## Risks and Open Questions

- Pinned wacli v0.20.0 source exposes `linked_jid` in `auth status --json`; its read-only auth-status path reads only the linked-device JID from `session.db`, not message bodies or session secrets ([auth command](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth.go), [read-only status](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth_status_readonly.go)). A read-only check of the configured executable confirmed its response envelope is `{ success, data, error }`; the configured binding currently reports `data.authenticated=false`, so it supplied no linked JID. The source parser now accepts only a successful envelope and reads identity fields from `data`. It does not invoke the provider binary or read a paired session itself. Pairing against an isolated live test session remains unverified. The provider's convenience `phone` field alone is insufficient because it is derived without checking the JID server.
- Decide which existing WhatsApp account(s) are company-managed lines and which legacy personal archives remain personal/isolated; no automatic classification is safe. The default is no migration until an administrator explicitly classifies an account and its identity is verified.
- Define exact administrator permissions for registry/link/access-policy/Number-policy changes and which `LEAF_WHATSAPP` User Role actions allow ordinary Users to read or request pairing. User Role remains a capability gate; each tenant must configure additional data-access requirements. Administrators can see every registered Number and its links. An unset or ambiguous policy fails closed.
- Define analysis output/work queue contract and backup retention/RPO/RTO in their owning specs. Their continuity is required here, but detailed product behavior is not invented by this proposal.
- Decide whether an unlinked/disconnected Number emits an operational alert while the analysis worker continues against stored records.
- Confirm refresh and revocation timing for the existing `leaf_foundation.memberships` bridge during live acceptance. Never use a client-supplied Group ID as the sole authority.
- Confirm each tenant's configured visibility consequence when a Number is linked to multiple Projects. Every allowed view still reaches the same Number-scoped archive; Project-specific history partitioning is outside this proposal.
- Confirm how a provider supports repeated QR pairing attempts for one line. This design permits one active line session and serializes pairing; it does not assume that every authorized user must create a separate receiver or source store.

## Implementation Gate (Current Source State)

- Identity-generation, assignment/audit, offboarding safeguards, the company-line PostgreSQL schema,
  line-data storage primitives, durable analysis work/checkpoint primitives, and a count-only legacy
  inventory/ledger have source implementations and automated tests.
- The legacy inventory remains incomplete; it is not safe to migrate any account yet.
- The inventory endpoint and persisted review API include explicit missing-table/scope-column, unregistered-scope, and excluded external-store gaps. The additive admin source patch renders saved gaps without initiating a new inventory run; the isolated pinned-source candidate passes UI tests, typechecking, and client/SSR builds, but deployment and browser acceptance remain open.
- Admin UI, first-line registration, staff mapping, assignment, and read-only inventory-gap review
  are provided as patches against a pinned external repository revision. All five patches apply
  in a clean checkout of that pinned revision; the isolated candidate's Node/Vitest suite and
  TypeScript/client/SSR checks pass, and its pinned Bun Docker image builds. Vitest under Bun still
  has unresolved module-load failures and one timeout; paired API integration, deployment, and
  browser acceptance remain open.
- The company-line host route imports `api/server/services/leaf`, and the package entry requires
  the Leaf runtime barrel. Those host/runtime files are not part of the committed company-line
  source snapshot; the shared working tree has uncommitted runtime files that enabled local checks.
  A clean checkout of this commit has not proven route integration or package build, so this commit
  must not be deployed by itself.
- The current WhatsApp read/capture routes are not yet fully switched to company-line scope, and the
  durable analysis queue does not by itself prove a running AI worker. Backup scripts include
  company-line and derived-state tables in their isolated restore-comparison contract, but
  PostgreSQL-backed restore and live runtime acceptance remain outstanding.
- The reviewed source baseline does not yet satisfy the corrected four-directory model: Company is
  not an independent managed registry; project data exists only inside user-scoped memberships,
  with no independent synchronized Project directory; there is no current User↔Number assignment
  directory/history; and the Company/Project/User administration workflows remain incomplete.
  Existing Project↔Number rows do not complete this requirement.
- The current uncommitted source adds `leaf_foundation.projects`, populated with the Group ID and
  name from verified membership syncs, and keeps the first/last observation times. It does not
  infer deletions from a user's partial membership result. The initial admin `GET /projects`
  reports that its source coverage is verified user-membership observations; it is not a complete
  company-wide Project catalogue until an authoritative PMS/LEAF directory endpoint is found and
  integrated.
- The same uncommitted source adds a Company registry and initial admin APIs for listing, creating,
  renaming, and linking Companies to Numbers and Projects. The paired admin patch adds Number,
  Company, observed-Project, and canonical-User directory screens. Company names and Company↔Number
  links are editable. The Project screen remains a read-only observed-membership list; the User
  screen shows canonical role/membership data while resolving current Number use through the older
  staff-profile mapping. Direct User↔Number history, direct Project↔Number editing, and removal of
  the old per-user Project grant controls remain incomplete.
- These working-tree changes are not evidence of a production migration, Number pairing,
  deployment, service restart, or live browser acceptance.
