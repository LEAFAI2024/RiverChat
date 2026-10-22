# P3 unsent handoff draft retention (2026-10-22)

Status: isolated client fix; not integrated, deployed or live-service accepted. Base commit: `efaf79c32fadfc14b298c3049b771b276bcdb3a7`.

## Change

- `client/src/components/Leaf/WorkOrders/Handoffs.tsx`: collapsing either the received-handoff list or an individual detail still unloads the selected instruction, but no longer erases an unsent draft. The list's local state is keyed by account and Group so switching either scope discards the previous owner's drafts and cursors before the new scope is shown.
- `client/src/components/Leaf/WorkOrders/__tests__/Handoffs.test.tsx`: regression tests for both collapse/reopen paths and account/Group isolation. The existing fixture now infers its page type from the hook because the full client typecheck exposed a pre-existing unresolved package type export in that test.

This is only in-memory, same-page draft retention. Route unmount, reload or server restart still loses an unsent draft; no persisted draft claim is made. Completed handoffs still clear the corresponding local text. No external message was sent or marked delivered.

## Verification

- Focused Jest from `client` with the repository's guarded `config/junit.cjs` processor: `node ..\node_modules\jest\bin\jest.js --runInBand --coverage=false --silent --runTestsByPath src/components/Leaf/WorkOrders/__tests__/Handoffs.test.tsx` — **13/13 passed** after the final source edit. An initial test run failed on an over-strict mocked-hook call-count assertion; the test was corrected to assert the user-visible unload and rerun.
- Scoped Prettier check, ESLint and `git diff --check` on the two changed client files — **passed**.
- Full client `node ..\node_modules\typescript\bin\tsc --noEmit --pretty false` with `NODE_OPTIONS=--max-old-space-size=8192` — **failed**, 254 diagnostic lines. A filtered rerun found **zero diagnostics in the two changed paths**. The workspace typecheck is not a pass; the isolated worktree borrowed the primary checkout's installed dependencies and existing `@librechat/client` / `@librechat/chat` generated bundles, which may contribute to unrelated diagnostics.
- No browser, live LEAF account, production data, real cross-user acceptance, external delivery or deploy test was run.
- A self-review after the first commit found the individual-detail collapse path still deleting the draft; this follow-up removed that deletion and extended the collapse/reopen regression test before final handoff. An independent subagent review was attempted but the agent thread limit rejected the spawn; independent review remains outstanding.

## Remaining P3

Manager cross-user full-content read with verified authorization and audit; user intervention affecting a running handoff; notification-target changes; external send receipt/unknown-outcome policy; real two-user acceptance. This batch does not satisfy P3 as a whole or authorize P4.
