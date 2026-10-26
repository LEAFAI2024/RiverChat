- [x] Inspect sidebar, Conversation, LEAF visibility, Schedule and queued-turn paths.
- [x] Record authorized scope and Message Board compatibility boundaries.
- [x] Implement persistent Master identity and protected metadata methods (source only).
- [x] Add configured API, LEAF visibility and durable dispatch composition (source only).
- [x] Give verified Master a common workspace command capability (source only).
- [x] Implement fixed entry and purpose/dispatch UI with localized error states (source only).
- [x] Connect the registered one-time instruction wake producer to the existing durable queue (source and focused tests).
- [ ] Extend recurring Schedule records to the same Master fallback and work correlation contract.
- [x] Implement valid-target routing and fixed-Master fallback with a durable occurrence identity (source and focused tests).
- [x] Correlate exact occurrence/queued receipt/generation and explicit approval waiting; persist terminal outcome before cleanup (source and focused tests).
- [ ] Carry the same work identity through subsequent Master-to-window business delegations.
- [ ] Support ambiguous/no-suitable-window decisions without automatic workspace restructuring.
- [ ] Verify browser-closed execution, backend restart, duplicate delivery and invalid-target recovery.
- [x] Verify identity, permissions, revision conflicts, retries and execution in focused unit/data-store suites; live acceptance remains open.
- [ ] Obtain independent subagent QC and address findings.
- [ ] Commit exact intended paths and hand source/evidence to BB.
- [ ] BB integrates/deploys and records a user-testable version and rollback point.

Final source QA on 2026-10-27: 563 distinct tests passed across 34 suites;
6 PostgreSQL cases in the session suite were skipped. The separate original-session
workspace PostgreSQL integration suite was not executed. Provider and client full
typechecks passed. API and data-schema full typechecks remain red with respectively
30 and 12 diagnostics, identical to an isolated source/declaration build of the
base commit; this is zero introduced diagnostics, not a passing full typecheck.
Builds passed. Independent source QC findings were addressed; exact-commit QC,
normal commit hooks and BB deployment acceptance must still be recorded in the
handoff. No live service, production data or browser was changed during source QA.
