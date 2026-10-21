# P3 handoff HTTP batch — 2026-10-22

This is implementation progress for `RC-V1-BUILD-001`, not P3 acceptance or deployment approval.

## Scope

Branch `codex/v1-p3-handoff-http`, based on integrated candidate `ec042f6bd9701fa81e8e76c8987fd64e6337e09c`. This batch adds a LEAF-session-bound HTTP adapter for handoff creation, recipient read/claim/draft/complete, and sender cancellation. The router is mounted only when a `WorkHandoffService` is injected into `createLeafRouter`. The current `createLeafRuntime` does not inject that service, so these routes are **not available in the running product**. No frontend, agent trigger, supervisor notification, external send, live customer data, or production service was changed.

Changed paths: `packages/api/src/leaf/handoff/http.ts`, `http.spec.ts`, `service.ts` (explicit public return types for declaration output), `packages/api/src/leaf/login/http.ts`, `packages/data-schemas/src/methods/handoffDraft.ts`, `handoffDraft.spec.ts`, `packages/data-schemas/src/methods/index.ts`, `packages/data-schemas/src/index.ts`, and this record.

## Verification plan and results

- Success: authenticated native user plus owner-bound LEAF session and same-origin write reaches the handoff service with the server-derived identity; claim response retains its token; a stored draft is distinct from external send.
- Failure: missing auth/session, wrong origin, mismatched draft handoff ID, invalid completion reference, transition conflict, expired claim, reused draft ID and unexpected service failure all return non-success without exposing raw provider text. Service/storage remain the authority for recipient Group/Work Order rights and claim fences.
- Regression: existing LEAF route mounting stays optional; existing Work Order and login routes are unchanged when no handoff service is injected. Full runtime and two-user live authorization are separate P3 gates.
- Focused API Jest: `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --runInBand --coverage=false --silent --runTestsByPath packages/api/src/leaf/handoff/http.spec.ts packages/api/src/leaf/handoff/service.spec.ts` — **24/24 passed**, including the final run after the service type-only change. The HTTP tests use an isolated Express app and mocked handoff service; this is not a live-service integration claim.
- Data-schemas Jest with real `mongodb-memory-server`: `node node_modules/jest/bin/jest.js --config packages/data-schemas/jest.config.mjs --rootDir packages/data-schemas --runInBand --coverage=false --silent --runTestsByPath packages/data-schemas/src/methods/handoffDraft.spec.ts` — **10/10 passed**, including a typed stale-claim assertion. Both suites used the configured guarded JUnit processor and XML receipts outside the repository.
- Direct data-schemas `tsdown` build passed, CJS/ESM/declarations. Direct API `tsdown` CJS/declaration build initially failed because exposing the existing service to the router required explicit public return types; after adding those type annotations, direct API build **passed**. Scoped ESLint, Prettier, import-sort and `git diff --check` passed for all changed code/tests; the final documentation also passed Prettier.
- API and data-schemas `tsc --noEmit` ran with 8 GiB heap and **failed** on broader baseline/borrowed-dependency diagnostics. The data-schemas output has no diagnostic in this batch's changed paths. API diagnostics on `leaf/login/http.ts` occur only in the unchanged work-conversation handler around lines 623–674, not in this batch's routing/error-map edits; no diagnostic names new `leaf/handoff/http.ts` or changed service declarations. This is not a workspace-wide typecheck pass. Diagnostic receipts: `D:\LIN_RD\_tmp\LibreChat\p3-http-api-tsc-final3.txt` and `p3-http-schemas-tsc-final.txt`.
- `npm run static-checks -- --against origin/dev` **failed**: borrowed dependencies cannot resolve `rimraf` for client-primitives build, and broad comparison reports unrelated format/import problems. Scoped checks of changed paths must be reported separately; no global pass is claimed.
- Read-only subagent review found stale-claim/draft-ID conflicts incorrectly mapped to 500, then confirmed the typed-error fix and reported no remaining confirmed blocker for this unexposed batch. It did not run tests.

## Remaining P3 work

Wire the service into the actual LEAF runtime using current user/agent and Access Right checks; expose a user/agent action path only after that authority can fail closed. Verify two real test users in one authorized Group and a denied third user; connect recipient wake/agent execution, supervisor-facing draft/approval/send/receipt, cancellation and outcome visibility. Existing Access Right tenant-binding uncertainty and mixed-version/live-service testing remain release gates. Rollback for this batch is removing the optional handoff-router injection commit; no schema migration or production data change is involved.
