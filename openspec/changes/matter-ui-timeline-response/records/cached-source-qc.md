# Cached-source invalidation regression

Base: 823008b3b7660a3116cc24f16543cd4736b79be9. Scope: existing MatterPage.spec.tsx only plus this record. No runtime correction was needed: the existing 403/409 accessDenied path clears scope queries and fails closed; a successful typed unavailable result replaces the old source evidence.

Three new focused regressions first load an available original user text and opening target into React Query, verify both are visible and cached, then invalidate that exact active detail query. Fresh 403, fresh409 and 200 sourceEvidence=unavailable each remove the formerly visible original text and link, and remove both sourceText and conversation target from the cache. Denials display the detail error; unavailable displays a single honest notice. Fixtures are explicit synthetic data and do not prove deployed authorization.

Verification: both component suites59/59 PASS, scoped ESLint/import/Prettier, full owning client noEmit0, OpenSpec strict and diff PASS. Logs: D:/worktrees/XYZ/envs/matter-ui-timeline-20261207/cached-source-*. No provider/runtime/DB/container/browser operations; no data caps, prompts, source schema, cache duration or authorization behavior changed. First test run had an overstrict exact button-name fixture lookup; corrected to its actual accessible label, not a runtime change.

Code-integrity: no fabricated customer data, no hidden fallback, no silent error handling, no physical deletion. Source and cached-state inspection performed; tests exercise the real component/query state and mock only HTTP boundary. No product acceptance or latency claim. No uncommitted runtime changes; existing required ignored environment outputs retained.
