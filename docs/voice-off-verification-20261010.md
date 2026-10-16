# RiverChat voice Off verification — 2026-10-10

## Scope and observed failure

User could not close voice or operate the composer. Existing Chrome conversation `3373aae9-67b0-49d8-b88f-4ef86a3cbc48` showed a disabled composer and `End voice conversation`. Clicking End reproduced `Conversation cleanup failed. Cancellation is not confirmed.` at 15:23:37.446 UTC. Refreshing the empty composer released browser capture and restored the input and native microphone; this was immediate recovery, not proof of a repaired cancellation.

## Physical changes

- Removed both `setEnabled(true)` calls in cleanup-failure paths in `client/src/voice/Provider.tsx`.
- Switch remains Off after End or session-level failure. A retained failed session cannot launch a second session through Toggle.
- Added ownership checks so a stale cleanup failure cannot update a different session.
- `client/src/voice/session.ts` reports media release only after the final media-disposal promise fulfills, after any in-progress start settles. Server/native cancellation failures still reject cleanup; media failure does not restore the native microphone.
- React observes the verified release result, rather than relying on a non-reactive session ref change to remove the waveform.

Engine source/configuration/timing, Approve, VAD, tokenizer, TTS and streaming protocol were not changed. This patch does not remove the main-answer timeout or fix pre-answer native terminal handling. Those remain separate work with exact-generation fencing and regression tests required.

## Tests and deployment evidence

- Provider/session tests: 32 passed (6.392 seconds).
- All voice tests: 19 suites, 162 tests passed (11.942 seconds).
- Scoped ESLint: exit 0.
- Frozen build compared 2,131 existing inputs with deployed baseline, copying only Provider/session source and tests. Vite plus post-build completed in 23,083.493 ms. Source hashes are in `.codex-temp/voice-off-20261010/receipt.json`.
- New immutable image: `sha256:238c9f7ce7062fc45f10a6213eb112a0770f4c7fc60583745a8b1437e4df51bd`. All generated frontend assets and four source files verified by SHA256 in a network-disabled ephemeral container.
- Official release check started 15:28:48.098 UTC, completed in 868.561 ms; update started 15:28:48.966 UTC, completed in 788.417 ms; guarded runtime startup started 15:28:49.755 UTC, completed in 19,814.743 ms, returned `RUNTIME_READY`. Running API image matched the new immutable image.
- Browser reloaded the deployed version, explicitly started voice in the same existing chat, reached Listening, then End. Final DOM: status Off, aria-checked false, native microphone visible, message input enabled. Screenshot: `.codex-temp/voice-off-20261010/off-verified.jpg`.
- Start status was sampled 8,953 ms after click; End first check at 464 ms was still Ending, subsequent check confirmed Off. These are sampled UI observations, not exact connection/close latency and not speech-end-to-first-audible latency.
- No speech fixture was injected in this closure-only live test; no audio-quality or latency claim follows. No browser process/tab was created; user's existing tab remains open with voice Off.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication.

Task Summary: correct Off intent and local-capture release after RiverChat cleanup failure.

Files Changed: Provider.tsx, Provider.spec.tsx, session.ts, session.spec.ts; this evidence document; scoped build/release scripts and Dockerfile under `.codex-temp/voice-off-20261010`.

Fabrication Risk Removed / Hidden Fallback Removed / Silent Error Handling Removed / Cosmetic Reframing Removed: no business values/fallbacks introduced; cleanup failure remains an explicit failure, not a success. Removed the misleading re-enable behavior.

Required Field Handling / Source Evidence Handling: original identity/epoch/session validation preserved; release result comes from the actual final disposal promise, not elapsed time or assumptions.

Fail-Closed Behavior: unconfirmed cancellation retains the session ownership fence; failed media release does not restore native capture. No new session is allowed through a retained owner.

Physical Deletion Evidence: both cleanup-failure re-enables removed. Remaining `setEnabled(true)` sites are explicit new start/bootstrap, not failure recovery.

Source-Code/Content Inspection Evidence: Provider lifecycle, start/fail/end/toggle/controls, session cleanup/start, binding close memoization, room disposal, Option and ChatForm capture gating inspected.

Search Evidence: searched enabled re-enable, mediaReleased/isMediaReleased, fallback, legacy, catch, success:true, return null/true, unknown, previous in scoped runtime files. Existing catches report failure; `unknown` is the error input. No new hidden fallback or success wrapper. This is a scoped audit, not a repository-wide deletion claim.

Tests Added / Updated: server/media cleanup failure keeps switch Off; no second capture; native cancellation failure still rejects despite successful local release; media cleanup failure leaves release unconfirmed. Real Provider/session logic exercised with external service/media ports mocked.

Blocking Issues: closure-specific regression/build/deployment/live Off verification passed. Broader speech capture/completion/quality/latency acceptance is incomplete.

Remaining Risks: failed native/server cancellation is not repaired merely by releasing browser capture; retained failed owner intentionally blocks a new voice session. Current earlier-started tool/approval timeout and missing pending terminal cleanup remain pending repairs. No arbitrary Engine threshold change permitted.

Release Decision: pass for this scoped Off/local-media fix; blocked for declaring the overall voice workflow repaired.
