# Hello voice failure: observed evidence, 2026-10-10

Read-only diagnosis. Engine and RiverChat runtime code/configuration were not modified.

## Evidence sources

Actual container file: `/app/logs/debug-2026-10-10.log` in `riverchat-api-1`; Docker stdout alone did not contain the detailed turn events. Existing visible Chrome tab's NaturalVoice console events were also retrieved. Console collection timestamps differ from event timestamps; the timeline below uses timestamps inside the logged events.

Conversation: 3373aae9-67b0-49d8-b88f-4ef86a3cbc48. Voice session: 7cc5810f-4e1c-4f82-bce7-5bb9908cb613. UI contains latest Hello. and Hello? prompts with blank/cancelled responses.

## Timeline (UTC)

| Time | Observed event |
| --- | --- |
| 15:45:51.849–52.250 | Local speech activity detected |
| 15:45:52.651–53.052 | Another local speech activity detected |
| 15:45:53.196 | Voice request a097609b-b138-4733-abb3-934433b37b6b received and submitted |
| 15:45:53.507 | Native cancellation begins, 311.2ms after request |
| 15:45:53.516 | Next request 8410373a-83b5-479e-a9b1-e6de2c8d6355 submitted but refused |
| 15:45:53.518 | VOICE_SUBMISSION_REFUSED reported |
| 15:45:54.128–54.251 | Backend abort and exact cancellation complete; zero voice text deltas |
| 15:46:05.146 | Request fad78064-e6c3-4e60-b962-cf72bd4a632b received |
| 15:46:05.310 | Native generation started, about 164ms later |
| 15:46:05.447–09.429 | LLM invocation completed in 3.98s |
| 15:46:09.487 | ApprovalLifecycle paused for review, action e358a2b1-4af5-4c52-a00a-3801e87850f4 |
| 15:46:09.522 | Backend explicitly awaiting approval resume |
| 15:46:35.122–35.152 | Cancellation, backend abort, VOICE_MAIN_ANSWER_TIMEOUT at 30,005.4ms; zero deltas/bytes |

## Conclusions and limits

- Some apparently unheard speech reached local speech activity detection and RiverChat voice request processing. This does not measure microphone sensitivity or prove every spoken Hello was captured.
- The later silence is evidenced by no voice text deltas and an actual approval pause followed by the RiverChat main-answer timer expiring. It is not proof of speaker failure.
- `client/src/voice/requests.ts` starts its timer before native submission. `onStarted` records the epoch without clearing it; only `onAnswer` clears it. A generation awaiting approval can therefore hit this timer before any main answer is bound.
- Earlier replacement/cancellation and immediate submission refusal are also observed. The source of that cancellation still needs SDK/turn correlation; it is not established by these records.
- The exact tool name/arguments that requested approval are not in the retrieved lines or current cancelled UI. It would be inaccurate to label it a leave/work-order operation, or claim why Hello prompted it, without the action/checkpoint evidence.
- No approval was submitted by this agent; no approval protections were bypassed. The user's reported Approve/Submit interaction was not reproduced.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication.
- Task Summary: read actual browser and server logs to diagnose missed Hello, silence and approval timeout.
- Files Changed: this evidence document only.
- Fabrication Risk Removed / Hidden Fallback Removed / Silent Error Handling Removed / Cosmetic Reframing Removed: none; no runtime changes made.
- Required Field Handling: unchanged.
- Source Evidence Handling: exact event IDs/timestamps above, actual container file and visible chat UI.
- Fail-Closed Behavior: no unverified repair/release or audible success claimed.
- Physical Deletion Evidence: none; no deletion claimed.
- Source-Code/Content Inspection Evidence: full requests.ts/native.ts/trace.ts/diagnostics.ts; requests timer, native identity checks and request ownership; CLAUDE.md; actual debug file for 15:45–15:46.
- Search Evidence: VOICE_MAIN_ANSWER_TIMEOUT, voice telemetry/diagnostic, approval, pending, terminal, log filename/LOG_DIR; client/src/voice, api/server, scripts, packages/data-schemas/src and api/utils. Timer path remains; pending cancellation and approval lifecycle remain unresolved.
- Tests Added / Updated: none; read-only diagnosis, no changed runtime behavior to test.
- Blocking Issues: exact approval tool/arguments and cancellation origin not verified; no continuous audio acceptance test performed.
- Remaining Risks: user-reported sensitivity and Approve/Submit UX not yet explained; speech can still be cancelled/refused or timeout.
- Release Decision: blocked for claiming voice repaired; this is diagnosis, not a release.
