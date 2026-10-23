## ADDED Requirements

### Requirement: Independent WhatsApp Number, Company, and LEAF Project registries

The system MUST represent WhatsApp Numbers, Companies, and Projects as separate entities with separate stable IDs and lifecycles. A WhatsApp Number MUST NOT be owned by a Project, Company, administrator, or employee. Company names MUST be maintained independently from Number display labels. Projects MUST be synchronized from LEAF and identified by the LEAF Group ID; the WhatsApp feature MUST NOT create substitute Projects.

#### Scenario: An administrator registers records before linking them

- **WHEN** an administrator registers a Company or WhatsApp Number without selecting a Project
- **THEN** each record is saved in its own registry with its own stable ID
- **AND** the Number remains available for later linking without creating a duplicate Number for each Project.

#### Scenario: A Project arrives from LEAF synchronization

- **WHEN** the LEAF integration synchronizes a Project
- **THEN** the registry uses the LEAF Group ID as the Project key and retains the source Project metadata
- **AND** WhatsApp administration does not invent a new Project ID or replace the LEAF identity with a display name.

#### Scenario: An administrator edits a Company name

- **WHEN** an administrator renames a Company
- **THEN** the Company official name changes independently of linked Number labels and LEAF Project names
- **AND** a test label such as “Company WhatsApp live test” is not silently treated as the official Company name.

### Requirement: Reusable ID-based entity relationships

The system MUST persist explicit, auditable Company↔Number, Project↔Company, and Project↔Number relationships by stable IDs. A Project MAY link to multiple Companies and Numbers, and the same Number ID MAY be linked to multiple Companies and Projects. Adding, removing, or changing a relationship MUST NOT duplicate a Number or move, reset, copy, or delete its identity, provider session, history, policy, or analysis data.

#### Scenario: An administrator links a Company and multiple Numbers to a Project

- **WHEN** an administrator edits a LEAF Project and selects a Company and several registered Numbers
- **THEN** the system stores the selected relationships by their existing IDs
- **AND** each selected Number remains one shared registry record with the same identity and data.

#### Scenario: One Number serves multiple Projects

- **WHEN** an administrator links the same Number ID to Projects A and B
- **THEN** both Projects reference the same Number record, provider session, effective policy, and archive
- **AND** the relationship does not create a second Number or project-specific archive copy.

#### Scenario: A Number is relinked

- **WHEN** an administrator removes or adds Company/Project links for a Number
- **THEN** the relationship change is audited and takes effect for access checks
- **AND** the Number's history, identity generation, provider session, policy, and analysis remain with that Number.

### Requirement: System-administration registry and relationship workflows

The system MUST provide authorized administration APIs and usable list/edit pages for Company and Number registries and Project relationships. Ordinary users MUST NOT mutate registries, relationships, or Number policy.

#### Scenario: The Company directory is edited

- **WHEN** an authorized administrator opens a Company record
- **THEN** the administrator can edit its official name and link/unlink registered Numbers
- **AND** the Company list shows the saved name and linked-record status after reload.

#### Scenario: Several Numbers are registered for one Project

- **WHEN** an authorized administrator opens a Project detail page
- **THEN** the page lists all linked Numbers and supports linking or unlinking registered Number IDs
- **AND** the administrator can identify the configured default without creating a separate registration form per Project.

#### Scenario: An ordinary user calls an administration API

- **WHEN** a user without system-administration permission attempts to create, rename, link, unlink, or change Number policy through a direct API request
- **THEN** the request is denied before persistent state changes
- **AND** no client-side control hiding is relied on as the authorization boundary.

### Requirement: User Role and Project access control

The system MUST determine ordinary WhatsApp access from authenticated tenant context, the user's current LEAF Project membership, an active Project↔Number relationship, and the WhatsApp action allowed by the user's current User Role. User Role MUST grant or deny capability; it MUST NOT make a user the Number owner or grant access to unrelated Projects or Numbers. The system MUST recheck membership and role at privileged API and data boundaries.

#### Scenario: A role permits WhatsApp for a Project member

- **WHEN** a user is a current member of a LEAF Project, the Project is linked to a Number, and the user's role permits the requested WhatsApp action
- **THEN** the user can perform only the authorized action against that linked Number
- **AND** the authorization does not depend on a personal phone selection or per-user ownership record.

#### Scenario: The role or Project membership is revoked

- **WHEN** the User Role no longer permits WhatsApp or the user is removed from the LEAF Project
- **THEN** subsequent Number reads, chat actions, and pairing requests are denied
- **AND** the Number, its links, and its retained history are not deleted or transferred.

#### Scenario: A client supplies another Group or Number ID

- **WHEN** a request supplies a Project or Number ID that is not authorized by the authenticated membership, role, and saved relationship
- **THEN** the server denies the request using trusted server-side membership and relationship data
- **AND** the client-supplied IDs do not establish access.

### Requirement: Number-owned administrator policy and shared archive

The system MUST persist and enforce one administrator-managed receive, daily-summary, and time-zone policy per WhatsApp Number. User Role MUST NOT authorize ordinary users to change this policy. Project links to one Number MUST refer to the same full archive.

#### Scenario: Several Projects use one Number

- **WHEN** a Number is linked to Projects A and B
- **THEN** receiving and summaries follow that Number's single administrator-managed policy
- **AND** authorized members of either linked Project reach the same Number archive, subject to tenant, membership, relationship, and role checks.

#### Scenario: An ordinary user calls a policy endpoint directly

- **WHEN** an ordinary user sends a direct request to change receiving, daily summary, or time zone
- **THEN** the request is denied before policy or receiver state changes
- **AND** an authorized administrator can read back the persisted policy and its revision.

#### Scenario: Receiving or summary is disabled

- **WHEN** administration disables receiving or daily summary for a Number
- **THEN** ordinary-user requests cannot restart the disabled behavior
- **AND** the receiver and summary workers continue to enforce the saved Number policy after user logout or Project relinking.

### Requirement: Minimal role-authorized pairing and user work page

The ordinary WhatsApp page MUST resolve its Number from the active LEAF Project and administrator-managed links. It MUST show concise status and necessary chat actions, with a short-lived pairing QR only when needed and permitted by the user's role. It MUST NOT expose personal-account selection or user-controlled company/number policy. Later visits MUST reuse a verified connection.

#### Scenario: An eligible user opens an unpaired Project Number

- **WHEN** a user with current Project membership and the required User Role action opens a Project with one administrator-selected default Number that needs pairing
- **THEN** the page can show a short-lived QR for that exact Number for scanning with the intended WhatsApp phone
- **AND** the system activates it only after provider identity is verified against the administrator's intended Number.

#### Scenario: No unique administrator-configured default exists

- **WHEN** the Project has no eligible Number or its default is missing/ambiguous
- **THEN** the page shows concise administrator-contact guidance
- **AND** it does not ask the user to select a personal account or resolve administration configuration.

#### Scenario: Pairing fails or access is revoked during pairing

- **WHEN** provider identity verification fails, the QR expires, or role/Project access is revoked while pairing is pending
- **THEN** the connection remains inactive and no protected Number data is disclosed
- **AND** the user sees a brief safe status with an actionable retry or administrator-contact path, without raw provider errors.

### Requirement: Number-owned conversations and analysis

The system MUST store WhatsApp source and derived records under tenant and Number identity generation, not Company, Project, or employee ownership. Incremental analysis MUST continue without an authorized user and MUST be idempotent, retain provenance, and avoid resubmitting the full archive on every run.

#### Scenario: A Project link changes while a matter is unresolved

- **WHEN** an administrator relinks a Number to another Project while a WhatsApp-sourced matter remains unresolved
- **THEN** its source and in-scope analysis/backup state remain under the same Number identity generation
- **AND** any external Task/Work Order linkage or case reassignment is handled only by a separately specified integration.

#### Scenario: No eligible user currently has access

- **WHEN** there is no current role-authorized member of any linked Project
- **THEN** newly persisted and changed source records remain eligible for incremental analysis and backup
- **AND** ordinary user data access remains denied.

#### Scenario: Receiver is disconnected

- **WHEN** the WhatsApp provider session is disconnected
- **THEN** analysis and backup continue for records already persisted
- **AND** the system does not claim to have captured messages that the disconnected provider did not deliver.

### Requirement: Number identity changes and tenant isolation

The system MUST represent verified WhatsApp identity changes with explicit Number identity generations. A bare matching phone value MUST NOT be sufficient to inherit a previous generation's history. Numbers, relationships, and derived data MUST remain tenant-isolated. Relationship changes MUST NOT copy archives between Numbers.

#### Scenario: A Number is reassigned to a different Project or Company

- **WHEN** a verified Number is linked to a different Project or Company
- **THEN** its current identity generation and retained history remain under the same Number ID
- **AND** access changes only through the audited links and current User Role/Project membership.

#### Scenario: Number or provider identity is replaced

- **WHEN** a WhatsApp identity is retired or replaced
- **THEN** the prior identity generation remains retained under company policy
- **AND** the replacement starts a separate generation unless an audited migration explicitly authorizes continuity.

#### Scenario: A different Number is enrolled

- **WHEN** a different WhatsApp Number is enrolled for the same Project or Company
- **THEN** it receives its own Number ID/generation and isolated session, history, analysis, and backup scope
- **AND** records are not copied or merged based on matching user, contact name, Company, Project, or label.

### Requirement: Company-line backup and retention

The system MUST include persisted Number-owned source data and derived analysis in the company backup and restore contract regardless of current Company/Project links or user access. Relationship changes and user offboarding MUST NOT trigger deletion. Permanent erasure MUST require an explicit, audited company data-governance operation and MUST respect the applicable retention policy.

#### Scenario: Restore a Number after Project relinking

- **WHEN** a company backup is restored for a Number whose Project links have changed
- **THEN** source records, identity generation, analysis coverage, provenance, and current relationship records are restored under their respective Number and relationship scopes
- **AND** the Number remains available only through current authorized links and role checks.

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
