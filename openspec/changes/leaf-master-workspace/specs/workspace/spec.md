## ADDED Requirements

### Requirement: Stable Master entry

The system SHALL return to one persistent Master conversation per user and tenant.

#### Scenario: Repeated entry

- **WHEN** the owner opens the LEAF Assistant entry repeatedly or concurrently
- **THEN** the same Master conversation is returned without creating extra rooms

### Requirement: Authorized purpose discovery

The system SHALL list and edit only owned, currently readable ordinary windows,
and SHALL preserve user-edited purpose text with optimistic revision checks.

#### Scenario: Membership revoked

- **WHEN** a previously readable Group window is no longer authorized
- **THEN** discovery and dispatch exclude or reject it before exposing its metadata

### Requirement: Real conversation wake-up

The Master SHALL enqueue a durable continuation in the chosen existing Agent
conversation, preserving its normal human interaction and approval behavior.

#### Scenario: Target busy

- **WHEN** a target is still executing another turn
- **THEN** the new instruction waits in the existing queue without overwriting drafts

#### Scenario: Repeated delivery

- **WHEN** a request is retried with the same identity and intent
- **THEN** the existing receipt is returned without another effective instruction

### Requirement: Communication boundaries

The system SHALL distinguish dispatch admission, human receipt and work completion.
Master routing SHALL NOT confer cross-employee assignment authority.

#### Scenario: Dispatch acknowledged

- **WHEN** the queue accepts an instruction
- **THEN** the UI reports queued/admitted status, not human approval or work completion

### Requirement: Due To-Do execution

The system SHALL execute due one-time and recurring To-Do occurrences through a
registered backend scheduler/worker without requiring an open browser.

#### Scenario: Explicit valid destination

- **WHEN** an authorized To-Do becomes due with a currently valid designated window
- **THEN** the backend queues execution directly in that ordinary work window
- **AND** Master is not invoked merely to repeat an already determined routing decision

#### Scenario: Browser closed

- **WHEN** a To-Do is due and the backend is running while the owner's browser is closed
- **THEN** execution and its persisted result do not depend on browser interaction

### Requirement: Master fallback routing

The system SHALL wake the owner's fixed Master for a missing or unsuitable To-Do
destination while retaining the original work identity and current access boundaries.

#### Scenario: Window renamed

- **WHEN** a designated window has only changed its display name
- **THEN** the stable window ID continues to identify it without losing the To-Do

#### Scenario: Destination deleted or repurposed

- **WHEN** the destination no longer exists or its purpose is no longer appropriate
- **THEN** Master chooses a currently authorized suitable window or asks the user
- **AND** the original instruction is not blindly executed in the old destination

#### Scenario: No suitable existing window

- **WHEN** Master cannot identify a suitable existing destination
- **THEN** Master can propose a new window and awaits the user's workspace decision
- **AND** it does not silently create or reorganize the user's workspace

### Requirement: Correlated work execution and human intervention

The system SHALL correlate each To-Do occurrence, its dispatch and execution with
the actual work window, retaining separate delivery, human receipt and business states.

#### Scenario: Approval required

- **WHEN** execution reaches a step requiring approval
- **THEN** the work waits in its target window and records that state on the same work
- **AND** a user decision resumes or rejects that work without creating a duplicate task

#### Scenario: Duplicate due-time or fallback delivery

- **WHEN** a scheduler or Master delivery retries the same work occurrence
- **THEN** it reuses the durable occurrence/dispatch identity instead of starting a second effective execution

#### Scenario: Execution fails

- **WHEN** execution fails or cannot be confirmed after a restart
- **THEN** the persisted work shows the failure or uncertainty and an explicit retry path
- **AND** neither queued delivery nor AI acknowledgement is reported as business completion
