# RiverChat deletion verification — 2026-10-10

Fourteen exact paths were checked using filesystem stat and returned ENOENT, not permission failures. Deletion was physical, not a flag, rename or comment.

- vendor/voice/leaf-voice-text-bridge-0.1.6.tgz
- .codex-temp/voice-release-stage1-20261009/leaf-voice-text-bridge-0.1.6.tgz
- .codex-temp/voice-release-stage1-20261009/sdk
- .codex-temp/voice-release-stage1-20261009/dist
- .codex-temp/voice-release-stage1-20261009/Dockerfile
- .codex-temp/voice-release-stage1-20261009/build.cjs
- .codex-temp/voice-release-stage1-20261009/native.ts
- .codex-temp/voice-release-stage1-20261009/Provider.tsx
- .codex-temp/voice-release-stage1-20261009/turn.ts
- .codex-temp/voice-release-stage1-20261009/requests.ts
- .codex-temp/voice-release-stage1-20261009/client-package.json
- .codex-temp/voice-release-stage1-20261009/package-lock.json
- .codex-temp/voice-single-queue-20261010/dist
- .codex-temp/voice-single-queue-20261010/rebuild.cjs

The old staging directory retains only receipt.json and ready-off.jpg as diagnostic records. The old source and generated assets were not retained there as disabled code. Generated artifacts are rebuildable; no Git history was erased.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication.

Task Summary: verify actual deletion of redundant RiverChat logic and old SDK/build inputs, publish a clean image through existing protected controls. Engine is outside modification scope.

Files Changed: native.ts, answer.ts, turn.ts, trace.ts, room.ts, media.ts; River-owned SDK source/dist and package references in the preceding implementation; media tests; scoped build/publish/test helpers; this report and voice-file-test-20261010.md. This verification removed rebuild.cjs and updated publish-checked.ps1 and test-assets.cjs to the clean image. Unrelated working-tree changes were preserved.

Fabrication Risk Removed: no synthetic output substitutes real voice acceptance. Recorded WAV input is explicitly test input.

Hidden Fallback Removed: redundant queuedFeeds and delivered bookkeeping removed; no alternate Engine, silent answer replay, new retries or platform sentence splitter added.

Silent Error Handling Removed: generation-bound terminal rejection remains a failed/cancelled turn; malformed protocol and missing agent remain explicit failures.

Cosmetic Reframing / Euphemistic Wrapping Removed: first continuous-call test is documented as failed, not repaired or partially successful.

Required Field Handling: request/generation/prefix and immutable image/CAS checks retained; no required value made optional.

Source Evidence Handling: actual filesystem checks, Docker identity inspection, inspected SDK event ordering, browser UTC events and adviser-correlated Engine logs. No inferred first-audible latency presented as fact.

Fail-Closed Behavior: invalid protocol and true missing-agent state fail; stale/terminal ACK affects its exact turn. Deployment validation is not bypassed.

Physical Deletion Evidence: fourteen ENOENT checks above; rg queuedFeeds or delivered: new Set in client/src/voice/native.ts and vendor/voice returned exit 1 with no matches.

Source-Code/Content Inspection Evidence: native forwarding, answer queue, turn completion rejection, SDK ACK sending, media participant/track event handlers; LiveKit Room.ts handleRestarting sequence; old rebuild.cjs copying former runtime inputs; Dockerfile removal before fresh asset copy; guarded publish CAS/ACL functions.

Search Evidence: skill risk keywords and fallback/catch patterns were searched across affected voice source, SDK source/generated output, README and test report in the implementation. Remaining typed unknown, explicit error codes, cleanup catches and documented failed test statements are not fabricated success. Latest deletion-specific rg checked queuedFeeds and delivered: new Set; no matches. This is scoped evidence, not a repository-wide cleanup claim.

Tests Added / Updated: four native reconnection/missing-agent/track/cleanup cases; total 19 voice suites, 153 tests passed in 12.374 s. Changed media files passed ESLint with zero warnings; fresh production build passed. Full PowerShell behavior suite was not rerun.

Blocking Issues: renewed same-room four-round voice acceptance and physical audible timing remain unverified.

Remaining Risks: Engine native session survival through reconnect still needs actual next-turn audio evidence; first test had RTP clock/load confounders. ACK protocol has no sequence ID, so one ACK per event is required. Historical image layers are recoverable history, not evidence of the live runtime being clean.

Release Decision: blocked for claiming voice repair complete. Clean controlled deployment and artifact removal must be verified separately.
