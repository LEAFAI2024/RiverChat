# Current-version chat history work — 26 October 2026

Status: in development. This record is separate from the completed `5ffe` acceptance.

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

### Scroll callback type contract

`useScrollToRef` synchronously creates a throttle and always returns it, but its return
type incorrectly marks that callback optional. F's same-environment baseline has three
TS2722 call errors in `MessagesView` from that declaration.

Own edits: `client/src/hooks/useScrollToRef.ts` makes the callback required;
`client/src/hooks/__tests__/useScrollToRef.spec.tsx` calls it directly. No runtime function
was changed and no optional chaining was added to suppress a required scroll action.
Nash's source-only review found no blocker; Jest/typechecking remain pending their slot.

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
This is a source-review result only. Jest, DB and TypeScript results remain pending.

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
  `candidate-tracked-unverified.patch`; all runtime/test candidates remain unverified.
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
`client-packet.json` (768 MiB, 120 s). They have not been executed. BB still owns the
single heavy lane and is preparing a newer image activation; no C Jest, DB or tsc process
has been started. Source editing and read-only QC continued independently.

BB subsequently announced API-only maintenance for source `5c88fb70` / image `8d405723`.
C acknowledged: no live 33080/33090 requests, no writes or real sends, no test process and
no owned browser tab remained. All live and heavy validation stays paused until BB's
explicit recovery/lane notice. The already recorded four-case b44d result does not verify
the pending 5c88 version; that version will need its own normal Chrome run after recovery.
The fourth case is older-message read failure/retry, not send failure/retry; no message
was sent in this run. Send/composer acceptance is coordinated separately with F/BB.

Next: run each authorized short regression slot, record candidate results and any actual
baseline comparison (do not claim an unexecuted red run),
review exact scoped diffs, commit independent ready batches to BB, and recheck the resulting
testable version. No pending test or later version inherits an earlier passing result.
