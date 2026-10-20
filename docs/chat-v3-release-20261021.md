# Chat-only V3 release handoff

This batch packages the already verified chat composer/navigation fixes. It does
not implement Memory or change the shared integration checkout.

## Source and verification

- Fix commit/ref: `912ce6106693ace45d2ebc9fe582ad168596be00`,
  `refs/heads/codex/composer-protection`.
- Exact composition: frozen `7ea3beb57aab72f8957555966b67cdc89baa6773`
  plus the eleven approved overlays, not the entire fix branch checkout.
- Runtime delta: `ChatForm.tsx`, `useNewChat.ts`, `composer-provider.tsx`,
  and `useNavigateToConvo.tsx` at their manifest paths.
- Full original client TypeScript check: exit 0; 2,595 root files and 5,537
  compiler inputs. Focused regression: 18 suites, 739 passed, none pending.
- Authoritative source gate:
  `D:/LIN_RD/_tmp/LibreChat/composer-recovery-20261020/navigation/host-audit.json`.

## Candidate

- Runtime base: `sha256:a9865320a186754f5959bda1f47fea20fb5f2b3179e4c8e45c76fd3702fbf3b1`.
- Compiler: `sha256:b6b7de524a5d0507f57d09313ee17d04899182fee3076b95f496ffe36b0c70ce`.
- Candidate: `sha256:6debe833d875af5e6bb8594fdd78c0584eabc77aa8f24d64ccbb2a737a5606cc`.
- Tag: `riverchat:chat-v3-912ce-20261021`.
- External recipe/evidence: `D:/LIN_RD/_tmp/LibreChat/chat-v3-candidate-20261021/`.
- Build: production Vite, 2 GiB, no swap, one CPU, network disabled, no installs.
  Hidden source maps are retained externally for content verification and
  excluded from the runtime package. Actual source content matched 1,576 inputs,
  including all four runtime fixes.
- Existing dependency direct-eval and large-chunk build warnings remain recorded;
  they are not relabeled as a warning-free build.

## Gates and ownership

Read the timestamped `qc-result.json` for actual filesystem/config parity. Its
absence or a non-passing result blocks release. This document alone is not QC.
The candidate intentionally excludes the separate unreleased WhatsApp candidate.
BB coordinates the release owner, who runs the official CheckOnly/CAS workflow.
No duplicate app or WhatsApp receiver may be started for this candidate.

Deployment and visible-browser acceptance are separate gates: verify exact
served assets, draft recovery, real automatic summary persistence and continued
conversation after refresh and ordinary logout/login. Keep the original user
travel chat and drafts intact. Use a clearly fictional Hillcrest QA conversation;
never pad real chats or create Memory/Notebook/Task/To-Do data as capacity filler.

At handoff, report actual gate state, not just this planned procedure. The
headless Lighthouse lane is not run because the user prohibits hidden browsers.
This documentation-only batch introduces no executable source changes.
