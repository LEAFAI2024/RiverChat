# P2-06 — Ignore obsolete older-page responses

Date: 2026-10-22. Branch: `codex/v1-chat-history-window-20261022`. Parent: `498672336be016c5026e1518f3b75ba273302024`. This record is separate from the V1 proposal and shared progress log.

## Delivered scope

When an older-message page returns after the chat view changes conversation or unmounts, the response no longer changes the old conversation's message cache or cursor. A layout-effect cleanup closes the unmount gap before an asynchronous success callback can run. The existing cursor-match guard still rejects stale pages within an active conversation. Two regression tests cover route switch and unmount with pending responses.

Changed paths: `client/src/data-provider/Messages/queries.ts`, `client/src/data-provider/Messages/__tests__/queries.test.ts`, and this record. No primary checkout, Tencent MemoryCore, production service or customer data was changed. No browser process was launched.

## Verification

- From `client`: `node ../node_modules/jest/bin/jest.js src/data-provider/Messages/__tests__/queries.test.ts --runInBand --silent` — **32/32 passed** after the final code change.
- From root: `node node_modules/eslint/bin/eslint.js client/src/data-provider/Messages/queries.ts client/src/data-provider/Messages/__tests__/queries.test.ts` — **passed**.
- From root: `node node_modules/prettier/bin/prettier.cjs --check client/src/data-provider/Messages/queries.ts client/src/data-provider/Messages/__tests__/queries.test.ts` — **passed**.
- Full `client` TypeScript check: `node --max-old-space-size=4096 ../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` — **failed** due to existing diagnostics and the borrowed root `node_modules` resolving an older `librechat-data-provider`; not a full typecheck pass. A non-mutating TypeScript diagnostic run resolving `librechat-data-provider` to this worktree's source found **46 diagnostics overall and zero in the two changed code/test paths**.
- Read-only subagent review after the layout-effect change found **no actionable findings**. The reviewer did not run tests; the focused Jest result above is the test evidence.

## Limits and next batch

This is a narrow P2 race fix, not full T12/T13 or V1 acceptance. Active-cache bounding (120 messages), true viewport virtualization, long-history payload/render measurement, stream/branch/edit/retry acceptance, formal Lighthouse with an approved visible-browser method, and deployed login/reconnect tests remain open. Private-memory integration remains gated by user isolation and safe deletion in MemoryCore. BB should check commit identity and overlap, integrate this independent batch into the development/test candidate, then perform visible-browser acceptance; do not treat a commit as deployment.
