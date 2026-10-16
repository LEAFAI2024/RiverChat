# Chat latest-message landing — 2026-10-10

## Scope and result

RiverChat chat-open/refresh landing only. Engine code, configuration and timing were not changed. The existing autoScroll preference governs initial landing, not unconditional forced scrolling. Its default was false; it is now true. Existing explicit preferences remain respected. The current user's unchecked preference was enabled through the visible Settings > Chat UI.

Runtime change: `client/src/store/autoScroll.ts`, one boolean default. Added `client/src/store/__tests__/autoScroll.spec.ts` with actual Jotai storage tests for unset, explicit false, and explicit true settings. No scroll timers or new scrolling mechanism.

## Verification

- Three suites / 30 tests passed: autoScroll, useMessageScrolling, useProgressiveRowMount. Final run: 6.472 seconds.
- Scoped ESLint and git diff --check passed.
- Live existing Chrome conversation: 64 messages. After deployment and refresh, scrollHeight=7622, clientHeight=404, scrollTop=7189.23095703125. Message 64 top=256.5384826660156, bottom=437.54811096191406; container top=52.500003814697266, bottom=456.88302993774414. The latest message is entirely visible. Remaining bottom padding is about 29px; this is not a claim of zero distance to maximum scrollTop.
- Navigating intentionally to the older Malaysia prompt settled at scrollTop=5555.8974609375 and remained there through subsequent observations. No forced return to latest. A final refresh restored latest landing and the visible composer.
- A separate manual bottom-button click did not move the viewport during this check. It is not claimed fixed by this change; initial landing was independently verified by refresh.
- No browser processes or tabs were created; the existing user Chrome tab remains open.

## Deployment evidence

Source-frozen baseline compared 2,131 files with the deployed image; only the two listed source files entered this build. SDK unchanged.

Deployed immutable image: `sha256:c3f9f481e24b644a46538d1db89e7b8884c65347a648ddb4af9eba37e74c6821`.

Official image updater and guarded start wrapper used. UTC timings:

| Action | Start | Duration |
| --- | --- | --- |
| Build | 15:37:47.670 | 15,955.3497ms |
| Deployment check | 15:38:48.740 | 849.7204ms |
| Image reference update | 15:38:49.589 | 883.9986ms |
| Guarded startup | 15:38:50.473 | 19,867.2197ms |

Runtime reported RUNTIME_READY and the deployed API image matched exactly. Receipt and screenshot: `.codex-temp/scroll-default-final-20261010/receipt.json` and `latest-after-refresh.jpg`.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication.
- Task Summary: enable newest-message initial landing by default.
- Files Changed: runtime autoScroll.ts, new autoScroll.spec.ts, this evidence document; local deployment helpers build.cjs/release.cjs accept explicit build stage/image/source selection. No Engine changes.
- Fabrication Risk Removed: not applicable; no fabricated business values added.
- Hidden Fallback Removed: none; requested visible UI preference default changed.
- Silent Error Handling Removed: none; no error handling changed.
- Cosmetic Reframing / Euphemistic Wrapping Removed: none; no failures relabeled.
- Required Field Handling: unchanged; no document mutation or permission changes.
- Source Evidence Handling: source inspection, deployed source hash receipt, actual tests and DOM measurements above.
- Fail-Closed Behavior: deployment image and source verification required; no unverified speech success claimed.
- Physical Deletion Evidence: old false default replaced; no claim of removing other legacy code.
- Source-Code/Content Inspection Evidence: autoScroll atom, storage helper, initial landing and manual navigation in useMessageScrolling, progressive row anchoring, MessagesView and settings registry.
- Search Evidence: DEFAULT_AUTO_SCROLL, autoScroll.*false, fallback, legacy, catch, mock, dummy, fake, partial_success, success_with_warning, return null, return true across changed atom/test and shared storage helper. Default now true. Existing catches in unrelated tab-isolated storage and initializeFromStorage remain unchanged; they are not the createStorageAtom path used here.
- Tests Added / Updated: three new storage preference tests; existing scrolling and progressive mounting suites unchanged and passed.
- Blocking Issues: none for initial landing deployment.
- Remaining Risks: previously saved false remains false for other users until they choose to enable the setting. Manual bottom-button behavior observed above is separate. Broader voice quality/cleanup/latency issues are not validated or claimed resolved here.
- Release Decision: pass for latest-message initial landing only.
