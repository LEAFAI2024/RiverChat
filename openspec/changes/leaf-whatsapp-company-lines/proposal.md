# Independent WhatsApp number, company, and LEAF project registries

## Why

The current proposal treats WhatsApp numbers mainly as company lines assigned beneath a project. That does not match the confirmed business model: a number can be reused across projects and can be associated with different companies over time, while projects come from the LEAF API. Staff turnover must not change number identity or move its history. The ordinary user's Settings page also exposes controls that belong to system administration.

## Product decision — corrected 2026-10-24

The system has three independently managed entities:

1. **WhatsApp Number** — a durable number/line registry entry with its own stable ID, verified WhatsApp identity and generation, provider connection, history, and number-level receive/summary/time-zone policy.
2. **Company** — a separately registered company with its own stable ID and editable official name.
3. **Project** — a project synchronized from LEAF. Its LEAF Group ID is the stable project key; the WhatsApp feature does not create or rename the source project.

The entities are not nested ownership records. Separate relationship records connect Company↔Number, Project↔Company, and Project↔Number by IDs. The same Number ID may be linked to multiple Companies or Projects, and links can be changed without cloning the Number or its data. An administrator edits these relationships in system administration. A Project detail workflow selects a Company and one or more registered Numbers; a Company detail workflow can also link existing Numbers. A Number's display label is distinct from the Company's official name.

## What Changes

- Add or adapt the independent Company and WhatsApp Number registries, retain LEAF-synchronized Projects as the project source, and persist audited relationship records. Do not represent Company as a LEAF tenant, treat a Number as owned by a Project/user/admin, or create a duplicate Number record for each Project.
- Keep verified identity generations, the provider session, the conversation archive, and the effective receive/daily-summary/time-zone policy on the Number. Re-linking a Number changes its relationships and access context; it does not move, copy, reset, or partition that Number's history.
- Build actual system-administration list and edit flows: Company list/name editing; Number list/registration/identity/policy/status; synchronized Project list/details with Company and Number linking. Support several numbers in one Project and reuse of a number across Projects. Keep old test labels from being presented as official Company names.
- Derive ordinary access from the user's current LEAF Group membership, the Project↔Number relationship, and the WhatsApp capability granted to the user's User Role. A role grants capability; it does not grant every number or allow policy changes. System administrators own number registration, relationships, receive/summary/time-zone policy, and audit history.
- Keep the ordinary WhatsApp page small: show the applicable company number and connection state, allow a QR scan only when the administrator-configured Number needs pairing and the user's role/project access permits it, and retain necessary chat work. Do not expose personal-account selection or user-controlled receiver, summary, time-zone, or company-number policy.
- Enforce relationship, role, policy, and tenant checks in APIs and data access. Client-side hiding is not authorization. Pairing is serialized per Number and provider identity must match the intended verified Number before activation.
- Preserve historical records under the Number identity through staff turnover and relationship changes. Inventory and explicitly map existing Company/Number/Project data before migration; never infer official Company identity from a display label or fabricate missing relationships.

## Shared-number behavior and trade-off

A Number linked to multiple Projects is still one WhatsApp identity, one provider session, one receiver policy, and one archive. Project links do not create project-specific copies or hide portions of the archive. By default, an authorized user reaching that Number through any linked Project can see the Number's shared history, subject to tenant, current Project membership, and User Role checks. If the business later requires project-specific message partitioning, it needs a separate source-attribution and visibility rule; this proposal does not invent one.

## Scope Boundaries

- This proposal does not authorize automatic WhatsApp replies, message-selection handoff to AI, automatic Task creation, or sending from a different number.
- It does not add a WhatsApp-to-Task/Work Order source link or case-reassignment workflow. AI/Task handoff, case ownership, and cross-system provenance require a separate product and source-contract proposal.
- Analysis continuity is required, but this proposal does not select a model, prompt, report format, or schedule. Analysis must be incremental over new/changed source records and active unresolved work; it must not resend the complete historical archive on every run.
- Project synchronization continues to use the LEAF source and Group ID. Company and Number registration/linking are not LEAF project creation.
- Disconnecting a phone stops live capture; it does not stop analysis or backup of data already persisted. New live messages cannot be captured while the provider session is disconnected.
- Existing WhatsApp records must not be deleted as part of identity migration, relationship edits, or employee offboarding.
- A provider session is a Number-level resource. Pairing attempts for one Number must be serialized and tied to its approved identity generation.
- No real-account pairing, production send, production migration, service restart, or deployment is implied by this proposal.

## Impact

- Independent registry and relationship contracts, policy, audit, and authorization under `packages/api/src/leaf/whatsapp-company-lines`; PostgreSQL schema and access queries.
- Number identity, provider connection, receiver, summary, account resolution, and HTTP policy enforcement under `packages/api/src/leaf/whatsapp`.
- Shared API contracts, services, and query/cache keys under `packages/data-provider` and `client/src/data-provider/Leaf`.
- System-administration Company, Number, and synchronized Project list/detail/editor flows in `infrastructure/admin-panel`, built against the matching API version.
- Role-gated, minimal user pairing/status and authorized chat operations in `client/src/components/Nav/Settings/Connections.tsx` and `client/src/components/Leaf/WhatsApp`.
- Non-destructive inventory, explicit relationship mapping, backup/restore, and rollback evidence for existing data.

## Delivery State

This is a corrected target model, not a statement that the full workflow is implemented. The reviewed source baseline `c33fcb97a48291138d20710bda89734d0925f7f9` has a tenant-scoped Number/line registry, identity generations, line-level policy storage, Project/LEAF Group-to-line associations, grants, audit events, inventory, and analysis/backup primitives. It does not yet have the independent Company registry, Company↔Number and Project↔Company relationships, or complete administration workflows for the three registries. Existing Project↔Number storage is a starting point, not proof of the full target contract. Existing checked items in `tasks.md` are evidence for earlier scoped work; they do not complete this corrected entity model.

No migration of live data, WhatsApp pairing, production send, or production deployment is claimed. Existing ownership and source mappings remain subject to inventory and verification.
