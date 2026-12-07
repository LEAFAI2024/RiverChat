## ADDED Requirements
### Requirement: Immediate scoped navigation
The UI SHALL render selected authorized list title/number/status before full detail resolves, retain the list while navigating back, and independently show detail loading/error/retry. It SHALL NOT display another selected Matter or scope's detail, nor retain private content after an access denial.
#### Scenario: Delayed detail
- **WHEN** a user selects a loaded row and detail remains pending
- **THEN** its heading is visible immediately with an honest loading indicator
#### Scenario: Scope change or denial
- **WHEN** scope/session changes or a detail authorization response denies access
- **THEN** previous private heading/detail is not displayed
### Requirement: Single-column source-backed timeline
The UI SHALL show one vertical continuous rail with nodes and aligned event content, true source icon and text, sourced time semantics and only actual available summary/evidence. It SHALL hide Intent/score diagnostic blocks without modifying stored fields. It SHALL use shared theme roles, keyboard-native controls, English localization and accessible semantic structure.
#### Scenario: Sourced event
- **WHEN** an event includes a verified source kind and source occurrence time
- **THEN** its row shows that source and time identified as source event time
#### Scenario: Missing content
- **WHEN** source summary/evidence or timeline hydration is unavailable
- **THEN** the UI communicates absence without fabricating events, links, dates or factual summaries
### Requirement: Honest performance and delivery evidence
The delivery SHALL distinguish click-to-heading response from data-ready/server latency and SHALL preserve fresh ACL/source revision validation.
#### Scenario: UI shell improves
- **WHEN** the heading appears before a delayed response
- **THEN** verification does not claim that server response latency improved
