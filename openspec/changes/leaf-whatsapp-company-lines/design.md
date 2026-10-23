# Design: WhatsApp company lines, project grants, and administrator policy

## Objective

Make the WhatsApp line the durable company-data boundary while project access, staff responsibility, and pairing can change. The same line may serve several projects and several authorized users without duplicating its data.

## Confirmed Current State

- `WhatsAppOwner` and `WhatsAppBinding` include `tenantId` and `riverUserId`; the binding also includes a generated `accountId` and a local source-store path. The binding contract currently has no verified phone-number field.
- Connection creation generates an account UUID and store path under that UUID. Disconnect stops the receiver but does not reset the account store.
- `leaf_whatsapp.accounts`, `chats`, and `messages` include `tenant_id`, `river_user_id`, and `account_id` in their keys and relationships.
- Daily summary preferences and results also use tenant, RiverChat user, and account scope. Contacts are read from the selected account's source store.
- The existing Personal WhatsApp proposal explicitly describes personal user ownership. This new proposal changes the target model for company-managed lines; it does not silently rewrite that existing proposal or claim its current records have been migrated.
- The company-line schema currently records one latest assignee per tenant/line in `line_assignment_events`; it has no project identifier or many-user grant. The current admin patch creates lines, staff profiles, and that single assignment, but no line policy or QR pairing page.
- The user confirmed that a project is a LEAF Group ID. Current, non-revoked `leaf_foundation.memberships` rows are the locally persisted authenticated Group-membership source. Project associations use `(tenant_id, group_id, line_id)`; authorization must recheck the requesting user's `(tenant_id, river_user_id, group_id)` membership and role before consulting an administrator-managed line grant. A Group name is display text and cannot be an authorization key.
- `LEAF_WHATSAPP` already has generic role permission bits. The ordinary settings page still shows legacy personal account selection, start/stop receiver actions, and summary controls. The provider connection and summary write routes are user-binding based. The company account response currently returns fixed settings rather than persisted company policy.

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

## Domain Model

### WhatsApp line

Create a tenant-owned `whatsapp_line` (or equivalent domain entity) with:

- A stable internal `line_id` UUID.
- A verified current E.164 phone number and verification evidence/source.
- An identity generation/version for a new registration, retirement, or external reassignment.
- A company-managed lifecycle state such as `active`, `unassigned`, `disconnected`, `retired`, or `quarantined`.
- Provider store/session reference, display label, and timestamps; secrets and QR payloads are never persisted as identity evidence.

The database data key is `(tenant_id, line_id, identity_generation, ...)`. The number is a verified identity attribute and admin lookup key, not the sole primary key: it can change or be reassigned, and a phone number alone must not silently authorize legacy-data inheritance.

### Staff and assignment

- Keep the authenticated platform user ID as a principal for authorization, not as the owner key for WhatsApp content.
- Expose registered platform users in administration. Allow administrators to maintain staff display/contact fields when PMS data is absent or stale; do not silently create login credentials.
- Permit an administrator-managed staff profile without a platform login where business assignment needs it. Such a profile cannot authenticate or gain data access by itself.
- Keep the existing single-assignee event history as historical source evidence until its migration into the revised access model is explicit. The target model has a tenant-scoped project-to-line association with one administrator-selected default per project, plus audited active user grants for each project/line. A line can belong to multiple projects; several users can have concurrent grants. Grant revocation or offboarding removes access without removing project association, line data, or history.
- Resolve ordinary access as the intersection of authenticated tenant and project membership, current project/line grant, and the applicable `LEAF_WHATSAPP` User Role action. A role bit alone is not line membership; a grant alone does not override a disabled role. Recheck these facts at each privileged request, including pairing and reads. A staff profile without a login cannot scan a QR or read data.
- The first user workflow resolves exactly one administrator-selected company line for the active project. If no line is assigned, show a concise administrator-contact state. If the eligible result is ambiguous, fail closed for administrator correction; do not let the user choose a personal or another company's account. Later multi-line switching requires a separate administered rule.
- At the WhatsApp HTTP boundary, an authenticated tenant administrator must also pass the existing company-line `read` permission (`READ_USERS` in the host adapter) before viewing an unassigned verified line. This grant is read-only and tenant-scoped. The analysis service identity remains independent of staff assignment.

### Role, policy, and pairing

- User Role controls the human actions available on WhatsApp, including access to the work page and whether an assigned user may initiate pairing. System administration alone writes the effective line policy: receiving enabled, daily summary enabled, time zone, and revision. A line has one effective policy regardless of how many projects or users reference it. User Role changes never mutate line policy, and a line policy never grants a user access.
- Persist policy with the tenant/line key, a safe default, optimistic revision checks, and audited administrator changes. The administration page reads back persisted values. Receiver and summary workers evaluate the current policy for that line, including after handover and when no user is signed in. Ordinary connection and summary mutation routes must reject company-line policy changes even when called directly.
- The administration area enrolls the line and authorizes project/user grants. An authorized user may request a short-lived QR for that assigned line on the user page. Serialize pairing attempts per line, invalidate stale QR/session responses after a grant, role, generation, or policy change, and never persist QR payloads as identity evidence. The authenticated provider identity must match the intended verified line or remain pending for administrator review. QR scanning does not itself grant a role, project, or line membership.
- A verified, connected line is reused when an authorized user opens the work page. A failed or expired pairing displays a brief localized status with retry; raw provider errors remain in safe server diagnostics. Connection ownership is line scoped, so ten authorized users do not start ten receivers for the same number.

### Company data and work continuity

Chats, participants, contacts, messages, attachment references, summaries, and analysis checkpoints/results are owned by the tenant and line generation. WhatsApp-derived analysis provenance keeps the originating line generation, chat, message IDs, sender identity as provided by the source, and timestamps.

This change does not create or assign Tasks/Work Orders, link WhatsApp messages to external cases, or implement cross-system case reassignment. AI/Task handoff and case ownership need a separate product and source-contract proposal. Any later integration must preserve immutable originating-line/chat/message provenance and keep case responsibility separate from the WhatsApp line used to send a reply.

## Analysis and Backup

- Persisted company-line data remains eligible for continuous, incremental analysis regardless of whether a staff user is assigned or the WhatsApp receiver is currently connected.
- Use durable per-line/source cursors and idempotent processing. Process new or changed messages and active unresolved matters; corrections, removals, and explicit re-analysis update affected results without reprocessing the entire archive on every run.
- The analysis worker uses a tenant-scoped service identity and records source references, model/config version, coverage, and processing time. It does not require an employee's login to remain active.
- Include company-line source data and derived analysis in the company backup and restore contract. Employee deletion or reassignment must not cascade-delete these records.
- Live capture is an independent provider capability: a disconnected session cannot deliver messages that have not reached the local store. Existing records and open work continue through analysis/backup.
- Retention or permanent erasure is an explicit company data-governance operation, separate from user offboarding or line assignment.

## Lifecycle Rules

1. **Initial enrollment:** an administrator creates/chooses a line, associates it with a project, selects its default, sets its policy, and grants authorized people access. An authorized user scans the QR shown on the user page when pairing is needed. Verify the provider-reported connected number before associating source data with the line. If evidence is unavailable or conflicts, keep the line unverified and do not merge data.
2. **Employee handover on the same company line:** revoke the former employee's project/line grants and grant the successor access. Keep the line, other projects' grants, history, analysis, backups, and open work; continue processing persisted data while no one is assigned.
3. **Different number:** create a different line and isolated store/data scope. Do not copy contacts or history implicitly.
4. **Retirement or number/identity replacement:** close the old generation and preserve it under company retention. Create a new generation for the replacement identity. Carrying history forward requires an explicit, audited company migration decision.
5. **User disable/delete:** revoke access and retain the line, assignments/audit history, data, analysis, and backups. No foreign-key cascade from user deletion may erase company records.
6. **PMS synchronization later:** use stable PMS employee IDs where available, record field provenance and sync time, and apply conflict rules so delayed PMS values do not silently overwrite an administrator's manual correction.

## Migration and Rollout

- Inventory every existing WhatsApp account/source store and its current tenant/user scope without reading message bodies for identity inference.
- Add project association, multiple-grant, and policy storage alongside the existing line identity and non-destructive migration ledger. Reconcile existing single-assignee events explicitly; do not silently infer project membership from them.
- Establish verified phone-to-source evidence through supported provider session metadata and an administrator review step after authorized user pairing. Do not infer a phone from labels, chat names, JIDs of contacts, or the current RiverChat user.
- Migrate only records with unambiguous source-to-line evidence. Preserve original IDs and row counts; quarantine ambiguous records in their current protected scope until reviewed.
- Convert data queries, analysis jobs, backup manifests, attachments, and cache keys to line scope. Add authorization tests proving project/grant and role changes alter access but not data ownership.
- Roll out one line at a time with pre/post counts, backup/restore verification, analysis-cursor checks, and rollback evidence. Do not delete old records or re-pair real accounts as part of source-only implementation.

## Risks and Open Questions

- Pinned wacli v0.20.0 source exposes `linked_jid` in `auth status --json`; its read-only auth-status path reads only the linked-device JID from `session.db`, not message bodies or session secrets ([auth command](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth.go), [read-only status](https://github.com/openclaw/wacli/blob/v0.20.0/cmd/wacli/auth_status_readonly.go)). A read-only check of the configured executable confirmed its response envelope is `{ success, data, error }`; the configured binding currently reports `data.authenticated=false`, so it supplied no linked JID. The source parser now accepts only a successful envelope and reads identity fields from `data`. It does not invoke the provider binary or read a paired session itself. Pairing against an isolated live test session remains unverified. The provider's convenience `phone` field alone is insufficient because it is derived without checking the JID server.
- Decide which existing WhatsApp account(s) are company-managed lines and which legacy personal archives remain personal/isolated; no automatic classification is safe. The default is no migration until an administrator explicitly classifies an account and its identity is verified.
- Define the exact admin permission roles and approval requirements for handover. An unassigned line is visible to tenant administrators and the tenant-scoped analysis service; ordinary staff need an explicit current line grant.
- Define analysis output/work queue contract and backup retention/RPO/RTO in their owning specs. Their continuity is required here, but detailed product behavior is not invented by this proposal.
- Decide whether an unassigned/disconnected line emits an operational alert while the analysis worker continues against stored records.
- Confirm refresh and revocation timing for the existing `leaf_foundation.memberships` bridge during live acceptance. Never use a client-supplied Group ID as the sole authority.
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
- No production migration, number pairing, user/line assignment, service restart, or live browser
  acceptance is authorized by this design record.
