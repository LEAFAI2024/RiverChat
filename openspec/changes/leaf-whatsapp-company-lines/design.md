# Design: independent WhatsApp Number, Company, and LEAF Project registries

## Objective

Represent WhatsApp Numbers, Companies, and LEAF Projects as independent entities. Administrators link them by stable IDs; link changes affect configuration and access but never reassign or duplicate the number's identity, provider session, history, policy, or analysis.

## Authoritative model correction — 2026-10-24

This section supersedes the earlier design assumption that a company line is created beneath a Project or assigned to a staff owner. The confirmed model has three independent registries:

| Entity | Identity and source | Owns |
| --- | --- | --- |
| WhatsApp Number | Stable internal Number/line ID; verified WhatsApp identity and generation | Provider session, one conversation archive, effective receive/summary/time-zone policy, and number lifecycle |
| Company | Stable Company ID; administrator-maintained official name | Company registry fields and relationship history |
| Project | LEAF Group ID, synchronized from LEAF | Source project metadata and project membership context; not a WhatsApp-owned project record |

Persist separate ID-based relationships for Company↔Number, Project↔Company, and Project↔Number. All relationships are explicit and auditable; a Number can be referenced by several Companies and Projects without creating copies. The Project administration flow selects a Company and registered Number(s), and the Company administration flow may link registered Numbers. A Project can reference several Numbers. Project is synchronized/read-only with respect to its LEAF identity; WhatsApp administration does not create Project IDs.

Do not infer that a Number is owned by a Company, Project, administrator, or user. Do not make a Company's official name from a Number label such as “Company WhatsApp live test.” The Number can have its own optional operational label.

The effective capture/summary/time-zone policy and conversation history are Number-scoped. If one Number is linked to several Projects, those Projects refer to the same session, policy, and full archive. This proposal's access boundary is tenant + current LEAF Project membership + Project↔Number link + WhatsApp action allowed by the user's User Role. Project links are not message partitions. Sharing therefore grants access to the same Number archive from each authorized linked Project; a future per-Project archive view would require a separately specified source-attribution rule.

User Role grants capability to use WhatsApp and, where configured, request pairing; it does not select a Number or authorize policy edits. Administrators own Number/Company registration, link management, pairing administration, and effective Number policy. Ordinary users see the applicable admin-configured Number, concise status, and a short-lived QR only when pairing is needed; no personal account or policy selector is part of the ordinary workflow.

The logical entity/relationship contracts above are product requirements. Exact table names and migrations must be reconciled against the current PostgreSQL schema before implementation; do not disguise an existing `line_id` or tenant ID as a Company ID.

## Confirmed Current State

- `WhatsAppOwner` and `WhatsAppBinding` include `tenantId` and `riverUserId`; the binding also includes a generated `accountId` and a local source-store path. The binding contract currently has no verified phone-number field.
- Connection creation generates an account UUID and store path under that UUID. Disconnect stops the receiver but does not reset the account store.
- `leaf_whatsapp.accounts`, `chats`, and `messages` include `tenant_id`, `river_user_id`, and `account_id` in their keys and relationships.
- Daily summary preferences and results also use tenant, RiverChat user, and account scope. Contacts are read from the selected account's source store.
- The existing Personal WhatsApp proposal explicitly describes personal user ownership. This new proposal changes the target model for company-managed lines; it does not silently rewrite that existing proposal or claim its current records have been migrated.
- The reviewed company-line source baseline has `lines` keyed by `(tenant_id, line_id)`, identity generations, `line_policies` keyed by `(tenant_id, line_id)`, `project_lines` keyed by `(tenant_id, group_id, line_id)`, `line_grants`, and project-line audit events. This permits the same line ID to be linked to multiple LEAF Groups. It does not provide the target's independent Company registry and all explicit Company↔Number, Project↔Company, and Project↔Number relationship management flows.
- The user confirmed that Project is a LEAF Group ID. Current, non-revoked `leaf_foundation.memberships` rows are the locally persisted authenticated Group-membership source. Project associations use the stable Group ID, not its display name; authorization must recheck the requesting user's `(tenant_id, river_user_id, group_id)` membership and User Role action. The target must not require a per-user line ownership/assignment to make the Number usable.
- `LEAF_WHATSAPP` already has role permission bits. The ordinary settings page and legacy provider paths contain user/account-oriented behavior that must be reconciled with the Number-owned workflow. Existing line-policy storage is not by itself proof that administrator APIs, receiver reconciliation, summaries, and the UI consistently enforce it.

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

- **WhatsApp Number registry:** preserve the stable `line_id`/Number ID, verified E.164 identity evidence, identity generation, lifecycle, provider-session reference, operational label, and timestamps. The phone value is a verified attribute and lookup value, not the sole primary key: numbers can be reassigned, and number text alone never authorizes legacy-data inheritance. Do not persist QR payloads or session secrets as identity evidence.
- **Company registry:** use an independent stable Company ID and editable official display name. Never derive it from `tenant_id`, `line_id`, a Project name, or the Number's operational label.
- **Project registry:** synchronize projects from LEAF using the LEAF Group ID as stable key and retain source/provenance and sync state. WhatsApp administration does not create or silently rename source Projects. A Group name is display text, never an authorization key.
- **Relationships:** store Company↔Number, Project↔Company, and Project↔Number links independently by IDs, with tenant scope, lifecycle/audit metadata, and explicit unlink/relink events. Support the same Number ID in multiple Projects and multiple registered Numbers for one Project. Link editing must not clone identity/data or imply that one registry owns another.
- **Existing assignments:** treat `line_grants` and earlier staff-assignment events as authorization/audit evidence to reconcile, not Number ownership. User Role + current LEAF Group membership + explicit Project↔Number link determine ordinary access. Do not require a platform user to own a Number. Revoke effective access promptly when role or project membership changes; a role alone cannot expose all tenant numbers.

### Administration and ordinary user flow

- Administration has distinct Company and Number lists/editors and a synchronized Project list/detail. The Company editor can update the official company name and link registered Numbers. The Number editor registers/renames a Number, handles identity/pairing lifecycle, sets its receive/summary/time-zone policy, and shows linked Projects/Companies. The Project editor selects a registered Company and registered Number(s), supports several entries, and chooses the admin-managed default when the user work flow requires one.
- Number labels and official Company names are separate fields and views. “Company WhatsApp live test” must not become an official Company name merely because it was an old Number label.
- Ordinary access is the intersection of authenticated tenant, current LEAF Project membership, an active Project↔Number relationship, and the user's WhatsApp User Role action. Recheck these facts at privileged API/data boundaries. Do not put relationship CRUD or policy writes in ordinary-user endpoints.
- The ordinary page resolves the admin-configured Number for the current Project. It shows a concise number/status and the QR only when pairing is needed and the user is permitted to perform that step. It retains necessary chat actions, but has no personal account selection or receive/summary/time-zone controls. A missing or ambiguous admin mapping fails closed with concise administrator-contact copy.

### Number policy, pairing, and shared history

- One Number has one effective receive, daily-summary, and time-zone policy regardless of how many Companies or Projects link to it. Only system administration changes policy; User Role grants capabilities and never changes policy. Store safe defaults, revision checks, and audited writes. Receiver and summary workers must enforce the persisted Number policy even when no user is signed in.
- One Number has one provider session and one pairing lock. A pairing request is short lived and bound to the Number ID and identity generation. Verify the provider-reported identity against the intended Number before activation; keep conflicting/unavailable identity pending and fail closed. QR scanning does not create a Company, Project, or User Role link.
- A shared Number means one full shared archive. All Project links refer to that same data boundary. Access through Project A does not automatically filter out records associated operationally with Project B. If such filtering is required later, define and verify a source message-to-Project attribution contract first.
- Employee offboarding or role change removes access only; it does not delete or move the Number, provider state, messages, summaries, analysis, or backups.

### Company data and work continuity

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

1. **Initial setup:** synchronize the Project from LEAF; create or select an independent Company and Number; persist Company↔Number, Project↔Company, and Project↔Number links; configure Number policy in administration. An eligible user scans a short-lived QR only when pairing is needed. Verify provider-reported identity before activation or data association. If evidence is unavailable or conflicts, keep the Number unverified and do not merge data.
2. **Project/Company reassignment:** add or remove relationship rows by stable IDs with audit history. Keep Number identity, policy, provider session, history, analysis, and backups unchanged. A relink does not clone or transfer the archive.
3. **Employee handover:** change LEAF membership or User Role access. Do not bind the Number to a staff owner. Keep the same Number available to other eligible users and linked Projects; continue processing persisted data while no one can use the work page.
4. **Different number:** create a separate Number ID and isolated identity-generation/data scope. Do not copy contacts or history implicitly.
5. **Retirement or number/identity replacement:** close the old identity generation and preserve it under the applicable company data-governance policy. Create a new Number or generation for replacement identity. Carrying history forward requires an explicit, audited migration decision.
6. **Project synchronization:** use the LEAF Group ID and source metadata. A missing or stale LEAF Project must not be fabricated by WhatsApp administration; relationship rows that reference removed Projects require an explicit sync/reconciliation policy.

## Migration and Rollout

- Inventory every existing WhatsApp account/source store and its current tenant/user scope without reading message bodies for identity inference. Separately inventory existing Company records/labels, LEAF Groups, Number IDs, and their current links.
- Add/adapt independent Company and Number registries and Project sync metadata. Reconcile existing `(tenant_id, group_id, line_id)` rows as candidate Project↔Number links, not proof of Company↔Number or Project↔Company relationships. Reconcile `line_grants` and earlier single-assignee events as access evidence, not Number ownership.
- Create explicit, auditable Company↔Number and Project↔Company links, plus Project↔Number links, using reviewed stable IDs. Never infer official Company identity or create missing links from old Number labels.
- Establish verified phone-to-source evidence through supported provider session metadata and an administrator review step after authorized user pairing. Do not infer a phone from labels, chat names, JIDs of contacts, or the current RiverChat user.
- Migrate only records with unambiguous source-to-line evidence. Preserve original IDs and row counts; quarantine ambiguous records in their current protected scope until reviewed.
- Keep data queries, analysis jobs, backup manifests, attachments, and cache keys on Number/identity-generation scope. Add authorization tests proving Project links and User Role changes alter access but do not change data ownership or create project-specific archive copies.
- Roll out independently registered records and reviewed relationships with pre/post counts, backup/restore verification, analysis-cursor checks, and rollback evidence. Do not delete old records or re-pair real accounts as part of source-only implementation.

## Risks and Open Questions

- Pinned wacli v0.20.0 source exposes `linked_jid` in `auth status --json`; its read-only auth-status path reads only the linked-device JID from `session.db`, not message bodies or session secrets ([auth command](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth.go), [read-only status](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth_status_readonly.go)). A read-only check of the configured executable confirmed its response envelope is `{ success, data, error }`; the configured binding currently reports `data.authenticated=false`, so it supplied no linked JID. The source parser now accepts only a successful envelope and reads identity fields from `data`. It does not invoke the provider binary or read a paired session itself. Pairing against an isolated live test session remains unverified. The provider's convenience `phone` field alone is insufficient because it is derived without checking the JID server.
- Decide which existing WhatsApp account(s) are company-managed lines and which legacy personal archives remain personal/isolated; no automatic classification is safe. The default is no migration until an administrator explicitly classifies an account and its identity is verified.
- Define exact administrator permissions for registry/link/policy changes and which `LEAF_WHATSAPP` User Role actions allow ordinary Project members to read or request pairing. Administrators can see every registered Number and its links; ordinary users need current Project membership, an active Project↔Number link, and the required role action.
- Define analysis output/work queue contract and backup retention/RPO/RTO in their owning specs. Their continuity is required here, but detailed product behavior is not invented by this proposal.
- Decide whether an unlinked/disconnected Number emits an operational alert while the analysis worker continues against stored records.
- Confirm refresh and revocation timing for the existing `leaf_foundation.memberships` bridge during live acceptance. Never use a client-supplied Group ID as the sole authority.
- Confirm the business visibility consequence of Number reuse across Projects: by default, linked Projects expose the same complete Number archive to their separately authorized members. Project-specific history partitioning is outside this proposal.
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
- The reviewed source baseline does not yet satisfy the corrected three-registry model: Company is
  not an independent managed registry, and Company↔Number and Project↔Company are not first-class
  administrator workflows. Existing Project↔Number rows do not complete this requirement.
- This design update is documentation only. It is not evidence of production migration, Number
  pairing, deployment, service restart, or live browser acceptance.
