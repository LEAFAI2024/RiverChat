## ADDED Requirements

### Requirement: Compact photo previews and scoped draft recovery
The WhatsApp conversation MUST present original images as bounded thumbnails that open an enlarged viewer on explicit selection. Consecutive photos from the same known sender, chat, direction and local day, with at most a sixty-second consecutive gap, MAY be displayed as a compact photo group without creating a source album identifier. The group MUST show at most four preview tiles and a remaining-photo count; other originals MUST be retrieved only when selected. Original message IDs, bodies, captions and timestamps MUST remain available.

Draft restoration failures in the AI composer MUST NOT insert a global normal-flow banner or an unrelated WhatsApp alert. Technical diagnostics and encrypted draft retention MUST remain intact. A draft version conflict MUST affect only its authoritative composer scope; unrelated admitted composers MUST remain usable. Conflicting versions MUST NOT be discarded or overwritten automatically.

#### Scenario: A photo group contains more than four messages
- **WHEN** a qualifying group contains six original photo messages
- **THEN** the conversation shows four tiles with a +2 indicator
- **AND** opening the viewer permits navigation to all six originals without mounting every hidden preview

#### Scenario: An unrelated AI draft has a version conflict
- **WHEN** the user opens WhatsApp or a different admitted AI conversation
- **THEN** no global draft-recovery banner pushes the page below its viewport
- **AND** the affected original draft and its diagnostic remain retained

### Requirement: Real owner-initiated personal connection
The system SHALL offer Connections > WhatsApp in Settings for authenticated
LEAF owners. New account paths and identities SHALL be server-generated and
owner-isolated. A pairing QR SHALL originate from the genuine provider session,
be short-lived, and be exposed only to the initiating owner. Archive presence
SHALL NOT be represented as a connected phone. Pairing, cancellation, expiry,
receiver failures and shutdown SHALL have truthful states and owned-process
cleanup. Reception SHALL NOT send messages or enable AI reply implicitly.

#### Scenario: Another owner requests the pairing state
- **WHEN** a signed-in owner requests another owner's account or QR
- **THEN** no QR, messages, path or session secrets are disclosed and no provider operation runs.

### Requirement: Simple private daily summary
The system SHALL generate a basic AI summary from the selected owner's captured
messages for an explicit local-day interval, save its source coverage and
provenance, and expose it only to that owner. Daily 22:00 generation SHALL require
explicit opt-in and a durable processing boundary. Model failures and uncovered
source messages SHALL NOT be represented as a completed summary. Source changes
SHALL invalidate or clearly mark affected summaries as stale.

#### Scenario: The model or credentials are unavailable
- **WHEN** summary generation cannot run its configured model
- **THEN** generation fails visibly without publishing a fabricated summary or advancing the successful boundary.

### Requirement: Compact responsive inbox toolbar
The system SHALL place the inbox title, owner-bound personal-account selection and participation settings in a compact desktop toolbar. Capture SHALL run automatically on page entry with a selected authorized account and on account changes, without a manual Sync button. It SHALL not reserve a separate row for static sync instructions. Mobile controls SHALL remain accessible without horizontal page overflow. Successful sync feedback SHALL disappear after three seconds; failures SHALL remain visible with a Retry action.

#### Scenario: Inspecting captured messages
- **WHEN** the owner opens the personal inbox on desktop or mobile
- **THEN** account selection and settings remain accessible, capture starts automatically for the selected authorized account, and unnecessary permanent header space is removed without changing ownership or source validation.

#### Scenario: Restoring account selection
- **WHEN** the page opens with a remembered account ID
- **THEN** it only restores and captures an account present in the current authorized list; an unrecognized ID never authorizes capture.

#### Scenario: Successful versus failed sync feedback
- **WHEN** capture completes successfully
- **THEN** genuine captured/reconciled counts are shown for three seconds and disappear without a user click; a failed capture instead retains its error and Retry action.

### Requirement: Newest-message-first captured chat results
The system SHALL order chat lists and search results by source latest-message timestamp descending, including phone-originated outgoing messages. Refresh SHALL use fresh cursors across loaded chat pages without appending retired cached rows or applying name sorting.

#### Scenario: Source timestamp changes after capture
- **WHEN** capture changes a conversation's latest-message timestamp
- **THEN** refreshed full and filtered lists follow the new source time order across page boundaries.

### Requirement: Source-preserving message presentation
The system SHALL display original text with clickable valid HTTP/HTTPS URLs, preserving source spelling, whitespace and punctuation. It SHALL NOT execute source HTML or render Markdown into remote images, frames or previews. Credentials-bearing and unsupported-protocol links SHALL remain text. Identical text and media caption MAY be displayed once; differing content SHALL remain visible. Attachment filename/MIME diagnostics MAY be collapsed without changing stored originals.

#### Scenario: A received message contains a meeting URL
- **WHEN** the captured message contains a valid HTTP/HTTPS URL
- **THEN** it can be opened in a separate tab without executing message markup or automatically contacting the link destination.

### Requirement: Original media and economical AI context
The system SHALL distinguish original image/audio/video files from attachment metadata. Media playback SHALL require verified owner-scoped files and must report missing/download failure explicitly. AI context SHALL retain source references, content, speakers and time while avoiding structurally duplicated IDs and exactly duplicated text/caption. It SHALL NOT infer image/audio content from metadata or silently discard messages using guessed system-event classifications.

Visible image, video, GIF and sticker attachments SHALL automatically retrieve verified original media when absent from the local cache, without a manual download prerequisite. Off-screen attachments SHALL not initiate retrieval. Video SHALL load metadata and expose playback controls without autoplay. Documents SHALL retain explicit retrieval/save actions. Automatic retrieval SHALL serialize per authenticated account/session, wait for the receiver to finish resuming, retire queued work on owner/session/unmount/visibility changes, and expose failures without an automatic retry loop or a fabricated preview.

#### Scenario: Open a conversation with an uncached image
- **WHEN** an authorized image message enters the visible conversation viewport
- **THEN** the original file is retrieved and displayed without a Download click, while ownership, byte/hash checks and receiver coordination remain enforced

#### Scenario: Visible video preview
- **WHEN** a verified video becomes available
- **THEN** its metadata is loaded with playback controls, without starting playback automatically or saving a browser download

#### Scenario: Media metadata exists but the original file is not captured
- **WHEN** a message has media metadata but no available verified original file
- **THEN** the UI reports that the attachment is unavailable, rather than inventing a preview, transcript or successful playback.

### Requirement: Owner-isolated personal inbox
The system SHALL derive tenant and user identity from the authenticated server context and SHALL only expose explicitly bound personal WhatsApp accounts. Client-supplied owners, source paths and session keys SHALL be rejected.

#### Scenario: Cross-user request
- **WHEN** a signed-in user requests another user's account or chat
- **THEN** the server returns no private data and does not modify records or invoke a connector.

### Requirement: Receiving independent of AI
The system SHALL preserve source messages while AI is Off. It SHALL keep per-account default participation and optional per-chat overrides. Auto reply SHALL remain unavailable until a verified durable generation/send path exists.

#### Scenario: Owner disables AI
- **WHEN** the owner changes participation to Off
- **THEN** incoming messages remain accessible and the participation revision invalidates pending AI output.

### Requirement: Complete and truthful source capture
The system SHALL preserve exact source IDs, timestamps, direction and available content. Source traversal SHALL use persistent cursors without treating a page size as a total cap. Missing required fields, failed reads and incompatible schemas SHALL fail explicitly. Source edits, tombstones and purges SHALL be reconciled before retained messages are represented as current.

#### Scenario: More than one source page
- **WHEN** the source contains more messages than one import batch
- **THEN** the system traverses every batch and reports the actual captured count and cursor, not a fabricated total.

### Requirement: Independent daily work summary
The system SHALL summarize once daily at the configured 22:00 cutoff, persist the last successful boundary, and catch up after offline periods. Summary participation SHALL be separate from reply participation. Headquarters reports SHALL include only explicitly approved work-linked material.

#### Scenario: Offline at the cutoff
- **WHEN** the account worker resumes after 22:00
- **THEN** it processes the uncovered interval without duplicating a successful report or exporting private conversations.

### Requirement: Authenticated private agent reads
The system SHALL bind private WhatsApp read tools to the authenticated request owner, independently of PMS Group permission. It SHALL verify the native LEAF session before each invocation and before returning private results. Tools SHALL expose only configured, captured accounts and messages, with explicit captured-only provenance and traversable cursors. Model-supplied owners, filesystem paths and session keys SHALL be rejected.

#### Scenario: Logout during a tool read
- **WHEN** the owner logs out while a private message tool is reading stored messages
- **THEN** the result is discarded and subsequent invocations return no private data.

#### Scenario: Personal account without a selected PMS Group
- **WHEN** an authenticated user with an explicitly configured personal binding has no selected PMS Group
- **THEN** personal read tools can be bound without granting access to another user's messages or bypassing conversation authorization.
