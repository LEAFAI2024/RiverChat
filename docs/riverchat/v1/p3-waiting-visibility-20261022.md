# P3 waiting-gate visibility (2026-10-22)

Status: focused synthetic verification complete in an independent worktree; not yet integrated, deployed or live-tested. Base commit: `1bc4643b60d4cdba7ad828982cbf400648bb55c5`.

## Behavior and scope

- The authorized recipient's expanded handoff detail now distinguishes a wait for data, approval, or external receipt. A missing reason is shown as unavailable instead of treated as approval. The existing server-side `waiting` status still prevents draft submission and completion; this change only improves visibility.
- The waiting explanation is requested only when the recipient expands the handoff detail. It disappears when that detail collapses. This batch does not reveal `waitingRef`, change authority, approve anything, or send externally.
- Changed paths: `client/src/components/Leaf/WorkOrders/Handoffs.tsx`, its `__tests__/Handoffs.test.tsx`, English locale, and this record.

## Verification and open items

- `client` workspace: `node D:\LIN_RD\LEAF\LibreChat\node_modules\jest\bin\jest.js --config jest.config.cjs --runInBand src/components/Leaf/WorkOrders/__tests__/Handoffs.test.tsx`: 10/10 passed, including four waiting reasons (data/approval/receipt/missing), no submit action and collapse behavior. Uses mocked query results, **not** a live two-user integration test.
- `client` workspace: `node --max-old-space-size=6144 D:\LIN_RD\LEAF\LibreChat\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json`: failed globally due borrowed primary-checkout provider types and unrelated dependency errors; no diagnostic named either changed component/test path. This is **not** a passing typecheck.
- Scoped ESLint on the changed component and test, Prettier on both plus the English locale, import-sort check, and `git diff --check` passed. The broad `npm run static-checks -- --against origin/dev` found unrelated pre-existing ESLint, Prettier and import-sort failures across the candidate-to-origin/dev difference; it is **not** a passing repository check.
- Independent read-only review found no actionable issue in this batch; it did not rerun the focused Jest suite.
- `npm run lighthouse` was not run; its browser lane starts a hidden/headless browser, which the current browser-safety rule disallows without the user's explicit approval. No browser process was launched.
- Remaining P3: recipient reassignment requires a safe eligible-recipient selection flow; manager exception view, approval/receipt semantics, authorized external send, and live T08–T11 two-user tests remain open. P4 is untouched.
