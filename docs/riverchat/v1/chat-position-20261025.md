# Chat positioning delivery — 2026-10-25

Status: **candidate under verification, not accepted or deployed**.

Scope: chat viewport positioning only. Base `4b44f6cedf345cb72696cedc9d235f0b65000f4b`.
MemoryCore, Daily Log, reminders, handoffs, permissions and business data are unchanged.
The shared checkout is not the implementation workspace and its uncommitted changes are untouched.

## Contract and implementation

- Opening or refreshing a saved conversation starts at the latest successfully loaded page.
- Upward reader input loads older history automatically; keyed visible rows retain their screen position.
- The existing bottom action fetches the latest page directly when history has evicted it.
- Loading/failure preserves the viewport. Retry retains the latest-page positioning intent.
- A subsequent reader gesture cancels a pending positioning command and prevents a late response from taking over.
- `Thread/List` delegates positioning and dynamic measurements to TanStack Virtual. The flat renderer no longer runs the legacy DOM scrolling/glide hook.
- Removed the host's overlapping prepend/newer snapshots, timed input bookkeeping, one-page bootstrap and manual flat-renderer `scrollTop` corrections. The supported recursive renderer retains its own DOM anchor compensation; it is not executed for the flat renderer.
- `ChatView` preserves the message viewport component through a cached-data query failure and keys its lifetime by conversation.
- `PendingTurn` forwards flat-renderer following to the same controller.
- Existing message/body retention is preserved. Evicted virtual measurement keys are pruned.

## Fixed dependency scope

The installed 3.13.23 API lacks `anchorTo`, `scrollToEnd` and `cancelScroll`. Earlier candidates using those methods were not valid against that installation.

Only the app's dependency changes to `@tanstack/react-virtual` 3.14.22, which requires `@tanstack/virtual-core` 3.19.7. The lock records these under `client/node_modules`; the existing root 3.13.23 remains for other workspace consumers. No existing dependency directory was modified and no dependency installation was performed.

Official guidance: <https://tanstack.com/virtual/latest/docs/chat>.

Official registry artifacts were packed at 03:44:05 and extracted at 03:44:41, 2026-10-25 Asia/Singapore, into `D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/packages` (verified filesystem creation times):

| Artifact | SHA-256 |
| --- | --- |
| <https://registry.npmjs.org/@tanstack/react-virtual/-/react-virtual-3.14.22.tgz> | `090ddf396689659c997ff3ac4cb4b53e14fee9ce99622d62b4481b502fd62ab1` |
| <https://registry.npmjs.org/@tanstack/virtual-core/-/virtual-core-3.19.7.tgz> | `10aa212b74d5bbc72680d56f49e944ccfc1df6a1837c519de5f4cd5d31a48f4b` |

Registry SHA-512 integrity values are preserved in `package-lock.json`.

## Executed checks

The external QA config points to this checkout's sources, the exact two new packages, existing read-only tools in `D:/LIN_RD/_tmp/LibreChat/nextcloud-calendar-embed-20261024`, and workspace dist copied read-only from the live image. This is focused evidence, **not a clean lockfile installation/build**.

From `client` (with `NODE_PATH` including the existing tool root and its client dependencies):

```powershell
node D:/LIN_RD/_tmp/LibreChat/nextcloud-calendar-embed-20261024/node_modules/jest/bin/jest.js --config D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/jest.config.cjs --runInBand --coverage=false --runTestsByPath src/components/Chat/Messages/Thread/__tests__/List.spec.tsx src/components/Chat/Messages/__tests__/MessagesView.spec.tsx src/data-provider/Messages/__tests__/queries.test.ts
```

Result: **3 suites, 97 tests passed, exit 0**. Report: `D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/candidate-focused.xml`.
The 15 List regressions use the real library, with controlled jsdom geometry; this does not prove native browser layout behavior.

Scoped `node scripts/sort-imports.mts <the nine changed TS/TSX paths>` and `git diff --check`: passed.
Scoped Prettier uses the existing read-only runner and an external config; generated output stays outside the checkout.

```powershell
node D:/LIN_RD/_tmp/LibreChat/nextcloud-calendar-embed-20261024/node_modules/typescript/lib/tsc.js --noEmit --project D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/tsconfig.json
```

03:55:06–03:55:20 Asia/Singapore: **exit 2**, `TS2688: Cannot find type definition file for 'vite/client'`. This was configuration preflight, not completed semantic checking. The external type entry has since been corrected; another scheduled check is pending. No typecheck success is claimed.

04:01:53–04:03:04: corrected type-entry check completed with **exit 2**, 96 diagnostic/output lines. Four diagnostics in the modified MessagesView concerned mixing a MouseEvent handler with a no-argument renderer callback. That callback contract has been corrected to the existing `scrollToBottom` API. Remaining diagnostics include data-provider default-export and react-query resolution issues and existing fixture fields; a same-environment baseline comparison is still required. This is not a clean full typecheck.

The first subagent source review found resize-follow ignoring auto-scroll, MessageNav's separate flat-renderer animation loop, and an old latest error blocking a new bottom request behind pagination. Corrections route flat navigation through the same controller, explicitly stop following after reader input, and permit one explicit retry without creating an automatic retry loop. The rail's transformed-row scroll-spy and adjacent-row lookup are corrected. A delayed ready transition also respects later reader intent.

After those fixes, the same command with `src/components/Chat/Messages/__tests__/MessageNav.spec.tsx` added passed **4 suites / 199 tests, exit 0**, including 18 real-library geometry regressions. Report: `D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/review-fixed-focused.xml`. Native Chrome acceptance remains pending.

Source checkpoint `97244a6a6974b285f735eb30b360af92f7325bed` also fixes failed/cancelled follow-token cleanup, queued-turn following, late downward momentum resume and steer-to-message mapping. Its affected List + MessagesView suites passed **54 tests / exit 0** (`reader-invariants.xml`). A subsequent subagent audit confirmed the previously reported source issues resolved, without claiming Chrome acceptance.

The additional MessageNav regressions use the actual component with controlled DOM geometry: mounted-row navigation delegates without writing the main viewport through the former animation, and transformed/nested-steer navigation selects the adjacent virtual row. The suite passed **100 tests / exit 0**, in one run (`message-nav-regression.junit.xml`). These are separate executed receipts, not one combined 203-test run.

`node scripts/static-checks.mts --against 4b44f6cedf345cb72696cedc9d235f0b65000f4b --only imports,json,suppressions,css-colors` returned **exit 1**: imports and package validation passed; design-rule checks could not load `@shadcn/lint`, and CSS checks could not resolve `postcss` from the source-only worktree. Full static checks have not passed.

Visible Chrome on the unchanged live frontend reproduced the refresh defect: `scrollTop=0`, viewport 497px, scrollHeight 9410px, bottom gap **8913px**, 39 logical rows / 13 mounted rows. Screenshot: `D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/chrome-before-refresh.jpg`. This is baseline evidence, not candidate acceptance.

BB built a fixed-lock preview from product checkpoint `97244a6a6974b285f735eb30b360af92f7325bed`, image `sha256:6463b8d00c032ad9d3d71cdc7e51b65dca52e8eb3fc24f738db1488e806419f3`, at visible Chrome origin `http://127.0.0.1:33091`. The frozen-lock frontend build succeeded; the preview retains development dependencies. Runtime sources and lockfile are identical between that checkpoint and `ce8be000ac87c2fb68f36ddfb39f49c959b4ae60` (only tests/documentation differ). The preview initially reached the normal login form; no credential/token/cookie was copied or authentication bypassed.

## Outstanding acceptance gates

- Candidate bundle is built with the fixed lockfile; normal authenticated Chrome acceptance remains pending. Do not change the live API/frontend to create test evidence.
- Visible Chrome: refresh, upward loading, repeated bottom navigation, failed loading/retry, reader interruption, delayed layout and route switching. Record bottom gap, stable visible message ID/offset and network behavior.
- Subagent review of the final candidate and results, then independent delivery to BB.
- Typecheck and available build/static checks; distinguish existing/environment failures from this change.
- Lighthouse's configured hidden browser must not be launched without the user's explicit exception. No browser process was created for this batch.

No claim of completion, integration or deployment is valid until these gates are updated with actual evidence.
## Latest verification and external blockers

At source/test checkpoint `ce8be000ac87c2fb68f36ddfb39f49c959b4ae60`, the four focused suites were run together using the command above plus `MessageNav.spec.tsx`, with a 1536 MB Node heap. Result: **4 suites / 203 tests passed, exit 0**, 21.438 seconds. Receipts: `D:/LIN_RD/_tmp/LibreChat/chat-position-20261025/final-focused.log` and `final-focused.xml`. Expected failure-path console diagnostics remain in the log. This is component/query regression evidence, not native Chrome acceptance.

BB paused candidate Chrome acceptance after the user reported empty history on the unchanged live 33090 service. A separate visible Chrome diagnostic tab confirmed `/api/user` HTTP 200 with the same owner and a populated tenant, `/api/convos` HTTP 200 with zero conversations, and `/api/projects` HTTP 200 with zero projects. The authorized group-context endpoint still returned 84 groups including Hillcrest and Vista Lavender. BB independently reported the old owner's 24 conversations / 1551 messages still present without tenant fields. These observations establish a scope mismatch to investigate; this batch does not migrate data or relax tenant filtering. Screenshot: `live-scope-blocker.jpg` in the external QA directory. The original user tab was left untouched.

An independent subagent reviewed the exact `ce8be000` diff for incident overlap: no auth, owner, list scope, API base or proxy changes were found. `ChatView` changes only viewport lifetime/readiness; the changed message query only adds accepted-latest tracking. This excludes identified source changes, not all possible runtime causes, and is not final browser acceptance.

A planned canonical full TypeScript comparison was **not launched**: BB measured Docker's total available RAM at approximately 3.824 GiB while live services were running, so a 5 GiB test container / 4 GiB heap was rejected. No Docker global memory setting, live service resource limit, or production volume was changed. A host-only sequential comparison has been proposed but remains on BB's resource hold. Full typechecking is not passed.

The active worktree remains clean at the source/test checkpoint. No live deployment, customer message, business-data mutation, or MemoryCore/P3/P4 change has been made. The candidate is **not release-ready** until normal authenticated Chrome refresh, older loading, bottom navigation and failure/retry are actually verified, followed by final subagent review.
