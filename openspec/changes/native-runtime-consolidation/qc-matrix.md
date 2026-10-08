# Native runtime consolidation: strict QC coverage ledger

Date: 2026-10-08. Status: **UNVERIFIED / NOT AN ACCEPTANCE PASS**.

This document defines required coverage against inspected executable source and
existing test definitions. No browser, test suite, build, restart, database write,
role grant, outbound message, or deployment was performed to prepare this ledger.
Test-file existence, previously reported test results, an image build, module
resolution, database counts, and health HTTP 200 are not live acceptance.

Implementation labels describe source only: **Implemented** means an executable
route/module exists; **Conditional** means configuration or service dependencies
control activation; **Partial** means an identified boundary is missing;
**Unimplemented** means no production implementation/binding was identified in
the inspected callers. Every result below remains **UNVERIFIED**.

## Execution and evidence rules

- U = focused unit/component test; I = integration with real isolated storage and
  a controlled service/transport; M = visible, user-controllable manual check.
  All listed checks are required unless explicitly marked conditional.
- Existing test files are candidates to inspect/run later, not asserted coverage
  passes. Add missing assertions rather than assuming a filename proves them.
- Record release source revision, immutable API/admin image digests, paired
  frontend asset hash, configuration names without values, browser/device,
  test identity aliases, expected role matrix, timestamp, request status,
  sanitized evidence location, actual result and defect reference for each ID.
- Runtime owners must authorize the later cutover/restart/storage tests. Outbound
  work/SOP writes, WhatsApp sends, pairing, grants, schedules and AI execution
  require separate explicit authorization and designated test targets. This
  ledger is not that authorization. Do not blanket-enable USER permissions.
- Use isolated test fixtures for destructive, cancellation, failure injection
  and crash scenarios. Retained production data must not become test fixtures.
- Record failures as failures. A missing dependency, empty response, denial or
  pending operation is not successful acceptance. Never substitute fabricated
  counts, aliases, identities, timestamps or approval evidence.

## 1. Native startup, retained data, restart and sessions

Source anchors: `infrastructure/runtime/compose.yaml`, `nginx.conf`,
`compose.test.cjs`, `README.md`; `Dockerfile`; `package.json`;
`api/server/index.js`; `api/server/services/leaf.js`;
`packages/api/src/credentials.ts`; `packages/api/src/leaf/login/runtime.ts`;
`packages/api/src/leaf/login/bridge.ts`; `start-leaf-chat.ps1`.
The target Compose exists, but preparation is not proof of active cutover.

| ID | Implementation and exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| RT-01 | Implemented target contract. One ordinary `api/server/index.js` API, paired frontend gateway and admin target; published 33080/33090/3050 reach that API. No resolver preload, host API bridge, `.codex-temp` dependency, foreign-project credential read, or second writer. Inventory default npm/Compose/PowerShell/scheduled-task callers, not merely container names. | U: `infrastructure/runtime/compose.test.cjs`. I: inspect release process/module paths and mount ownership after authorized activation. M: all three user-facing surfaces identify the same release. | UNVERIFIED |
| RT-02 | Conditional private configuration. Missing key, DSN, tenant, existing bind directory, volume or executable digest must fail before admitting requests. Existing JWT/refresh/credential/LEAF-session/admin keys must retain identity; never generate replacements as a migration shortcut. Check cookie origin, HTTPS/SameSite and admin/API compatibility. | U: `packages/api/src/credentials.spec.ts`, `leaf/login/runtime.spec.ts`, `readiness.spec.ts`. I: isolated missing-input cases and retained encrypted record/session readability; do not print configuration values. | UNVERIFIED |
| RT-03 | Partial migration lifecycle. Preserve PG `leaf_app_g1b2_v2_20260929`, tenant `leaf-g1b2-v2-20260929`, retained Mongo database and volumes. Verify a restored snapshot, indexes, FK/unique constraints, owner mappings and all required tenants before writer handoff. No empty replacement volume or concurrent mount by two DB writers. | I: isolated restore/count/schema/hash comparison and rollback rehearsal; candidate `leaf/foundation/postgres.spec.ts`, `leaf/login/postgres.spec.ts`, `leaf/work/postgres.spec.ts`, WhatsApp Postgres suites. M: retained history/notes/To-Do/WA continuity. | UNVERIFIED |
| RT-04 | Implemented startup bootstrap: bridge/foundation -> drafts -> conversations -> composer -> work store; WhatsApp store -> summary -> uploads -> worker/recovery, with connection registry bootstrap. Journal 1-3 alone does not prove all modules migrated. Inspect work backfills/constraint changes and WA `preferences.daily_summary_enabled` explicitly. | I: migration from an isolated old-schema snapshot, repeated bootstrap, competing bootstraps and mid-migration failure; assert rollback and readiness failure. Source: `leaf/foundation/migration.ts`, `leaf/login/bridge.ts`, `leaf/work/store.ts:749`, `leaf/whatsapp/store.ts:380`. | UNVERIFIED |
| RT-05 | Conditional recovery. Authorized stop/start, API crash and DB disconnect must retire old owned receivers, release leases, avoid duplicate workers, recover intended connections and preserve data. `/health`, `/readyz`, `/api/auth/leaf/readyz` must distinguish listener readiness, LEAF bootstrap and schedule readiness. Repeat functional checks after recovery. | U: runtime/readiness/fencing suites. I/M: sole-stack stop/start and bounded failure recovery under approved maintenance; record owned PIDs, leases, errors and unchanged storage, not just HTTP 200. | UNVERIFIED |
| SS-01 | Implemented LEAF/native session bridge. `/api/auth/leaf/login`, `/context`, `/conversation/:conversationId`, `/logout`, plus `/api/auth/refresh` and native logout must preserve the expected user, tenant and group across reload. Expired/revoked/mismatched sessions fail; no hidden account lookup fallback. | U/I: `leaf/login/http.spec.ts`, `mixed.spec.ts`, `guards.spec.ts`, `admission.spec.ts`, `fencing.spec.ts`, `history.spec.ts`; `api/server/routes/admin/auth.refresh.test.js`. M: login -> hard reload -> chat A/B -> logout -> back/reload, then restart continuity. | UNVERIFIED |
| SS-02 | Implemented admin routes, conditional login strategy/grants. Verify `/api/admin/verify` and `/api/admin/roles` with the intended existing admin account, and deny a normal account. An email-login flag or JWT is not proof of `ACCESS_ADMIN`, `READ_ROLES`, `MANAGE_ROLES`. Unconfigured OpenID must remain explicit, not a login loop. | U/I: inspected `api/server/routes/admin/auth.js`, `admin/roles.js`, `packages/api/src/admin/roles.ts`; existing admin/auth/roles tests. M: paired admin login/read/revocation with approved fixtures only. | UNVERIFIED |

## 2. Server permission and approval boundaries

Source anchors: `packages/api/src/leaf/features/permissions.ts`, `README.md`,
`packages/api/src/leaf/login/runtime.ts:552`,
`api/server/routes/todos.js`, `notebook.js`,
`packages/api/src/agents/initialize.ts:1165`,
`packages/api/src/notebook/tools.ts`, `packages/api/src/leaf/mcp/tools.ts`.

| ID | Implementation and exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| PG-01 | Implemented server role gate for eight LEAF blocks. For each active module, deny missing `USE` or action, absent blocks, malformed truthy strings, missing role, role-fetch failure and forged body permissions. No ADMIN bypass. Calendar/Email remain denied even if stored flags are true. | U: `leaf/features/permissions.spec.ts`, `http.spec.ts`, `runtime.spec.ts`. I: real route with service spies and isolated role persistence; assert 403 for denied bits, 503 for unavailable role lookup, zero business-service calls. | UNVERIFIED |
| PG-02 | Implemented method/action mapping. GET/HEAD READ; ordinary POST CREATE; PUT/PATCH UPDATE; DELETE DELETE. POST read/search/preview and WA media require READ; connect/disconnect/sync/session/start UPDATE; WA connections/send/uploads/summaries CREATE. WA contact reads also require CONTACTS READ. Captured WO payloads also require TASKS READ. | U/I: gate classifier and mounted-route tests. Test each exceptional route independently; an HTTP method-only test is insufficient. Never reinterpret existing facility bookings as planned Calendar. | UNVERIFIED |
| PG-03 | Implemented per-request role lookup. Concurrent checks share the lookup, but a later request/changed principal must not reuse a prior grant. Existing LEAF identity, group, owner and Access Right checks still run for enabled roles. User-document changes require auth-user cache invalidation. | U: tests named `loads the role once...`, `does not reuse enabled permissions...`, `an enabled role still hits the existing conversation group check...` in feature suites. I/M: approved fixture role switch plus cached session; direct URL, HTTP replay, AI ToolPort and remote tool cannot bypass denial. | UNVERIFIED |
| PG-04 | Implemented native gate; legacy-bundle deployment failure remains possible. Notebook/To-Do wrappers return 503 when gate exports are missing, after JWT auth. Prove the native image supplies the actual gate/handlers and does not combine current wrappers with old artifacts. | U: actual wrapper tests in `leaf/features/http.spec.ts`. I: authenticated requests on paired native release; anonymous 401 cannot establish gate deployment. | UNVERIFIED |
| PG-05 | Partial whole-agent coverage. Server-owned LEAF ToolPorts and checked-in PMS catalog are classified; arbitrary configured MCP servers/custom actions/generic tools are not universally classified by this gate. Notebook injection is primary-LEAF-agent only. | U: unknown-tool default-deny and actual PMS catalog coverage in feature suites; `agents/__tests__/initialize.test.ts`. I: enumerate configured tools at execution boundary; equivalent operations under other names must be reviewed. Missing generic policy blocks any universal permission claim. | UNVERIFIED |
| PG-06 | Conditional official remote-write approval. `initialize.ts:1188` requires enabled approval policy covering remote write names on the primary agent chat route; `leaf/login/runtime.ts:407` rejects mutations without that binding. Test reject/approve/abort/retry and final ownership recheck; subagents must not inherit human callbacks. | U/I: `leaf/mcp/tools.spec.ts`, feature runtime and agent initialization tests with controlled transport; denied/cancelled operations make zero remote writes. M: approved test target only; no duplicated approval or success before confirmed tool result. | UNVERIFIED |

## 3. Frontend navigation, chat reload and <=500 ms feedback

Executable navigation: `client/src/routes/index.tsx` registers `/c/:conversationId`,
`/tasks`, `/tasks/:groupId/:taskId`, `/tasks/:groupId/work-orders/:workOrderId`,
`/work-orders`, `/work-orders/:groupId/:workOrderId`, `/notebook`, `/todos`,
`/contacts`, `/whatsapp`; Calendar/Email are planned surfaces, not active modules.

**Performance contract:** for every sampled interaction, first visible, correctly
scoped feedback must appear within **500 ms** of the input event. Loading/skeleton
feedback qualifies; stale A content under selected B, silent waiting, or only a
network request does not. This is not a 500 ms model response, sync completion or
external API SLA. Record each sample and maximum; a passing average/p95 cannot
hide a sample over 500 ms. The threshold is unmeasured, not an existing pass.

| ID | Exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| UI-01 | Open every registered module from sidebar and direct URL, navigate back/forward, reload on a deep link, and return to the exact prior chat. Permission denial must be visible without redirect loops or briefly exposing content. | U: `FeatureAccess.spec.tsx`, `WorkPanel.lifecycle.spec.tsx`, `TasksWorkspace.spec.tsx`, `WorkOrders/workspace.spec.tsx`, route readiness tests. M: desktop and narrow/mobile layout, cold and warm caches. | UNVERIFIED |
| UI-02 | Refresh chat A, select B while A history/models are pending, then return A; settle requests out of order. Messages, composer, task links, scroll position and errors remain attached to their owning conversation. Logout retires pending results. | U: `client/src/routes/__tests__/ChatRoute.readiness.spec.tsx` tests at 383/425/456/488/500/524; `client/src/data-provider/Leaf/lifecycle.spec.ts`. I/M: actual reload and throttled response ordering with sanitized conversation aliases. | UNVERIFIED |
| UI-03 | Measure A->B, B->A, module->chat, group/account switch, sync, note save and WA search/send pending feedback. At least 20 interactions per scenario in warm and cold/slow-network conditions; report input-event-to-painted-feedback timings and no stale-context paint. | U: timing/retirement assertions with controlled clocks where absent. M: visible frame capture or browser performance recording after separate authorization; each observed sample <=500 ms. Trace input time, selected identity, first feedback frame and completion separately. | UNVERIFIED |
| UI-04 | Repeated click, offline, 401/403/409/503 and delayed response produce stable status/retry UI, not duplicate submission or fabricated success. Account-specific pending send/sync feedback cannot follow a WA account switch. | U: WA `navigation.spec.tsx`, `Composer.qc.spec.tsx`, `workspace-default.spec.tsx`; Leaf `sync.contention.spec.tsx`, `session.spec.ts`. M: recover network and retry without losing input or creating duplicates. | UNVERIFIED |

## 4. Tasks, Subtasks, Work Orders, links and source time

Mounted base: `/api/auth/leaf`. Inspect `leaf/login/http.ts` for `/work/tasks`,
`/work/tasks/:groupId/:taskId`, `/work/sync/runs`, `/work/sync`, `/work/capture`,
`/work/sync/captured-orders`, `/work/orders/:groupId/:workOrderId` and `/references`,
task conversation lookup and `/work/conversations/:conversationId/links` CRUD.
Official WO CRUD/assignees mount at `/work-orders` through `leaf/workorders/http.ts`.
Captured references and official full Work Orders are different contracts.

| ID | Implementation and exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| WK-01 | Implemented captured Task sync. Compare authorized official source IDs/fields against persisted capture pages; test multiple pages, duplicates, empty source, partial failures, overflow and retry. Distinguish source inventory from captured count and attempt/sync-run count. | U/I: `leaf/work/service.spec.ts`, `client.spec.ts`, `payload.spec.ts`, `postgres.spec.ts`; test `rejects Group synchronization when the official PMS list has no Group scope`. M: capture/sync status and pagination without silent truncation. | UNVERIFIED |
| WK-02 | Implemented Subtask rows with explicit completeness. Preserve source order, parent identity, zero/unknown WO references, captured-at/source time and completeness flags; unknown/legacy captures cannot be labeled complete. | U/I: `leaf/work/postgres.spec.ts` tests at 1066/1440/1476/1540; `client/src/components/Leaf/TaskSubtasks.spec.tsx:66,105,140`. M: exact Subtask->WO links, duplicate WO references across separate Subtasks, no lost relationship. | UNVERIFIED |
| WK-03 | Implemented versioned captures and concurrency fencing. Latest source read wins; identical refreshes do not manufacture revisions. Interrupted group sync retains explicit partial/failed/expired-run state and recoverable checkpoints. | I: `leaf/work/postgres.spec.ts` tests at 865/996/1035; `leaf/work/store.spec.ts`. M: inspect source vs captured timestamps/timezone labels and refresh ordering; do not invent unavailable upstream last-modified time. | UNVERIFIED |
| WK-04 | Partial complete Group WO inventory. Captured-order sync backfills saved Task references only, not all Group WOs. Official WO list/detail/create/update/assignees exist separately; their availability depends on the published upstream contract. | U/I: `leaf/work/service.spec.ts:199,232`, `leaf/workorders/service.spec.ts`, `http.spec.ts`, `work/work-order-mcp-reader.spec.ts`. M: captured reference and official detail navigate to the same exact Group/WO, with origin/completeness labels. Full-group completeness remains unsupported by backfill alone. | UNVERIFIED |
| WK-05 | Implemented explicit Task/chat links. Linking/unlinking must preserve source capture, isolate tenant/native-user/LEAF-user/Group/Task, handle revision/race/duplicate checks, and page reverse links beyond first page. | I: `leaf/work/postgres.spec.ts:1155,1292`; `leaf/login/composer.acceptance.spec.ts`. U/M: `WorkPanel.spec.tsx`, `TaskDetail.spec.tsx`, `WorkOrders/catalog.spec.tsx`; reload a linked chat and return to its exact source item. | UNVERIFIED |
| WK-06 | Conditional official writes. Create/update/assignment obey independent action bits, approval and upstream ownership; reject revoked permission after a prepared form/tool call. Do not infer read-back success from HTTP transport success or an uncertain write outcome. | U: `WorkOrders/workspace.spec.tsx:190,209,218,244`; backend WO and remote tool tests. I/M: designated non-production target only, including uncertain timeout/idempotent retry. | UNVERIFIED |

## 5. Notebook, Daily Log and To-Do / AI approval

| ID | Implementation and exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| NT-01 | Implemented `/api/notebook` GET/POST/PATCH/DELETE and `/categories`. Validate owner, kind/category limits, revision conflicts, archived records, pagination and permission per operation. Saved link must open the exact note after reload. | U/I: `packages/api/src/notebook/handlers.spec.ts`, `organization.spec.ts`; U/M: `Notebook.spec.tsx`, `NotebookCategories.spec.tsx`, `NotebookSavedLink.spec.tsx`. | UNVERIFIED |
| NT-02 | Implemented primary-LEAF tools `leaf_save_note` and `leaf_search_notes`. An explicit user save instruction should not cause redundant approvals; no instruction must not trigger unsolicited saving. Tool failure/denial cannot emit a saved-note claim. Search is owner-scoped, bounded, and treats note content as data, not authority. | U/I: `notebook/tools.spec.ts`, `leaf/features/runtime.spec.ts:209,223`; `agents/initialize.ts:1165`. M: explicit save, ordinary discussion, denied save, malicious note content and successful exact saved link. Consent is described in the tool prompt, not a standalone server consent-token gate; generic approval interaction is unverified. | UNVERIFIED |
| NT-03 | Implemented HTTP Daily Log generation: POST `/api/notebook/daily`. Verify actual source quotes/hashes/revisions, timezone/day boundaries, tenant/owner exclusions, assistant attribution, empty-day no-write, concurrent uniqueness, replay and overflow failure. | I: `notebook/daily.spec.ts:81,122,132,163,218,297,318,329,337`; `generate.spec.ts`. M: generated log vs authorized source, immutable provenance, refresh/retry without duplicate or invented entry. | UNVERIFIED |
| NT-04 | Unimplemented in inspected Notebook tool registration: dedicated AI Daily Log generation tool and automatic Daily Log scheduling. Only save/search tools are registered there. HTTP generation is not proof of conversational or scheduled generation. | U: define registration/authorization tests if added. I/M: blocked until executable binding exists and explicit approval policy is specified; do not relabel a normal saved note as a generated daily journal. | UNVERIFIED |
| TD-01 | Implemented `/api/todos` GET/POST/PATCH only. Validate owner, title/purpose/time/timezone, pagination, optimistic revision, running-edit rejection, completion/reopen and persistence after reload. DELETE route is not present in this wrapper. | U/I: `packages/api/src/todo/handlers.spec.ts`, feature HTTP tests; U/M: `client/src/components/Leaf/Todos.spec.tsx`. CRUD-delete expectations are a feature gap, not an omitted successful test. | UNVERIFIED |
| TD-02 | Partial reminder machinery. `todo/wake.ts` prepares/guards deliveries, but inspected production callers do not bind a `TodoWakeSource`, publisher, dispatch hook or completion writer. No native To-Do AI create/update tool was identified in inspected primary LEAF tool registration. A stored `nextWakeAt` is not a working reminder. | U/I: `todo/wake.spec.ts`, `wake.integration.spec.ts:89,110,134`; `todo/wake.integration.md`. Future required checks: cancellation/reschedule vs admission, publication crash gap, exactly one occurrence, tenant/action/agent binding and completion reconciliation. Activation blocked. | UNVERIFIED |

## 6. Contacts and WhatsApp

WhatsApp mounts at `/api/auth/leaf/whatsapp`; Contacts at `/api/auth/leaf/contacts`.
Source: `leaf/whatsapp/runtime.ts`, `http.ts`, `connectionHttp.ts`, `sendHttp.ts`,
`mediaHttp.ts`, `uploadHttp.ts`, `summaryHttp.ts`; `leaf/contacts/http.ts`, `runtime.ts`.

| ID | Implementation and exact check | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| CT-01 | Implemented local contact resolution/interactions and conditional community directory ports. Reads/resolution preserve canonical account binding, tenant/owner, JID/phone identity, scope transaction and session recheck. Ambiguous/unmapped contacts cannot be assigned a resident/unit by guess. | U/I: `leaf/contacts/http.spec.ts`, `runtime.spec.ts`, `scope-transaction.spec.ts`, `servicePostgres.spec.ts`, `community.spec.ts`; frontend `Contacts/Page.spec.tsx`, `References.spec.tsx`, `communityContacts.spec.tsx`. M: exact contact->WA chat and authorized Task/WO reference links. | UNVERIFIED |
| WA-01 | Conditional connections: POST `/connections`, GET account `/connection`, POST `/connect` and `/disconnect`. Preserve existing account/owner IDs and both repo-temp/user-profile stores during Windows->Linux migration; validate executable digest, SQLite/store integrity, canonical refs and exclusive locking. Existing account auth flags are not live connectivity proof. | U/I: `leaf/whatsapp/connection.spec.ts`, `connectionPostgres.spec.ts`, `bindings.spec.ts`, `session-fence.spec.ts`; M: approved sole-writer reconnect/restart, no unsolicited re-pairing. | UNVERIFIED |
| WA-02 | Conditional receive/sync: account `/sync`, chat/message paging and preferred/search views. Verify authorized incoming marker, deduplication, cursor continuity, chronological/microsecond ordering, account isolation, unread/read position and restart recovery. Counts do not prove complete provider history. | I: WhatsApp `postgres.spec.ts`, `chronologicalSortPostgres.spec.ts`, `recentSortingPostgres.spec.ts`, `messageSearchPostgres.spec.ts`, `preferencesPostgres.spec.ts`; U/M: `live.spec.tsx`, `ReadPosition.qc.spec.tsx`, `recent-ordering.spec.tsx`. | UNVERIFIED |
| WA-03 | Conditional manual send/forward: GET account `/forward-preview`, POST `/send`, GET `/sends/:clientRequestId`. Recheck role/owner/binding at dispatch; validate destination/group, quoting/mentions, immutable preview, idempotency, cancellation and uncertain provider outcome. Provider sent != delivered/read. | U/I: `sendProvider.spec.ts`, `sendPostgres.spec.ts`, `forwardHttp.qc.spec.ts`, `forwardConnection.qc.spec.ts`; U/M: `Composer.qc.spec.tsx`, `Forward.spec.tsx`, `send.spec.tsx`. Outbound M/I blocked until explicit recipient/marker authorization. | UNVERIFIED |
| WA-04 | Conditional media/upload: message `/media` GET/POST, account `/uploads` POST and upload DELETE. Verify content/type/size, traversal/symlink/foreign paths, owner boundaries, range/audio behavior, recording cancellation, grouped photos, preview/download and restored real files. A DB path is not file existence or playable media proof. | U/I: `mediaHttp.spec.ts`, `media.spec.ts`, `uploads.spec.ts`, `uploadPostgres.spec.ts`; U/M: `Media.audio.spec.tsx`, `Media.auto.spec.tsx`, `Record.spec.tsx`, `PhotoAlbum.spec.tsx`, `QuoteImageDialog.spec.tsx`. | UNVERIFIED |
| WA-05 | Conditional owned transcription: POST `/api/files/speech/whatsapp/:accountId/stt` authorizes before audio upload/STT, requires WHATSAPP READ and existing account opt-in/owner checks. General `/api/files/speech/stt` is a separate route and must not impersonate owned-account authorization. Preserve account-default-off STT policy. Current files-route catch defaults to 503 and does not map `LEAF_FEATURE_DENIED` to its declared 403: status propagation is a concrete source gap, not an accepted denial result. | U/I: `api/server/routes/files/index.limiters.test.js`, feature runtime transcription tests, `leaf/whatsapp/voice.spec.ts`; U/M: `Transcribe.qc.spec.tsx`. Verify disabled/foreign/revoked account never calls STT or admits upload, and role denial returns the intended 403 through the actual files wrapper. | UNVERIFIED |
| WA-06 | Implemented summary source with conditional model/worker. Account summary settings plus per-chat opt-in must stay distinct from STT; no auto-enablement. Preserve scope, timezone/22:00 boundary, revisions, locking, retries, quote provenance and empty-day behavior. | U/I: `summaryPostgres.spec.ts`, `summaryModel.spec.ts`, `summaryWorker.ts` checks, `preferencesPostgres.spec.ts`; M: approved opt-in/model request only. Known prior DB catalog missing `preferences.daily_summary_enabled` blocks source-aligned activation until migration is verified. | UNVERIFIED |

## 7. Skills, SOP/MCP, memory, subagents and scheduled long tasks

| ID | Implementation boundary and required checks | U / I / M and evidence candidates | Result |
| --- | --- | --- | --- |
| AI-01 | Conditional Skills. `/api/skills` CRUD/files and deployment-directory skill loading exist; agent initialization conditionally installs reading/authoring tools. Verify capability, owner/tenant/shared grants, always-apply dedup, import/path limits, binary handling, denied edit and exact runtime mount. Skill text cannot grant upstream authority. | U/I: `skills/__tests__/deployment.test.ts`, `path.test.ts`, `skillStates.test.ts`, `agents/__tests__/skills.test.ts`; routes `skills.tenant.test.js`, `admin/skills.test.js`. M: select/activate/read a designated existing skill and demonstrate intended routing without unsolicited writes. | UNVERIFIED |
| AI-02 | Conditional SOP/PMS MCP routing. Checked-in catalog is mapped to `leaf_pms_*` / `leaf_sop_*`; work and SOP transports, token presence, official schema, exact Group/resource authority and read/write classification must agree. No remote PMS SQL or alternate guessed endpoint. Unknown outcome cannot be reframed as success. | U/I: `leaf/mcp/tools.spec.ts`, `leaf/features/permissions.spec.ts`, work client/readers; controlled endpoint failure and unknown-tool denial. M: authorized read query to each selected transport; mutations require separate approval. Generic custom MCP classification remains partial (PG-05). | UNVERIFIED |
| AI-03 | Conditional memory. `agents/initialize.ts:1351` installs `set_memory`/`delete_memory` only when memoryAvailable and requested capability agree. Verify permitted keys, owner/tenant, opt-out/revocation, isolation, persistence and prompt-injection boundaries. Notebook saves are not memory-tool proof. | U/I: `agents/memory.spec.ts`, `agents/__tests__/memory.test.ts`, `memory/config.spec.ts`. M: explicitly authorized memory change and later scoped retrieval; no live memory mutation in this ledger round. | UNVERIFIED |
| AI-04 | Conditional subagents. Host task store/thread routing exists; optional Redis transport reaches owning processes. Completion wakeups have production bindings in `api/server/services/Endpoints/agents/subagentThreadStore.js` and `services/Agents/triggers.js`, gated by `ENABLE_SUBAGENT_COMPLETION_WAKEUPS`. Verify child identity/thread, capability limits, no inherited human write approval, ordered/idempotent parent continuation, cancellation, owner loss and tenant-safe results. | U/I: `agents/subagentThreads.spec.ts`, `subagentTaskRouting.spec.ts`, `subagentCompletionWakeup.spec.ts`, `__tests__/graph-subagent.e2e.test.ts`; real isolated trigger/task stores for crash cases. M: explicitly authorized bounded child and parent result trace. | UNVERIFIED |
| AI-05 | Implemented but non-durable ordinary background tools. `agents/background.ts` provides `run_in_background`/`check_background_task` with capability/tool options; ordinary floating promises/results are process-local and lost on restart. Do not claim universal durable long-task recovery from this feature. | U/I: `background.spec.ts`, `handlers.background.spec.ts`; verify foreground/background opt-out, auth at poll, abort semantics and explicit lost-result behavior after restart. Durable recovery for arbitrary background tools is unimplemented here. | UNVERIFIED |
| AI-06 | Conditional generic schedules. `/api/schedules` GET/POST/PATCH/DELETE and `/:id/run` exist; `api/server/index.js:427` initializes engine, and mounted readiness gate rejects writes before ready. Redis or explicit single-process deployment policy is required by schedule service. Verify source ownership, cadence/timezone/DST, current permissions, approval expiry, idempotent fire, cancellation, retry, crash and shutdown. | U/I: `schedules/gate.spec.ts`, `service.spec.ts`, `engine.spec.ts`, `fire.spec.ts`, `cadence.spec.ts`, `attachment-hold.spec.ts`; isolated schedule/trigger storage and authorized controlled chat host. M: approved schedule occurrence and repeat restart proof. | UNVERIFIED |
| AI-07 | Partial end-to-end scheduled long-task product. Generic schedules, subagent completion continuations and process-local background tools are distinct mechanisms. To-Do->agent scheduling is unactivated (TD-02); arbitrary restart-resumable background execution is absent (AI-05). Trace actual source -> durable occurrence -> admission -> execution -> result -> notification before claiming long-task support. | I/M: blocked wherever production binding is absent; require per-mechanism crash/replay evidence, cancellation fencing and exact completion semantics. A timer, saved To-Do or queued envelope alone is insufficient. | UNVERIFIED |

## Release blockers and rollback triggers

1. Private preserved-key configuration, paired admin/API permission behavior,
   isolated restore proof, explicit old/current Mongo conflict resolution and
   sole-writer handoff are not established by this ledger.
2. Prior read-only DB inventory found a missing WA per-chat summary column, two
   canonical store path classes and five additional tenants with data. Recheck
   schema and freeze a new baseline under authorized cutover; live counts were
   changing. Do not delete either store class or other tenants.
3. Linux wacli/platform identity/media/upload migration and receiver continuity
   remain unverified; no source/owner check may be disabled to make them pass.
4. No measured <=500 ms visible-feedback evidence, browser login/reload/permission
   acceptance, native restart proof or old-launcher retirement is supplied here.
5. Missing product bindings: To-Do wake dispatch/completion and AI To-Do tools,
   dedicated AI/scheduled Daily Log generation, universal generic-tool feature
   classification, and durable arbitrary background-tool recovery. These cannot
   receive an acceptance pass without implementation or explicit scope removal.
6. Complete Group WO coverage cannot be claimed from captured-reference backfill.
   Preserve unknown/incomplete source labels and exact links/timestamps.
7. Runtime README reports dependency audit findings/PWA icon warnings; review
   reachability and offline icon behavior separately. This ledger does not repeat
   those reports as newly executed test results.
8. `api/server/routes/files/index.js:53-60` does not propagate the feature gate's
   `LEAF_FEATURE_DENIED` 403 on owned WhatsApp transcription; it falls through to
   503. A helper-only denial test does not cover this actual HTTP error mapping.

Rollback/stop-admission triggers: data/key/tenant mismatch, duplicate DB/WA writer,
foreign account/message exposure, unauthorized business-service call, missing
required migration/index, lost/corrupted store/media, stale A displayed as B,
superseded scheduled occurrence admitted, duplicated approved write, fabricated
completeness/success, or any required check failing. If the only defect is the
feedback budget, block release and diagnose; do not erase data or restart blindly.
Rollback itself needs a verified restore plan and authorized operator; do not
re-enable an old writer while the native writer still owns storage/receivers.

## Evidence register (initially empty)

For every ID above append: `ID | U/I/M | release/config aliases | scenario/input |
expected | observed | timestamp | sanitized artifact | defect | reviewer`.
No row may be marked verified without its actual evidence. A missing feature is
not N/A unless the owner explicitly removes it from scope and records that choice.

## Documentation and code-integrity disposition

- This is a documentation-only change to this file. No behavior/schema/YAML was
  changed; required synchronization targets are the runtime README/OpenSpec tasks
  and the implementation owners' migration/permission contracts after execution.
- Skills used: leaf-test-plan, leaf-doc-sync-check, code-integrity-no-fabrication.
  They require concrete validation, explicit sync blockers and no inferred pass.
- Inspected actual mounts/routes, role/tool registration, work synchronization,
  Notebook tools, To-Do handlers/wake integration, background/subagent/schedule
  callers, frontend route/history readiness and relevant test assertions.
- Search evidence: route methods/mounts, approval/registration, wake production
  callers, background durability, completeness and test definitions. No actual
  secret files or personal data were read to prepare this file.
- No fabricated data, hidden fallback, silent error handling or cosmetic failure
  wrapper was introduced or removed. Required failures remain explicit checks.
- Physical deletion: none. Tests added/updated/executed: none. Acceptance and
  live cutover decision: **BLOCKED / UNVERIFIED**, for the reasons above.
