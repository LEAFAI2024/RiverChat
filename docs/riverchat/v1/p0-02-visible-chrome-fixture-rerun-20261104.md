# P0-2 visible Chrome synthetic fixture rerun — 2026-11-04

## Scope and source

- Purpose: rerun the 10,000-message paging and cache-boundary check after the candidate QA runner fix.
- Source worktree: `D:/LIN_RD/_worktrees/LibreChat/p0-runtime-baseline-20261103`, branch `codex/p0-02-visible-app-sample-20261104`, HEAD `1bbc38a51377fcb283dc85d35db7c9af4a058e93` (includes runner change `82285f48f6d84852c12def37a0108117bc108892`).
- Browser: existing user-visible Chrome session and existing tab; no browser process or profile was launched.
- Fixture: loopback-only `127.0.0.1:33127`, 10,000 synthetic messages per room, no RiverChat API, database, model provider, customer data, or external service.
- Build command: `node e2e/chat-cache/build.mjs`; built using the client-locked TanStack virtualizer packages from `client/node_modules/@tanstack` into disposable output outside the repository.
- Server command (PowerShell): `$env:CHAT_QA_PORT='33127'; node e2e/chat-cache/server.mjs D:\LIN_RD\_tmp\chat-cache-p0-02-submit-20261104`.

## Observations

The same fixture room was traversed twice in the visible browser. Both runs completed with 10,000 unique IDs in order and 498 older-page requests. The cache observer reported a maximum of 120 message bodies after each page; the virtualized list mounted 7 rows at the sampled completion point.

| Run | Unique messages | Page requests | Cache-body maximum | Mounted rows | Elapsed | Per-page median / p95 / max |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 10,000 | 498 | 120 | 7 | 23,681 ms | 6.6 / 25.7 / 575.4 ms |
| 2 | 10,000 | 498 | 120 | 7 | 17,455 ms | Not retained in the visible result snapshot |

The visible `Latest` control returned the fixture to `ready`. The retention audit then switched to rooms C and D and reported only those rooms in the message query cache; metadata and tool-query entries for rooms A and B were absent. The audit checks query-key presence, not that C and D had completed loading nonempty message data. This verifies inactive-room query-cache eviction in this synthetic client path, not JavaScript garbage collection or release of a measured number of bytes.

At the first traversal snapshot, Chromium's approximate `performance.memory` value was 46,168,366 bytes used; after the second it was 29,117,013 bytes used. These are point-in-time estimates without forced GC or a retained-object/heap-snapshot comparison and must not be interpreted as proof of memory reclamation.

## Validation and limits

- `node e2e/chat-cache/build.mjs` — passed (Vite build, 137 modules).
- `node --test e2e/chat-cache/coverage.test.mjs` — passed, 3/3 tests.
- `git diff --check 82285f48f6d84852c12def37a0108117bc108892^ 82285f48f6d84852c12def37a0108117bc108892` — passed.
- This is a visible-browser test of the isolated synthetic fixture. The harness samples 7 mounted rows at completion but does not track a maximum row count across the whole traversal; it therefore does not prove a bounded mount count. It also does not establish that the current deployed/isolated RiverChat runtime completed 10,000-message paging, nor prove browser heap reclamation, process-memory reduction, or long-duration performance.
- P0-2 remains partial / not accepted. The live RiverChat path, controlled heap reclamation, and matched resource baseline remain unverified.

## Follow-up rerun — 2026-11-06

- Candidate: `D:/LIN_RD/_worktrees/LibreChat/p0-02-mainline-integrate-20261104`, branch `codex/chat-memory-mainline-20261103`, HEAD `d7f139df12069461fe8fe35ce51aa26c8708be30`.
- Browser: visible user Chrome; opened and then closed only the agent-created tab for loopback fixture `127.0.0.1:33126`. Existing user tabs were left untouched.
- Fixture remained synthetic and local: 10,000 messages per room; no RiverChat API/DB, model provider, customer data, or external service.
- Build: `node --max-old-space-size=768 e2e/chat-cache/build.mjs` — passed (137 modules; JS 1,190.20 kB, 283.03 kB gzip). Output was directed to disposable storage outside the repository.
- Tests: `node --test e2e/chat-cache/coverage.test.mjs` — passed 4/4; `node --test e2e/chat-cache/retry-probe.test.mjs` — passed 1/1.
- Visible Chrome traversed all 10,000 unique messages in order twice (498 older-page requests each). Run times: 20.590 s and 19.117 s. Per-page p95/max: 14.7/188.5 ms and 13.2/128.6 ms. For the traversed room, the observer reported at most 120 cached message bodies and a virtualized list. At paging checkpoints, mounted DOM rows peaked at 14; the fixture enforces a 32-row guard. The largest virtualizer input dataset observed was 120 rows. These are sampled/checkpoint measurements, not continuous heap measurements.
- Failure/retry: verified an injected latest-page 503 preserved 120 cached bodies and left IDs/cursor unchanged; the next Latest retry succeeded and returned the newest 40. An older-page 503 also retried successfully (40 to 60 messages; cursor advanced only on success).
- Retention: after the configured 60,012 ms inactive-room TTL, rooms A/B/C history, metadata, and tool cache entries were evicted; room D remained. This is cache-entry eviction evidence, not proof of garbage collection or a measured heap reduction.
- After retention, `performance.memory.usedBytes` was approximately 18,800,612 with 40 bodies remaining for fixture D. This Chromium metric is approximate; there was no forced GC, heap snapshot, retaining-path analysis, or process-memory comparison, so heap reclamation remains unverified.
- The local fixture server was stopped; a follow-up listener check found no listener on port 33126.
- Environment check: port 33140 has no listener. The running 33090 RiverChat stack uses the shared `riverchat` runtime and persistent data mounts, so it is not an isolated target for creating test accounts or synthetic conversations. Its image is revision `f54865b47e004c3328294a74e307e62baf43072e` (`codex/release-integration-1add-20261105`), not this candidate `d7f139df12069461fe8fe35ce51aa26c8708be30`. The available isolated QA stack on 33213 is API-only (its proxy forwards to the API; it has no web frontend), so it cannot provide the requested visible full-app browser acceptance.
- Acceptance remains partial: this validates the isolated synthetic client path only. Real isolated RiverChat login/runtime behavior, reloaded chat anchoring in that runtime, controlled heap reclamation, and matched baseline comparison remain unverified.
