# RiverChat local turn tracing — 2026-10-10

Scope: RiverChat only. No Engine source, configuration, VAD, endpointing, queue capacity, prompt or timing threshold changed.

## Evidence and limitations

- `requests.ts` wraps its existing bridge with `trace.ts`, retaining the same transport calls and error propagation.
- Console emits `[NaturalVoice] Turn received` plus one `[NaturalVoice] Turn trace` summary per terminal/failure. The in-memory event buffer is capped at 64 entries; omitted events are counted. No speech, answer body, audio or credentials are recorded.
- Identity comes from the actual turn request: session, request, conversation and generation when known. UTC timestamps and monotonic elapsed milliseconds record native submission, answer binding, local bridge sends and cancellation.
- Delta bytes mean UTF-8 answer-text bytes, not JSON wire bytes. Local send completion is NOT Engine acknowledgement, Kokoro receipt or audible playback. ACK correlation, SDK stream identifiers and acoustic T0/T1 are not implemented by this patch.
- Browser console is not a persisted server log. A never-ending turn has its initial received record but no terminal dump until termination. A first failure ends tracing; subsequent cleanup is not a second summary.
- Existing visible user conversation was inspected: responses 12, 14 and 16 are empty; response 18 is present and response 20 ends at “in this”. This corroborates incomplete replies, not their root cause or a successful repair.
- This is diagnostic instrumentation, NOT proof that disconnects or missing audio are fixed. Speech end → first audible reply must be measured in a real call against the human's approximately 3.2-second expectation.

## Verification

- Voice regression: 19 suites, 142 tests passed (17.19 seconds).
- ESLint for trace, its tests and requests: exit 0.
- Client TypeScript noEmit: exit 0.
- Scoped production build: 2130 baseline input files verified; only requests and new trace overlaid. Build 15.18 seconds. Existing vendor-eval, chunk-size, Tailwind ambiguity and PWA icon-glob warnings remain; they are not TypeScript/ESLint errors.
- Baseline image: `sha256:91cdce813923b53719ae7801d50acf9e3cb788238c112cf3b7629354ff77c0cd`.
- Built image: `sha256:f3781d4d53a7bb8815c6ff2f857cfbdafad4ec543cb52e2f8ae8e5917f013210`.
- Expected requests SHA256: `acd6bbdccb512fe0b30bfc371f087d94e7fa5fb383251cacbd1cbf8c742a6ee6`.
- Expected trace SHA256: `92dad6fc46fd72f893d5b5c8baf95fb1d9e44f6a88d4baff144e9165cbeca1a2`.
- Release check and immutable CAS update passed; root startup returned `RUNTIME_READY`. Post-start API container is healthy and uses the exact built image; both source hashes match. API 33080 and web 33090 return HTTP 200 and identical HTML.
- No browser process or tab created; existing user browser remains open.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication; repository governance.

Task Summary: Add bounded local diagnostic evidence without changing Engine or voice thresholds.

Files Changed: client/src/voice/requests.ts; client/src/voice/trace.ts; client/src/voice/trace.spec.ts; scoped build helper and Dockerfile in .codex-temp/voice-trace-20261010; this document; private runtime image pointer through its guarded updater.

Fabrication Risk Removed: Local-send timestamps explicitly not presented as remote ACK or acoustic timing.

Hidden Fallback Removed: None introduced or claimed removed.

Silent Error Handling Removed: New transport wrapper rethrows the original transport failure; existing onError is retained.

Cosmetic Reframing / Euphemistic Wrapping Removed: Failed sends remain send_failed; no voice-success claim from text or HTTP checks.

Required Field Handling: Existing request/protocol validation unchanged; identities are copied from actual requests, not guessed.

Source Evidence Handling: Runtime baseline hashes, source inspection and actual transport promises.

Fail-Closed Behavior: Original transport failure preserved; logging adds no recovery or alternate transport.

Physical Deletion Evidence: No new deletion requested for this instrumentation; no obsolete-path deletion claimed. Container dist is replaced by the newly built dist; rollback images remain outside the active runtime path.

Source-Code/Content Inspection Evidence: Read full trace and requests implementation, trace tests, CLAUDE and build receipt; inspected bounded buffer, terminal reporting, transport wrapper and cancellation.

Search Evidence: rg searched fallback, unknown, legacy, deprecated, catch, return null, return true and success: true in trace, requests and trace tests. Remaining catches rethrow or invoke existing onError; unknown is the diagnostics error input type, not fabricated business data. Test mocks represent the external transport and console only.

Tests Added / Updated: Bounded summary/privacy; original transport error retained; immediate transport invocation without added acknowledgement wait.

Blocking Issues: Acoustic acceptance and reproduction of the reported failure remain outstanding.

Remaining Risks: Local tracing does not expose remote ACK/queue/TTS/playback timing; console persistence depends on the browser; real latency overhead not acoustically measured.

Release Decision: Diagnostic patch passes offline checks for controlled deployment; complete voice repair acceptance BLOCKED pending actual continuous-call and acoustic measurements.
