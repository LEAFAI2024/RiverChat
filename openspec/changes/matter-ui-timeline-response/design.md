# Context
Source anchor: 3e70cbc90b0af53104324d13ef3eeaa53df0f585; BB2 freshly confirmed same live revision. Sole tree: D:/worktrees/Codex-managed/matter-ui-timeline-20261207/LibreChat, branch codex/matter-ui-timeline-20261207. Existing other Matter/Hub trees are not edited.

# Goals / Non-Goals
Goals: immediate heading on selection, preserved list navigation, scoped access invalidation, readable list/detail, single-column timeline, truthful sourced dates and event content.
Non-goals: association/prompt changes, new sources, deletion, platform/theming redesign, new UI libraries, blanket cache extension, polling, removing authorization.

# Decisions
Visual thesis: calm, precise operational journal using existing typography/theme roles, thin dividers and a continuous rail with modest accent nodes. Content: compact scan-friendly rows; detail heading/status/available created/updated dates; available summary; timeline as dominant content. Interactions: immediate navigation shell, native keyboard buttons and per-event native disclosure when real event content/evidence is available; no ornamental motion.

Use current React Query scope (account/session generation/mode/project) and remount boundaries. Derive shell only from current authorized list, never seed detail cache with a fake complete record. Errors clear shell; no cross-scope data. Fresh server ACL and source hash validation remain intact. Backend latency and click-to-heading are separate metrics.

# Source Impact and Minimal Hydration Dependency
- client/src/components/Leaf/Matter.tsx blob fe31614b9728061172b3766b780726f54968e20b waits for detail before heading and renders score/Intent/empty sections. presentation timeline drops sourceOccurredAt/sourceLocators.
- client/src/components/Leaf/MatterPage.tsx blob d17dc15f659af1fc466b4db9a538e532b6bf9dae has scoped list/detail keys, cancellation/session checks, denial invalidation and currently drops detail createdAt/updatedAt.
- packages/data-provider/src/matter.ts blob d7f970484963f0958d2f368ff2e72772ac875401 already parses createdAt/updatedAt/sourceOccurredAt and per-event locators. No invented observedAt: event.occurredAt must retain its recorded-event semantics; sourceOccurredAt is distinct.
- packages/api/src/leaf/matter/candidates.ts blob 636bd26a6d193eec0a73ca9b4cca0634e21ab4df projects source-checked candidates then fallback detail explicitly timeline:[]; candidate has source hashes but no factual event content/observation dates/locators after projection. Thus UI can independently fix navigation/display, but fallback timeline hydration requires a verified source contract, not generated events from intentSummary.
- packages/api/src/leaf/matter/http.ts blob 6ba8b4e1ec15647d7611d925bb60e172b39993f0 reads Center, projects candidates, fresh resolves/authorizes then compares a second full projection. Do not remove this guard or synthesize events. Investigate minimal validated Center timeline mapping only if same Matter identity/source is verified; otherwise report explicit gap to K before broadening.
Order: independent UI/loading slice, verify same-source mapping, K minimal hydration decision, focused checks and BB2 integration. A UI-only slice cannot claim end-to-end AI timeline completeness.

# Risks / Rollback
Stale private metadata: clear on denied response and scope/session changes. Time ambiguity: label record creation/recorded/source-event distinctly; no request/render mtime or guessed latest update. Source labels derive only explicit kinds. Unknown event summary cannot be replaced by intent. Rollback is this batch's code commit only, no data migration.

# Loading-line Coordination
Loading behavior follows the existing Matter loading/performance work, not a new independent performance architecture. BB2 is checking the exact prior proposal/candidate ref; its code-ready status is unverified. Existing selection-shell WIP is preserved but paused until K resolves that overlap. Visual work must not become a prerequisite for an independently ready loading fix. No claim that the Center page-size release implements Host title-first behavior.

# Formal acceptance follow-up
Lin rejected ae251 UI/data experience. The same change now records FAIL and open source hydration/date/latency gates in tasks4. Compact correction follows K's89c996ac annotated reference and latest Lin steering: single arrow before Matters, spacing before Work, remove the unneeded scope-capture paragraph, compact ID/status/real-date metadata plus adjacent title, and same-axis event rows using horizontal space with collapsed Evidence. No new feature/LLM or replacement dates. The measured live sidebar is905px wide; preview comparison uses that width and explicitly does not prove authenticated data. Backend paths remain read-only for this UI owner; K coordinates unique Host/Center writers.
