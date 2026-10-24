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

## Outstanding acceptance gates

- Exact candidate frontend bundle and matching dependency resolution, coordinated with BB; do not change the live API/frontend to create test evidence.
- Visible Chrome: refresh, upward loading, repeated bottom navigation, failed loading/retry, reader interruption, delayed layout and route switching. Record bottom gap, stable visible message ID/offset and network behavior.
- Subagent review of the final candidate and results, then independent delivery to BB.
- Typecheck and available build/static checks; distinguish existing/environment failures from this change.
- Lighthouse's configured hidden browser must not be launched without the user's explicit exception. No browser process was created for this batch.

No claim of completion, integration or deployment is valid until these gates are updated with actual evidence.
