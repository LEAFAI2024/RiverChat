# WhatsApp background capture performance repair

> Historical snapshot from 2026-10-09. The image digest, startup result, health, counters, and measurements below describe that observation only; they do not establish the current runtime state.

## Status

Released through the formal runtime image updater and root startup wrapper.
API image: `sha256:9639c8adb205952f2cdbc71ddf93e746b5764196005252233a9853558d75d7e4`.
Startup returned RUNTIME_READY; API is healthy. No database volume was replaced.

## Observed source and runtime evidence

- `connection.ts` requests background capture every three seconds, even when
  the receiver has not reported new content. Its existing overlap guard prevents
  simultaneous captures in one job, but does not prevent repeated idle work.
- `source.ts` starts its row cursor at zero on every read, including old messages,
  edits and tombstones. This preserves reconciliation but repeats a full scan.
- `store.ts` previously updated already-identical message payloads and already
  removed tombstones on conflict; every batch also updated the account cursor.
- Parent observed API CPU 38.57–40.84% and about 888–890 MiB RAM in Docker
  samples. These are container percentages, not whole-machine CPU percentages.
- Two readonly PostgreSQL observations returned message update counts
  34,152,391 and 34,179,143. These cumulative counters are not unique message
  counts, and their difference does not by itself attribute all Node CPU usage.

## Changes under verification

- Message updates require an actually distinct timestamp or JSON payload.
- Tombstone updates require a change in removal/payload/timestamp state.
- Source cursor updates occur only when the supplied cursor advances.
- Repeated canonical source claims do not rewrite the same account.
- Background captures retain a bounded, scoped SQLite reader and compare SQLite
  data_version. Unchanged rounds skip scanning; changed rounds fully reconcile.
  Manual refresh remains a full read. Failure does not checkpoint; replacement,
  eviction and idle reopening force full reads. Shutdown closes retained readers.

No CPU quotas, reduced permission checks, message deletion or interval-only
workaround are included in this repair.

## Parent verification so far

- Combined source/store and opt-in real isolated PostgreSQL tests: 60 passed.
- ESLint on all six implementation/test files: zero warnings/errors.
- PostgreSQL tests verify unchanged row versions, real updates, idempotent
  removal, no resurrection, canonical conflicts, authorization and tenant scope.
- SQLite tests verify old edits/deletes, concurrent commits, consumer and final
  authorization failure, reader bounds, replacement and manual full refresh.
- Parent TypeScript no-emit check passed. Production image build passed.
- Formal maintenance ownership/image/database check passed from host; invoking
  that host-side wrapper inside the container was refused as designed.
- Ports 33080, 33090 and 3050 returned HTTP 200; this is not full browser acceptance.
- Receiver `wacli` remained running after deployment.
- Post-release API CPU samples: 1.48%, 1.22%, 0.57%, 0.91% versus earlier
  38.57–40.84% samples. These are spot samples, not a sustained load benchmark.
- From 20:30:03 to 20:31:23 UTC on 2026-10-08 (~79 seconds), PostgreSQL
  message updates remained 34,784,711 and account updates remained 177,198.
  This verifies idle no-op suppression, not fresh-message end-to-end delivery.
- API memory samples were 666–668 MiB before cache reclaim and 382.4 MiB
  afterward. WSL cache reclaim reported 4,208 MiB used; restart/cache effects
  mean these readings do not prove a memory leak is fixed.
- Disposable test containers were removed; no browser was launched.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; karpathy-guidelines.
- Task Summary: eliminate repeated unchanged WhatsApp capture work.
- Files Changed: store.ts, source.ts, capture.ts, runtime.ts, source.spec.ts,
  captureperf.spec.ts and this report; independent review and parent inspection.
- Fabrication Risk Removed: no business facts or replacement values introduced.
- Hidden Fallback Removed: none claimed; uncertain source changes must not be
  presented as an unchanged source.
- Silent Error Handling Removed: none claimed in the store SQL change.
- Cosmetic Reframing Removed: source tests are not production CPU acceptance.
- Required Field Handling: existing source validation and tenant predicates retained.
- Source Evidence Handling: actual executable capture path, Docker samples and
  readonly PostgreSQL update counters inspected.
- Fail-Closed Behavior: existing transaction rollback/authorization retained.
- Physical Deletion Evidence: no file/data deletion in this repair.
- Source-Code Inspection: connection timer and overlap guard; source snapshot and
  cursor loop; capture account lock; store conflict/update SQL.
- Search Evidence: capture callers, timers, conflict updates and cursor references
  searched in packages/api/src/leaf/whatsapp; required reconciliation remains.
- Tests Added/Updated: 60 tests pass including real isolated PostgreSQL regressions.
- Blocking Issues: none for this scoped idle-capture repair.
- Remaining Risks: fresh real-world inbound/edit/delete acceptance, sustained
  workload and long-duration memory behavior were not exercised. Dependency
  audit reported 50 issues including 2 critical; no force-upgrade was attempted.
- Release Decision: scoped idle-capture repair deployed and measured; not a
  declaration of complete system QC or all memory/performance issues resolved.
