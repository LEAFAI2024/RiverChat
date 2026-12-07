# Why
Matter currently hides the selected title behind an entire-detail loading screen and presents a plain timeline among duplicated empty Intent/Evidence sections. Lin requested a redesigned, immediately responsive Matter list/detail and a single-column vertical timeline matching the supplied structural reference.

# What Changes
- Show authorized, already-loaded selected list metadata immediately while detail independently loads; retain list/back state and honest loading/error/retry.
- Redesign Matter list/detail with shared semantic theme roles, restrained accent, compact rows, clear heading/status/date hierarchy and one continuous vertical timeline.
- Show true source/date semantics and only available factual content. Hide Intent/score diagnostics without deleting stored data. Event evidence belongs inside its event and is actionable only with a real authorized host callback.
- Carry existing date/source fields through presentation. Inspect the AI projection gap; implement only source-backed hydration that preserves fresh ACL/source revision checks. Unknown factual content remains explicitly unavailable.

# Capabilities
## New Capabilities
- `matter-ui`: responsive authorized Matter navigation and source-backed single-column timeline presentation.
## Modified Capabilities
None.

# Impact
Client Matter.tsx/MatterPage.tsx and colocated tests/localized English strings. Existing shared DTO is read-only unless an explicitly verified missing field needs a same-revision adapter. No prompt, association selector, Hub, graph, delete, ingest, DB or production work. Host candidate fallback currently returns timeline:[]; a visually complete component alone is not timeline hydration. BB2 owns formal integration/release.
