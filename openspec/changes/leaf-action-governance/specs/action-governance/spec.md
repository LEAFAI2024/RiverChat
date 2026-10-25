## ADDED Requirements

### Requirement: System administrators can inspect and edit Project scoring

The system MUST expose the scoring table in system Admin. It MUST display the
standard factors, current saved weights, threshold, financial approval rules and
policy history. It MUST use LEAF Group ID as Project identity. Ordinary users MUST
NOT modify this policy. Missing policy MUST NOT become an implicit saved default.

#### Scenario: An administrator edits a saved Project policy

- **WHEN** the administrator saves the exact currently displayed policy version
- **THEN** the system appends a new version with old/new values, actor and time
- **AND** a competing stale save fails with a version conflict without overwriting.

#### Scenario: An administrator tests the supplied calculation cases

- **WHEN** the administrator simulates the six official factor vectors
- **THEN** the baseline parameters yield 6, 10, 17, 18, 20 and 26
- **AND** saved parameter changes affect that Project's subsequent simulation
- **AND** simulation performs no WhatsApp dispatch or other external action.

### Requirement: Scoring does not manufacture evidence or execution permission

The system MUST retain assessment policy versions. Missing or invalid factors,
unknown amount and missing policy MUST remain unscorable. Financial levels F4/F5
MUST require approval regardless of score or a changed threshold. Execution MUST
also satisfy current authorization and approval, independently of score.

#### Scenario: The amount cannot be reliably classified

- **WHEN** no trusted assessment supplies an amount category
- **THEN** the system requires review and does not substitute A0 or a guessed score.

### Requirement: Original instruction and actual action history remain separate

The system MUST preserve verified original human text and source identity. AI
actions MUST bind to that instruction, tenant, owner, Project and attempt. Outcome,
approval and reporting MUST remain separate. An awaiting approval event MUST NOT
count as a definitive blocked outcome or completed report.

#### Scenario: An uncertain dispatch later receives a confirmed result

- **WHEN** the same action attempt receives actual confirmation
- **THEN** it can retain both uncertainty and the confirmed outcome as evidence
- **AND** success and failure cannot become contradictory definitive outcomes
- **AND** reporting identifies the actual terminal outcome for that same source.

#### Scenario: A user's Project access is revoked

- **WHEN** the user reads their Action Log after membership changes
- **THEN** the server intersects owner history with currently authorized Projects
- **AND** empty membership cannot broaden access or expose another owner's data.

### Requirement: Real WhatsApp tools share one governed execution path

The primary authenticated LEAF agent MUST use the assigned-number tools for
number lookup, chat lookup, captured message lookup and text sending. Every call
MUST bind its actual SDK tool-call ID, agent, response ID and generation epoch to
the persisted human instruction. Source saving, native approval and policy
versions MUST be verified server-side; model arguments are not authority.

#### Scenario: A single-tenant native instruction has no tenant field

- **WHEN** the trusted native request namespace is unscoped
- **THEN** the reader checks exact owner, conversation, human ID and field absence
- **AND** it preserves actual text and time without migrating or inventing tenant data
- **AND** a named-tenant message cannot satisfy that lookup.

#### Scenario: A human confirms an edited draft after policy changes

- **WHEN** a human confirms the final draft and execution verifies the native receipt
- **THEN** the exact final text is sent without another CRS or policy-version veto
- **AND** original proposal, human edit/approval and actual dispatch remain distinct events
- **AND** revoked role, assignment or membership still prevents unauthorized execution
- **AND** the system must not fall back to an old unlogged tool or legacy AI reply endpoint.

#### Scenario: An authorized user queries WhatsApp messages

- **WHEN** the current user, Project and assigned-number permissions allow the query
- **THEN** no CRS assessment or CRS draft approval is requested
- **AND** the actual instruction, read operation and result evidence are recorded.

#### Scenario: Cancellation races provider dispatch or read completion

- **WHEN** cancellation wins before a committed start fence
- **THEN** a later start is rejected before provider invocation
- **AND** a committed start without a confirmed outcome is recorded as unconfirmed
- **AND** one action attempt cannot gain two contradictory definitive outcomes.

#### Scenario: Audit delivery fails after the provider accepted a message

- **WHEN** Mongo delivery or its acknowledgement fails
- **THEN** the immutable SQL event is retried with the original identifiers
- **AND** neither the sender nor a new client request ID is invoked by delivery retry
- **AND** the UI distinguishes queued reporting from a recorded in-app report.
