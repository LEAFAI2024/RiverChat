# RiverChat voice node audit — 2026-10-10

Scope: RiverChat only. No Engine source/config/parameters/service restart. Stable same-room calls are the acceptance priority. No latency improvement is claimed.

## Node-by-node evidence

| Node | Actual implementation / verification | Status |
|---|---|---|
| Group / chat identity | Provider derives current context; session admission binds the exact saved conversation. Context mismatch closes the owned session. binding/session tests exercise mismatches. | Offline verified; live new version pending |
| Admission / join | api.ts validates version, session/context IDs, room and identity. Invalid grants never capture a microphone. | Offline verified |
| Room ownership | room.ts creates one Room per explicit session, registers SDK before connect, awaits startAudio and verified media. No per-turn reconnection is added. | Offline verified |
| SDK ready / microphone | session/room wait for SDK-verified agent and remote audio playback readiness before setMicrophoneEnabled(true). Late connect/capture cleanup tests pass. | Offline verified; new live readiness not tested |
| ASR / endpointing | Engine supplies turn.request. RiverChat does not re-segment audio or change calibrated timing. Text submit is not an ASR test. | Outside edit scope; acoustic evidence missing |
| Native submission / binding | requests/native bind exact client request, native epoch and final-answer part. Four refusals then next success and old-cancel/new-turn isolation tests pass. | Offline verified |
| SSE → SDK text | Removed per-snapshot Promise chain, issued/covered counters and pending>64 failure. One pump stores only latest cumulative pending text, sends first snapshot then new suffixes after ACK. 200 delayed-acceptance snapshots preserve the text; UTF-8 1024-byte frame test passes; no timer/retry/TTS splitter added. | Implemented and tested |
| Old terminal → next turn | SDK releases the old turn before its terminal send finishes. requests now releases only current===owned at complete entry, retaining its pending terminal in the existing retiring set. New regression failed before fix and passes after: next request inline during completion is admitted, Off waits for terminal. | Implemented and tested |
| Engine consumption / Kokoro | Existing event.result confirms reception, not TTS/playback. No Engine tokenizer, prompt shortening or Kokoro changes. | Contract reviewed by adviser; live sound evidence missing |
| Remote audio | media.ts attaches only SDK-verified agent audio, checks playback authorization, handles replacement/reconnect and actual participant loss. media tests pass. | Offline verified; actual speaker output unverified |
| Off / cancellation | Exact generation cancellation and resource disposal preserved. The second media cleanup remains because late startup operations can outlive abort; deleting it without race proof would be unsafe. | Offline verified |
| Engine job shutdown | Earlier logs showed admission close ~2 seconds after participant leave but job survived until expiry ~25 minutes later. This is not fixed by a second RiverChat Room or repeated close calls. No current active-job claim is made. | Outside scope; not resolved here |

## Test / artifact evidence

- Initial targeted baseline: 3 suites, 32 tests passed.
- After pump change: native pre-acceptance test still expected the removed 65-snapshot cancellation and timed out. Replaced that obsolete expectation with 200-snapshot exact-text delivery/complete assertions; retained answer byte-limit/cancellation/error tests.
- Terminal/next-turn regression failed with VOICE_TURN_COMPLETED before implementation; after fix, requests/Provider/turn: 3 suites, 42 tests passed.
- Final complete voice run: 19 suites, 156 tests passed, 10.772s. This time is test runner duration, NOT AI reply latency.
- ESLint for five changed source/test files: exit 0, zero warnings.
- Scoped Vite build: passed; 2131 baseline input hashes verified, only five declared files replaced. Existing styling/PWA precache warnings remain, not masked.
- Baseline image: sha256:5ab4c627a240942430766d0496c623b2b559db9b3782c878d5e317eccd3348ce.
- New image: sha256:bb07adf8949d8f76b468b9003ae5efe208d50c6eba569520532738d7a2c2d99b.
- A network-disabled, automatically removed inspection container verified all five source hashes, unchanged SDK hash, obsolete pending limit absent, and all four temporary WAV assets absent from client/dist.
- Receipt: .codex-temp/voice-node-audit-20261010/receipt.json.

## Physical deletion evidence

Deleted from source: per-snapshot queue/counters and 65-snapshot turn-failure branch. Removed obsolete test assertion that enforced that failure.

Deleted 12 obsolete temporary files from .codex-temp/voice-single-queue-20261010: file-mic-test.js, test-assets.cjs, answer.ts, native.ts, turn.ts, trace.ts, room.ts, media.ts, build.cjs, Dockerfile, clean-artifact.cjs, publish-checked.ps1. These were inspected before deletion; no getUserMedia replacement was run this turn.

Deleted two superseded generated directories after realpath and Vite-output checks: old voice-single-queue fresh-dist and intermediate voice-node-audit dist. The verified new dist-final remains. Old immutable Docker release images remain for recovery; do not mistake them for active code or claim they were deleted.

Scoped search found obsolete queue/injection strings only in verify.cjs negative assertions. No active match in client/src/voice, packages/api/src/voice or vendored bridge. A broader scoped catch/fallback/mock/legacy scan returned 379 matches; most are tests/explicit error paths. This is not a whole-repository contamination clearance.

## Adviser coordination / acoustic boundary

The user-authorized adviser chat is 3200 對話+平台 整合. Adviser personally read the source and confirmed the two changes fit the current contract. It did not implement or deploy them. It requested additional old-ACK/cancellation and Unicode-boundary verification; existing tests cover Unicode frame boundaries, prior cancellation overlap and next-turn terminal overlap, but a provider-specific split-surrogate stream has not been observed/tested.

Adviser confirms no formal WAV-upload natural-voice API. With injection prohibited, valid WAV end-to-end requires an existing visible player → real speaker → real microphone. Current automation cannot operate such a player and must not bypass browser restrictions. No four-round acoustic acceptance or user-speech-end → first audible reply timing has been obtained for this new image. Browser logs inspected were historical (~13:17Z) and cannot certify the new build.

## Publication state

Formal CheckOnly passed (updated=false; services_changed=false). Subsequent PowerShell updater processes timed out before reporting success, including a 90-second host bound. Source and release CAS hash were rechecked unchanged; no lock/stage/displaced file remained. Running API was still the baseline image. No direct container mutation or alternate deployment protocol was used. Publication is NOT confirmed. Final diagnostics: elevated PowerShell timed out even for Write-Output POWERSHELL_READY, while the same cached host returned that marker in the non-elevated Node context. That context cannot inspect the Docker named pipe. This identifies a host/execution-boundary blocker, not a proven release-script failure. All active exec sessions started for diagnostics were stopped/completed; the latest formal updater and host-only diagnostic were interrupted. Release SHA256 remains 717c3d29f2680179d21793539f0a589fdfdc08eb26e1d7ca84126572e49f281e; no lock/stage/displaced files remain; running API still uses the baseline image. No agent-created browser was launched. No service restart or new-image acoustic test is claimed.

## Follow-up — 2026-10-10 (Asia/Taipei)

- Added two requests regressions: old terminal ACK success and bound TERMINAL_TURN_REJECTED after next admission. Both verify old terminal cannot release the new owned slot, old generation cannot forward into new answer, and new answer still completes. The rejection remains reported and cancels only old epoch 123.
- Full voice rerun: 19 suites, 158 tests passed in 11.832 seconds. Scoped ESLint formatter/check passed (exit 0). Test runner duration is not acoustic latency.
- Production answer.ts and requests.ts hashes still equal the verified bb07adf image receipt. Only requests.spec.ts changed this follow-up; its SHA256 is 6f0a767f1f3899cc9bb15510e607f5c7dd74d6da0374fba810f22dd65776671b. The previously built image contains the earlier tests, not these two new tests; no image/source identity claim is made for the updated test file.
- Single bounded elevated host probe: 22:33:34.279 start/spawn PID 20728 under Node PID 30684; 22:33:49.300 timeout without POWERSHELL_READY. taskkill /PID 20728 /T /F exit 0 reported termination of own root 20728 and child 45476; same-context tasklist PID check exit 0 reported no matching root. Restricted node_repl follow-up tasklist had exit 1 and cannot independently verify that child, so no stronger process-inventory claim is made.
- The one-use host-probe.cjs was physically deleted after recording its output. No browser created, no Engine operation, no new config/ACL/token change, and no direct Compose bypass.
- Running API image rechecked: 5ab4c627a240942430766d0496c623b2b559db9b3782c878d5e317eccd3348ce. Formal deployment and acoustic acceptance remain blocked, not successful. Adviser 3200 對話+平台 整合 confirmed encountering the same PowerShell/tool boundary and has no validated repair SOP; no deployment was delegated.

## Host boundary diagnostics — 2026-10-10, 22:38–22:45 Asia/Taipei

No deployment or live acoustic test completed. Production source remains the already validated two-file repair; no Engine source/config/service was modified.

- PowerShell 7.6.5 -Version returned immediately through elevated cmd. Executing .NET Console output still stalled, so version output is not a runspace/deployment proof.
- Process-local PSModulePath set only to the bundled Modules and a workspace-local module-analysis-cache path did not fix startup. Probe PID 2920 timed out after 25022ms; taskkill of its own tree returned 0 and identified root 2920/child 10320.
- detached:true resulted in exit 0 after ~144–154ms but no output, no probe file. Formal CheckOnly through that detached form likewise had no success marker. Those exits are NOT successful checks and were not used to publish.
- Visible PTY/inherited stdio probe PID 40124 timed out after 25014ms; its own taskkill returned 0. Normal Windows new-console/hidden-window launch via cmd start /wait timed out after 25021ms; own tree 26136/43308/22152 cleanup returned 0. No shared PowerShell or another project's process was terminated.
- Environment name scan found only PSModulePath and TERM among the targeted PowerShell/.NET startup keys; no DOTNET diagnostic suspend key was observed. No global environment, ACL, UAC, antivirus, Docker-users or policy was changed.
- CodeIntegrity events 3033/3089 inspected actual ProcessNameBuffer/FileNameBuffer: Chrome/libLiteRtWebGpuAccelerator.dll, not evidence against the PowerShell probe. No security bypass was attempted. PowerShellCore channel missing (15007); this is not proof of healthy PowerShell.
- Identical probe.ps1 through node_repl restricted execution produced POWERSHELL_READY and a fresh marker at 22:43:41.351; this context cannot access the Docker named pipe. That marker was not reused as evidence for later elevated attempts. The elevated new-console test did not update it.
- Current formal release SHA remains 717c3d29f2680179d21793539f0a589fdfdc08eb26e1d7ca84126572e49f281e, no lock/stage/displaced. API still 5ab4c627a240942430766d0496c623b2b559db9b3782c878d5e317eccd3348ce.
- Six one-use diagnostic files (host.cjs, probe.ps1, probe.cmd, probe-result.json, events.cjs, integrity.cjs) physically removed after recording results. No browser created. No AI speech latency was measured. Completing publication requires a functioning authorized PowerShell + Docker execution surface; the underlying host/tool defect has not been diagnosed conclusively or repaired.

## Post-reboot publication and live connection — 2026-10-10, 22:52–23:01 Asia/Taipei

This section supersedes the earlier publication blocker, but not the missing acoustic acceptance.

- Elevated PowerShell printed POWERSHELL_READY in 0.322 seconds after the user's reboot. Docker was not running; Docker Desktop was started under the existing explicit authorization at 22:52:23.886+08:00. No global execution/security setting was changed.
- Full voice suite rerun: 19 suites / 158 tests passed, 33.683 seconds (runner time, not AI reply latency). Image inspection printed VOICE_IMAGE_SOURCE_AND_DELETION_VERIFIED.
- Official update-runtime-image.ps1 CheckOnly returned RUNTIME_IMAGE_UPDATE_VERIFIED / updated=false in 2.059 seconds. Official real update returned updated=true in 1.319 seconds. New release.env SHA256: 1c9a48ff163facf31a4ec40becab728289affd107ecadf63fc0767c8c4c65cee.
- Official start-leaf-chat.ps1 finished with RUNTIME_READY / exit 0. Running riverchat-api-1 image equals sha256:bb07adf8949d8f76b468b9003ae5efe208d50c6eba569520532738d7a2c2d99b; web is running. No direct Compose deployment bypass.
- Existing visible Chrome tab 1574505022 was reloaded at the existing conversation 3373aae9-67b0-49d8-b88f-4ef86a3cbc48. Actual page assets include hooks.CgKYvYzB.js and Settings.ChhSfBgw.js. The user's historical messages and empty failed replies are visible; they do not certify the new version.
- First attempt failed at 14:57:19.045Z with client VOICE_UNCLASSIFIED_ERROR (session); corresponding API log at 14:57:18Z is VOICE_SERVICE_UNAVAILABLE. This failure was retained, not relabeled successful.
- Under previous explicit service-restoration authorization, existing admin-service.ps1 start finished in 6.918 seconds; no migrations were pending. Existing external-start / external-check finished successfully in 7.346 seconds with owned-process/SDK-health/registration checks. No Engine source, configuration or calibrated timing parameters were changed; no LiveKit/Kokoro restart was issued.
- Worker registration: AW_ygDi3sD63kgB at 14:58:31.728470Z. Existing-room test session ve-775f3ba0-1e88-4234-826b-1bda43089e95 / job AJ_awPHHnpuKH6c: job received 14:58:40.686337Z; participant linked 14:58:41.172220Z. Browser signal connected 14:58:40.490Z, room connected 14:58:40.764Z, microphone published 14:58:42.016Z, UI subsequently Listening.
- DOM inspection found one remote audio element paused=false, muted=false, readyState=4, currentTime=80.257761; these states are playback-pipeline evidence, NOT physical speaker audibility. No new turn.request_received / ASR result was observed in this interval, so no continuous multi-round acoustic pass or speech-end-to-audible timing is claimed.
- Attempt to open the existing test WAV in a visible Chrome player was rejected by browser URL policy (file protocol disallowed). No alternate surface, injection, hidden browser, raw CDP or security bypass was attempted. The user was asked non-blockingly for three real spoken turns while logs remain available. Adviser 3200 對話+平台 整合 was sent the actual publication/room evidence and asked for supported acoustic-test guidance, not delegated RiverChat implementation.
- Engine startup logs include ~120ms SSL-context loop stalls and later worker-capacity availability changes. These are observations, not a proven cause of prior missing sound; no Engine changes were made in response.

Release decision: publication verified; acoustic acceptance remains blocked by missing valid spoken input/output evidence. No sub-three-second result claimed.

## Follow-up: intermittent phrasing and responsive composer — 2026-10-10

The user's current acceptance criterion is fluent continuous speech, not merely a correctly pronounced example word. The user reports hearing speech in the new version but repeated stops/restarts within an answer. This is a remaining defect, not a voice acceptance pass.

- Live room `ve-10391df4-43ae-4b09-af08-71cd3c1541c8`, Malaysia request `8eb475be-99b5-4d7e-a576-0983d66a1a1f`: received 15:07:12.051Z, first delta started 15:07:14.517Z, completion ACK 15:07:16.002Z. Fourteen delta sends total 196 bytes. This turn has no recorded cancellation/media failure. Browser audio remained unpaused, unmuted, volume 1; detected activity repeatedly ended and restarted between 15:07:16.157Z and 15:07:29.377Z. Detector transitions are not sample-accurate PCM gaps and do not identify missing words or prove playback underrun.
- The earlier 15:07:03.009488Z PLATFORM_REJECTED_TURN belongs to the cancellation/submission overlap before this answer, not its pronunciation. This overlap still needs the native submit-ready lifecycle repair. Room close at 15:07:30.077971Z is CLIENT_INITIATED; job shutdown recorded 15:07:50.476853Z. Do not label this shutdown a mid-word agent crash.
- Personally inspected RiverChat answer.ts, turn.ts, media.ts, Provider.tsx and SDK delta framing. No sentence punctuation/word separator is injected by the answer forwarder; it transmits suffixes. Media detach occurs on track unsubscribe/disposal, not on text-delta boundaries. Provider's native-audio pause occurs at call startup, not for each answer segment.
- Read-only Engine/installed SDK inspection confirms delta text enters one LLM stream; TTS push_text accumulates input rather than flushing for each delta. The existing bounded tokenizer uses max_chars=40/min_chars=24 and emits word-bounded pieces. Installed StreamAdapter synthesizes each emitted piece sequentially and flushes that piece's audio emitter. This establishes segment execution order, not the cause or duration of acoustic gaps. No Engine code, configuration, parameters or production pipeline were changed.
- A read-only replay used the visible 196-byte answer and reconstructed partitions from logged byte lengths `[3,13,2,49,9,18,6,17,5,29,1,28,6,10]`. These are reconstructed test inputs, NOT verified original frame plaintext or recorded audio. One-push and incremental replay returned identical six pieces: `Yes. Malaysia is a country in Southeast`; `Asia, made up of Peninsular Malaysia and`; `the states of Sabah and Sarawak on`; `Borneo. Its capital is Kuala Lumpur.`; `What would you like to know about`; `Malaysia?`. Whitespace-normalized word order is preserved. The six-piece boundaries are not all sentence boundaries and can affect phrasing; PCM evidence is needed before attributing the audible defect to them.
- New RiverChat regression in answer.spec.ts transmits every cumulative-character prefix of the exact visible answer. Reassembled output is exactly the source including spaces and punctuation, 196 bytes. Scoped answer/turn/media tests: 3 suites, 38 tests passed, 24.82 seconds runner time, not speech latency. Initial sandbox invocation failed EPERM resolving its temp directory; elevated test invocation succeeded. Initial restricted read-only tokenizer replay produced no result and was interrupted; a fresh elevated bounded replay printed start/import markers and completed exit 0 in 2.107 seconds. Only successful fresh output is used as evidence.
- Responsive composer: the prior stale device metrics (981px layout against ~752px visible height) were cleared, not compensated by hard-coding a composer height. Current normal viewport is 1303x602; composer textarea top 457.396/bottom 509.391 is visible. Temporary viewport-capability test attempts did not change actual dimensions, so they are not two-breakpoint passes. Reset and Emulation.clearDeviceMetricsOverride were both called afterward. Proof: `.codex-temp/voice-node-audit-20261010/chat-responsive-current.jpg`. No agent-created browser process; user's existing tab remains open.
- Only this audit and answer.spec.ts changed in this follow-up. No new runtime repair was published for the intermittent phrasing symptom; do not restart services or claim a deployed fix from a test-only change.

Remaining evidence needed: same-input provider/frame timing and recorded PCM/wall-clock continuity to distinguish natural/piece-leading-trailing silence from synthesis gaps and playback underrun. Adviser 3200 對話+平台 整合 confirmed no verified existing PCM-gap benchmark SOP to invoke. No artificial buffering, second sentence splitter, inserted punctuation, timing changes or Engine alteration was introduced to hide the defect. Release decision remains blocked for fluent acoustic acceptance.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication.
Task Summary: source-backed node audit; simplify confirmed redundant queue and fix terminal/new-turn ownership; delete obsolete injection/publish artifacts.
Files Changed: client/src/voice/answer.ts, requests.ts; answer.spec.ts, native.spec.ts, requests.spec.ts; docs/voice-flow-review-20261010.md, this report; new scoped build/verification/publication/cleanup scripts and generated receipts.
Fabrication Risk Removed: synthetic microphone injection tool physically deleted; no synthetic result treated as real speech evidence.
Hidden Fallback Removed: no fallback introduced or removed from production this turn.
Silent Error Handling Removed: no swallowed error introduced; sends still reject and cleanup failures remain failures.
Cosmetic Reframing / Euphemistic Wrapping Removed: no acoustic/deployment success claimed from unit tests.
Required Field Handling: existing request/session/generation bindings retained; no substitute IDs.
Source Evidence Handling: actual executable SDK, SSE call sites, requests/turn/native/answer/session/room/media/api and formal release functions inspected.
Fail-Closed Behavior: byte limits, revised snapshots, failed sends, mismatched bindings and cleanup failures remain failures; a snapshot count is no longer misclassified as failure.
Physical Deletion Evidence: source branch absent; 12 paths deleted via apply_patch; two generated artifact paths confirmed absent after cleanup; new image has no temporary WAV files.
Source-Code/Content Inspection Evidence: actual queue state/ACK semantics, terminal ownership and release script content read, not filename-only review.
Search Evidence: queue/injection identifiers and scoped risky constructs searched; negative-assertion matches are intentional; other existing matches do not mean repository-wide clearance.
Tests Added / Updated: 200-snapshot delayed ACK/acceptance, answer byte bound, pump continuation and inline next-turn/Off terminal regression; 156 total pass.
Blocking Issues: formal publication unconfirmed; no controllable compliant acoustic input/player for automated E2E.
Remaining Risks: actual continuous speech, PCM/playback and latency unverified; Engine job lifetime unresolved outside scope; provider-specific surrogate splitting not verified.
Release Decision: blocked for voice acceptance. Offline source/artifact validation passes; not a finished voice repair claim.
