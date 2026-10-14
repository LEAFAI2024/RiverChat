# WhatsApp company-line assets and continuity

## Why

The current WhatsApp implementation scopes account access and stored data to a RiverChat user. That does not match the confirmed company workflow: a WhatsApp number connected to the company system is a company asset, while employees may change, leave, or be reassigned. Customer complaints, vendor quotations, contact history, analysis, backups, and in-progress work must not stop or disappear when a line has no assigned employee.

The administration area also needs an explicit directory and assignment surface. Administrators must be able to see the relevant users and map an authorized WhatsApp number to the responsible user. LEED PMS can become a synchronization source later; the first version must support an administrator-maintained baseline.

## What Changes

- Introduce a tenant-owned WhatsApp line/account identity with a verified phone number and explicit identity lifecycle. The internal line ID, not a staff user ID or a bare phone string, anchors records; the verified number identifies the line for administration and pairing confirmation.
- Add an administrative directory and mapping for platform users/staff and WhatsApp lines. Manual maintenance is the initial source; later PMS synchronization must preserve field provenance and must not silently overwrite administrator corrections.
- Make chats, messages, contacts, summaries, analysis state, and source references belong to the company tenant and WhatsApp line. Employee assignment controls access and responsibility, not data ownership.
- Keep persisted company-line data eligible for backup and incremental analysis when the line has no assigned user. Line assignment controls staff access and responsibility, not data ownership.
- Preserve separation between lines and tenants. A different verified number gets a separate data set. A number or WhatsApp identity that has been retired or reassigned outside the company starts a new identity generation; old data is not automatically disclosed or merged.
- Migrate existing user-scoped records only after the WhatsApp source identity is verified. Ambiguous legacy records remain quarantined/read-only for review; labels, RiverChat user IDs, and guessed contact matches are not proof of a phone number.

## Scope Boundaries

- This proposal does not authorize automatic WhatsApp replies, message-selection handoff to AI, automatic Task creation, or sending from a different number.
- It does not add a WhatsApp-to-Task/Work Order source-link or case-reassignment workflow. AI/Task handoff, case ownership, and cross-system provenance require a separate product and source-contract proposal before implementation.
- Analysis continuity is required, but this proposal does not select a model, prompt, report format, or schedule. Analysis must be incremental over new/changed source records and active unresolved work; it must not resend the complete historical archive on every run.
- This proposal does not directly integrate LEED PMS. The initial directory is administrator-maintained, with PMS synchronization reserved for a later adapter.
- Disconnecting a phone stops live capture; it does not stop analysis or backup of data already persisted. New live messages cannot be captured while the provider session is disconnected.
- Existing WhatsApp records must not be deleted as part of identity migration or employee offboarding.

## Impact

- Backend identity, authorization, account registry, capture, contact reads, analytics, summary/transcription state, attachment storage, and backup contracts under `packages/api/src/leaf/whatsapp`.
- Shared API contracts and query/cache keys under `packages/data-provider` and `client/src/data-provider/Leaf`.
- Administration UI for the user/staff directory and WhatsApp line assignment; WhatsApp settings and access checks in `client/src/components/Leaf/WhatsApp`.
- PostgreSQL schema and migration for company-line ownership, assignment history, identity generations, analysis cursors, and audit evidence.
- Existing personal WhatsApp account records and source stores require a verified migration plan; no live-schema change is included in this proposal-only change.
