# RiverChat recorded-audio integration test — 2026-10-10

## Scope and limitations

Existing visible Chrome and four Windows SAPI WAV inputs were prepared for internal integration testing. This is not human microphone, AEC or physical-speaker acceptance. Engine source, parameters and services were not modified or restarted. The prepared WAVs could not be injected: the browser explicitly rejected opening the local `file:///` audio asset, and browser policy forbids bypassing that restriction through CDP, script injection or another hidden/isolated browser. No acoustic WAV acceptance is claimed.

The first deployed single-queue image was sha256:522a93ecf6d6074692e901489157c0de3cc7013323a4ab76971193aefec26d90. Room session fb04cf3b-baae-4dca-8fe7-df3b945dec3a; conversation 3373aae9-67b0-49d8-b88f-4ef86a3cbc48. Engine adviser mapped room ve-fb04cf3b-baae-4dca-8fe7-df3b945dec3a and job AJ_s44Drk5KPx7y from actual logs.

## First attempt: failed continuous-call acceptance

UTC on 2026-10-10, browser console embedded event timestamps:

| Event | Round 1 | Round 2 |
| --- | --- | --- |
| Input started | 12:24:30.948 | 12:28:30.368 |
| Input ended | 12:24:33.996 | 12:28:32.789 |
| turn.request received | 12:24:34.532 | 12:28:33.256 |
| native submitted | 12:24:34.533 | 12:28:33.257 |
| native started | 12:24:34.838 | 12:28:33.483 |
| main answer bound | 12:24:38.265 | 12:28:37.960 |
| accepted remote ACK | 12:24:38.347 | 12:28:38.064 |
| First delta send | 12:24:38.354 | 12:28:38.064 |
| First delta ACK | 12:24:38.386 | 12:28:38.073 |
| completed ACK | 12:24:40.291 | 12:28:38.812 |
| Agent audio activity start | 12:24:41.767 | 12:28:40.557 |
| Last observed activity end | 12:24:52.586 | 12:28:41.359 |

Request IDs: round 1 4104668b-abdb-4155-9e19-f04aa15e41e6; round 2 d3dcc531-6039-4691-824d-9b9d74b201ee. Browser transcription exactly matched the expected words for both inputs (STT added punctuation). All remote ACKs completed and pending sends stayed at one. Round 1 forwarded six deltas, 188 UTF-8 bytes; round 2 one delta, 15 bytes.

At 12:28:55.914 the browser reported VOICE_AGENT_DISCONNECTED (media) following connection quality loss. Round 3 was started at 12:29:03.352, after disconnection: no request was received, so it is NOT a successful third round. Round 4 was not attempted in this failed session. No continuous four-round success is claimed.

Engine adviser found user participant CLIENT_INITIATED disconnect at 12:28:55.922148, session close at 12:28:57.928615; LiveKit server CLIENT_REQUEST_LEAVE at 12:28:55.916, new JS participant at 12:28:55.975. No same-job transport-overload or provider-error evidence was found. Test-source RTP clock drift and VAD/loop load warnings are unresolved confounders; this test alone cannot establish the physical-microphone failure cause.

Input-end to agent activity was 7.771 s and 7.768 s. Activity is NOT first audible sound. No claim of meeting the 3 s target is made.

## Confirmed RiverChat correction

Installed LiveKit Room.ts handleRestarting emits participant-disconnected events synchronously before setting Reconnecting. RiverChat media.ts previously treated the first event as an immediate session failure. The actual event sequence was reproduced in a failing test, then corrected only in RiverChat: verify current participant/state in a microtask, let native reconnection proceed, refresh the verified peer on Reconnected, preserve genuine missing-agent failure and the existing 750 ms audio-track replacement limit. No new retry, reconnect timer or Engine timing adjustment was introduced. Engine session survival still requires actual next-turn/audio evidence.

19 voice suites / 153 tests passed (12.374 s). Changed media source/tests passed ESLint with zero warnings. Production build succeeded; acoustic acceptance remains incomplete.

## Physical deletion and cleanup

Removed the duplicate native queuedFeeds buffer and SDK delivered bookkeeping from source and compiled SDK; residual identifier search returned no matches in the relevant current source/generated paths. Removed failed test-audio.cjs and test-audio.ps1 helpers. Deleted the entire confirmed generated staging dist directory containing old Settings.B_qd9bAO and Settings.Cvgp1c1c assets. New build copies to a fresh, non-existing output and refuses merging. Its only Settings chunk is Settings.SSeqkM8a.js (plus compressed copies).

Browser cleanup at 12:30:05.815 verified getUserMedia restored, test tracks ended, AudioContext closed; auxiliary analyzer disconnected. Four injected WAV assets were physically removed from the container after a permission-denied first cleanup attempt; exact-target root cleanup returned TEST_ASSETS_REMOVE. No browser process or tab was created by the agent.

## Deployment verification

Additional exact-path checks confirmed removal of the 0.1.6 archive in vendor/voice and the old stage; the old stage sdk, dist, Dockerfile, build.cjs, native.ts, Provider.tsx, turn.ts, requests.ts, client-package.json and package-lock.json; and the former single-queue staging dist. The old stage retains only receipt.json and ready-off.jpg as diagnostic evidence. The obsolete rebuild.cjs entry point, which copied the former runtime source back into build inputs, was also physically deleted.

The clean image riverchat-voice-clean:20261010 has verified Docker image ID sha256:5ab4c627a240942430766d0496c623b2b559db9b3782c878d5e317eccd3348ce. The protected image update and root startup completed; `RUNTIME_READY` was observed at 2026-10-10T13:14:42.5650875Z. The active API container image ID matches this clean image. The deployed `/app/vendor/voice` contains only `leaf-voice-text-bridge-0.1.7.tgz`, and its settings assets include only `Settings.SSeqkM8a.js` and compressed copies.

The existing visible RiverChat tab was checked in the same conversation and group: voice transitioned Off → Connecting → Listening; clicking End voice conversation showed Ending conversation and returned to Off. This confirms the visible session can stop, but does not prove that an utterance reached STT, that assistant audio played, or that the Engine worker exited. The earlier 4-round acoustic acceptance remains incomplete.

## Session close versus 25-minute worker lifetime

The RiverChat client calls `POST /api/auth/leaf/voice/admission/{sessionId}/close`; the RiverChat API calls Engine `POST /api/v1/sessions/{sessionId}/close` and checks for `state=closed`. The Engine adviser inspected `registry/admission.py` lines 175–183: this close path marks the admission `CLOSED` and timestamps it, but does not notify or shut down the external worker. The worker's close listener is diagnostics-only; `ctx.shutdown` is used for other failure/expiry paths, with no admission-close → worker-shutdown link.

Correlated Engine records show participant `CLIENT_INITIATED` leave at 12:28:55.922148Z and session close at 12:28:57.928615Z, while job `AJ_s44Drk5KPx7y` in room `ve-fb04cf3b-baae-4dca-8fe7-df3b945dec3a` shut down only at 12:54:10.251778Z on external admission expiry. That explains the roughly 25-minute residue: RiverChat sent close, but Engine did not map that close to worker shutdown. No Engine code/config/service was changed. The actual worker termination requires an Engine-owned lifecycle fix and is outside this RiverChat-only change scope.

## Current verification blockers

- Attempted regression rerun in this environment was interrupted: bundled Node/Jest first hit `EPERM` resolving AppContainer TEMP; the elevated PowerShell run stalled and was cancelled. Do not treat this as a new pass. Earlier implementation results remain: 19 voice suites / 153 tests passed; changed media ESLint had zero warnings; production build passed.
- Focused startup test passed 1/1 for missing Compose labels. The full startup behavior suite was not completed.
- No new acoustic WAV test, continuous multi-round test, or first-audible timing result was obtained after the clean deployment. Voice repair and sound quality are therefore not accepted as complete.
