# P3 work-handoff authority batch — 2026-10-22

This is a progress record, not a revision of `RC-V1-BUILD-001.md` and not an acceptance report for P3.

## Scope and verification plan

- Worktree: `v1-p3-handoff-api`, branch `codex/v1-p3-handoff-api`, based on integrated storage commit `16658e1c11902522090f5d4b84e15636b5a5816d`.
- Success criteria for this batch: an exact sender/recipient lookup is tenant-scoped; handoff creation rejects unverified recipient identity, agent access, shared-work authority and malformed caller data; the source version comes from an authorized server read; the recipient re-reads the source with its own context before claiming; same-ID retries recover the original record without rewriting it only while the sender still has work access.
- Unit tests: invalid data, denied recipient/agent/work authority, changed source, exact retry, concurrent retry, sender revocation on both retry paths and absent recipient.
- Integration test: real Mongoose exact sender/recipient lookups in `mongodb-memory-server`. A real LEAF authorization adapter and live MCP are **not** tested here.
- Manual checks before exposure: two authenticated users in one tenant, one without Group access, source update before claim, lost response after save, revocation before claim, agent-access withdrawal, server restart and cancellation while running.
- Regression risks: source hash reflects the parsed Work Order snapshot rather than a PMS ETag; LEAF may update between the final read and Mongo CAS. A claim is never proof of authorization for an external send or formal write. Recheck source, authority, recipient and user intervention immediately before such operations.
- Rollback trigger: any unauthorized cross-user disclosure, duplicate execution, source-version mismatch treated as success, or an unavailable recipient authority checker. Roll back this batch and keep the P3 route disabled.

## Implementation and evidence

- `packages/data-schemas/src/methods/handoff.ts`: added exact tenant/user-scoped sender and recipient record reads.
- `packages/data-schemas/src/index.ts`: exports the typed conflict error used by the service for concurrent retry recovery.
- `packages/data-schemas/src/methods/handoff.spec.ts`: added two-user, two-tenant read checks against real in-memory MongoDB.
- `packages/api/src/leaf/handoff/service.ts`: added work-order handoff service with strict input, trusted recipient/agent/shared-work checks, source-derived SHA-256 version, idempotent retry recovery subject to current sender authority and recipient-session source recheck before claim. Operational failures propagate; no guessed source version or success fallback is used.
- `packages/api/src/leaf/handoff/service.spec.ts`: synthetic-boundary tests for success and fail-closed paths. These tests do **not** prove live LEAF access or a deployed endpoint.
- Focused data-schemas Jest: 12/12 passed with `node node_modules/jest/bin/jest.js --config packages/data-schemas/jest.config.mjs --rootDir packages/data-schemas --runInBand --coverage=false --silent --runTestsByPath packages/data-schemas/src/methods/handoff.spec.ts`.
- Focused API service Jest: 10/10 passed with `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --runInBand --coverage=false --silent --runTestsByPath packages/api/src/leaf/handoff/service.spec.ts`. JUnit used the guarded repository processor and ordinary XML paths outside the checkout.
- Task-local `data-schemas` build: `node ../../node_modules/tsdown/dist/run.mjs` succeeded. The standard `npm run build:data-schemas` failed before build because the borrowed dependency layout has no runnable `rimraf` shim; no shared package output was changed.
- `node node_modules/typescript/bin/tsc --noEmit --pretty false -p packages/data-schemas/tsconfig.json`: exit 2, 247 diagnostic lines, zero diagnostics in changed paths. Same command for `packages/api/tsconfig.json`: exit 2, 275 diagnostic lines, zero diagnostics in changed paths. Neither workspace-wide typecheck passed.
- Scoped ESLint, Prettier and `git diff --check` passed. `npm run static-checks -- --against origin/dev` failed on the broad 1,320-file comparison: client-primitives build cannot invoke `rimraf`, and unrelated formatting/import-sorting paths are red. The scoped changed-file checks above, not this broad gate, are the positive evidence for this batch.
- Independent subagent review identified missing recipient shared-work verification and lost-response retry continuity; both were added. Its second review identified sender revocation on retry, which was fixed and tested. Its final read-only review found no further service-batch blocker and explicitly did **not** approve runtime exposure or full P3.

## Open work

The trusted `canReceiveWork` implementation and API/runtime wiring are not present. There is no recipient background run, source-result receipt verification, UI, supervisor escalation or live two-user end-to-end test. No external message is sent by this batch. The private Tencent MemoryCore gate remains unchanged. **P3 is not complete and this service must not be exposed or deployed as a working handoff until the authority adapter and route are implemented and verified.**
