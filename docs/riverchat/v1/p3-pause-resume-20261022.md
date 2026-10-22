# P3 handoff pause/resume batch (2026-10-22)

Status: independently tested batch; not yet integrated or deployed. Base commit: `f788c512e4ab6bc888101f7e842aa96449130530`.

## Behavior

- A sender with current Work Order and agent access may pause only a `pending` handoff, then resume that `paused` handoff to `pending`. Each transition uses the expected revision and exact tenant/sender scope.
- A recipient cannot claim a paused handoff. A new claim after resume still rechecks the authoritative Work Order source version.
- `running` cannot be represented as safely paused without acknowledgement from the current claimant. `waiting` cannot be paused/resumed by this batch because that would bypass its data/approval/receipt release gate. Both remain unchanged on attempted pause.
- A paused handoff can be cancelled. Already completed external actions are not undone or claimed to be undone.
- The sender list exposes Pause/Resume only in supported states. On an uncertain response, the UI requires a fresh list read before trusting the current state.

## Modified paths

- `packages/data-schemas/src/{schema,types,methods}/handoff.ts`, `packages/data-schemas/src/methods/handoff.spec.ts`
- `packages/api/src/leaf/handoff/{service,http}.ts` and corresponding `*.spec.ts`, plus `runtime.spec.ts` fixture shape
- `packages/data-provider/src/{leaf,api-endpoints,data-service}.ts`, `packages/data-provider/src/handoffDetail.spec.ts`
- `client/src/data-provider/Leaf/{handoffs,sentHandoffs}.ts`, `client/src/components/Leaf/WorkOrders/{Handoffs,SentHandoffs}.tsx`, `client/src/components/Leaf/WorkOrders/__tests__/SentHandoffs.test.tsx`, English locale

## Checks and evidence

- Data-schemas focused Jest: 21/21 passed, including owner isolation, revision fencing, waiting-gate preservation, paused cancellation.
- API service/HTTP focused Jest: 41/41 passed with local data-schemas build explicitly mapped; covers service authorization and HTTP status/payload validation. Runtime Jest: 8/8 passed after fixture update.
- Client sender-list Jest: 10/10 passed.
- Data-provider endpoint Jest: 2/2 passed.
- Data-provider `tsc --noEmit`: passed. Scoped ESLint: passed. Scoped import-sort check: passed after sorting. `git diff --check`: passed.
- Data-schemas `tsc --noEmit`: failed with 247 pre-existing dependency/provider type errors while borrowing the shared checkout's `node_modules`; no diagnostic mentioned a changed handoff file.
- API `tsc --noEmit`: aborted with exit 134 even with 4 GB heap. An 8 GB run with temporary local source aliases completed but failed on unrelated cross-package alias/dependency errors; it revealed stale runtime test fixtures, which this batch then updated. Overall API typecheck is **not passed**.
- Client `tsc --noEmit`: failed with stale provider types through borrowed dependency junction. A temporary exact source alias removed those changed-file diagnostics, but the whole workspace still reported unrelated vfile package type conflicts. This is **not** a passing typecheck.
- Independent QA found that the first design could release a waiting approval through pause/resume. The patch now rejects waiting, and a regression test checks the reason/reference remain intact.
- Second read-only QA pass on the corrected diff found no additional release blocker.
- `npm run static-checks -- --against origin/dev` was started. Its 1,366-file scope reported unrelated ESLint and Prettier failures outside this batch; stopped after those failed gates rather than claiming a global pass. Scoped ESLint, Prettier, import-sort and diff checks were rerun on this batch.

## Remaining P3 work

- This batch does not implement safe pause acknowledgement for a running claimant, recipient change, external delivery receipts, or live two-user acceptance. P3 T08-T11 remain open beyond the tested subset.
- No real customer message was sent, no production data was modified, and this batch has not been deployed.
