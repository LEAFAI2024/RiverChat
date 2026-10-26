# Chat positioning and cache QA — 26 October 2026

This batch changes only development QA sources under `e2e/chat-cache` and this receipt.
Application source is `16fccfd23b09e7586d473a17effd56c1db6edebd`. The shared checkout was
not edited. No MemoryCore, Daily Log, reminders, authentication, business data, or service
deployment changes are included.

## What was actually executed

Visible Chrome in the existing profile loaded a local, read-only synthetic transport.
The fixture imports the worktree's unmodified `MessagesView`, `Thread/List`,
`useVirtualMessageScrolling`, `useThreadRows`, paging and retention logic. Rows, host,
bottom button, and HTTP transport are explicitly substituted. It does **not** execute
production `useGetMessagesByConvoId`, app Root/startup registration, authentication,
Markdown/media/editor rendering, tool hydration, or a real database.

The deployed application's draft-restore gate prevented current normal-app acceptance.
This fixture complements the prior real-Chrome `b585d020` positioning receipt; it does
not turn that historical result into current deployed acceptance.

Data: 10,000 synthetic messages per room, 4,096 payload characters per message, seed 20261026. Initial fetch 40; older page 20; unmodified configured retention limit 120.
The ID oracle keeps a 10 KB bitmap, not previous message bodies. It rejects wrong-room,
missing/duplicate/reordered IDs, nonprogress, an already-oldest starting window, incomplete
coverage, missing virtualized rows, and an expired 120-second run. UI room changes and
Latest are disabled during traversal. Page counts below describe hook-driven sequential
paging in a real browser, not 498 manual wheel gestures.

## Results

Final-oracle bundle: `assets/index-hXyGGwJ4.js`; manifest:
`D:/LIN_RD/_tmp/LibreChat/chat-cache-qa-20261026/fixture-oracle-final-hashes.json`.

| Scenario                           | Actual result                                                                                                                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial load                       | IDs 9960–9999, 40 cached bodies, 7 mounted rows, bottom gap −0.260 px                                                                                                                        |
| First complete traversal           | 10,000 unique IDs, 498 older pages, 19,523 ms, maximum 120 bodies sampled after page completion                                                                                              |
| Second complete traversal          | 10,000 unique IDs, 498 older pages, 8,060 ms, maximum 120 bodies sampled after page completion                                                                                               |
| Latest HTTP 503                    | Explicit failure alert visible; no independent post-failure cache snapshot in oracle receipt                                                                                                 |
| Keyboard retry                     | `acceptedLatest=1`, latest IDs 9960–9999, 40 cached bodies, bottom gap −0.229 px                                                                                                             |
| Pending latest interrupted         | Real upward input while `latest=true`; after the delayed response `acceptedLatest` stayed 1, old IDs 0–119 remained; scrollTop stayed exactly 39340.7421875 and first mounted row stayed 112 |
| Explicit latest after cancellation | Latest 40 restored; bottom gap +0.096 px                                                                                                                                                     |
| Three-room idle release            | After 77,600 ms under the actual 60-second policy, only room C remained: 40 bodies, 7 mounted rows, zero tool-part queries                                                                   |
| Native Home/upward boundary        | Automatically loaded 20 older messages: IDs 9940–9999, 60 bodies, 13 mounted rows, no load button                                                                                            |
| Two browser refreshes              | Each opened latest 40, 7 mounted rows, bottom gap +0.201 px                                                                                                                                  |

The fixture stylesheet is approximate. Its floating retry overlay overlapped synthetic
rows, so pointer activation of that overlay is not a passed check. Keyboard activation
tested the production retry callback. Normal-app pointer/accessibility acceptance remains
separate. The production callback and page fetch were not replaced to obtain success.
The missing fixture-only stacking/placement utility styles were then added; their separate
pointer smoke result must be read with its own bundle hash, not attributed to the earlier run.

The separate final pointer smoke (`index-DPSRCuZm.js`, `fixture-pointer-hashes.json`,
`pointer-smoke.json`) passed: five native Home boundary loads retained 120 bodies;
HTTP 503 then actual pointer click on Retry accepted the latest page, retained 40 bodies,
and landed within +0.041 px of the bottom. Sidebar resize initially measured +141.041 px
while variable row sizes were being measured, then settled at +0.314 px **before** a
subsequent explicit Latest action; that action retained the same +0.314 px result.
This is a fixture resize result, not evidence of the production app's full styling.

Oracle run artifacts are `oracle-browser-results.json`, `oracle-server-status.json` and
`oracle-latest.png` in the external directory above. Chrome reported version 155.0.0.0.
The server counted 1,006 successful pages / 20,300 rows including the two complete
traversals, refreshes, retry and room changes. Raw samples are retained, not inferred.
After first/second complete traversal, natural JS heap used was 16,925,240 / 20,001,104
bytes; after idle room release 18,847,540; after refresh 13,368,236. These are observations,
not a maximum or GC proof. The immediate sidebar sample still had a 14.045 px bottom gap;
that unsynchronized sample does not pass a resize-stability assertion.

### Earlier exploratory samples (different fixture hashes)

`phase-one.json` records bottom-follow during 45 synthetic stream deltas (−0.075 px),
an 800 ms delayed 300 px image (+0.210 px), and reading-away during growth: scrollTop
14818.234375 before and after, while bottom distance increased from 926.766 to 1350.766 px.
After three room switches and 65,724 ms, only current room C retained 40 bodies; tool-part
queries were zero; 7 rows were mounted. These are observations of that fixture version.
Its initial traversal failed; its later traversal was contaminated by a Latest action.
Neither is counted as a complete 10,000-ID traversal. `phase-two.json` also records
insufficiently synchronized retry/cancellation attempts as inconclusive.

Natural Chrome heap samples in phase one were 11,083,780 bytes initially, 13,496,516 during
traversal, and 17,628,340 after room release. They are **not** retained-heap measurements.
Forced GC and retaining-path inspection were unavailable through the supported browser
tool. A 120-row cache and small DOM do not establish a byte limit or prove zero leaks over
three months. This batch makes no such claim.

## Reproduction and executed checks

Use the existing dependency cache; no installation was performed. See the fixture README
for its exact substitute boundaries and build variables. Commands executed from the task
worktree:

```text
node --test e2e/chat-cache/coverage.test.mjs
node node_modules/prettier/bin/prettier.cjs --write e2e/chat-cache/*
node node_modules/eslint/bin/eslint.js --config eslint.config.mjs --no-warn-ignored --max-warnings=0 e2e/chat-cache/*.tsx e2e/chat-cache/*.ts e2e/chat-cache/*.mjs
node --max-old-space-size=768 e2e/chat-cache/build.mjs
node --max-old-space-size=256 e2e/chat-cache/server.mjs <external-frontend-dist>
git diff --check
```

Oracle tests: 3 passed. Scoped ESLint: exit 0. Fixture build: 134 modules, exit 0.
Build output is outside the repository. The import-sort command selected zero files
because its configured roots exclude `e2e`; this is not described as a successful sorting
of these files. No full application build/typecheck or Lighthouse success is claimed.
Earlier application client typecheck OOM is still not a passing typecheck.

After the QA commit, `node --max-old-space-size=768 scripts/static-checks.mts --against
16fccfd23b09e7586d473a17effd56c1db6edebd` exited 0; all configured groups reported this
e2e/docs-only diff as **not affected**. This does not replace the separately executed
fixture ESLint/Prettier/oracle checks or constitute a TypeScript pass. The managed checkout
has no generated `.husky/_/pre-commit`; normal `git commit` ran without that absent hook.
No hook setting was disabled and no hook bypass flag was used.

## Independent review and remaining application findings

Nash reviewed the actual imported source and fixture. The fixture's initial completion,
room identity, renderer check, deadline and interference gaps were corrected; the final
source review found no remaining blocker to the controlled browser run. Review is not a
substitute for current deployed application acceptance.

Separate production cache findings need focused reproduction before their own patch:

1. Share target recovery still fetches full history, whose query promise can retain the
   full result even when query data is trimmed.
2. Fork/duplicate mutation results can retain full response histories independently of
   the message query cap.
3. Opposite-direction page cursors can refer to a fetched page edge instead of the
   retained window edge, causing overlapping/no-progress fetches.

They are not silently fixed or marked passed in this QA-only commit. A live app gate,
full normal-app startup/refresh/older/retry checks, heap-retaining-path proof, and those
separate findings remain open. Integration/deployment and branch cleanup must be recorded
against exact commit identities after BB confirmation.

The first three controlled server sessions were stopped. For the oracle session, Node
PID 55236, its children and listener 33126 were confirmed absent; own visible Chrome tab
1574548267 was closed and checked absent. The existing browser process/profile was reused,
not launched or terminated. Earlier fixture tabs/servers were also individually closed.
BB handoff attempts returned `Cannot steer conversation ... without an active turn id`;
no successful receipt or integration is inferred from those failures.

Final pointer-smoke Node PID 28872, its children and port 33126 were also confirmed gone;
own Chrome tab 1574548271 was closed and checked absent. No browser process was created.

The old positioning tip `5d00afadefbe5f85a64990185a582e80a53a4dcc` was verified as an
ancestor of the tested integration source, with its recovery bundle verified. Its own
temporary branch `codex/chat-position-clean-20261025` was deleted using ordinary `git branch
-d`; the source checkout was already missing and no parent/marker directory was deleted.
The new QA branch remains until integration is confirmed. No other owner's branch was
deleted. Nash's final QC approved the QA-only delivery and independently confirmed that
the BB send tool also rejected its one handoff attempt. There is still no BB acknowledgement.

## Code integrity

Skill: `code-integrity-no-fabrication`. No runtime source or real records modified; no
fallback masks failures. Earlier failed/inconclusive attempts remain in external logs.
Source/fixture hashes distinguish runs. Synthetic transport is not represented as real
service integration. No physical deletion of application code occurred in this batch.
Only this owner's temporary resources may be cleaned up after their data is preserved.

Required fields and failures: the driver fails on missing IDs, unmounted renderer,
unexpected progress and timeouts; it does not synthesize passing results. Inspection and
search covered the actual controller, paging/retention, ShareButton full-fetch, mutation
response retention and cursor paths. No runtime cleanup/deletion is claimed by this batch.
Release decision: QA fixture delivery is reviewable; live app acceptance and integration
remain blocked. Private-memory integration is outside this batch and was not enabled.
