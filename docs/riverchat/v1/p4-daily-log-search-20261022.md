# P4 Daily Log search — independent batch

This batch adds a read-only `leaf_search_daily_logs` agent tool. It searches only the authenticated owner's active Daily Logs in the current tenant and revalidates the captured note/chat sources before returning a result. A revoked or changed source fails closed. This does not convert Daily Logs into verified Task, Work Order, WhatsApp, or email histories.

## Scope and changed paths

- `packages/api/src/notebook/tools.ts`: bounded recent-page search with an older-page cursor, compact excerpts, Notebook READ authorization, tenant/owner checks, source revalidation and safe error codes.
- `packages/api/src/agents/initialize.ts`: inject existing Mongo models into the Notebook tool factory.
- `packages/api/src/notebook/tools.spec.ts`: real in-memory Mongo source creation and cursor paging; owner/tenant isolation, source revocation, denied READ, system tenant, absent-model, owner-mismatch and safe database-error checks.
- The Daily Log query projects only matching, verification and excerpt fields; retained full-content edit history is not loaded. A synthetic large-history test checks the actual Mongo projection.
- `packages/data-provider/src/config.ts` and `config.spec.ts`: configurable per-call candidate bound (`notebook.dailyLogSearchCandidates`, default 90, range 10–365).
- This file: batch record, separate from the original `RC-V1-BUILD-001.md` proposal.

## Verification

- `node ../../node_modules/jest/bin/jest.js src/notebook/tools.spec.ts --runInBand --silent --coverage=false` from `packages/api`: 14/14 passed after bounded-page changes.
- `node ../../node_modules/jest/bin/jest.js src/notebook/daily.spec.ts --runInBand --silent --coverage=false` from `packages/api`: 33/33 passed, including changed/deleted chat-message and conversation source revocation in the shared verifier.
- `node ../../node_modules/jest/bin/jest.js src/config.spec.ts --runInBand --silent --coverage=false` from `packages/data-provider`: 520/520 passed.
- `node ../../node_modules/typescript/bin/tsc --noEmit --pretty false` from `packages/data-provider`: passed.
- `node ../../node_modules/tsdown/dist/run.mjs` and `node ../../node_modules/typescript/bin/tsc -p tsconfig.build.json` from `packages/data-provider`: passed. The normal `npm run build:data-provider` wrapper initially failed because the borrowed Windows dependencies lack a runnable `rimraf` shim; this was not reported as a code failure.
- Scoped import sort, Prettier, ESLint and `git diff --check` on all changed source files: passed.
- Full `packages/api` `tsc --noEmit --pretty false` terminated with exit 134 both under default and 4 GB Node heap in this borrowed dependency runtime; no successful full typecheck is claimed.

## Limits and next step

The focused test uses real in-memory Mongo, but no deployed agent conversation, live credentials, or customer data. Each search examines at most the configured number of recent Daily Logs using the owner/kind index, returns at most ten compact excerpts, and exposes a cursor for older pages. Empty pages may still have a cursor. A revoked source in the selected page blocks the result rather than silently omitting it. The existing Daily Log producer covers only eligible Notebook notes and chat messages. Integrate this isolated commit only after code review and then test a deployed assistant call with a controlled account. P4 remains incomplete until the broader source coverage and wake-up acceptance conditions are met.
