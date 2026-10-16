# Voice diagnostics: observed failures and notification release

## Evidence read on 2026-10-10

- Existing visible Chrome tab `1574504035`, conversation `3373aae9-67b0-49d8-b88f-4ef86a3cbc48`: response 12 (`ca35ada4-6547-4e5e-bcf7-1dd60bf4171a`), 14 (`b4a67d8a-6007-4992-aa63-6787be39c244`) and 16 (`c9e0661a-a21a-4e67-894f-45567423d37c`) have no answer text. Response 18 has text; response 20 (`5de9b76b-c023-4a7a-a46b-5eedba2a3b90`) ends mid-sentence. Text alone cannot prove microphone reception or audible playback.
- Captured browser logs contain five `NaturalVoice` errors at capture time `2026-10-10T10:25:42.139Z`. Existing object arguments rendered only as `Object`, so exact error codes cannot be recovered through that log reader. Capture time is not claimed as occurrence time.
- Current external worker manifest names PID 26648 and `.runtime/external-worker-1791626529541613500.log` under `D:/LIN_RD/Aishowroom/voice-engine-admin`. Personally read log: room `ve-c945cf6a-b1f2-4f7f-8318-168b90757a42`, job `AJ_fLm8qPGtRBQa`, recoverable `PLATFORM_REJECTED_TURN` at 10:22:01/14Z; `BridgeError: SESSION_CLOSED` at 10:22:33.200966Z; shutdown summary `external voice transport overloaded` at 10:22:35.225031Z. Shutdown summary is not the precise queue-full occurrence time. No direct message-ID/request-ID mapping was captured.
- Actual RiverChat forwarding awaits each SDK delta/sendText, sends only new text, but does not await Engine event.result consumption. This does not establish which Engine wait caused overload. No ACK timing, timeout or queue-capacity inference is justified.

## Released narrow change

`Provider.tsx`: physically replaced five-second failure notification timeout with fifteen seconds. Operation deadlines remain unchanged. `diagnostics.ts`: serializes sanitized error code and phase with actual UTC ISO timestamp as a string, making errors readable through the browser log reader. Does not log transcript, credentials or raw exception text; it does not add remote telemetry or persistent browser storage.

Tests: Provider + diagnostics 22/22; entire voice folder 18 suites, 139 tests, 12.55 seconds; ESLint four edited source/test files and client TypeScript check exit zero. Initial sandbox Jest temp-directory access failed; initial root invocation had incorrect module resolution. Correct-workspace elevated invocation passed without relaxing tests. Production build 13.55 seconds passed with existing Tailwind/chunk/vendor/PWA warnings.

Scoped build checked 2,130 input files against current immutable baseline and overlaid only the two runtime files. Receipt: `.codex-temp/voice-diagnostics-20261010/receipt.json`.

Runtime image: `sha256:91cdce813923b53719ae7801d50acf9e3cb788238c112cf3b7629354ff77c0cd`; guarded CAS update and root startup returned `RUNTIME_READY`. API healthy; 33080/33090 HTTP 200 with identical HTML. Runtime Provider SHA256 `2aee463ce5bf5ca5b7b588a6dc8dffd988c2deba65e3aff04e252532f7a92c15`; diagnostics SHA256 `91965fc8b1468a02d1d48ddc3b84f27a58a90fd5222f33451194aa62ea4feb54`.

## Remaining work / release boundary

No Engine source or millisecond parameter changed. No browser process/tab launched, no microphone opened, and existing user tab was not refreshed. Notification/log change is deployed; full voice repair and 3.2-second acoustic acceptance are NOT established. Missing historical per-event timings cannot be reconstructed by inventing data. Still need bounded per-session protocol trace and per-turn summary, no body/key/ticket logging, distinguishing local send completion from remote ACK. Engine advisor requested shared room/session/request/generation/seq when present, local send timings and official stream ID when returned. Current ACK lacks delta seq, so exact per-delta ACK pairing cannot be claimed.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; leaf-repo-governance.
- Task/files: two runtime files and their two tests, scoped build helper/Dockerfile and this evidence document.
- Fabrication/hidden fallback/silent error handling/cosmetic failure wrapping: none introduced; errors remain errors. Unknown exception text remains explicitly unclassified, not a success.
- Required fields/source/fail-closed: protocol and submission validation unchanged; evidence above identifies direct observations and their limitations.
- Physical deletion: old 5000 timeout and object-only diagnostic output replaced in runtime source, not disabled or retained as alternative paths.
- Inspection/search: Provider effect/failure rendering, diagnostics/tests, actual SDK send/result and worker log. Existing SDK failure/cleanup safeguards retained. Full voice repair remains blocked on event timing and acoustic evidence; this notification-only release passed tests and runtime checks.
