# P2: independent return-to-latest increment

Date: 2026-10-23. Parent: `cb525b2bb2cc0a47ec2cd6f04763ede5ed5a6ba6`.
Branch: `codex/p2-bounded-body-forward-20261023`.

## Delivered behavior

After loading older messages, the user can request the latest 40 directly. An accepted
response replaces the saved message array and older-page metadata, releases full tool-part
queries belonging to evicted messages, and moves the view to the latest messages only after
the replacement commits. Failure retains the current transcript and cursor and permits retry.
Navigation, unmount, changed message/boundary data, streaming, and active background jobs
prevent stale replacement. A synchronous request guard rejects duplicate latest actions.
Draft storage and backend jobs are not changed. Latest is disabled during message editing;
the response also rechecks a host guard so an edit started during the fetch is not discarded.
Older and latest starts share a synchronous generation slot, rejecting mixed or duplicate
actions before React rerenders.

Both older and latest mutations apply their guarded page results inside the async operation
and return only a boolean. Neither mutation variables nor mutation results retain transcript
arrays. A temporary reference used to detect concurrent changes is cleared on settlement,
navigation, or unmount. This matters with the installed React Query v4: `reset()` resets the
observer result without removing its mutation observer entry, so `reset()` plus `cacheTime: 0`
alone did not release the response in the regression test. The failed intermediate test and
superseded review are retained in the external evidence directory rather than described as passes.

The implementation uses `fbc70cfd358d4132dd613389f07465bc6ff66937` as a reference, reapplied
only to the scoped paths on the required parent. No other branch commits were merged or
cherry-picked. The candidate already contains the reverse-cursor patch at
`498672336be016c5026e1518f3b75ba273302024` and visible-anchor fix at
`cd48fd3b0a6dfa10d68e212b8014d504bd8e3815`.

## Exact path scope

- `client/src/components/Chat/ChatView.tsx`
- `client/src/components/Chat/Messages/MessagesView.tsx`
- `client/src/components/Chat/Messages/__tests__/MessagesView.spec.tsx`
- `client/src/data-provider/Messages/queries.ts`
- `client/src/data-provider/Messages/__tests__/queries.test.ts`
- `client/src/routes/ChatRoute.tsx`
- `client/src/locales/en/translation.json`
- `client/src/style.css`
- `eslint-suppressions.json` (remove only the two obsolete records for the touched views).
- This delivery record.

The scoped CSS controls browser scroll anchoring while the view performs its own correction.
It is behavioral scroll-container state, independent of theme colors and motion, and is not
provided by a shared primitive. Buttons compose the existing outline variant; only English
localization keys are added. There is no new configuration field in this increment: it uses
the candidate's existing 40-message recent-page size.

## Verification

Dependencies were installed inside the new managed worktree using
`npm ci --ignore-scripts --no-audit --no-fund`: 2,927 packages, exit 0. Node v24.14.0,
npm 11.9.0. No dependencies were borrowed from another checkout; the tracked lockfile
is unchanged. Install scripts were disabled; no service or browser was launched.

- Root `npm run build:data-provider`, `npm run build:client-package`, and
  `npm run build:chat`: passed using these local dependencies.
- From `client`, focused Jest for
  `src/data-provider/Messages/__tests__/queries.test.ts`,
  `src/components/Chat/Messages/__tests__/MessagesView.spec.tsx`, and
  `src/utils/__tests__/messages.test.ts`: **139/139 passed** after the scalar-result fix,
  real-query invalidation regression, rapid mixed-action test, and edit-draft guards.
- From `client`, Jest for
  `src/hooks/Chat/__tests__/useChatFunctions.regenerate.spec.tsx` and
  `src/data-provider/Messages/__tests__/retention.spec.ts`: **77/77 passed**.
- All Jest runs used `--runInBand --silent --coverage=false` and the absolute path to
  this worktree's `config/junit.cjs` processor. XML receipts are outside the repository.
- Scoped ESLint without a suppression bypass, import-sort check, Prettier check,
  and `git diff --check`: passed for the changed code paths. The two touched views' obsolete
  suppression records were physically removed; no suppressions were added.
- Independent read-only QA found a retained mutation response in the first implementation.
  The final scalar-result implementation received **no actionable findings**. The reviewer
  inspected source only and did not execute tests or operate services. Subsequent source-only
  reviews covered observer ownership, mutual exclusion, and the edit guard. The edit review
  requested an additional already-editing regression; it is included in the 139 passing tests.
- Full `client` `node --max-old-space-size=6144 ../node_modules/typescript/bin/tsc
--noEmit --pretty false` reported five diagnostics outside this patch. An in-memory
  compiler-host override reading the eight changed client files from the exact parent
  reproduced all five. These involve `MarkdownComponents.tsx` (two),
  `WhatsApp/workspace-default.spec.tsx`, `Settings/__tests__/Sidebar.spec.tsx`, and
  `whatsappConnection.polling.spec.tsx`. This is not a full client typecheck pass.

Evidence directory:
`D:\LIN_RD\_tmp\LibreChat\p2-bounded-body-forward-20261023\evidence`.
Authoritative final test receipt: `delivery-junit.xml`; extra regression receipt:
`latest-page-branch-retention-junit.xml`; source reviews: `latest-page-scalar-review.txt`,
`latest-page-owner-review.txt`, `latest-page-mutual-review.txt`, and `latest-page-edit-review.txt`.
The baseline diagnostic reproduction is `baseline-typecheck.cjs` and `parent-client-tsc.log`.
The direct typecheck receipts are `client-tsc.log`, `final-client-tsc.log`, and
`owner-client-tsc.log`; each reported the same five diagnostics as the parent reproduction.
The final changed-file semantic diagnostic receipt is `delivery-focused-client-tsc.log`,
using `focused-typecheck.cjs`; this checks all six changed TypeScript source/test paths
without claiming that the unrelated workspace diagnostics passed.

`npm run static-checks -- --against origin/dev` completed with exit 1 over 1,445 candidate
paths: ESLint (56 errors/one warning), Prettier, import sorting, and design-rule suppressions
failed. ESLint-config validation, package validation, CSS-color and circular-dependency
checks passed. Two obsolete suppression records in this patch's view paths were then removed
and scoped ESLint passed without bypass flags. The other failing paths were not changed;
this is not a broad static-check pass. Full typecheck/config-migration/i18n/depcheck lanes
are skipped by that command unless `--full` is supplied; the client typecheck above was
run separately. The receipt is `static-checks-origin-dev.log`.

## Remaining scope and release limits

This is the small independently testable latest-page increment authorized as the first slice.
It does **not** implement the configurable 120-saved-body limit, reader-anchored eviction,
20-message forward recovery, inactive-window body unloading, collaboration's 60-body limit,
or viewport virtualization. Older-page loading still accumulates messages. First-40/next-20
request sizes are not a retained-body bound.

The bounded-cache slice must reconcile all cache writers, including stream completion and
branch mutations, maintain recoverable cursors after eviction, preserve the viewed branch
and reader anchor, and prevent sends from using an evicted historical tail as the current
conversation tail. No such behavior is claimed by this increment.

No Lighthouse, browser, long-history resource measurement, deployment, service operation,
customer-data operation, or complete T12-T15 acceptance was performed. P1 and voice source
were not changed. Reverting the delivery commit restores the parent behavior without any
database migration or customer-data rollback.

## Code Integrity Compliance Report

- Skill: `code-integrity-no-fabrication`; surgical scope also follows `karpathy-guidelines`.
- Task summary/files changed: latest-page replacement and reference cleanup; exact paths above.
- Fabrication, hidden fallback, silent-error, euphemistic-wrapper removal: none claimed.
- Required-field handling: existing contracts preserved; failed network operations reject.
- Source evidence: exact parent, scoped source diff, executed tests, diagnostic logs and QA.
- Fail-closed behavior: rejected stale responses cannot replace history or advance its cursor.
- Physical deletion: obsolete old hook branches are replaced; no user files/data deleted.
- Content inspection: query writers, mutation lifetime, view scroll effects, stream/job guards,
  retention policy, regeneration behavior, and installed Query v4 mutation observer source.
- Search evidence: `fallback`, `catch`, `unknown`, `any`, `return false`, `return true`,
  `120`, and `slice` in message queries; new true/false returns are mutation commit outcomes,
  not replacement message records. Existing catch paths outside this slice are unchanged.
- Tests added/updated: query and view regression suites named above.
- Blocking issues/remaining risks: baseline typecheck and broad static failures,
  unimplemented bounded-cache/forward-recovery slice and unperformed browser acceptance.
- Release decision: complete V1 P2/formal release remains blocked; this increment has the
  focused verification stated above and is not represented as full P2 completion.
