## ADDED Requirements

### Requirement: Company-owned WhatsApp line identity

The system MUST represent every administrator-enrolled company WhatsApp number as a tenant-owned line with a stable internal ID, a verified current number, and an explicit identity generation. The phone number MUST be confirmed from trustworthy provider pairing/session evidence before source data is associated with the line. A staff user ID MUST NOT be the ownership key for line data, and a bare phone number MUST NOT be sufficient proof to inherit a previous identity generation's data.

#### Scenario: Authorized user pairing identifies the company line

- **WHEN** a user with the required User Role action and an active project/line grant scans the short-lived QR for the administrator-selected line
- **THEN** the system verifies the provider-reported connected number and records trusted evidence before importing or associating data
- **AND** an unavailable or conflicting identity leaves the account unverified and prevents automatic data merge.

#### Scenario: Number or provider identity is replaced

- **WHEN** a line is retired or a number/WhatsApp identity is replaced
- **THEN** the old identity generation remains retained under company policy
- **AND** the replacement starts a separate generation unless an audited migration explicitly authorizes continuity.

### Requirement: Administrative user and line assignment

The system MUST let authorized administrators associate company lines with projects, choose each project's default line, and grant several users access to a project/line. One line MAY serve several projects without duplicating data. Grant changes MUST be auditable and MUST NOT change data ownership. Administrators MUST be able to maintain staff records when PMS synchronization is unavailable.

#### Scenario: Administrator grants project access to a line

- **WHEN** an administrator links one verified line to projects A, B, and C and grants several eligible users access in each project
- **THEN** each project shows the same verified line and its current authorized users in administration
- **AND** there is one underlying line archive, receiver, and effective policy
- **AND** ordinary access requires authenticated tenant/project membership, a current line grant, and the applicable User Role action.

#### Scenario: Employee leaves

- **WHEN** an assigned employee is disabled, deleted, or removed from the line
- **THEN** the employee loses their project/line grants and the line can remain available to other granted people or be granted to a successor
- **AND** no company-line data, analysis, backup, or in-progress case is deleted by that user lifecycle change.

#### Scenario: A stale admin write races account deletion

- **WHEN** an administrator's previously authorized staff-link request arrives after platform-user offboarding has committed
- **THEN** the write is rejected using the durable tenant-scoped offboarding record
- **AND** an active staff profile or project/line grant cannot be recreated for that deleted platform identity.

### Requirement: Administrator-owned company policy

The system MUST persist one effective receive, daily-summary, and time-zone policy per company line under tenant scope. Only an authorized system administrator MAY change it. User Role determines whether a person can use and pair an assigned line; it MUST NOT let an ordinary user change the line policy. A policy change MUST be audited and revision checked. The receiver and summary paths MUST use the persisted effective policy rather than a user's preferences or the currently signed-in person.

#### Scenario: Several roles use one number

- **WHEN** users with different roles are granted the same company line across projects
- **THEN** the line's receiving and summary behavior follows its single administrator-managed policy
- **AND** each user's available actions follow their current role and project/line grant.

#### Scenario: Ordinary user calls a policy endpoint directly

- **WHEN** an ordinary user sends a direct request to change company receiving, daily summary, or time zone
- **THEN** the request is denied before any policy or receiver state changes
- **AND** an authorized administrator can read, change, and read back the persisted policy.

#### Scenario: Role is disabled for a granted user

- **WHEN** administration disables the required WhatsApp role action while the user still has a project/line grant
- **THEN** the user cannot read or pair the line through the ordinary API
- **AND** the line's receiving and summary policy remains unchanged for other authorized users.

### Requirement: Minimal user pairing and work page

The ordinary user page MUST show the administrator-selected company number, concise read-only policy/connection status, and a QR only while pairing is required. A user MUST NOT select a personal account, another company number, a receiver mode, a summary policy, or a time zone in that workflow. After verified pairing, later visits MUST use the company line without another manual start action. Pairing MUST be bound to current role and project/line grants and serialized for the line.

#### Scenario: Authorized first pairing

- **WHEN** an authorized user opens an assigned, unpaired line and requests pairing
- **THEN** the page shows a short-lived QR for that exact line for the user to scan with the authorized phone
- **AND** the system activates the line only after provider identity is verified against the administrator's intended number.

#### Scenario: No unique approved number

- **WHEN** the current project has no approved line, or more than one eligible default remains unresolved
- **THEN** the page gives a concise administrator-contact state and does not choose a personal or unrelated account.

#### Scenario: Grant or role is revoked during pairing

- **WHEN** a user loses the required role or project/line grant while a QR is outstanding
- **THEN** the pairing cannot activate or disclose that line, and the user loses line access on subsequent requests.

### Requirement: Line-owned conversations and analysis

The system MUST store WhatsApp contacts, chats, messages, attachments, summaries, analysis results/checkpoints, and source references under tenant and line identity generation. It MUST continue incremental analysis of persisted company-line data and active unresolved work while a line has no assigned employee. Processing MUST be idempotent and MUST not resubmit the entire historical archive on every run. Analysis records MUST retain source provenance and coverage.

#### Scenario: An unresolved WhatsApp source remains after offboarding

- **WHEN** an employee leaves while a complaint sourced from a WhatsApp line remains unresolved
- **THEN** the stored source and its in-scope analysis/backup state remain company-owned without that employee's login
- **AND** any external Task/Work Order linkage or case reassignment is handled only by a separately specified integration.

#### Scenario: A line is unassigned

- **WHEN** no employee has a current project/line grant
- **THEN** newly persisted and changed source records remain eligible for incremental analysis and backup
- **AND** access is limited to authorized company roles and the tenant-scoped analysis service.

#### Scenario: Receiver is disconnected

- **WHEN** the WhatsApp provider session is disconnected
- **THEN** analysis and backup continue for records already persisted
- **AND** the system does not claim to have captured messages that the disconnected provider did not deliver.

### Requirement: Assignment handover and tenant isolation

The system MUST support handover of the same company line from one employee to another without moving or duplicating its history. Removing the previous employee MUST revoke their access. A different line MUST remain isolated, and no line or analysis may cross tenant boundaries.

#### Scenario: Same company line is handed to a successor

- **WHEN** an administrator revokes employee A's project/line grants and grants the same verified line to employee B
- **THEN** employee B receives only the access granted by the new role and project/line membership and can continue authorized work from the retained line history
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

The system MUST derive tenant and project membership from authenticated server context and require a current project/line grant and User Role action for company-line reads and writes. The current user ID MUST NOT be the historical data owner key. Client-supplied identity or source details MUST NOT grant access. Personal and unclassified accounts remain isolated until verified classification and migration.

#### Scenario: Authorized successor reads a company line

- **WHEN** a signed-in user has current project membership, a grant to the line, and the required User Role action
- **THEN** the system permits only the data for that line and tenant
- **AND** another tenant's line or a line without an applicable grant remains inaccessible.

#### Scenario: Company administrator reads an unassigned line

- **WHEN** an authenticated user has the trusted tenant-scoped company-line read permission and the line has no assigned employee
- **THEN** the administrator can list and read that verified company line's retained chats and messages
- **AND** ordinary WhatsApp read permission without a current line assignment does not grant access.

### Requirement: Inventoried legacy sources remain protected and readable

An inventoried legacy WhatsApp source MUST remain readable in its original scope, but MUST NOT be mutated by legacy capture/sync or manual sends while its latest ledger snapshot marks it read-only. The gate MUST use the authenticated tenant, user, and exact account ID. Quarantined and eligible-but-unmigrated sources return distinct stable error codes. Derived analysis and on-demand media reads remain available; inventory alone does not authorize migration.

#### Scenario: A quarantined source is accessed

- **WHEN** an authorized user reads preserved messages or retrieves an attachment from a quarantined legacy account
- **THEN** the read remains available in the original account scope
- **AND** the account's latest ledger snapshot and original source data remain unchanged.

#### Scenario: An inventoried source attempts a legacy mutation

- **WHEN** a user attempts to capture/sync or manually send from an inventoried legacy account
- **THEN** the operation is rejected with a stable read-only error before source capture or provider send
- **AND** no send ledger or source-message mutation is recorded.
