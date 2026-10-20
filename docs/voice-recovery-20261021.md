# Voice cleanup and timing: 21 October 2026

Base: `d782c8d85e60fd5ddc5729c267c8439ebfb12d5e`. This batch does not change Memory, the model, STT/VAD thresholds, access rights, or the Engine/Kokoro implementation.

## Behavior

- A diagnostic upload that never settles cannot hold admission close forever. It uses the existing session-operation timeout, reports `VOICE_JOURNAL_FLUSH_TIMEOUT`, and retains the in-flight operation across explicit cleanup retries rather than sending overlapping copies.
- A diagnostic failure remains an error. The session separately exposes whether native generation, media and backend admission were actually released. Only that proof allows the frontend to discard the old session reference and permit an explicit new call. A server, native-abort or media cleanup failure does not grant that permission.
- A previously failed native abort remains a cleanup failure even after its rejected promise leaves the retiring-operation set. It cannot later be mistaken for a confirmed stop.

Existing candidate fixes still own flushing after final media disposal and before server close. This patch adds boundedness and safe reconnect; it does not replace those fixes.

## Timing tool

Run `node scripts/voice-timing.cjs <journal-jsonl> <engine-jsonl> <session-uuid> <conversation-uuid>`.

The tool joins only exact session and request IDs. It reports request counts, cancellations, text completion, missing first-text/audio milestones, mean, nearest-rank p50/p95, and individual measured durations. Missing audio is not converted to zero milliseconds. Text completion is not audio completion.

Its measured boundary is **Engine request sent → first text / first TTS frame**. Neither physical end of user speech nor audible browser playout is measured by this tool. Those need separate correlated audio acceptance evidence.

The user's incident baseline contains 29 requests, 12 cancellations, 18 first-text measurements and 15 first-TTS-frame measurements. First text: mean 2,752 ms, p50 2,597 ms, p95 4,920 ms. First TTS frame: mean 5,056 ms, p50 4,661 ms, p95 10,121 ms. These are incident observations, not post-fix performance claims.

## Verification plan and rollout gate

Required: focused session, journal, requests, real-SDK lifecycle and owner-component tests; original full client TypeScript check; timing-tool unit tests and scoped lint. Preserve negative cases for unconfirmed native cancellation, failed media/server cleanup and invalid/blocked journal events.

Deployment remains with BB. Record exact source commit and image, retain rollback digest, then use the existing visible browser for continuous speech, legitimate interruption, short-pause continuation, Off/reconnect and provider failure/recovery. No hidden/headless browser. Do not mark accepted based on unit tests, a healthy container, or delivered text alone. Kokoro crash and Engine cancellation-cause work are separate owner deliverables, not claimed fixed by this batch.

Rollback trigger: overlapping native generations, an old call retaining capture, inability to reconnect after proven release, or diagnostics loss disguised as successful cleanup. Revert this exact batch through the coordinator; do not overwrite unrelated integration work.

## Verification evidence

Evidence directory: `D:/LIN_RD/_tmp/LibreChat/chat-continuity-resume-20261021`.

- `voice-provider3.receipt.json`, `voice-provider3.json` and `voice-provider3.inputs.json`: all 45 Provider tests pass, including explicit reconnect after diagnostic failure, real native submission/history readiness, interruption handoff, Off and cleanup denial. The harness supplies the actual Recoil host container and retains actual AuthContext exports; it does not replace native submission logic.
- Session, journal, requests and real-SDK lifecycle: 66 tests pass (`voice-final66.json`). A final sorted-source rerun is recorded separately as `voice-sorted66.*`.
- Timing analyzer: `node --test scripts/voice-timing.test.cjs`, 4/4 pass. Scoped ESLint, import sorting, Prettier and `git diff --check` are required for the final committed files.
- Original full client `tsc --noEmit` did **not** pass. `voice-current-types.stdout.log` retains the failure. TypeScript canonicalized another dependency's older, same-version data-provider declarations; rebuilding current declarations alone did not remove that canonicalization. A supplemental check with an explicit current-provider declaration mapping, without excluding files or relaxing compiler checks, leaves four errors in the existing `ChatForm.queryParams.spec.tsx` and `whatsappSend.spec.tsx`. BB has assigned those to their existing owners. This supplemental check is not a substitute for a green original full-workspace check at the integrated head.
- Early failed harness/environment attempts remain preserved, not overwritten by green runs. Unit tests are not browser speech acceptance. No browser was launched for this batch and no Memory data or behavior was changed.

## Code Integrity Compliance Report

- Skill: `code-integrity-no-fabrication`.
- Task summary / files changed: session cleanup, native request retirement, Provider reconnect, their colocated tests, lifecycle HTTP-boundary fixture, exact-scope timing CLI/tests, and this document.
- Fabrication risk / hidden fallback: no replacement IDs, cached business answers, fabricated latency values or missing-audio zeroes were added.
- Silent error handling / cosmetic reframing: diagnostic failures still reject and remain visible; confirmed resource release is a separate fact, not a successful diagnostic result. Previously failed native aborts still reject later close attempts.
- Required fields / source evidence: admission and turn identity checks are unchanged. Timing requires exact session/conversation UUIDs and joins matching request IDs; conflicting or negative timing evidence fails.
- Fail-closed behavior: unconfirmed native, media or server release cannot permit a new call. Pending diagnostic events retain their existing journal persistence behavior.
- Physical deletion evidence: no deletion request in this batch; the old unbounded direct flush and success-only native close expression were replaced, not hidden behind a feature flag.
- Source inspection: inspected complete session cleanup, binding, request retirement, Provider error/reconnect ownership, journal flush/drain, timing parser and negative tests. Read-only inspection of the deployed Kokoro backend also found token/phoneme inference paths outside its serial executor; this is an investigation lead, not a proven crash cause or a fix delivered here.
- Search evidence: searched changed runtime/test/document paths for mock/fallback, default/unknown, catch/return-success, previous/cache, cancellation and release-state patterns. Controlled test fixtures remain explicit; existing documented timeouts are reused. No new production mock or success-on-error path was introduced.
- Tests added/updated: stalled flush/no duplicate retry, diagnostic-only release, denied native/media/server release, reconnect, exact-scope timings and existing real-SDK cancellation regression.
- Blocking issues: original full-workspace typecheck at the integrated head, unresolved Kokoro native crash/cancellation-cause investigation, deployment lock and actual visible-browser speech acceptance.
- Remaining risks: a timed-out diagnostic HTTP operation can still finish after admission close and must retain its journal failure rather than imply successful storage; physical speech-end-to-audible-playback latency is not measured by the CLI.
- Release decision: **blocked** for formal release/acceptance until the above gates pass. The bounded frontend batch and timing tooling may be integrated by BB independently; do not call the complete voice incident repaired on this evidence alone.
