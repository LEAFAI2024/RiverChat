# Automatic media previews and scoped draft recovery

## Scope

Frontend changes only. The active v12 backend, receiver consent, provider pins and original-media byte/hash verification were not changed. No WhatsApp message was sent or resent during this repair. Existing private drafts and unrelated working-tree changes were retained.

## Implemented behavior

- Visible image/video/GIF/sticker messages retrieve verified originals automatically. Off-screen history does not start automatic original retrieval. Documents still require an explicit open/download action.
- Automatic retrieval is serialized within the authenticated account/session. Receiver readiness is checked after retrieval; pairing/reconnection is bounded and cancellation retires queued requests. Provider failures remain explicit and are not automatically retried indefinitely.
- Single image and video previews are bounded to 256 by 208 CSS pixels. Images open the shared enlarged viewer on selection. Video metadata is loaded without autoplay; audio playback remains explicit.
- Qualifying adjacent photos use a four-tile grid and a remaining-photo count. Hidden originals are mounted only when selected in the viewer. Source messages, captions, bodies and times remain intact; grouping does not invent a provider album ID.
- Reading-position restoration uses all original IDs in a photo group, including hidden photos, when older pages merge into an existing group. Media resizing follows the bottom only when the reader was already following it.
- The composer provider no longer inserts global recovery or conflict banners. Relevant recovery controls belong to the affected AI input rather than unrelated WhatsApp pages. Drafts are not discarded or automatically overwritten.

## Verification at this checkpoint

- Media/gallery/message suites: 6 suites, 245 tests passed.
- Scrolling suite, including cross-page photo merge: 21 tests passed; independent QC approved the new anchor regression.
- Final composer controller/provider/auto-save/textarea regression: 4 suites, 73 tests passed. Binding failures and missing rooms remain blocked, with recovery controls only beside the affected input. Retry re-runs the real resolver and does not invent an admitted room.
- Focused media/composer/ChatForm ESLint passed. OpenSpec strict validation passed. The latest focused runs total 11 suites / 339 tests passed.
- Independent QC closed both findings: cross-page photo-group anchors and scoped binding-error recovery. Final scoped-binding review confirmed that a real updated binding triggers resolver/lease restoration before input enablement.
- Existing visible Chrome: a verified 1600-pixel original displayed automatically at approximately 256 by 129 CSS pixels. Clicking it opened an enlarged viewer. No manual download was used.
- The previously blocked AI conversation rendered an enabled, empty main input with placeholder `Message your assistant`, no global draft alert, and input bottom within the 607-pixel viewport. No test prompt was dispatched.

## Unverified or remaining limits

- Visible-browser video and multi-photo-group acceptance are pending; fixture tests are not live-provider acceptance.
- The full client typecheck has pre-existing diagnostics; focused passing tests do not establish a clean full-client release.
- Browser save/download acceptance for documents and actual recipient delivery are separate existing acceptance items, not completed by this frontend repair.
- Frontend serialization does not provide distributed cross-tab/process coordination; backend gates remain authoritative.

The existing visible user Chrome session was reused. No new browser process, hidden profile, or headless browser was launched.

## Git checkpoint boundary

This is a scoped work-in-progress source checkpoint, not a release. It contains the media/gallery and composer repair files, their regression tests, scoped English translation additions, and this change's specification/tasks. Supporting frontend integration and backend foundation changes remain uncommitted in the shared working tree. Consequently, the focused tests prove the current working tree, not that an isolated checkout of this checkpoint is independently runnable.

Before this checkpoint, the 11 focused suites were re-run together: all 339 tests passed. OpenSpec strict validation and the staged whitespace check passed. Only explicit source/documentation paths were staged; private WhatsApp stores, credentials, temporary screenshots, and unrelated backend/login/theme changes were excluded. No push, service restart, or message dispatch was performed.
