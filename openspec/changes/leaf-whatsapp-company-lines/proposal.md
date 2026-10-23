# Company-owned WhatsApp lines, project access, and administrator policy

## Why

The same company WhatsApp number may serve projects A, B, and C while the people using it change. Its conversations and derived data must stay with the number. A project can authorize several users, and an employee handover changes access without moving history. The current company-line model has one current staff assignee per line and no project-to-line membership. The user settings page still exposes personal account selection, receiver controls, and summary settings. That does not express the required workflow.

## What Changes

- Keep one tenant-owned line and identity generation for each verified company WhatsApp identity. Project associations and staff grants reference that line; they do not duplicate its messages or make a user the data owner. A retired or externally reassigned identity starts a new generation rather than inheriting old data by phone-number match alone.
- In system administration, maintain the company number directory, numbers associated with each project, each project's default number, and its current authorized users. A line may serve several projects, and each project may authorize several users. Grant changes are audited. LEED PMS may later supply staff data without silently overwriting administrator corrections.
- Use User Role as the WhatsApp feature and action gate, including who may view an assigned line and initiate pairing. An active project/line grant is also required; a role alone does not expose every company line. The administrator owns the effective receive, daily-summary, and time-zone policy for a line. That policy does not depend on which authorized user is signed in. Later per-number exceptions belong in administration.
- Let an authorized user see the company number selected by administration for their current project and initiate pairing only when needed. Show the QR on that user's page for scanning with the authorized phone. Verify provider identity against the intended line before activation. Later visits use the existing company connection. Ambiguous grants fail closed for administrator resolution instead of asking the user to choose an account.
- Reduce the ordinary user surface to the assigned number, brief read-only policy and connection status, and a QR during pairing. Remove personal account selection and receive, summary, and time-zone controls from that workflow. Existing personal data remains protected until separately classified and migrated.
- Enforce policy and authorization at the API, receiver, summary, and data boundaries. Client-side hiding must not allow users to start or stop company capture, change policy, pair a different line, or read another project's data.
- Keep persisted company-line data eligible for backup and incremental analysis when no user is assigned. Employee handover does not change data ownership.

## Scope Boundaries

- This proposal does not authorize automatic WhatsApp replies, message-selection handoff to AI, automatic Task creation, or sending from a different number.
- It does not add a WhatsApp-to-Task/Work Order source-link or case-reassignment workflow. AI/Task handoff, case ownership, and cross-system provenance require a separate product and source-contract proposal before implementation.
- Analysis continuity is required, but this proposal does not select a model, prompt, report format, or schedule. Analysis must be incremental over new/changed source records and active unresolved work; it must not resend the complete historical archive on every run.
- This proposal does not directly integrate LEED PMS. The initial directory is administrator-maintained, with PMS synchronization reserved for a later adapter.
- Disconnecting a phone stops live capture; it does not stop analysis or backup of data already persisted. New live messages cannot be captured while the provider session is disconnected.
- Existing WhatsApp records must not be deleted as part of identity migration or employee offboarding.
- Project association grants access and responsibility; it does not duplicate or partition the line archive. A future project-specific message view needs its own source-based visibility rule.
- A provider session is a line-level resource. Multiple authorized people do not each own an independent receiver or history. Pairing attempts for one line must be serialized and tied to its approved identity generation.

## Impact

- Project associations, multiple active grants, line policy, audit, and pairing authorization under `packages/api/src/leaf/whatsapp-company-lines`; PostgreSQL schema and access queries.
- Provider connection, receiver, summary, account resolution, and HTTP policy enforcement under `packages/api/src/leaf/whatsapp`.
- Shared role/policy contracts and query/cache keys under `packages/data-provider` and `client/src/data-provider/Leaf`.
- Administration User Role controls, number/project mapping, and policy editing in `infrastructure/admin-panel`, built with the matching API version.
- Minimal user pairing/status in `client/src/components/Nav/Settings/Connections.tsx` and automatic assigned-line selection in `client/src/components/Leaf/WhatsApp`.

## Delivery State

Existing identity, single-assignee history, isolation, inventory, and backup primitives are a foundation, not completion of this revised workflow. The only pre-existing uncommitted implementation change in the task worktree is a `WhatsAppCompanyPolicy` TypeScript interface with no persistence, API, or UI behavior. No production pairing, migration, deployment, or live-account test is implied by this proposal.
