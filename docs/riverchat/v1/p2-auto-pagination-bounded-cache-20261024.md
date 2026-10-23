# P2 automatic history paging and bounded cache — 2026-10-24

Status: validated isolated P2 batch; not integrated, not deployed, and not formally accepted.

## Scope and workspace

- Temporary worktree: `C:\Users\LIN SHIH WEI\.codex\worktrees\p2-bounded-cache-virtualization-20261023\LibreChat`.
- Base commit: `246c942881a1b6f60c77c9d97f1e53b9792892af`.
- The worktree began clean. No production services, customer data, Tencent MemoryCore, or hidden browser were used.
- This batch is P2 only. MemoryCore cost/connection, P3, P4, and Daily Log work remain separate.

## Implementation changed in this batch

- Added configurable `interface.historyMessageCacheLimit` (default 120, accepted range 40–500) and exposed it through the app interface.
- Added centralized React Query cache bounding for existing and future conversation message writes, preserving the older-view window while reading backward and the newest tail while advancing.
- Added cleanup for evicted tool-part bodies, including bodies whose query was still observed at eviction time and becomes unobserved later.
- Connected the existing backend `oppositeCursor` to forward pagination. The UI no longer presents normal-use “Load older” or “Back to latest” buttons: reaching the top loads the prior page; scrolling to the loaded window’s bottom automatically loads the next newer page and continues to the latest boundary. A retry control appears only after a page request fails.
- Prevented submissions from using a historical cache tail as their parent: while the view is in older/newer paging mode, a submit attempt triggers latest-page catch-up and is safely refused, keeping the draft in the composer. The user submits again after catch-up; a retry control appears only if catch-up fails. Automatic deferred sending is intentionally avoided because the synchronous submit contract would otherwise leave the sent text in the composer and invite duplicate sends.
- Kept virtualized navigation and screenshot capture behavior in scope; screenshot capture now restores the user's visible message anchor after temporary full-row rendering. Older-page prepends capture multiple visible row anchors and prefer any surviving anchor; cache-height fallback is limited to cases where no row could be measured at all.
- Added/updated focused tests for bounded cache behavior, bidirectional cursor paging (including unseen newer messages across multiple cursors), latest-page catch-up, automatic scroll-boundary loading after initial mount and resize, composer catch-up, screenshot anchor restoration, and a synthetic 10,000-message cache ceiling (120 retained).

## Changed paths

`client/src/components/Chat/ChatView.tsx`, `client/src/components/Chat/Messages/MessageNav.tsx`, `MessagesView.tsx`, `Thread/List.tsx`, `client/src/components/Chat/Messages/__tests__/MessagesView.spec.tsx`, `client/src/data-provider/Messages/__tests__/queries.test.ts`, `retention.spec.ts`, `client/src/data-provider/Messages/queries.ts`, `retention.ts`, `client/src/hooks/Chat/__tests__/contract.spec.tsx`, `useChatHelpers.ts`, `client/src/hooks/Conversations/__tests__/screenshot.spec.tsx`, `client/src/hooks/Messages/index.ts`, `useMessagesRetention.ts`, `useProgressiveRowMount.tsx`, `client/src/hooks/ScreenshotContext.tsx`, `client/src/locales/en/translation.json`, `client/src/utils/messages.ts`, `packages/data-provider/src/config.ts`, `keys.ts`, `packages/data-schemas/src/app/interface.spec.ts`, `interface.ts`, and this record.

## Checks and evidence

- Focused Jest, run in the P2 worktree with the approved validation runner's dependency binaries and the candidate's guarded JUnit processor: `queries.test.ts`, `retention.spec.ts`, `MessagesView.spec.tsx`, `MessageNav.spec.tsx`, `useChatHelpers` `contract.spec.tsx`, and `screenshot.spec.tsx`: **6 suites, 195 tests passed**. This includes automatic paging directions and resize remeasurement, request retry/latest catch-up, composer draft preservation, scroll-anchor restoration, and the 10,000-message cache ceiling (120 retained).
- Candidate client TypeScript check using the validation runner's TypeScript binary: `tsc --noEmit -p client/tsconfig.json`: **failed** because borrowed runner declarations do not include this candidate's new query keys/config schema. A second check using a temporary TypeScript path mapping to this candidate's `packages/data-provider/src` removed those stale-declaration diagnostics and emitted errors only in untouched existing Agent, Markdown, Settings, and WhatsApp-test files. No diagnostic named a P2-changed file, but the overall client typecheck is **not green**. The temporary config was removed after the check.
- `tsc --noEmit -p packages/data-provider/tsconfig.build.json`: **passed**. This is a TypeScript check, not a package bundle build.
- The `packages/data-schemas` interface spec could not start because the borrowed validation runner is missing `winston-daily-rotate-file`; **0 tests ran**. No dependency was installed.
- `npm run lighthouse` not run: its Playwright lane launches a browser process. The supplied interactive browser-safety rule disallows hidden/headless/isolated browser launches without explicit approval, so no such browser was started. Consequently real-browser acceptance and Lighthouse are **not verified**.
- The synthetic 10,000-message cache test is a retention-layer test, **not** a 10,000-row browser/DOM test.
- `npm run sort-imports:check -- <21 changed TS/TSX paths>`, scoped ESLint (`--max-warnings=0` over all 21 changed TS/TSX files), scoped Prettier, `git diff --check`, and English translation JSON parsing: **passed** after the latest source edits.
- Subagent read-only review found and helped correct the anchor-coordinate issue, obsolete `latestPageRevision` state, and initial-underflow pagination stall. The viewport anchor is captured at screenshot-capture time; dead state/API is removed; and mount/content/viewport changes remeasure paging edges. The affected behaviors have focused regression tests. Static review is not browser acceptance.

## Remaining limitations

- Removed obsolete `latestPageRevision` React state/API and its test-only assertions; retained latest-page retrieval because composer catch-up still uses it.
- Browser/Lighthouse acceptance was not run under the explicit browser-safety rule. Do not claim browser verification.
- The final read-only subagent review found no remaining actionable P2 code findings. No browser test was run. No deploy or production rollout is part of this batch.
