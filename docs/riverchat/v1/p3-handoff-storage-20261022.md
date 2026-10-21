# P3 work handoff storage — 2026-10-22

This is an implementation record for a first P3 storage batch under `RC-V1-BUILD-001.md`, not a replacement proposal or a V1 acceptance result. Work is isolated in managed worktree `v1-p3-shared-handoff` from candidate `85ccb3dc9cddb4fc2df165d8ca17c6af7843f436`. The shared checkout, Tencent MemoryCore, production data, and live service were not changed.

## Delivered in this batch

- A tenant-scoped Mongo `leaf_work_handoffs` record with a unique handoff ID, sender/recipient user and agent IDs, Group and Task/Work Order references, source version, instruction, status, timestamps, and result reference.
- Storage methods for exact-input idempotent creation, cursor-paged recipient listing, lease/fence-based claim and renewal, sender cancellation, recipient cancellation acknowledgement, and recipient result transitions. Mongo compare-and-set uses status, revision and claim token; an old worker cannot record the handoff result after a newer claim. An active cancellation becomes `cancel_requested`, not a falsely completed cancellation. If its worker disappears and the lease expires, it can become `needs_attention` for reconciliation; waiting work with no active claim can be cancelled directly.
- `waiting` records require a reason and reference. They cannot be claimed as ordinary pending work: release needs a separately verified approval/data event in the future integration layer.
- Method/model registration in `@librechat/data-schemas`. There is **no HTTP route, agent tool, scheduler, or UI entry point** in this batch. The methods must not be exposed to a model or worker without live authorization of both users and the work source.

## Verification

Required storage checks: exact retry vs changed input, duplicate ID collision, recipient and tenant isolation, required IDs/source version, claim race, expired-lease reclaim, stale worker fencing, pending and active cancellation, waiting gate, renewal, and completed-result reference.

Executed from this worktree with the repository's guarded JUnit processor:

```text
node node_modules/jest/bin/jest.js --config packages/data-schemas/jest.config.mjs --rootDir packages/data-schemas --runInBand --coverage=false --silent --runTestsByPath packages/data-schemas/src/methods/handoff.spec.ts packages/data-schemas/src/methods/createMethods.registration.spec.ts
```

`mongodb-memory-server` exercised the real Mongoose model and methods; **13/13 tests passed**. The additional cases page past 50 completed rows to an older pending handoff and distinguish active cancellation escalation from genuine cancellation. Scoped ESLint, import-sort and Prettier checks passed on the nine changed `packages/data-schemas` paths; `git diff --check` passed before commit.

The workspace-wide `tsc --noEmit -p packages/data-schemas/tsconfig.json` uses an 8 GiB Node heap and exits 2 with **247 diagnostic lines, zero naming changed paths** (including duplicate MongoDB driver types and an older borrowed data-provider package). This is **not** a typecheck pass. This worktree uses a task-local `node_modules` junction to the shared checkout's installed dependencies; it is ignored and not part of the commit.

`npm run static-checks -- --against origin/dev` exited 1. Its ESLint and design-rule stages could not build the client primitives because `rimraf` is unavailable in this borrowed-dependency layout; broad Prettier/import sorting reported unrelated paths. CSS colour, circular dependency, ESLint-config and package validation stages passed. The nine changed code/test files passed separate scoped ESLint, Prettier and import-sort checks. This is **not** a global static-check pass.

An independent read-only subagent review found unsafe unconditional release of approval waits, no active cancellation acknowledgement, no lease renewal, stranded waiting cancellations, and a list that could hide older unfinished work. Those findings were addressed in this batch and the relevant tests were extended. Its final current-diff review found **no remaining storage-batch blocking defect**. The subagent inspected source and assertions but did not rerun tests or review a deployed service.

## Integration and release gates

- Derive actor IDs and tenant from authenticated sessions, not tool arguments or request bodies. Before creation and every recipient read/claim/result, verify current LEAF Group/work access for **both** users as applicable. Never pass A's request-bound tool callback or session to B.
- Re-read the latest Task/Work Order and source version before B drafts or performs an external operation. A `sourceVersion` stored by A is evidence of the handoff's basis, not proof it is still current.
- Add a verified approval/data-event release path for `waiting`; it intentionally remains blocked in this storage batch. If a worker dies after `cancel_requested`, `needs_attention` surfaces it for reconciliation instead of falsely marking cancelled.
- Before an external send or official source write, check current authorization, cancellation state, recipient scope, source version and operation receipt/idempotency key. A lease alone cannot fence an external service.
- Add authenticated API/service and user-facing shared-work entry points, supervisor exception handling, cross-user T04/T05/T08/T09/T10 tests, live service and browser acceptance, and rollback evidence. P1 Tencent private-memory isolation remains blocked and is not bypassed here.

Release decision for P3: **blocked**. This storage batch is independently testable but not an end-to-end agent handoff.
