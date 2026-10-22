# P3/P4 integration checkpoint — 22 October 2026

This is a development/test integration record for RC-V1-BUILD-001, separate from the proposal. The work was based on candidate `0f1e270ec`, performed in the task-scoped `codex/p3-p4-integration-20261022` worktree, and integrated by BB into `codex/p3-handoff-clean-integration-20261022` at `50c7af045`. The shared checkout was not edited. No production deployment, real customer message, or live LEAF data mutation occurred.

## Delivered commits and changed paths

- P3 admin, recipient and persistence batches were cherry-picked as `7eb2e1ab3`, `ab115295b`, `8dcdd823e`, `e45811aff`, `886ca6cca`, and `2cebd9cd7`. The candidate already contained the manager UI patch equivalent to source `9150015d9`.
- `2d5a74e14` fixes synthetic storage acceptance fixtures in `packages/api/src/leaf/handoff/service.storage.spec.ts` to supply the recipient/source binding required by the current service contract.
- P4 coverage, search and wake-guard commits were combined in merge `5cd1c18f8` from independent branch `codex/p4-integration-20261022`; source commits are `87e804372`, `603631137`, `7b3a29c5e`, `0d54657e4`, `823bb36d7`, and `754801e0e`.
- `c1898a0a8` fixes the P4 search/config type boundary in `packages/api/src/notebook/tools.ts`, its spec, and `packages/data-schemas/src/types/app.ts`.
- `50c7af045` fixes an independently reviewed P3 uncertain-reassignment bug in `client/src/components/Leaf/WorkOrders/SentInstruction.tsx` and its spec. A fresh read must confirm the submitted recipient ID, not merely any recipient, before unlocking another attempt.

## Checks actually run

- `npm ci --ignore-scripts --no-audit --no-fund`, `npm run build:data-provider`, `npm run build:data-schemas`, `npm run build:client-package`, and `npm run build:chat`: passed in the isolated worktree.
- `packages/api`: focused Jest for handoff service/storage/HTTP, recipient, Notebook tools/Daily Log and To-Do wake/integration: 8 suites, 174/174 passed on the final committed head.
- `client`: focused Jest for P3 manager/sender/recipient and P4 Notebook: 6 suites, 77/77 passed on the final committed head.
- `packages/data-provider`: endpoint/config Jest: 2 suites, 542/542 passed. Data-provider and data-schemas `npx tsc --noEmit`: passed.
- Full `packages/api` `npx tsc --noEmit` with 8 GB heap: failed on diagnostics outside the changed P3/P4 paths (including tenant policy imports, audit fixtures, work mocks and schedules service). The earlier three P4-introduced diagnostics were fixed before the final run. Full `client` `npx tsc --noEmit`: failed at `client/src/components/SidePanel/Schedules/ScheduleDialog.tsx:930` (`label: string | null`); no diagnostic in the changed P3/P4 client paths.
- `npm run static-checks -- --against origin/dev`: failed across a 1,409-file diff on broad ESLint, Prettier, import-sorting and design-suppression findings. This is not a passing release gate. Scoped Prettier, ESLint on the type fixes, and `git diff --check` passed.
- Independent subagent source review found the P3 reassignment issue above; it was fixed and the focused test rerun. The subagent did not run live/browser tests.
- `npm run lighthouse` was not run: the configured Playwright lane launches a headless browser, which the task's browser-safety instruction prohibits without explicit prior approval. No browser process was launched.

## Acceptance limits and next steps

- P3 T08–T11 still require a running authorized two-user/manager test, denied third-user and cross-tenant cases, and controlled external-action/receipt evidence. Synthetic Mongo/Jest results do not establish that live acceptance.
- P4 Daily Log search and coverage UI are integrated, but the producer still covers eligible Notebook/chat sources only. Task, Work Order, WhatsApp and email source ingestion is not established.
- P4 one-time To-Do notification/wake is **unactivated**. `packages/api/src/todo/wake.integration.md` records the missing recipient/channel contract, durable occurrence admission and cancellation fence, queue publication/reconciliation, worker composition, and exact-occurrence completion. The Schedule engine is a separate existing path and does not dispatch stored `leaf_todos`. The V1 proposal requires stopping an affected item before a major core/permission expansion; do not enable this path by treating an agent trigger as a user notification.
- Before release, resolve the workspace-wide safety checks, exercise P3/P4 through a visible user-controllable browser and test accounts, record response/resource measurements and a rollback point. Rollback of this development candidate is its parent `0f1e270ec`; production data rollback requires its own non-destructive plan.

Release decision: integrated into the development candidate, **not P3/P4 accepted for release**.
