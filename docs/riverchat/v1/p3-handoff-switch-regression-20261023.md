# P3 handoff scope-switch regression — 23 October 2026

This independent batch makes the Work Order handoff form reset its own local state when account, Group, or Work Order changes. A regression test changes each scope after populating a valid form, without supplying a key from the test. Another test changes the recipient agent and verifies the previous recipient cannot be used. A mutation-hook test rejects a create response arriving after the LEAF session is retired. No authorization, external messaging, database record, or live service is changed.

Changed paths: `client/src/components/Leaf/WorkOrders/CreateHandoff.tsx`, `client/src/components/Leaf/WorkOrders/__tests__/CreateHandoff.test.tsx`, `client/src/data-provider/Leaf/precreate.spec.tsx`, and this record. It is based on the independently integrated P3 UI candidate `6d7a0d30ebb2cb59594ae02055257b2246bbdd77` and remains a separate temporary-worktree batch.

Verification so far:

- `npm ci --ignore-scripts --no-audit --no-fund`: passed.
- `npm run build:data-provider`, `npm run build:client-package`, `npm run build:chat`: passed. These build results are not a substitute for full client typecheck.
- `npx jest src/components/Leaf/WorkOrders/__tests__/CreateHandoff.test.tsx src/data-provider/Leaf/precreate.spec.tsx --runInBand --watch=false --testResultsProcessor '../config/junit.cjs' --silent` from `client`: 2 suites, 11 tests passed. An earlier run failed because the changed-agent mock correctly returned no recipients while the test expected a blank selector; the assertion was corrected to expect no selector, and the rerun passed.
- `npx eslint` on the three changed TypeScript files: passed.
- `npm run sort-imports:check --` on the three changed TypeScript files: passed.
- Full client `node --max-old-space-size=8192 ../node_modules/typescript/bin/tsc --noEmit --pretty false` from `client`: failed on two off-diff errors at `MarkdownWorkReferences.test.tsx:78` and `ScheduleDialog.tsx:930`; no error was reported in this batch's changed files. This is not a passing workspace typecheck.
- `git diff --check`: passed. The guarded JUnit receipt for the final 11-test run is `D:\LIN_RD\_tmp\LibreChat\p3-handoff-switch-receipts-20261023\client.xml`, SHA-256 `3F4F7D41F223235C11D4B98D9BC14854D608CE6163CB4AD855D421D6CE58CFC4`.
- Independent read-only QA checked the scope-switch form and test contracts. It initially found that the test supplied its own key and did not repopulate before each switch. Both gaps were fixed; on re-review QA found no functional regression in the change. QA did not run the tests or live acceptance.

Remaining limitations: these mocked hook/component tests cannot prove two-user live acceptance or recipient-only agent discovery. The full client typecheck remains red for the two off-diff errors above. No uncertain POST is automatically replayed after a reload, and these tests must not be read as authorizing an external send. No live create request was sent. Next: coordinator checks this independent commit for overlap and integrates it when safe; then a visible-browser, authorized two-user acceptance is still needed.
