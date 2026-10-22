# P3 recipient draft workflow batch (2026-10-22)

Status: implementation and focused synthetic verification complete in independent worktree; not yet integrated or deployed. Base: `5f67c437660f46b6c2790aacd583b445dcf6ddf4`.

## Scope and behavior

- The receiving user's existing Work Order handoff detail can compose a report draft. A single explicit action calls the existing authorized claim, draft-save and complete endpoints in sequence. Each response is checked for current session, recipient, Group, Work Order, revision and expected status before continuing. No claim token is persisted in a query cache or shown in the UI.
- Completion means a saved work product (`draft:<id>`) is linked to the handoff. It does **not** mean approval, WhatsApp/email delivery, or a real-world report was sent. The UI states this explicitly.
- No automatic retry follows an uncertain response. The recipient must refresh and inspect status. An expired `running` claim may be reclaimed using the server's existing lease check; an active claim remains a conflict. The report text survives the received-list refresh within the open page, then is cleared on confirmed completion or explicit collapse. Text not saved to the server is not durable across a page reload.
- The existing server rechecks live recipient authority and Work Order source version before claim, draft save and completion. This batch did not loosen those checks.

## Changed paths

- `packages/data-provider/src/api-endpoints.ts`, `data-service.ts`, `leaf.ts`, `handoffDetail.spec.ts`
- `client/src/data-provider/Leaf/receivedHandoffResult.ts`, `receivedHandoffResult.spec.tsx`
- `client/src/components/Leaf/WorkOrders/Handoffs.tsx`, `__tests__/Handoffs.test.tsx`, `client/src/locales/en/translation.json`
- This batch record.

## Verification and limits

- Focused commands (using the installed Node binaries from the shared checkout, with each indicated workspace as the current directory):
  - `packages/data-provider`: `node D:\LIN_RD\LEAF\LibreChat\node_modules\jest\bin\jest.js --config jest.config.js --runInBand src/handoffDetail.spec.ts`; `node D:\LIN_RD\LEAF\LibreChat\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json`; direct `node D:\LIN_RD\LEAF\LibreChat\node_modules\tsdown\dist\run.mjs` and `node D:\LIN_RD\LEAF\LibreChat\node_modules\typescript\bin\tsc -p tsconfig.build.json`.
  - `client`: `node D:\LIN_RD\LEAF\LibreChat\node_modules\jest\bin\jest.js --config jest.config.cjs --runInBand src/data-provider/Leaf/receivedHandoffResult.spec.tsx src/components/Leaf/WorkOrders/__tests__/Handoffs.test.tsx`; `node --max-old-space-size=6144 D:\LIN_RD\LEAF\LibreChat\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` (failed globally); the same command with a temporary local-source-alias tsconfig (failed globally, no diagnostics in this batch's files, temporary config removed).
  - Repository root: `npm run static-checks -- --against origin/dev`; scoped `node scripts/sort-imports.mts --check <changed code paths>`, Prettier and ESLint on those paths, and `git diff --check`.
- Data-provider endpoint Jest: 2/2 passed.
- Client hook and component Jest: 11/11 passed, including mismatch rejection, session retirement, failed draft save, uncertain completion response, running recovery visibility, and text preservation through list refresh.
- Independent read-only QA found two defects in the initial patch (stranded running handoff and text loss on refresh); both were corrected and covered by focused tests. A follow-up QA found a completed-report text retention race when React Query unmounts the detail before a per-submit callback. Confirmed completion now clears the text in the mutation function before list invalidation, and the parent also clears it when a refreshed list confirms completion/cancellation. The hook and refresh tests cover these paths.
- Data-provider direct `tsdown` build and `tsc -p tsconfig.build.json`: passed.
- Scoped ESLint, Prettier, import sorting and `git diff --check`: passed on this batch after the final source edits.
- Client full `tsc --noEmit -p tsconfig.json`: failed because the borrowed primary-checkout package types are stale and because of unrelated workspace dependency errors. A temporary tsconfig resolving `librechat-data-provider` to this worktree's source still failed globally, but produced no diagnostics in this batch's new or changed client files. The temporary config was removed; **client typecheck is not passed**.
- `npm run static-checks -- --against origin/dev`: failed in the 1,367-file comparison on unrelated ESLint, Prettier, import-sorting and design-suppression findings. The changed files passed separate scoped ESLint, Prettier and import-sort checks; the full tree is not green.
- No live two-user/tenant or browser acceptance run; no production service, Tencent MemoryCore, actual customer message, or real Work Order data was changed.

## Remaining P3

- This is a recipient **draft** workflow, not external action execution. Actual authorized delivery, approval/receipt, manager exception loop, recipient reassignment, live two-user T08–T11 acceptance, cancellation races and restart/unknown-send reconciliation remain open.
- The full P3 stage must not be marked complete from this batch or from mock tests alone. P4 stays untouched.
