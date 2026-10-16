## 1. Proposal and contracts
- [x] Record approved scope, property-channel exclusion and verified source documentation.
- [x] Inspect current runtime, existing changes, shared UI primitives and source-store presence.
- [x] Validate OpenSpec change (`openspec validate leaf-personal-whatsapp --strict`).
## 2. Private inbox foundation
- [x] Add shared account/settings/chat/message/page contracts.
- [x] Add scoped PostgreSQL persistence and idempotent source capture.
- [x] Add a read-only source reader with schema checks and full cursor traversal.
- [x] Add authenticated ownership-checked HTTP routes and durable participation settings.
- [x] Add English WhatsApp navigation and responsive inbox UI with truthful empty/error states (source/component evidence; browser acceptance remains below).
- [x] Verify tenant/user/account isolation, forged ownership, validation failures and paging, including canonical source aliases and in-flight logout.
## 3. Live connection and media
- [x] Implement durable receiving Start/Stop preference and controlled startup recovery; keep receiving independent from AI participation and daily-summary opt-in. New self-service accounts default AI participation to Off without overwriting existing preferences. Source and isolated-PG verification complete; actual phone acceptance remains separate below.
- [x] Identify the installed wacli executable/version and verify official upgrade on an empty synthetic store (legacy 0.5.0; isolated official 0.20.0; no real-store mutation).
- [x] Verify the authorized native user/account owner binding and obtain explicit real-store upgrade approval (supervisor verified the exact MongoDB/PostgreSQL identity mapping, created a consistent backup and completed the approved official upgrade).
- [x] Verify read-only import from the owner's approved historical WhatsApp message archive without external sends (supervisor's visible existing browser: Captured 1906, Reconciled 0; PostgreSQL: 1906 messages, 502 distinct captured chats, 0 removed, source cursor 2309).
- [ ] Verify live phone connectivity and continuous new-message reception separately; successful historical archive import is not live-phone acceptance.
- [x] Add owner-aware live captured-message refresh and stable latest/older-message scrolling; complete-cache and same-timestamp QC findings corrected and independently retested. Source evidence is recorded in `live-refresh-pairing-20261006.md`; real phone reception remains unchecked above.
- [x] Implement Settings > Connections self-service personal WhatsApp setup: basic account label and genuine per-user QR pairing, with owner isolation and truthful pairing/session states; no fabricated QR or simulated connection. Source/provider-boundary tests only; actual QR scan remains unverified.
  - [x] Add the Connections settings destination for existing owner-bound accounts and real participation preferences, with explicit QR-unavailable and phone-unverified states.
- [ ] Complete remaining visible-browser original-media and on-demand audio verification; automatic media retrieval is implemented. AI image understanding is deferred outside the current scope.
## 4. Optional AI foundations (workflow deferred)
- [x] Remove WhatsApp account/chat/message agent-query tools and their runtime registration; do not expose a message-selection handoff to AI or Task.
- [x] Keep daily summaries as an optional base capability, disabled by default per account and conversation; only explicitly selected conversations may enter the summary snapshot.
- [x] Keep on-demand speech transcription as an optional base capability, disabled by default per WhatsApp account and started only by the user.
- [x] Defer AI drafts, automatic replies, WhatsApp-to-AI message handoff and WhatsApp-to-Task relations until their real workflow is agreed; these are not current implementation tasks.
- [x] Implement manual text sending with durable attempt ledger, strict official acknowledgement, uncertain-result handling and explicit pre-dispatch retry proof. No actual external message sent for acceptance.
- [ ] Verify a configured speech provider only after the feature is configured and an explicitly labelled test is run; no fabricated transcript or success state.
- [ ] Prepare authorized-work report drafts; headquarters transport remains deferred.
## 5. Acceptance
- [x] Verify the compact composer on the actual desktop and 390px mobile browser, direct Connections settings, retained login and disappearance of the feature-route 404 after canonical v2 activation. See `ui-v2-acceptance-20261006.md`; real phone/send/summary acceptance remains separate.
- [x] Compact the WhatsApp toolbar and remove the permanent sync-instructions row; independent QC and supervisor each verified 38 focused tests, and the supervisor verified visible desktop/320/390 px layout without sending messages or restarting services. Overall inbox/connection acceptance below remains separate.
- [x] Run focused source, storage, HTTP, type/lint and regression tests (follow-on: 190 backend tests passed; previous slice: 94 frontend tests passed; package JS/declarations build passed; four backend full-TypeScript diagnostics remain outside this feature).
- [x] Record independent quality review and integrity compliance (first five findings corrected; follow-on display-only, pool saturation and exact-test-tenant cleanup findings closed; independent QC reran 172 tests plus the final two-test cleanup check; the later supervisor activation is limited to the no-send historical archive slice, not overall feature acceptance).
- [ ] Validate desktop/mobile with a visible browser; no hidden browser or test sends.
- [x] Activate through the existing authoritative runtime startup path only after candidate validation (supervisor reported successful canonical startup with the exact new pins; backend PID 51096, frontend PID 35592 and work-read PID 58212 are the acceptance-time snapshot, not an ongoing health assertion).
  - Preparation history (2026-10-06): construction prepared isolated `leaf-personal-whatsapp-candidate-20261006-v1` and resolver and aligned startup pins. Owner binding is supplied separately through `launch/secrets/leaf-g1b2-v2-20260929/personal-whatsapp-bindings.json`. Construction did not configure a real owner, upgrade the real store, import private messages or restart services; the supervisor subsequently completed those authorized actions and updated the live v6 manifest.
  - Preparation follow-up: the stop wrapper allowlists only the exact new candidate/resolver/SHA pair. Top-level startup now validates helper/validator hashes, child pins and the ready binding through the pinned candidate's strict Zod parser before Docker or service-stop actions. Dry checks passed: 6 loader cases, 4 stop-pin cases, 13 schema/resolver cases, and actual-file `-CheckOnly`; no activation was performed by construction. Supervisor owns the subsequent live acceptance record.
  - Supervisor acceptance report: refresh in the existing visible browser retained login; selecting the approved account and Sync imported the historical archive. Two UI pages / 100 rows were verified. Further UI checks paused while the user browsed settings; overall desktop/mobile acceptance remains unchecked. Stored mode is Draft and daily summaries are disabled; neither the draft worker nor external sending is claimed operational.

## 6. Follow-on captured-chat search
- [x] Add a compact fixed Chats search field and accessible clear action using shared UI primitives.
- [x] Search all owner/account-scoped captured conversations on the server before pagination; include names, groups, IDs and formatted phone digits, without a total-result cap.
- [x] Verify search-scoped cursors, privacy, debounce, retired reads, errors, clear focus and paging using focused frontend and real isolated-PostgreSQL/HTTP tests.
- [x] Independently QC and activate pinned v5 through the canonical wrapper; verify English/Chinese/phone/no-match/clear/selection on visible desktop and 390px mobile. See `chat-search-20261006.md`; existing reception failure and differing unrelated tooltip test outcomes remain explicitly separate.

## 7. Stable Sync feedback layout
- [x] Replace full-width normal-flow Sync feedback rows with shared dismissible Alert overlays; keep pending spinner, genuine counts, diagnostic/Retry and account retirement.
- [x] Prevent background account refetch from inserting a loading row when data already exists, without hiding errors or changing sync/source contracts.
- [x] Verify desktop and 390px mobile toolbar/composer geometry before/after real local Sync; complete independent 116-test regression and final 22-test changed-suite check. See `sync-feedback-20261006.md`; phone/send acceptance remains separate.

## 8. Automatic capture and chronological refresh
- [x] Remove manual Sync and name-sort controls; automatically capture on page entry/account changes after authorized account selection.
- [x] Preserve newest-message-first server order across loaded full/search chat pages using fresh cursors; keep message refresh behavior separate.
- [x] Auto-dismiss successful sync feedback after three seconds; retain genuine failure and Retry feedback.
- [x] Complete focused regression and independent QC for automatic capture, account/session retirement, exact success timer and persistent errors (final frontend run: 10 suites / 178 tests, including message presentation follow-on).
- [x] Verify visible desktop/390px layout, automatic local capture on reload, transient success feedback and chronological full/search results. Live phone reception remains a separate unchecked acceptance item.

## 9. Message links, media and context hygiene
- [x] Inventory the exact pinned provider/store media contract without reading credentials, deleting messages or starting a receiver.
- [x] Render safe literal HTTP/HTTPS URLs as links while preserving original text; do not render message HTML/Markdown or fetch external previews automatically.
- [x] Show exact duplicate text/caption once in the inbox and collapse filename/MIME diagnostics without changing the captured record.
- [x] Complete URL/attachment presentation regression and visible desktop/mobile acceptance (9 actual safe links, no automatic remote-media loads, no horizontal overflow; 178 frontend tests passed). This does not claim original media playback.
- [x] Verify a source-preserving compact summary-model projection, including complete long-message coverage and source citations (27 scoped tests passed; original store unchanged).
- [x] Activate the compact projection through the canonical pinned v6 backend path; token/cost savings have not been measured and private daily summaries were not enabled for testing.
- [x] Complete owner/session-scoped original-media download and serving QC, including source length/hash verification (86 backend tests; independent source QC clear; 115 frontend media tests plus 178 existing regression tests).
- [x] Verify actual image display and audio/video playback on the existing visible browser. JPEG decoded at 1600x382; Opus voice duration 10.5065s and MP4 video duration 295.126009s showed advancing playback and were then paused. 390px video layout has no horizontal overflow. This does not prove availability of every historical attachment or repair continuous reception.
- [ ] Classify non-content system events using verified provider type information before omitting them from AI context. Do not discard unidentified `(message)` text or legitimate repeated messages by guessing.

## 10. Document retrieval and receiver coordination

- [x] Show source filenames/MIME with verified PDF open/download and Office/text download actions; preserve originals, ownership, session, purge, byte length/hash and provider pin checks.
- [x] Automatically save only after an explicit uncached document click and a scoped verified Blob; retire pending intent on logout, conversation change and terminal POST/GET failure.
- [x] Coordinate uncached downloads through an exact-account gate: temporarily pause the locally owned connected receiver, retain consent/capacity, retrieve the original and resume through durable background authorization. Manual Stop and shutdown cancellation remain distinct.
- [x] Correct fatal capture contention without claiming a busy capture succeeded; v10 live advisory-lock probe preserved connected state and receiving consent.
- [x] Close independent concurrency P2 findings with final 88-test connection QC; MAIN final 429 backend and 353 frontend regressions pass. Independent tooltip timeout remains disclosed separately.
- [x] Build/verify and activate the isolated v11 candidate through canonical pinned startup (19/19 build tests, noEmit zero diagnostics; exact three mapped source changes over v10).
- [ ] Download the user's actual PDF in visible Chrome and verify original bytes plus receiver restoration; this is separate from fixtures, historical capture, future attachment availability and AI document understanding.
  - Real provider original retrieval and receiver restoration passed: 249,517-byte PDF matches source length/SHA. Browser save-event and screenshot waits timed out; Blob viewer inspection is unsupported, so browser save/view acceptance remains pending. See `document-attachments-20261006.md`.

## 11. Manual-send acknowledgement and uncertain-attempt handling

- [x] Verify owned receiver health, durable uncertain ledger and the user's retained draft before considering retries.
- [x] Accept provider phone/LID recipient equivalence only with the exact account's unambiguous read-only WhatsApp mapping; preserve strict ACK, provider ID, pin and authorization requirements.
- [x] Add explicit different-new-message handling after scoped uncertain GET proof; retain old unknown outcome/history and block identical text, dispatching, failed status checks, stale handlers and retired sessions.
- [x] Close independent stale-handler P1 with synchronous scoped proof revocation; activate verified v12 through canonical startup and verify enabled composer with the user's draft restored.
- [ ] Verify a newly user-authorized actual outbound message and its recipient delivery; no agent sent or resent a message during this repair. Old uncertainty has not been rewritten as success. See `manual-send-confirmation-20261006.md`.

## 12. Automatic visible image/video previews

- [x] Wire source media types to viewport-aware original retrieval; do not retrieve off-screen history or automatically save documents.
- [x] Serialize automatic media requests per account/session and wait for receiver readiness after original retrieval; retain scoped errors and explicit retries.
- [x] Load video metadata without autoplay and preserve existing verified Blob/URL cleanup behavior.
- [x] Complete focused tests and independent QC for visible/off-screen media, serialization, retirement and documents (245 media/gallery/message tests passed; live video/group acceptance remains separate).
- [x] Cancel in-flight automatic preview requests when their message retires offscreen, unmounts or logs out; propagate disconnect cancellation through the API to the bounded provider process and verify scoped lock release (75 frontend regressions, 43 isolated media HTTP tests; native process and live receiver recovery remain unverified).
- [ ] Verify actual provider-process termination and receiver restoration during an authorized live media fetch; isolated HTTP mocks prove signal propagation, not live process or receiver behavior.
- [ ] Verify automatic original-image display and video preview on the existing visible browser.

## 13. Compact photos and non-disruptive draft recovery

- [x] Bound single-photo thumbnails, add explicit enlarged image viewing, and group qualifying adjacent photos into a four-tile grid without changing source records.
- [x] Preserve photo text/captions, viewer navigation, and exact account/chat/message ownership; do not mount hidden photo originals until selected.
- [ ] Complete gallery integration tests, independent QC and visible-browser acceptance.
- [x] Remove global draft-recovery UI and isolate retained version conflicts to the affected AI composer; verify unaffected input and viewport layout without deleting drafts or declaring a conflict saved (73 composer regressions passed; actual AI input enabled, empty and within viewport).

## 14. Existing native WhatsApp groups

- [x] Preserve account/chat/speaker separation and optional original sender, reference and forwarded metadata during source capture.
- [x] Add owner-isolated local group/member snapshot reads and exact same-chat captured-message lookup, with explicit missing/schema failures.
- [x] Filter All/Individuals/Groups before server pagination; bind search/filter to cursors and client query identity, without a total-result cap.
- [x] Add compact conversation filters, source speaker labels, a searchable shared group inspector and scoped quote navigation.
- [x] Complete real SQLite/PostgreSQL/HTTP and frontend regression tests, followed by independent QC (493 backend worker tests; independent 73 backend / 282 frontend regressions passed; final QC has no local-activation blocker).
- [x] Build/activate the verified candidate and inspect group filters/member information on the existing visible desktop/mobile browser; keep provider membership freshness and outbound delivery separate (2026-10-07: member search/roles, scoped missing quote, 50-to-100 chat pagination/order, 390x844 layout passed; no outbound test).

See `native-groups-20261007.md`. AI response policy, automatic replies, membership changes and inferred Task/Project associations are excluded.

## 15. Compact live workspace and chronological sort controls

- [x] Restore newest/oldest actual-message server ordering with scoped microsecond cursors; reset list scroll only on search/category/order changes.
- [x] Place desktop title/search/filter/sort in the list column and compact account/settings in the conversation column, using shared semantic primitives.
- [x] Prefer the owner's most recently paired managed account without guessing from names or deleting archived accounts; retain explicit account switching and manual older-message paging.
- [x] Complete independent regression QC, exact frozen source/pin checks and live desktop/mobile acceptance (276 frontend / 140 main backend tests, 3 immutable integration checks, real chronological paging, Live default and compact composer layout passed; no outbound acceptance claim).

See `compact-live-workspace-20261007.md`. Contact-directory UI and Google/iPhone contact authorization remain outside this slice.

## 16. Manual conversation actions, attachment sending and scoped history search

- [x] Add genuine same-conversation quoted replies and group mentions validated against captured source members; preserve unknown send outcomes and idempotency.
- [x] Add owner/account/conversation-scoped staged uploads and explicit image/video/document sending, with original bytes/type checks and cancellation/expiry handling.
- [x] Add literal message/caption/filename search plus image/video/audio/document/link filters before pagination, without a total-result cap or automatic older-history loading.
- [x] Add compact source-result navigation, quoted composer strip, actual group-member picker and single-file preview using shared semantic controls (preview has component-test proof; Chrome file-picker automation was permission-blocked).
- [x] Complete isolated PostgreSQL/HTTP/provider and frontend regressions, followed by independent QC and source-content inspection (212 backend / 576 frontend tests).
- [x] Build an isolated candidate preserving the active auth/session/notebook overlays, activate through canonical pinned startup and inspect the existing visible browser without real sends (search/filter/original-message/reply/@member passed; real delivery remains separate).
- [ ] Verify a separately authorized real quoted/mentioned/attachment send and recipient delivery; local tests and provider acceptance must not be called delivery proof.

See `conversation-actions-20261007.md`. AI replies, automatic forwarding, contact authorization, voice recording and changes to phone group membership are excluded from this first batch.

## 17. Lazy voice playback and compact source URL cards

- [x] Replace audio download-first bubbles with an explicit Play action; no audio binary retrieval before the click, scoped cancellation and real playback/error controls (44 focused audio tests; live provider/codec proof separate).
- [x] Add a compact card for the first actual safe URL, preserving literal source text and avoiding remote tracking loads or fabricated metadata.
- [x] Verify pinned provider/local schema metadata availability; rich website titles, summaries and thumbnails are not persisted and are not claimed by source cards.
- [x] Complete audio/link/media regressions and independent QC, then coordinate one frontend activation with the parallel RiverChat deployment owner (29 suites / 628 regressions passed; unchanged four source hashes; independent artifact dependency/Notebook/auth/session compatibility QC passed; canonical paired pins and served asset hashes verified on 2026-10-07).
- [x] Verify actual browser load, URL card and on-demand audio behavior; preserve explicit distinctions from codec/audible acceptance (actual captured Facebook source cards; click-bound media POST 200 then binary GET 200; three native audio resources decoded and reached their actual 21.6865s / 9.5865s / 7.9465s ends without media errors, including one retrieval with receiving enabled; Notebook loaded with categories and Active/Archived; speaker/acoustic acceptance is not claimed).

See `voice-links-20261007.md`. Recording, AI transcription, external webpage scraping and outgoing test messages are excluded.

## 18. Complete all approved communication features

The human resumed and expanded construction to all unfinished features on 2026-10-07. The exclusions in historical slices describe those releases, not this new completion scope. See `completion-20261007.md`.

Evidence classification updated 2026-10-08: see `acceptance-audit-20261008.md`.
Unchecked top-level completion gates below include runtime/live proof, not
absence of source implementation. The historical v3 activation does not
activate the later frozen compact update or forwarding preview-version repair.
Both source fixes need a coherent activation and live acceptance; the
owner-owned Loading investigation remains an independent release gate.

- [ ] Complete confirmed text/image/document forwarding with scoped durable acknowledgement and uncertain-result handling.
  - [x] Trace source recipient picker, final confirmation, HTTP/service/provider, exact source and uncertain-attempt paths; prior source tests recorded.
  - [x] Bind final confirmation to authoritative preview version and independently verify preview-to-POST mutation rejection with zero provider dispatch; backend 83 pass/10 skipped followed by isolated PG 30 pass including those 10; final frontend 130 pass and independent P1/P2 source QC closed. Checkpoints overlap, not a total; source-freeze-final.json, not activation.
  - [ ] Verify actual self-created text/image/document forwarding after coherent deployment and exact self-chat identity verification.
- [ ] Deferred by product decision (2026-10-08): WhatsApp message handoff to AI or Task is out of scope until section boundaries, direction, and multi-message context are defined. Do not ship selection UI, a handoff endpoint, AI composer writes, Task lookup, or Task relationship changes.
- [x] Remove the WhatsApp account/chat/message agent-query tools and their runtime registration. Keep AI access limited to explicitly opted-in daily summaries and account-enabled, user-triggered transcription; do not add message-selection handoff.
- [x] Keep daily summaries opt-in at account level and require separate per-conversation selection. New accounts and conversations default off; only selected owner/account/chat rows enter the summary snapshot, and an empty selection returns without a model call (isolated PostgreSQL preferences/summary suites: 29/29 passed).
- [x] Keep on-demand transcription, but gate its button by an explicit per-account setting. New accounts default off; existing accounts without the field migrate to off; playback/transcription remains user-triggered (focused client tests: 113/113 passed).
- [ ] Complete voice record/stop/preview/cancel/confirm and verified audio upload/send; retain explicit-send-only policy.
  - [x] Trace click-only mic, local preview/cancel/staging and separate Send path with codec/encoder validation; existing source tests recorded.
  - [ ] Obtain separate actual microphone authority and verify real recording plus approved recipient receipt; do not open mic automatically.
- [ ] Verify actual configured STT under separate authority; do not invent a transcript or treat an absent configuration as success.
- [ ] Complete durable unread/read-position and pin controls across server paging and reloads; no invented phone read receipts.
  - [x] Inspect durable owner/account/chat scope, monotonic exact visible-source markers and pinned/timestamp cursor ordering in source.
  - [ ] Verify persistence across actual reload, new reception and full paging after deployment; these are application read positions, not phone receipts.
- [ ] Complete sender/date/type/filename search UI and source/server scope checks (focused UI/provider regression: 17/17 pass plus 3 isolated New York DST probes; visible acceptance pending).
  - [x] Record bounded v3 visible type/sender/date UI checks and current server-before-pagination filters; preserve historical source test evidence.
  - [x] Apply type, text, sender and local-date drafts together only on explicit Search; add one-action reset for all filters. Focused UI/provider suites pass 17/17, with 3 isolated DST probes.
  - [x] Re-run the complete WhatsApp client component folder after the filter fix: 31 suites / 612 tests pass (source regression only, 2026-10-09).
  - [ ] Complete combined-filter/reset/paging and desktop/mobile regression for the new served candidate.
- [ ] Compact native voice controls and audio bubble without losing playback/download/cleanup behavior.
  - [x] Freeze compact Media/Message source and tests; Main 131/130/231 checkpoints separately pass, scoped lint/format/hash checks pass and independent static QC completed.
  - [ ] Deploy the frozen update through the sole owner and verify narrow/mobile lazy click/play/pause/retirement; older v3 player is not acceptance of this patch.
- [ ] Diagnose and correct the reproduced Loading failure; instrumented browser acceptance required and global owner coordination retained.
  - [x] Preserve historical normal-control traces and route cold-refresh/wrong-conversation investigation to the sole deployment owner.
  - [ ] Verify traced root fix with repeated actual refresh/navigation; source review or readiness alone is insufficient.
- [ ] Perform independent integrated QC and scoped regression tests; build/activate a paired candidate only through the unique canonical deployment owner.
  - [x] Record historical v3 paired activation separately from source-only compact QC; retain immutable manifests and failed invocation evidence.
  - [ ] Obtain new coherent candidate including accepted compact and preview-version fixes; no independent pin/service/build changes by this window.
- [ ] Verify visible desktop/mobile and authorized reply/attachment/forward/recorded-audio delivery; no unapproved third-party test sends.
  - [x] Retain human authority for clearly labelled self-chat text/reply/own-test-forward/test-attachment acceptance after unified deployment.
  - [ ] Verify actual self-send provider contract and authoritative self-chat identity; no browser lease or send execution yet.
- [ ] Audit every requirement above against current source, runtime and acceptance evidence before marking this extension complete.
  - [x] Publish dated eight-requirement source/runtime/acceptance audit and new independent P1 finding.
  - [ ] Close every required acceptance gap before checking this overall completion gate.
