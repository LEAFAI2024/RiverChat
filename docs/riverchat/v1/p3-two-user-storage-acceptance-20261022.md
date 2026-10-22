# P3 synthetic two-user storage acceptance (2026-10-22)

Status: independent test batch; not yet integrated, deployed or a live LEAF two-account acceptance. Base commit: `651de1a41d869601272ede0116b87d08b0697c46`.

## Scope and evidence

- Adds `packages/api/src/leaf/handoff/service.storage.spec.ts`, which combines the real Mongoose handoff and immutable-draft methods with `WorkHandoffService` in `mongodb-memory-server`. LEAF Work Order data and agent/Group permissions are synthetic injected dependencies. No real customer data, external send or production service was used.
- The three cases verify: two users' create → claim → draft → complete → sender result; a third user's read and claim isolation; source change after draft and recipient Work Order access revocation block completion; a sender cancellation request blocks a running recipient from completing. The sender result remains a saved draft with `deliveryState: unverified`, not proof of external delivery.
- Test command in `packages/api`: `node D:\LIN_RD\LEAF\LibreChat\node_modules\jest\bin\jest.js --config jest.config.mjs --runInBand src/leaf/handoff/service.storage.spec.ts` — **3/3 passed** with a locally built data-schemas package. A combined run adding `src/leaf/handoff/service.spec.ts` passed **33/33**. First run had one assertion expecting the wrong synthetic error; expectation was corrected to the injected Work Order denial and all cases rerun.
- Scoped ESLint, Prettier, import-sort check and `git diff --check` passed. Full `packages/api` TypeScript check returned 251 unrelated diagnostics and **none in the new test file**; it is not a passing workspace typecheck. `npm run static-checks -- --against origin/dev` failed on unrelated repository formatting/import gates and the worktree's `rimraf` executable resolution for the design-rule prerequisite; it is not a passing repository check.

## Remaining P3

This test does not verify real LEAF authorization, two real accounts, manager visibility, changed notification targets, external send receipts, provider uncertainty or browser behavior. Those remain P3 acceptance gaps. P4 is not started.
