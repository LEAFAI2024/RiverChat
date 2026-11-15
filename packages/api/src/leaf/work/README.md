# LEAF local Task and Work Order captures

## Editable assistant proposals

`leaf_prepare_work_update` prepares a structured proposal for one Task, Subtask or Work Order.
It is registered with the existing request-owned LEAF work tools; other providers and child agents
do not inherit this capability. It has no database, upload or PMS write port. Its result explicitly
sets `submitted=false` and `reviewRequired=true`; `success` confirms proposal preparation only.
The shared `workdraft.ts` contract rejects unsupported fields, invalid values and missing identities.
The chat editor reads only completed model tool results on the active conversation branch, verifies
the exact Group, kind, record and parent Task, and offers a reviewed application to the form.
The user's Save action uses the existing authorized Task/Subtask/Work Order mutation endpoint.
Applying a proposal alone does not submit. Attachments are not accepted by this proposal contract:
the live PMS update tools currently have no attachment upload/link interface.

Work Order proposals also accept `date` (start) and `due_date` in `YYYY-MM-DD` format.
An explicit empty string requests clearing that date; omitted dates stay unchanged. The editor
shows these proposed dates before applying them and sends only the changed fields on Save.
Invalid calendar dates and reversed proposed ranges are rejected. A partial date proposal is
also checked against the other existing date when saving. Task and Subtask proposals do not
accept schedule fields because their current update contracts do not support them.

Task, Subtask, and Work Order proposals may include a `comment` for the matching Remark / Comment
editor field. It remains a local draft: current PMS update contracts do not accept progress remarks,
so Save never sends it and the editor labels it as not submitted.

Task and Subtask edits use `PATCH /work/tasks/:groupId/:taskId` and
`PATCH /work/tasks/:groupId/:taskId/subtasks/:subtaskId` under `/api/auth/leaf`.
The native feature gate requires Task UPDATE. The mutation service independently refreshes
the Login Bridge online, rechecks the authenticated actor, current Group/version and PMS submit
permission, then the remote client verifies the exact source Task and Subtask parent relationship.
The general foundation scope remains read/analyze/draft only; it is not widened to grant writes.
AI mutation tools retain their existing approval gate and use this same service.

Only a source-confirmed one-row update reports `submitted=true`. Its independent shared-snapshot
refresh reuses the internal exact-ID ingestion service for the parent Task; it does not refresh
the entire Group or write caller-supplied fields into a local snapshot. A refresh failure is
reported separately with `snapshotRefreshed=false` and `snapshotRefreshError`; it must not trigger
a repeated PMS write. The internal service bootstraps the existing `work_id_push_runs/items`
tables when the source URL is configured. Public push ingestion still additionally requires the
configured bearer token; constructing the internal service does not enable the public endpoint.

An unconfirmed write returns an unknown-outcome error and disables repeat submission in the
editor, preserving its draft. Check the actual PMS record before attempting another update.
Work proposal tool outputs are never shortened for history previews, so restored proposals
cannot replace full submitted text with clipped strings.

## Service-owned Group synchronization

The formal API has a separate system-owned ingestion path in `system-sync.ts`. After schema readiness it discovers Group IDs from non-revoked LEAF memberships, then starts a due sync without any browser request or user session. A PostgreSQL advisory lock limits each tenant/Group to one active worker across API replicas. Incomplete runs are eligible for retry after 5 minutes. Each run records source totals, captured/failed counts and a failure code. The tables `work_system_tasks`, `work_system_orders`, and `work_system_sync_runs` are tenant/Group scoped and do not contain a fabricated RiverChat or LEAF user ID. The official Group-scoped Work Order list/pagination and exact full-detail reads are implemented by `LeafWorkOrderMcpReader`; sync captures those records and their source assignee payloads, then reports completeness only when source totals and local captures agree. This is an ingestion contract, not proof that a particular Group has completed a deployed sync. The service starts only when `LEAF_WORK_MCP_URL` is configured.

The official Module MCP catalog was rechecked read-only on 2026-10-19. `get_ai_tasks` requires `id_group` and supports `limit` up to 200, an opaque `cursor`, and a source snapshot/count. `get_ai_task_details` requires `id_group`; exact Task detail supports all Subtasks through `subtask_limit` up to 200 and `subtask_cursor`. `get_work_orders` supports `id_group`, exact `work_order_id`, and cursor pagination. `LeafWorkClient` and `LeafWorkOrderMcpReader` use these Group-scoped contracts and reject mismatched identities or incomplete pagination. The 2026-09-29 bounded probes recorded in older reports describe the catalog at that earlier date and are not the current tool contract.

The assistant has one general `leaf_query_local_work_sql` tool for local Task, Work Order, Subtask and Work Order assignee queries. It accepts a Group ID, requested sources (`tasks`, `work_orders`), SQLite SELECT SQL, and an optional `refresh` flag; it does not accept a user ID. Ordinary and historical queries omit `refresh` and use the local snapshot. For an explicit request for current/latest data or a count through the present (such as today or the current month), the assistant sets `refresh=true`; the server performs a full Group sync and then queries the updated local snapshot. This does not replace the local SQL query with a live-source query. The response includes `sync.refreshStatus`, `sync.freshnessStatus`, and the last successful completion time. Only `freshnessStatus=current` establishes that this refresh completed with complete coverage. If refresh fails, is partial or skipped, or coverage is not established, available local rows can still be reported only as of `sync.lastCompletedAt`, with freshness explicitly unverified. A skipped sync is not treated as success.

If the work snapshot is readable but the sync ledger cannot be read, the local SQL query still runs. The response marks `sync.syncStatusAvailable=false` and `sync.freshnessStatus=unverified`; a null timestamp in that case means “unknown,” not “never synced.”

`subtasks` is available only when `tasks` is authorized; `work_order_assignees(work_order_id,group_id,name,is_current_user)` is available only when `work_orders` and the official PMS `ASSIGN_USER` read right are both authorized. The server first checks the caller's conversation Group, LEAF Group PMS read scope, and the local role READ permission for every requested source (`LEAF_TASKS` and/or `LEAF_WORK_ORDERS`). It then exports only active records from the matching tenant and Group, verifies stored payload hashes and source identities, and runs the SQL against a one-request in-memory SQLite copy in a bounded worker. `is_current_user` is computed from the server-verified bridge session's LEAF user ID, never from chat text, a frontend field, or model tool input. The SQL table does not expose source user IDs: coworker queries can use names within the authorized Group, but ambiguous names must not be treated as one confirmed person. It never gives AI a connection to the main PostgreSQL database. SQLite authorizer disallows writes, attachment, schema access and non-approved functions; results are capped at 100 rows/512 KiB and an explicit `truncated` flag. A timed-out worker is terminated. The SQL execution does not access the live PMS; the optional refresh is performed separately by the server-owned ingestion service. Ingestion itself never grants a user UPDATE permission.

For a detail/list response to offer selectable chat labels, SQL must return `leaf_ref_kind` (`task`, `subtask`, or `work_order`) and `leaf_ref_id` for each result row. Subtasks also need `leaf_ref_task_id`. For example, `SELECT 'task' AS leaf_ref_kind, id AS leaf_ref_id, title FROM tasks WHERE title LIKE '%leak%'`. This is still the same general SQL tool, not a separate lookup. The server resolves each proposed ID against the authorized, Group-scoped snapshot and sends only verified metadata as `selectableReferences`; the browser never turns free-form AI prose or unverified IDs into selectable labels. A valid ID alone does not prove an asserted relationship in arbitrary SQL columns, so relationship claims still require a correct join and source evidence. Selecting a label only adds it to the composer; it does not navigate or send an external message.

Both SQL work tables expose a positive source `house_id`; Work Orders also expose a positive `subtask_id` link. Source zero IDs are converted to SQL NULL because zero is not a relationship. The `subtasks` table links to its parent Task and can link to a Work Order ID. A known House ID can therefore identify matching local Tasks, and Task → Subtask → Work Order can be joined without parsing every source JSON field. Do not assume every Work Order has a direct House link: in the inspected Group 764 snapshot on 16 October 2026, all 119 active Work Orders have source `id_house=0`, while 109 have positive Subtask IDs and 108 match a currently stored Task/Subtask/Order triple. One Work Order's referenced Subtask is absent from the current Task inventory. These IDs do not prove that every matching resident, contact, Unit label or House inventory is captured: there is currently no complete local House directory or verified total, and neither the live bounded House response nor a work-record count should be presented as a full community House count.

When both sources are authorized and exported, the SQL result includes `workOrderSubtaskLinks` (`referenced`, `verified`, `unmatched`). `verified` requires the Subtask ID to be unique in the snapshot and both the Work Order's Subtask ID and the Subtask's Work Order ID to agree; `unmatched` is not silently treated as a relationship. With only one source authorized, the field is NULL because cross-source link verification cannot be done.

Current Access Right and local role permissions map to broad work sources and Group membership, not to business `id_category` values inside PMS payloads. There is no verified category-ID-to-Access-Right mapping; do not claim per-category enforcement. If finer category restrictions are introduced, establish that mapping and filter exported records before adding the capability. Do not treat previously stored Work Order or assignee snapshots as current when a Work Order source read has not been verified. `sourceCompleteness: complete` requires current source totals to match active local Task and full Work Order counts, including assignment payloads for every active order. A partial or failed run retains earlier data but reports `not_established`; older data must not be described as current. The older UI and related-work endpoints still use account-scoped captures; they are not silently relabeled as Group-complete. Group discovery is limited to Groups in the non-revoked membership cache. On cooperative shutdown the scheduler stops new work, waits for the current bounded source call, records the interrupted run as failed, then releases its advisory lock before the database pool closes.

This code and its unit tests do not prove a deployed backfill. Confirm an actual `work_system_sync_runs` row for the Group, compare source totals with captured counts, inspect `work_system_sync_failures`, and test the authorized assistant response before calling synchronization complete.

The active `leaf-task-workspace` OpenSpec records a Group-scoped Task/Subtask registry through the signed Work Read bridge; its Work Order section predates the separately verified official PMS MCP list, pagination, and exact-detail contract. The current source evidence and request/response contract are documented in `packages/api/src/leaf/workorders/README.md` and exercised by `work-order-mcp-reader.spec.ts`. The reader validates Group and Work Order identity and rejects malformed or mismatched records; it does not infer completeness from an exact detail response alone.

`POST /api/auth/leaf/work/sync` takes an authorized `{ "groupId": "764" }` and responds `202` with `runId` and `status: running` after creating the ledger row. The worker captures source Task/Subtask payloads and their exact `id_work_order` values, pages through the Group's Work Orders, then captures verified exact detail and assignee source payloads. Poll `/work/sync/runs?groupId=764` for the final status and counts. The worker is not durable across an API process crash; an abandoned `running` ledger row is marked failed on the next start after 30 minutes. A sync has not been deployed or run merely because unit tests pass.

`POST /api/auth/leaf/work/capture` refreshes caller-supplied exact Task IDs in the same authorized Group; it does not discover other Tasks. `POST /api/auth/leaf/work/sync/captured-orders` uses the configured exact-detail reader only for Work Order IDs already referenced by that account's captured Tasks/Subtasks; it does not discover the Group's full Work Order inventory. An ID-only Subtask reference is never stored or returned as a Work Order snapshot. Authorization loss aborts the run; unavailable source rows and incomplete payloads cannot be stored as verified captures.

## PMS exact-ID push

Chat references returned with `scope: authorized_group_system_captures` read Task/Subtask editor data through `GET /api/auth/leaf/work/system/tasks/:groupId/:taskId`. The authenticated Group read guard and configured tenant are checked before reading the existing hash-verified system snapshot. A missing record returns direct `null`; an operational or authorization failure remains non-success. This endpoint never reads or creates an account capture. The account-specific `/work/tasks/:groupId/:taskId` contract remains for its existing offline and chat-link consumers; it must not be used to resolve a shared system reference. Shared editor data carries no fabricated account capture ID or timestamp.

The service-to-service receiver is `POST /api/integrations/pms/work-ids` (router factory: `createLeafWorkIdPushRouter`). PMS sends `Authorization: Bearer <LEAF_WORK_PUSH_TOKEN>` and a JSON body with the explicit Group ID plus one or both ID arrays:

```json
{
  "id_group": "764",
  "new_task_list": [2032, 2033],
  "new_wo_list": [1224]
}
```

IDs may be safe positive JSON integers or their canonical decimal strings. The receiver accepts at most 200 unique IDs per call, requires an active local tenant/Group membership, and re-reads every exact ID from the official Group-scoped PMS MCP before upserting it into the shared `work_system_tasks` / `work_system_orders` SQL snapshot. Task refresh includes its complete Subtask payload; Work Order refresh includes exact details and assignees. Caller-supplied record content is not accepted. Invalid auth or Group scope is rejected before any source read. A bad or unavailable source record does not overwrite the last verified snapshot.

Successful items return `status: "updated"`; each failed source item returns a stable error code. The response/run ledger distinguishes `completed`, `partial`, and `failed`; a retry is at-least-once, creates a new run, and repeats the exact source reads. Repeated writes are safe upserts keyed by tenant, Group and source ID; run records are not deduplicated. A process crash can leave a run in `running`; that state is never evidence of success or source completeness, and this ledger is not exposed as a completed-sync indicator. This targeted push does **not** certify a complete Group inventory or alter the full-sync completeness ledger. The endpoint is disabled in effect until a non-empty `LEAF_WORK_PUSH_TOKEN` is configured. Configure this secret only in the service secret store; never place it in a chat, request log, or source file. Deployment must expose the route only over the existing HTTPS service ingress.

The assistant SQL tool requires the central system inventory; it fails closed when that inventory is unavailable and never silently falls back to the account's older captures. Task and full Work Order date counts use valid source `entry_date`, not the time of local capture; invalid date/time strings are undated. A local zero is not a complete Group zero unless `sourceCompleteness` is `complete`. If PMS is offline, previously stored records remain readable while local PostgreSQL is available; no stale value is silently represented as a fresh source read.

Task and Work Order captures preserve source payloads as JSONB with canonical hashes. Equal payloads reuse a capture and advance the last read timestamp; changed content creates another snapshot. Captured Subtasks link to Work Orders only through source `id_work_order` under the same account and Group. An ID reference is not itself a full Work Order. Local exact reads validate payload size, shape, identity and hash; hashless older rows are explicitly unverified.

This store does not write PMS business records. Work Order editing through the separate Work Order service has its own authority and source-outcome checks. See the runtime entrypoints and deployment rules in the repository root `CLAUDE.md` before building or switching a formal service image.

Subtasks are persisted in the normalized work_system_subtasks table. SQL exposes them only when the latest completed Group sync confirms complete Task and Subtask coverage and each active Task is marked normalized. An incomplete or legacy snapshot blocks Subtask reads; Task rows remain queryable, and Task source_json omits nested Subtask collections so they cannot bypass the gate.
