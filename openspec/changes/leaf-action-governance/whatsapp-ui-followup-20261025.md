# WhatsApp draft and result presentation follow-up

## Confirmed live boundary

The `fa0c4de27d14d0617790da9aeae3b3556b3db730` version completed one
authorized self-chat send through the existing visible Chrome session. The user
confirmed receipt of the exact human-edited final text. The Action Log displayed
the original instruction, planned draft, human edit/approval, dispatch, provider
acceptance, terminal outcome and in-app report for the same action and attempt.
This does not establish low-risk autonomous sending or a general delivery monitor.

A separately authorized second UI test obtained a distinct provider receipt and
complete Action Log chain. Phone receipt for that second message is not confirmed.
Neither action was retried as a new send. Evidence remains outside the checkout in
the owner records; prior failed actions and the inaccurate AI narration remain
preserved.

## User-requested experience

- Chat shows a short conversational explanation, a draft link and a readable
  approval-needed status. A newly prepared draft does not open a panel or steal
  focus automatically.
  The explanation speaks directly to the user: the draft is prepared, they can
  open it, and their approval is needed before sending. Avoid programming terms
  and ceremonial titles. An automatic-send explanation may only describe an
  actual trusted CRS decision and execution; this UI does not create that authority.
- Clicking the link uses the existing Work/Task `InteractionPanel` presentation.
  It shows the real recipient and complete final message with native edit,
  reject, approval and submission controls. Opening, hiding or switching a panel
  never approves, rejects, saves or sends anything.
- Work and WhatsApp previews share one visible presentation surface. Switching
  preserves mounted work edits and the conversation-owned native approval state.
  Do not replace this with DOM-based authority or force users to discard work.
- Ordinary WhatsApp results show readable text. Internal tool names, JSON,
  account IDs, JIDs and provider receipt fields are not the default user flow.
  Explicit diagnostic detail remains separate from the human-facing result.
- The model reports the validated final text and actual approval/result evidence,
  rather than quoting an original AI draft after a human edit. Provider acceptance
  must not be described as phone delivery or a read confirmation.

## Ownership and remaining validation

The WhatsApp owner implements its feature adapter and finalized tool result.
The Work/Task owner implements the shared presentation host and instance-safe
panel shell. Reuse presentation, not Work references, PMS APIs or business state.
Email support is a future adapter, not part of this batch.

Backend receipt fix `eac7948d3b11dc16c030d64653d380b348234fa4` has 16 focused
request tests and 38 real-SDK tool tests passing. Scoped API typechecking reports
zero owned errors and 15 transitive diagnostics; it is not a whole-workspace green
typecheck. Its initial incorrect approval fixture failure is retained in evidence.

UI validation is pending the matched shared host: closed-by-default entry,
keyboard/focus behavior, work-draft switching without data loss, exact edited
message preservation, malformed-draft rejection, expired/error/retry behavior,
multi-message batch completeness and visible-browser acceptance. Do not mark these
complete from source inspection or a successful image build.

## Independently delivered receipt presentation

Commit `2ee5bae291fb21d87045de8832fdc046074f3a76` contains only the eight-path
native receipt/label adapter and its tests, based on the backend receipt fix.
It does not depend on the shared host or include the pending draft presentation.
The initial five focused suites passed 100 tests. After fixing ref handling and
async waits in the existing ToolCall test mocks, that affected suite passed all
58 tests without console warnings. These are overlapping runs, not 158 unique
tests. Intermediate failed test edits and initial warnings remain in evidence.
The scoped client typecheck still exits 1 with 28 transitive diagnostics and zero
owned diagnostics; it is not a green whole-client check. Immutable independent
review found no source blocker. Runtime
`8f3c117f35fca71fbc4858d4901719d2873c9243` subsequently deployed this receipt
presentation; both historical send results were inspected in the user's visible
Chrome, with `assets/index.BK2vpTDH.js` observed. Diagnostics stayed closed and
no raw JSON appeared in the default tool cards. This does not revise old model
narration or establish new-send acceptance of the added finalized-result fields.

## Icon and local-time follow-up

Commit `109648423b8a03cec445e2bf1474701b6d6c6519` adds the compact channel
mark, formats explicit diagnostic timestamps through the existing browser-local
date formatter and asks the model to omit provider IDs and acceptance timestamps
from ordinary reports. It does not alter authorization, sender outcomes or raw
Action Log evidence. Seven receipt UI tests and 38 real-SDK tool tests passed;
the scoped API tool-root typecheck had zero diagnostics, while the scoped client
check still exited 1 with 28 transitive and zero owned diagnostics.

The coordinator deployed this follow-up in runtime
`c3bf3f043b2f008fe8ad46183c05d60a43fdbefc`. Visible Chrome loaded
`assets/index.DfyXaO07.js`, but workspace draft restoration failed after one
retry. The temporary test tab was closed and its absence verified; the user's
original tabs and draft storage were left intact. Icon/local-time acceptance
therefore remains blocked. The browser's actual time zone has not been verified;
browser-local formatting is not a saved user profile time-zone setting.

## Remaining independent work

- Connect the actual Work/Task owner's committed surface-host API to the draft
  adapter; do not import a placeholder or use DOM presence as active ownership.
- Verify default-closed entry, exact edits, rejection, errors/expiry, multi-call
  completeness, keyboard behavior and mounted state across surface switching.
- After the workspace restore blocker is resolved by its owner, inspect the
  actual icon and diagnostic local time in the existing visible browser.
- Keep runtime CRS assessment, role consolidation, full-workspace checks and
  broader Number/Company/Project migration acceptance outside this presentation
  batch. None is completed by a receipt screenshot or a passing focused suite.
