## ADDED Requirements

### Requirement: Company-owned WhatsApp line identity

The system MUST represent every administrator-enrolled company WhatsApp number as a tenant-owned line with a stable internal ID, a verified current number, and an explicit identity generation. The phone number MUST be confirmed from trustworthy provider pairing/session evidence before source data is associated with the line. A staff user ID MUST NOT be the ownership key for line data, and a bare phone number MUST NOT be sufficient proof to inherit a previous identity generation's data.

#### Scenario: Pairing identifies the authorized line

- **WHEN** an administrator pairs a WhatsApp account for a company line
- **THEN** the system verifies the connected number and records the evidence before importing or associating data
- **AND** an unavailable or conflicting identity leaves the account unverified and prevents automatic data merge.

#### Scenario: Number or provider identity is replaced

- **WHEN** a line is retired or a number/WhatsApp identity is replaced
- **THEN** the old identity generation remains retained under company policy
- **AND** the replacement starts a separate generation unless an audited migration explicitly authorizes continuity.

### Requirement: Administrative user and line assignment

The system MUST let authorized administrators view eligible platform users/staff and assign a company WhatsApp line to a responsible user or mark it unassigned. Assignment changes MUST be auditable and MUST control access/responsibility without changing data ownership. Administrators MUST be able to maintain baseline staff fields when PMS synchronization is unavailable, while preserving field provenance for later synchronization.

#### Scenario: Administrator assigns a line

- **WHEN** an administrator assigns a verified line to an eligible user
- **THEN** the assignment is visible in the administration area with its verified number and current state
- **AND** the user's access is derived from tenant and line permissions, not from client-supplied identity.

#### Scenario: Employee leaves

- **WHEN** an assigned employee is disabled, deleted, or removed from the line
- **THEN** the employee loses line access and the line becomes unassigned or is assigned to a successor
- **AND** no company-line data, analysis, backup, or in-progress case is deleted by that user lifecycle change.

#### Scenario: A stale admin write races account deletion

- **WHEN** an administrator's previously authorized staff-link request arrives after platform-user offboarding has committed
- **THEN** the write is rejected using the durable tenant-scoped offboarding record
- **AND** an active staff profile cannot be recreated for that deleted platform identity.

### Requirement: Line-owned conversations and analysis

The system MUST store WhatsApp contacts, chats, messages, attachments, summaries, analysis results/checkpoints, and source references under tenant and line identity generation. It MUST continue incremental analysis of persisted company-line data and active unresolved work while a line has no assigned employee. Processing MUST be idempotent and MUST not resubmit the entire historical archive on every run. Analysis records MUST retain source provenance and coverage.

#### Scenario: An unresolved WhatsApp source remains after offboarding

- **WHEN** an employee leaves while a complaint sourced from a WhatsApp line remains unresolved
- **THEN** the stored source and its in-scope analysis/backup state remain company-owned without that employee's login
- **AND** any external Task/Work Order linkage or case reassignment is handled only by a separately specified integration.

#### Scenario: A line is unassigned

- **WHEN** no employee is assigned to a company line
- **THEN** newly persisted and changed source records remain eligible for incremental analysis and backup
- **AND** access is limited to authorized company roles and the tenant-scoped analysis service.

#### Scenario: Receiver is disconnected

- **WHEN** the WhatsApp provider session is disconnected
- **THEN** analysis and backup continue for records already persisted
- **AND** the system does not claim to have captured messages that the disconnected provider did not deliver.

### Requirement: Assignment handover and tenant isolation

The system MUST support handover of the same company line from one employee to another without moving or duplicating its history. Removing the previous employee MUST revoke their access. A different line MUST remain isolated, and no line or analysis may cross tenant boundaries.

#### Scenario: Same company line is handed to a successor

- **WHEN** an administrator revokes employee A and assigns the same verified line to employee B
- **THEN** employee B receives only the access granted by the new assignment and can continue authorized work from the retained line history
- **AND** employee A can no longer read the line after revocation.

#### Scenario: A different number is enrolled

- **WHEN** a different WhatsApp number is enrolled for the same or another employee
- **THEN** it receives its own line/generation and isolated contacts, messages, analysis, and backup scope
- **AND** records are not copied or merged based on matching user, contact name, or label.

### Requirement: Company-line backup and retention

The system MUST include persisted company-line source data and derived analysis in the company backup and restore contract regardless of staff assignment. User offboarding and line reassignment MUST NOT trigger deletion. Permanent erasure MUST require an explicit, audited company data-governance operation and MUST respect the applicable retention policy.

#### Scenario: Restore an unassigned line

- **WHEN** a company backup is restored for a line with no current assignee
- **THEN** source records, identity generation, analysis coverage, and provenance are restored under the same tenant/line scope
- **AND** the line remains available only to authorized company roles and services.

### Requirement: Company-line data authorization

For administrator-enrolled company lines, the system MUST derive tenant identity from authenticated server context and authorize reads/writes against the tenant-owned line and current membership/role grants. It MUST NOT require the current employee user ID to equal the historical data owner. Client-supplied tenant, source path, phone verification, or session identity MUST be rejected as authority. Existing personal or unclassified WhatsApp accounts MUST remain isolated until explicitly classified and migrated.

#### Scenario: Authorized successor reads a company line

- **WHEN** a signed-in user has a current authorized assignment to a line in their tenant
- **THEN** the system permits only the data for that line and tenant
- **AND** another tenant's line or a line without an applicable grant remains inaccessible.

#### Scenario: Company administrator reads an unassigned line

- **WHEN** an authenticated user has the trusted tenant-scoped company-line read permission and the line has no assigned employee
- **THEN** the administrator can list and read that verified company line's retained chats and messages
- **AND** ordinary WhatsApp read permission without a current line assignment does not grant access.

### Requirement: Inventoried legacy sources remain protected and readable

An inventoried legacy WhatsApp source MUST remain readable in its original scope, but MUST NOT be
mutated by legacy capture/sync or manual-send operations while its latest migration-ledger snapshot
marks the source read-only. A quarantined source returns `WHATSAPP_ACCOUNT_QUARANTINED`; an
eligible but not yet migrated source returns `WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY`. The check MUST
use the authenticated tenant, user, and exact account ID. It MUST NOT disable derived analysis or
on-demand media reads, and it MUST NOT be treated as authorization to migrate the source.

#### Scenario: A quarantined source is accessed

- **WHEN** an authorized user reads preserved messages or retrieves an attachment from a quarantined legacy account
- **THEN** the read remains available in the original account scope
- **AND** the account's latest ledger snapshot and original source data remain unchanged.

#### Scenario: An inventoried source attempts a legacy mutation

- **WHEN** a user attempts to capture/sync or manually send from an inventoried legacy account
- **THEN** the operation is rejected with a stable read-only error before source capture or provider send
- **AND** no send ledger or source-message mutation is recorded.
