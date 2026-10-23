## ADDED Requirements

### Requirement: Independent WhatsApp Number, Company, Project, and User directories

The system MUST keep WhatsApp Numbers, Companies, PMS/LEAF Projects, and Users as separate entities with stable identities. A Number MUST NOT be owned by a Project, Company, administrator, or employee. Company names MUST be independent from Number labels. Projects MUST be persisted from PMS/LEAF sync and keyed by LEAF Group ID. Users MUST resolve to canonical system identities.

#### Scenario: An administrator registers records before linking them

- **WHEN** an administrator registers a Company or WhatsApp Number without selecting a Project
- **THEN** each record is saved in its own registry with its own stable ID
- **AND** the Number remains available for later linking without creating a duplicate Number for each Project.

#### Scenario: A Project arrives from PMS/LEAF synchronization

- **WHEN** a trusted PMS/LEAF sync returns a Project
- **THEN** the registry uses the LEAF Group ID as the Project key and retains the source Project metadata
- **AND** the system persists the source name and last successful sync/observation time for administration and later reads
- **AND** WhatsApp administration does not invent a new Project ID or replace the LEAF identity with a display name.

#### Scenario: A user's partial membership sync omits another Project

- **WHEN** an individual user's verified membership response contains only that user's current Projects
- **THEN** the system upserts the Projects returned by that response
- **AND** it does not mark any other Project removed or delete its relationships based on that partial response.

#### Scenario: An administrator edits a Company name

- **WHEN** an administrator renames a Company
- **THEN** the Company official name changes independently of linked Number labels and LEAF Project names
- **AND** a test label such as “Company WhatsApp live test” is not silently treated as the official Company name.

### Requirement: Independent integration resource registries and links

Each Email, Calendar, Document, and WhatsApp resource MUST have a stable internal ID, integration type, provider identity/reference, and protected server-side credential/connection reference. Company, User, and LEAF Project MAY have audited many-to-many links to resources. A link MUST NOT by itself establish ownership or access. WhatsApp's current User↔Number pairing/use assignment is a separate operational record.

#### Scenario: An administrator links one resource to several Projects

- **WHEN** an administrator links the same registered resource to more than one Project
- **THEN** each Project stores a link to the same resource ID
- **AND** the system does not clone the provider identity or resource data.

#### Scenario: A resource link does not establish ownership

- **WHEN** an administrator links an Email, Calendar, Document, or WhatsApp resource to a Company, User, or Project
- **THEN** the link records the configured relationship
- **AND** it does not assign resource ownership or access outside the configured policy.

### Requirement: LEAF Project context switching resolves configured resources

The app MUST let an authorized User switch among PMS/LEAF Projects under the configured access policy and User Role. A LEAF Group ID MUST remain distinct from LibreChat chat-Project IDs. The selected Project MUST resolve only its configured integration resources. Switching context MUST update the UI and MUST NOT fall back to a resource from the previous Project.

#### Scenario: Company-linked resources and WhatsApp Numbers resolve independently

- **WHEN** Project A links to Company A, Project B links to Company B, the Companies have different Email or Calendar resources, and each Project has an administrator-configured direct WhatsApp Number link
- **THEN** switching Projects resolves Email and Calendar through the selected Project's configured Company path
- **AND** it resolves WhatsApp through that Project's direct Number link, which may reference the same Number as another Project or a different Number
- **AND** changing the Project↔Company link does not silently change the Project↔Number link or copy any provider data.

#### Scenario: Two Projects use different Email and Calendar resources

- **WHEN** an authorized User switches from Project A to Project B and the Projects have different registered Email accounts or Calendars
- **THEN** Email and Calendar views and tool operations resolve only the resources configured and authorized for the selected Project
- **AND** switching context does not transfer or copy provider data between the Projects.

#### Scenario: Two Projects use different Documents resources

- **WHEN** an authorized User switches Projects that link different Document resources
- **THEN** the Documents view and MCP operations resolve the selected Project's configured Document resource(s)
- **AND** the link does not determine who owns the Documents or grant access outside the configured policy.

#### Scenario: A WhatsApp Number is shared or differs by Project

- **WHEN** Project A and Project B link the same WhatsApp Number, or link different Numbers
- **THEN** each selected Project resolves the saved Number relationship without creating duplicate Number identities or archives
- **AND** cross-Project search/history visibility follows an explicit tenant policy; the system does not assume full sharing or isolation.

#### Scenario: A Project has no configured resource or the policy denies it

- **WHEN** the selected Project has no configured resource for an integration, or the User is not authorized for the configured resource
- **THEN** that integration shows an empty/not-configured or access-denied state
- **AND** no request falls back to the previous Project's account, resource, or context.

### Requirement: Explicit integration resource resolution paths

Administrators MUST configure each integration's resource resolution path as Project→Company→resource or direct Project→resource. WhatsApp MUST resolve through direct Project↔Number links, independently of Project↔Company. Missing or ambiguous mappings MUST fail closed.

#### Scenario: Company-linked resources and WhatsApp Numbers resolve independently

- **WHEN** Project A links to Company A, Project B links to Company B, the Companies have different Email or Calendar resources, and each Project has an administrator-configured direct WhatsApp Number link
- **THEN** switching Projects resolves Email and Calendar through the selected Project's configured Company path
- **AND** it resolves WhatsApp through that Project's direct Number link, which may reference the same Number as another Project or a different Number
- **AND** changing the Project↔Company link does not silently change the Project↔Number link or copy any provider data.

### Requirement: Trusted Project context for backend and MCP calls

The backend MUST validate the selected LEAF Group against trusted synchronized Projects and current access policy. API and MCP adapters MUST resolve resources from saved links for that context and MUST enforce authorization on each operation. Client-supplied identifiers MUST NOT override server-resolved context.

#### Scenario: A client or MCP tool supplies a different Project/resource ID

- **WHEN** a UI, API, or MCP request supplies a Project/resource identifier that conflicts with trusted active context or configured policy
- **THEN** the server rejects the request before returning or mutating protected integration data
- **AND** client-provided identifiers do not override the server-resolved Project/resource context.

### Requirement: Reusable ID-based entity relationships and current user assignment

The system MUST store auditable Company↔Number, Project↔Company, and Project↔Number relationships by stable IDs. PMS/LEAF supplies User↔Project membership. System administration MUST assign a current User to a Number and retain reassignment history. One Number has at most one current User; one User MAY have multiple Numbers. Relationship changes MUST NOT move or delete Number identity, session, history, policy, or analysis.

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

#### Scenario: The administrator reassigns a Number to another User

- **WHEN** an administrator changes the current User assigned to a Number
- **THEN** the previous and next User IDs, actor, reason, and time are retained in assignment history
- **AND** the Number's identity, provider session, archive, policy, analysis, and Project links stay with the same Number ID.

### Requirement: System-administration registry and relationship workflows

The system MUST provide authorized administration APIs and usable list/detail/edit pages for Company and Number registries, persisted PMS/LEAF Projects, canonical system Users, and their relationships/assignments. Ordinary users MUST NOT mutate registries, relationships, assignments, or Number policy.

#### Scenario: The Company directory is edited

- **WHEN** an authorized administrator opens a Company record
- **THEN** the administrator can edit its official name and link/unlink registered Numbers
- **AND** the Company list shows the saved name and linked-record status after reload.

#### Scenario: Several Numbers are registered for one Project

- **WHEN** an authorized administrator opens a Project detail page
- **THEN** the page lists all linked Numbers and supports linking or unlinking registered Number IDs
- **AND** the administrator can identify the configured default without creating a separate registration form per Project.

#### Scenario: The administrator reviews the Project directory

- **WHEN** an authorized administrator opens the Project list
- **THEN** the system shows locally persisted PMS/LEAF Projects with source IDs, names, sync freshness, and relationship status
- **AND** selecting a Project shows its Company, linked Numbers, and current LEAF Users/memberships.

#### Scenario: The administrator reviews Users and current Number use

- **WHEN** an authorized administrator opens the User or Number directory
- **THEN** the User view shows each canonical user's current User Role, synchronized Projects, and assigned Numbers
- **AND** the Number view shows its current assigned User and prior audited reassignment history without implying user ownership of Number data.

#### Scenario: An ordinary user calls an administration API

- **WHEN** a user without system-administration permission attempts to create, rename, link, unlink, or change Number policy through a direct API request
- **THEN** the request is denied before persistent state changes
- **AND** no client-side control hiding is relied on as the authorization boundary.

#### Scenario: An ordinary user attempts to reassign a Number

- **WHEN** an ordinary user attempts to update a User↔Number assignment through a direct API request
- **THEN** the request is denied before persistent state changes
- **AND** the current assignment and its history remain unchanged.

### Requirement: User Role is a WhatsApp capability gate

For every WhatsApp action, the system MUST check the authenticated tenant and the user's current User Role capability. A role grants capability; it MUST NOT alone grant access to every Number or permit changes to administrator policy.

#### Scenario: The User Role denies an action

- **WHEN** a user's role does not permit a requested WhatsApp action
- **THEN** the server denies that action before protected data is returned or changed.

### Requirement: Tenant-configured WhatsApp data access policy

Each tenant MUST configure the trusted membership, relationship, or assignment facts required for each WhatsApp data action. Existing links and User↔Project membership MUST NOT be product-wide access defaults. A missing, ambiguous, or unresolved policy MUST deny access. Pairing additionally requires the current administrator-managed User↔Number assignment and the role's pairing capability.

#### Scenario: A configured policy allows a User to read a Number

- **WHEN** a User's role permits the requested WhatsApp action and the trusted facts satisfy that tenant's saved access policy for a Number
- **THEN** the User can perform only the authorized action against that Number
- **AND** changing the policy's selected facts changes the access decision without changing Number identity or data ownership.

#### Scenario: No access policy has been configured

- **WHEN** an ordinary User requests Number data and no unambiguous tenant access policy applies
- **THEN** the request is denied before protected data is returned
- **AND** the system does not infer authorization from an existing Company, Project, Number, or membership link.

#### Scenario: A required policy fact or User Role capability is revoked

- **WHEN** a trusted fact required by the configured policy is revoked
- **THEN** subsequent Number reads, chat actions, and pairing requests are denied
- **AND** the Number, its links, and its retained history are not deleted or transferred.

#### Scenario: A client supplies another Group or Number ID

- **WHEN** a request supplies a Project or Number ID that does not satisfy the tenant's configured access policy and the User Role action
- **THEN** the server denies the request using trusted server-side policy and source data
- **AND** the client-supplied IDs do not establish access.

### Requirement: Number-owned administrator policy and shared archive

The system MUST persist and enforce one administrator-managed receive, daily-summary, and time-zone policy per WhatsApp Number. User Role MUST NOT authorize ordinary users to change this policy. Project links to one Number MUST refer to the same full archive.

#### Scenario: Several Projects use one Number

- **WHEN** a Number is linked to Projects A and B
- **THEN** receiving and summaries follow that Number's single administrator-managed policy
- **AND** both Projects still refer to the same Number archive
- **AND** whether a User from either Project may read that archive is decided by the tenant's configured access policy and the User Role action, not by the link alone.

#### Scenario: An ordinary user calls a policy endpoint directly

- **WHEN** an ordinary user sends a direct request to change receiving, daily summary, or time zone
- **THEN** the request is denied before policy or receiver state changes
- **AND** an authorized administrator can read back the persisted policy and its revision.

#### Scenario: Receiving or summary is disabled

- **WHEN** administration disables receiving or daily summary for a Number
- **THEN** ordinary-user requests cannot restart the disabled behavior
- **AND** the receiver and summary workers continue to enforce the saved Number policy after user logout or Project relinking.

### Requirement: Minimal role-authorized pairing and user work page

The ordinary WhatsApp page MUST resolve only Numbers authorized by the active tenant access policy and the user's role. It MUST show concise status and necessary chat actions, with a short-lived pairing QR only when needed, the current User↔Number assignment matches, and the role permits pairing. It MUST NOT expose personal-account selection or user-controlled company/number policy. An unset/ambiguous policy or assignment MUST fail closed. Later visits MUST reuse a verified connection.

#### Scenario: An eligible user opens an unpaired Project Number

- **WHEN** a User whose role and current User↔Number assignment permit pairing opens an authorized Number that needs pairing
- **THEN** the page can show a short-lived QR for that exact Number for scanning with the intended WhatsApp phone
- **AND** the system activates it only after provider identity is verified against the administrator's intended Number.

#### Scenario: No unique administrator-configured default exists

- **WHEN** the configured access policy does not resolve one eligible Number for the current action or the User's assignment is missing/ambiguous
- **THEN** the page shows concise administrator-contact guidance
- **AND** it does not ask the user to select a personal account or resolve administration configuration.

#### Scenario: Pairing fails or access is revoked during pairing

- **WHEN** provider identity verification fails, the QR expires, or the role, configured access policy, or current assignment is revoked while pairing is pending
- **THEN** the connection remains inactive and no protected Number data is disclosed
- **AND** the user sees a brief safe status with an actionable retry or administrator-contact path, without raw provider errors.

### Requirement: Number-owned conversations and analysis

The system MUST store WhatsApp source and derived records under tenant and Number identity generation, not Company, Project, or employee ownership. Incremental analysis MUST continue without an authorized user and MUST be idempotent, retain provenance, and avoid resubmitting the full archive on every run.

#### Scenario: A Project link changes while a matter is unresolved

- **WHEN** an administrator relinks a Number to another Project while a WhatsApp-sourced matter remains unresolved
- **THEN** its source and in-scope analysis/backup state remain under the same Number identity generation
- **AND** any external Task/Work Order linkage or case reassignment is handled only by a separately specified integration.

#### Scenario: No eligible user currently has access

- **WHEN** no current User satisfies the role and the tenant's configured access policy for a Number
- **THEN** newly persisted and changed source records remain eligible for incremental analysis and backup
- **AND** ordinary user data access remains denied until a User satisfies the configured policy.

#### Scenario: Receiver is disconnected

- **WHEN** the WhatsApp provider session is disconnected
- **THEN** analysis and backup continue for records already persisted
- **AND** the system does not claim to have captured messages that the disconnected provider did not deliver.

### Requirement: Number identity changes and tenant isolation

The system MUST represent verified WhatsApp identity changes with explicit Number identity generations. A bare matching phone value MUST NOT be sufficient to inherit a previous generation's history. Numbers, relationships, and derived data MUST remain tenant-isolated. Relationship changes MUST NOT copy archives between Numbers.

#### Scenario: A Number is reassigned to a different Project or Company

- **WHEN** a verified Number is linked to a different Project or Company
- **THEN** its current identity generation and retained history remain under the same Number ID
- **AND** data access changes only according to the current tenant access policy and User Role, while pairing also follows the current audited User↔Number assignment.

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
- **AND** the Number remains available only through the current tenant access policy and role checks.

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
