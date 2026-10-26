# Current-version chat history work — 26 October 2026

Status: in development. 5c88's four Chrome cases, the two-file scroll-contract focused
checks and its normal-hook commit passed and BB integrated it; cursor/window tests and memory acceptance
remain pending. This record is separate from the completed `5ffe` acceptance.

## Scope and source

Only chat positioning, historical paging, body-cache retention and memory verification.
No MemoryCore, P3/P4, draft-storage, WhatsApp business operations, production data edits,
or service lifecycle changes. Draft-related shared files remain with F/BB.

Baseline: `b44d7fdb138126631469fbb6560fd880507ee5fc`.
Task tree: `C:/Users/LIN SHIH WEI/.codex/worktrees/chat-history-current-20261026/LibreChat`.
Branch: `codex/chat-history-current-20261026`. Managed creation made this checkout, but
registration and one attachment retry failed because the thread has 100 attachments.
No replacement checkout was created. Shared checkout changes were preserved.

## New normal-application Chrome evidence

Observed bundle: `/assets/index.CHJql33o.js`, matching BB's deployed baseline.
Real persisted room: `23984955-ec93-5460-bf50-911c43f79702`.
Original visible Chrome profile 3, own ordinary tab `1574548936`.

- Two fresh reloads: correct latest tail, stable bottom gap `-0.13134765625 px`.
- Automatic older GET20: retained visible anchor drift `-0.02865600585936079 px`.
- Return to latest: real latest GET40 restored the correct tail; settled gap `0.4296875 px`.
- Older read failure and real pointer Retry: existing bodies and error alert remained;
  unblocking alone did not retry; clicking Retry created one new successful request.
- Actual startup policy: 120 message bodies, one recently left conversation, 60,000 ms TTL.
  These are configuration observations, not direct QueryCache count/GC evidence.

Raw artifacts are under `D:/LIN_RD/_tmp/LibreChat/chat-history-current-20261026/`:
`new-version-four-cases.json`, `new-version-bottom.png`, `new-older-failure.png`,
`actual-history-policy.json`, `reverse-live.json`, and `browser-round-one-closeout.json`.
JSON receipts retain IDs, parent IDs, timestamps and cursor hashes, not message/draft
text or authentication headers. This round sent no message and cleared no browser data.

A 12-step long-history automation call exceeded the tool deadline and reset its kernel.
Unsaved intermediate DOM samples are inconclusive; they are not counted as a complete
traversal. The original test tab remained, was rebound without navigation, and its current
state/remaining requests were recorded separately. No private React state was inspected.

## Findings and independently scoped batches

### Deployed 5c88 four-case retest

BB restored the service and authorized this additional read-only normal Chrome run:
source `5c88fb70dc25259ea462f64c9757a7c219bf61bf`, image
`sha256:6b4b2df5789993a50790822a157006a2e3083f287adfdd137cf4cb67ff3214f7`.
The actual DOM script was `./assets/index.CUyfSsgR.js`; none of these results are
substituted from b44d or 5ffe. Own ordinary visible Chrome tab: `1574549028`.

| Case | Actual new-version evidence | Result |
| --- | --- | --- |
| Refresh to latest | GET40 `59508.448` returned 200. Stable bottom gap -0.13135 px; tail `170e34cd-50fd-4c25-8905-e39205462c9a`. | Passed |
| Automatic older load, keep reading position | Held then continued the actual GET20, 59 to 79 branch rows. Seven common visible IDs shifted by at most 0.08237 px. | Passed |
| Older read failure and explicit Retry | GET20 `59508.584` failed with `Fetch.failRequest(Failed)`. Existing 79 rows and Retry remained; clearing interception did not retry. Real Retry made one fresh GET20 `59508.599`, 200, then 99 rows; anchor shifted 0.22926 px. | Passed |
| Return to latest | Real bottom button caused GET40 `59508.608`, 200, then correct latest tail, 39 branch rows, stable bottom gap 0.24194 px. | Passed |

Two subsequent reloads after history browsing also settled on the same latest tail,
39 logical rows / 10 mounted rows, gap -0.13135 px. One locator wait timed out while
navigation was replacing its DOM; the settled DOM was then checked separately. The
event buffer reported truncation on both subsequent reloads, so their network requests
are **not** counted as captured GET40 evidence. The first reload has its own complete
request / 200 / response metadata.

Receipts and screenshots: external `5c88-live/` under the evidence directory above.
`four-cases.json` SHA-256:
`FC0903C4CC4793848A3694A440B70E9AC4D2015E839FAC8E0064B192CB2816D2`.
`cleanup.json` SHA-256:
`C7978B95D4FFE09D0EC6E6F589B12C832807E66FEB56076641BC23BDCFA170BB`.
The owned tab was closed and absence verified, Fetch patterns / URL blocks cleared,
Network capture disabled, and CUA reset. No new browser root process was launched;
no message, draft save/recovery, business write, or data clearing occurred.
A later `cua.listTabs` observation was saved as `cleanup-observation.json`, filtered only
to the owned tab ID, with zero matches; other user tab details were not recorded.
The CUA reset confirmation is in the execution transcript, not embedded as a raw receipt
in these files. Cleanup flags alone are executor assertions; the extra observation supplies
the separate tab-absence evidence.

This run did not cross the 120-body limit or inspect QueryCache. The natural heap sample
was 72,574,944 used / 172,171,264 total bytes, with no forced GC or retained-heap proof.
That Chrome run did not validate the eleven then-uncommitted source/test candidates.
The later two-file hook validation below is separate; the other nine paths still await
BB's heavy-test lane. The four-case UI pass is not full cache/memory acceptance.

BB independently integrated the earlier QA commits as `9e81ce9e9ba8c148dc0a18b3e6019b8b23cb8fd8`
and c475327's record as `063b388203053a6ad5591b4cf2b6072b2bee7cb1` on
`refs/codex/integration/ready-small-batches-20261026`. These QA/docs integrations did
not change the tested runtime image. The previous completed QA worktree was already
removed with its recovery bundle/ref preserved; the current source candidate is retained.

### Scroll callback type contract

`useScrollToRef` synchronously creates a throttle and always returns it, but its return
type incorrectly marks that callback optional. F's same-environment baseline has three
TS2722 call errors in `MessagesView` from that declaration.

Own edits: `client/src/hooks/useScrollToRef.ts` makes the callback required;
`client/src/hooks/__tests__/useScrollToRef.spec.tsx` calls it directly. No runtime function
was changed and no optional chaining was added to suppress a required scroll action.
At the initial source-only checkpoint Nash found no blocker; checks were then pending.

Subsequent approved minimal slot `C-scroll-contract-20261026-01`:

- `node D:/LIN_RD/_tmp/LibreChat/chat-history-current-20261026/run-tests.cjs D:/LIN_RD/_tmp/LibreChat/chat-history-current-20261026/hook-packet.json`:
  512 MiB / 60 s bound, exit 0, one suite and 11/11 tests passed, 7.151 s total runner time.
- Same runner with `hook-types-packet.json`: actual `tsc --noEmit -p tsconfig.scroll.json`,
  512 MiB / 60 s bound, exit 0, 1.195 s. This checks the two hook/test entry files and
  their imports; it is **not** a full-client workspace typecheck.
- `hook-run-source.json` and `hook-closeout.json` record both source SHA-256 values,
  actual child PIDs, exit codes, no timeout, unchanged source, runner count zero,
  running-marker count zero, and no database started. The lane was explicitly returned
  to BB before its next image build. No broader Jest/DB/typecheck was started.
- At initial preparation this checkout's generated `.husky/_/pre-commit` was absent. No hook was disabled,
  `--no-verify` used or CI flag set; a normal Git commit here must not be reported as
  a passing normal-hook run. Hook setup/execution and full workspace checks are separate.

Before normal-hook delivery, the missing generated wrappers were restored using the
existing locked Husky 9.1.7 package and D's byte-verified standard shim. Only this tree's
ignored `.husky/_` files were created. Shared `core.hooksPath` was not written and stayed
`.husky/_`; no package was installed and no donor dependency directory changed.
`husky-preparation.json` records wrapper/runtime/package hashes. Normal-hook execution
was still pending its own BB slot at that preparation checkpoint; generated files alone
are not a hook-pass result.

Normal-hook attempt `C-scroll-normalhook-20261026-01` then actually ran with the approved
3072 MiB / 120 s execution limit and bounded cleanup. It failed in 9.878 s, exit 1,
because this tree's `packages/client/tsdown.config.mjs` could not resolve package
`tsdown`. Lint-staged's backing up, task run, rollback and cleanup were observed.
HEAD did not change; no runtime commit was delivered. Known owned processes and running
markers were zero, cleanup was verified, and the lane was returned to BB immediately.
All eleven source/test SHA-256 pins were unchanged. The unstaged QA document's raw
hash did change through Git LF-to-CRLF conversion: the independent stash-blob comparison
has `rawEqual=false`, `lfNormalizedEqual=true`. The failed run is not relabeled as passing.
The stash object is preserved at `refs/codex/recovery/c-chat-normalhook-failed-20261026`.

Preparation for a separately approved retry follows D's existing build-tool arrangement:
only an owned `packages/client/node_modules/tsdown` junction was added to the existing
0.22.2 cache package, matching this tree's lockfile and D's manifest hash. No install or
donor write occurred. Pure ESM resolution from the actual client package now finds that
existing module. This fixes the observed resolution gap, not proof of a passing build.
The original failure logs/result/driver remain intact; retry driver and logs have a
distinct `-02` name.

The separately granted retry `C-scroll-normalhook-20261026-02` then passed in 26.629 s,
exit 0, without timeout or hook bypass. Actual lint-staged import sorting, Prettier,
client-package build, ESLint and affected static checks completed. The full-client type
gate was not run; its skipped state is preserved in the log.

New independent commit: `44d895964583c221d65fc0c0a85b7897dfe4a714`, exactly the two hook
paths and directly based on `c4753277a3507d42599cab4175bc5291006dc60c`. The index was
empty afterward, all eleven source pins matched, and the unstaged document's raw hash
also matched before/after. Known owned process count was zero, cleanup was verified,
and the running marker was removed before returning the lane to BB. Other nine source/
test paths and this documentation update were not included. This is ready for an
independent handoff, not proof of integration or deployment.

BB subsequently accepted and integrated this two-file commit as
`59319c742b685b590c3f934f5b3b0d07671d807c` on the ready-small-batches ref, without a
conflict. It contains type/test changes only. BB did not rebuild the runtime for it:
the live source remains `5adc9dd7a5f9880cab34952444278aff6c9461a9`, bundle
`assets/index.BdsYoKRG.js`. Do not claim that this image contains the later source commit,
or relabel the earlier 5c88 Chrome results as a new 5adc acceptance run.

### Cursor precision

`packages/data-schemas/src/methods/message.ts` serializes Date cursor values with
`String(Date)`, losing milliseconds. Actual asc responses repeat a boundary message:
request `60228.1075` tail equals `60228.1086` first, then `60228.1086` tail equals
`60228.1087` first. Desc omission and the disconnected-root cause remain unproven until
the database regression is executed.

Regression tests are added in `message.spec.ts`: six records in one
second, including equal-time ID ties, tested in both directions with real MongoDB and
next/opposite cursor precision assertions. The two runtime Date cursor values now use
`toISOString()`; non-Date generic sorting and existing decoding contracts are unchanged.
These edits have not yet been executed against MongoDB and are **unverified**.
BB assigned these two paths to C for this batch.

### Client history windows

Tests are added in the existing `Messages/__tests__/queries.test.ts` for:

1. A moving latest page `83–122` preserving the still-existing `81/82` prefix.
2. Background latest refetch preserving both older and newer historical reading modes.
3. True QueryClient + true `retainMessages` + true paging hook, with external HTTP mocked
   by cursor/date/ID rather than invocation order. Both 120- and 123-body windows reverse
   direction without fetching pages that are already retained.

The production query candidate now preserves the prefix outside a bounded latest page,
accepts a complete authoritative page without restoring absent rows, and protects both
older and newer history modes from a background latest refetch. A deleted row inside
the returned page boundary still disappears. A lightweight source-function
probe of baseline `mergeRecentMessagePage` actually failed the `81/82` retention case
(exit 1). That synthetic source probe is not a normal-application integration test.
The colocated regressions remain unexecuted.

The retained-edge candidate adds `Messages/cursor.ts`, encoding the existing v1 protocol
with UTF-8, millisecond precision and existing ID/token size limits. Invalid or unsaved
rows produce no invented boundary. `retention.ts` adjusts only an evicted side's cursor;
the paging hooks do not overwrite that adjusted boundary after synchronous cache trimming.
The new cursor tests use the real Node UTF-8 encoder in jsdom (`client/test/encoding.ts`),
not a fake encoder. No limit was raised, dependency installed or wire version introduced.
These runtime changes are **unverified**, not a delivered fix.

The exact-diff QC then found and the source candidate corrected two additional edges:
newer paging reaching `nextCursor=null` now restores latest mode so future replies can
be accepted; trimming an invalid/unsaved boundary is deferred without changing bodies or
cursors until hydration supplies a reloadable boundary. Deferred trimming is explicitly
not a passing 120-body cap result. An unchanged reverse boundary stays unchanged instead
of being reset to an overlapping page's opposite cursor. Tests cover both deferred sides,
later hydration, and a real hook refetch accepting a subsequent latest message.
If hydration never arrives, that deferred window can remain over the configured cap;
this candidate must not be described as enforcing an unconditional 120-body maximum.

Database regression preparation now covers both `createdAt` and `updatedAt`, ascending
and descending, including consuming the opposite cursor to read the preceding records.
These are additional unexecuted tests, not additional integration evidence.
The updatedAt fixture uses a different ordering from createdAt, so querying the wrong
timestamp cannot pass merely because both fields contain the same values.

Nash completed a second exact-diff source review after the fixes. The two identified
runtime blockers were resolved in source; no new runtime blocker was found in that review.
That was a source-review result only. At that checkpoint Jest, DB and TypeScript were
pending. The subsequent hook-only results above do not validate cursor/window candidates;
their Jest/DB/type checks remain pending.

Nash checked the new 120/123 test arithmetic and transport, then identified cleanup/
settling gaps. Those were corrected: wait for completion and loading=false, check no
mutation error, reset the HTTP mock, and cover render setup with retention cleanup.

## Executed checks and limits

- Visible Chrome actions above ran against `b44d`/`CHJql33o`, not historical `5ffe`.
- `git diff --check`: passed at the recorded preparation checkpoint.
- Scoped Prettier on query/schema regression files: passed.
- Candidate source formatting was applied only to the 11 owned code/test paths (256 MiB
  Node, under two seconds). The pre-existing unrelated formatting at message.ts:2198
  was restored to its base bytes instead of mixing it into this batch. The scoped import
  sorter reported all 10 supported source paths sorted; its source-root filter excludes
  `client/test/encoding.ts`, whose sole package import was checked directly.
- Final source review checked 11/11 SHA-256 pins against actual files. Those pins and a
  tracked working patch are saved externally as `candidate-source-pins.json` and
  `candidate-tracked-unverified.patch`. Those were source-only pins; the later hook-only
  validation is recorded separately and does not certify the other nine paths.
- `node --check` on external Jest configs: passed.
- Jest `--showConfig` only: both prepared configs resolve; the guarded processor is this
  tree's `config/junit.cjs`. No test was executed by that configuration check.
- Database config initially failed to resolve `jest-environment-node`; it was corrected
  to the already installed nested Jest dependency. No package was installed.

Prepared dependency source: existing calendar-cache node_modules via this tree's own
junction. Existing Babel rules/import-meta plugin are retained, with absolute resolution.
Prepared Mongo executable: cached Windows 8.2.6, runtime downloads disabled, ephemeral
test database only. DB and Jest execution wait for BB's single resource lane; they are
not reported as passing. Full workspace typechecks and Lighthouse are not yet executed.

## Memory evidence limits and resources

An existing production React Query Devtools opt-in was found, but this browser tool
does not support setting its required request header. No other normal opt-in is known.
The unsupported command did not apply a header. No new global/private-state handle,
diagnostic instrumentation, service header configuration or authorization change was made.

`Runtime.getHeapUsage` works; `HeapProfiler.enable` and forced GC do not. Samples of
61,476,764 then 59,905,852 JS heap bytes are natural observations, not retention/GC proof.
Warm room switches themselves refetched, so a later GET cannot independently prove
that the previous QueryCache key was removed. Actual normal-app body count/key removal
and retained-heap behavior therefore remain unverified.

Nash's additional source review found other reachable full-history references: Share's
full-history `fetchQuery` can leave its fulfilled Query promise holding the full array,
and duplicate/fork mutations can retain their full response in both mutation data and a
fulfilled retryer promise. These are reachable references, not measured leaked byte counts
or multiple deep copies. They are separately recorded; this candidate does not change
Share, fork contracts, file-recovery validation or F's composer files. A 120-row cache
assertion alone cannot close those memory findings.

The owned tab was closed and absence checked. Fetch interception/URL blocks were cleared,
Network/Performance capture disabled, and the CUA kernel reset. No browser root process,
runner, server or test database was started by this preparation round. User tabs remain.

Ready external runner packets: `hook-packet.json` (512 MiB, 60 s, no DB),
`schema-packet.json` (768 MiB Node, cached ephemeral MongoDB, 120 s) and
`client-packet.json` (768 MiB, 120 s). At preparation, none had been executed, and BB
owned the single lane for the next image activation. The subsequent approved hook and
focused-type packets have now finished as recorded above; schema/client-window packets
remain unexecuted. Source editing and read-only QC continued independently.

Historical state before the retest above: BB announced API-only maintenance for source
`5c88fb70` / the then-candidate image `8d405723`.
C acknowledged: no live 33080/33090 requests, no writes or real sends, no test process and
no owned browser tab remained. All live and heavy validation stays paused until BB's
explicit recovery/lane notice. At that point, the b44d result could not verify the pending
5c88 version. BB later restored the exact image recorded in the new 5c88 retest above;
that retest now supplies its own Chrome evidence. The heavy lane remains separately queued.
The fourth case is older-message read failure/retry, not send failure/retry; no message
was sent in this run. Send/composer acceptance is coordinated separately with F/BB.

Next: run each authorized short regression slot, record candidate results and any actual
baseline comparison (do not claim an unexecuted red run),
review exact scoped diffs, commit independent ready batches to BB, and recheck the resulting
testable version. No pending test or later version inherits an earlier passing result.
