# P3 sent-handoff test provider — 23 October 2026

This is a development/test-only correction on candidate `01219e4af780db8ddd0201cf06ba3ccd1d0e52e5`. It does not enable P3 or P4 and is not product acceptance.

## Changed path

- `client/src/components/Leaf/WorkOrders/__tests__/SentHandoffs.test.tsx`: supply a per-render React Query client through `QueryClientProvider`, matching the provider already mounted by production `client/src/App.jsx`. No mock, assertion, service, API, or runtime component was changed.

## Evidence

- Initial attempt using a junction to the shared checkout's `node_modules` was invalid: workspace package links loaded another checkout's build. Six API suites returned 85 passed and 23 failed with missing `WorkHandoff` exports/models. Those failures are **not** candidate-code regression evidence. The junction remains in that first scratch worktree because a precise PowerShell removal was rejected by tool policy; no source changes were made there.
- In the clean validation worktree, `npm ci --ignore-scripts --no-audit --no-fund`, `npm run build:data-provider`, `npm run build:data-schemas`, `npm run build:client-package`, and `npm run build:chat` succeeded.
- From `packages/api`: guarded Jest `--runInBand --coverage=false --silent --runTestsByPath` on handoff service, HTTP, storage, Notebook Daily Log, scheduler, and To-Do wake integration: **6 suites, 108/108 passed**. These are synthetic tests; no live agent handoff or notification was dispatched.
- Before the patch, five focused client suites returned 4 passed / 1 failed, 86 passed / 8 failed. The eight failures were all in `SentHandoffs.test.tsx` with `No QueryClient set` after expanding the sent-handoff detail. Production `App.jsx` has a `QueryClientProvider`; this test had only `MemoryRouter`.
- After the patch, the isolated `SentHandoffs.test.tsx` suite passed **16/16**. Scoped import sorting, Prettier and ESLint passed. Full `client` `npx tsc --noEmit` failed on the pre-existing `ScheduleDialog.tsx:930` nullable label; the client TypeScript configuration excludes test files, so this does not typecheck the changed test.
- The final five-suite client Jest rerun passed **94/94**: `SentInstruction`, `SentHandoffs`, `Handoffs`, `AdministrativeHandoffs`, and `Notebook`.
- An independent subagent reviewed the actual diff, production provider and test cleanup; it found no actionable issue. The provider is per `show()` call and remains mounted across rerenders.

## Remaining gates

- P3 still has no inspected client/agent create caller for the existing authenticated POST handoff API and lacks a live two-user/manager T08–T11 acceptance run. Draft-only completion reports external delivery as unverified.
- P4 one-time To-Do notification remains unactivated (`packages/api/src/todo/wake.integration.md`); Daily Log work-source coverage and live scheduler behavior remain unaccepted. Do not infer delivery from a saved due time or from wake-guard tests.
- This batch changes only a test fixture. No production deployment, external message, customer-data mutation, or browser process was performed.
