# Real chat positioning acceptance — 26 October 2026

This independent documentation batch records normal-application acceptance after BB
resolved the draft-storage quota blocker. No runtime source, MemoryCore, P3/P4,
authentication, or business records are changed by this batch.

## Exact tested version and environment

- Runtime source: `5ffebfc1ddbd39037bcae077b4aee22bc27e55c7`.
- BB-switched image: `sha256:a4bcd546f7450bc45a9ef41eb39a1d327126d1609aa2e362386e10d0ff9b1a6a`.
- Observed browser entry: `/assets/index.1cHV5s1A.js`.
- Normal application: `http://127.0.0.1:33090`.
- Existing authenticated, visible Chrome profile 3; C-owned ordinary tab `1574548307`.
- Real persisted room: `23984955-ec93-5460-bf50-911c43f79702`.
- Actual selected-branch latest tail: `170e34cd-50fd-4c25-8905-e39205462c9a`.

The earlier synthetic 10,000-message fixture remains separate evidence. These runs use
the real application bootstrap, draft gate, message query, renderer, and database history.
No message was sent and no localStorage/IndexedDB data was cleared. No login or gate was bypassed.

## Executed browser checks

The raw, content-redacted metadata receipt is `chat-position-live-20261026.json` beside
this report. It contains request IDs, statuses, cursor-presence/hashes, ordered message
IDs and parent IDs, and independent DOM position snapshots. No message text, cookies,
tokens, authorization headers, or draft bodies are persisted in that JSON.

| Scenario              | Observed result                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refresh               | Two ordinary reloads, plus a reload from historical reading, returned real latest GETs with `pageSize=40`, no cursor and HTTP 200. Stable snapshots show the correct tail and bottom gap `-0.13720703125 px`, without corrective bottom clicks.                                                                                                                                                                             |
| Automatic older page  | A native upward gesture automatically started a real older GET with `pageSize=20` and a cursor. The XHR was briefly held, then continued unchanged, to measure the same visible anchor around insertion. Its offset changed from `92.9887809753418` to `93.12482833862305 px`: drift `0.13604736328125 px`.                                                                                                                 |
| Return to latest      | From a historical window excluding the original latest branch tail, an actual pointer click on the floating bottom button issued a latest GET40 and restored the correct tail. The settled gap was `0.24755859375 px`; later observations settled at `-0.13720703125 px` without a second corrective click.                                                                                                                 |
| Failed read and retry | Only this tab's target-room older GET was failed using `Fetch.failRequest`. The real alert appeared and existing bodies remained. After interception was cleared, the alert still awaited input. An actual pointer click on the older retry control caused exactly one new request, HTTP 200, cleared the alert and retained the visible anchor. This is a network read-failure test, not HTTP 503 or message-send failure. |

The live message list was actually virtualized: latest selected branch 39 logical rows,
11 mounted rows in stable snapshots. Sidebar close/reopen kept the correct latest tail
and stable bottom gap. Initial measurement/settling frames with no visible rows are
retained in the receipt, but are not used as successful final-position evidence.

## Remaining evidence limits

1. Multiple older pages introduce disconnected roots in the actual history. The selected
   branch changed 39 → 59 → 79 → 99 → 80 → 60 rows. Metadata reconstruction shows separate
   roots and an unavailable parent for root `402a4bac-e28a-4745-b08b-5dbcdb6aa472`;
   it does not prove that messages were deleted. Do not concatenate unrelated roots to
   make this test appear successful. Extended traversal stays open for a separate C-owned batch.
2. Normal-app QueryCache body count was not directly inspected. DOM rows and the metadata
   reconstruction do not establish the 120-body cache bound. Prior fixture results do
   not replace this missing normal-app observation.
3. One natural heap sample was 68,863,564 bytes used / 103,862,272 bytes allocated. It is
   not a retained-heap measurement, leak finding, hard ceiling, or three-month soak proof.
4. This read-only batch does not verify streaming, outgoing message delivery, re-login,
   every draft transition, or other modules. BB separately owns the draft transition case
   reported from another window; that window was not operated here.

## Resources and cleanup

Before closing the test tab, raw interception was cleared with `Fetch.enable` and an
empty patterns array, blocked URLs were cleared, and Network/Performance capture was
disabled. `Fetch.disable` is unsupported by this tool; the supported empty-pattern
cleanup was used instead. Only explicit target-room XHR patterns were permitted.

Tab `1574548307` was closed and its absence confirmed with the existing browser's tab
inventory. No browser root process or runner was created. Existing user tabs remained
open. The last own-tab check showed the real message list, no draft gate and an enabled
composer. Cleanup metadata: `D:/LIN_RD/_tmp/LibreChat/chat-live-20261026/real-chat-cleanup.json`.

External raw artifacts, retained separately from source:

| File under `D:/LIN_RD/_tmp/LibreChat/chat-live-20261026` | SHA-256                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| `real-chat-position-receipt.json`                        | `BFD6E90E900B68DFBE20E1934023C9FE5F908AA30DFA4AD7133A0EBED4B1DE3F` |
| `real-chat-position-final.png`                           | `CB3C3ACCDC712DABF01815EDEFF0410240D6E30851E4764CC6153E86316160BC` |
| `older-failure.png`                                      | `719E6DDC0BFE15057937ED8D5F289A21721D047FAE0916A4D7D5E183B3DBDBE3` |
| `history-graph-analysis.json`                            | `5F472ED112D9F7CEC81EEAF36D02BEF1B0E6680CE69EB2662019BC74D682CE11` |

## Integrity and delivery

Skill: `code-integrity-no-fabrication`. This batch changes only this report and the
adjacent receipt. Source inspection covered production `MessagesView`, thread resolution,
message queries and retention; independent review is recorded below before delivery.
No runtime fallback, error handling, required fields or physical deletion are changed.
No application build, typecheck or Lighthouse pass is claimed for this documentation-only batch.
Four bounded browser scenarios are independently accepted by BB; overall P2/cache/heap
completion is not claimed. Runtime rebuild is unnecessary for these documentation changes.

Nash independently reviewed the exact source, raw receipt, failure/final screenshots and
cleanup metadata. Verdict: the four bounded scenarios may be delivered independently;
normal-app QueryCache/GC and extended roots remain unverified. Nash confirmed that retry
request `43648.1468` used the same cursor hash as failed `43648.1453` and returned 200.
The review did not classify disconnected roots as a bug or recommend joining them.

Executed checks for this documentation batch:

```text
node D:/LIN_RD/_tmp/LibreChat/chat-live-20261026/verify-receipt.mjs
node <existing-dependency-cache>/prettier/bin/prettier.cjs --config D:/LIN_RD/_tmp/LibreChat/chat-live-20261026/prettier-resolved.json --write docs/riverchat/v1/chat-position-live-20261026.md docs/riverchat/v1/chat-position-live-20261026.json
git diff --check
```

The receipt check passed: exact version, successful latest responses, stable positions,
retained older anchor, explicit failed-read retry, cleanup and limits. It checks the
recorded browser evidence; it does not execute another browser test. Prettier passed
after resolving the unchanged repository configuration's existing plugin to its cached
absolute path. The first formatting attempt could not resolve that plugin and failed;
no dependency was installed or formatting rule removed.

Exact handoff and Git cleanup are recorded after the documentation commit is accepted
and preserved, rather than inferred from the earlier QA integration.
