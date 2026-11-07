# Dedicated WorkOrders backend

This dedicated WorkOrder UI reads PMS directly; local WorkOrder captures are managed by
`packages/api/src/leaf/work`, not this service. Runtime uses `LEAF_WORK_MCP_URL`.
Missing configuration returns `WORK_ORDER_SOURCE_UNAVAILABLE`, without another
environment or destination. Native user documents are not mutated.

## Client contract

Shared exports are in `packages/data-provider/src/workorders.ts` and its index:

- `WorkOrderRecord`: required `id`, `groupId`, `title`, `status`, `priority`,
  `createdBy`. The exact Work Order capture reader now requests the official
  `detail_level: full` shape and validates its required fields and source IDs.
  Optional `categoryId` and `subcategoryId` are numeric source IDs used only to
  resolve labels through the Group category catalog; the UI must not display
  those IDs as category names. The detail response validates `id_category` and
  `sub_id_category` when present. Update still rejects classification changes
  because the published update tool does not support them. This is not a
  deployed or user-accepted RiverChat release.
- `WorkOrderListResponse`: `{groupId,orders,sourceReadAt,completeness:'source_limited',limit}`,
  plus returned count and source `total`, `hasMore`, `nextCursor`, `snapshotAt`.
  For compatibility, WorkOrder `sourceReadAt` response fields are app-side
  observation timestamps: ordinary MCP calls use the envelope's `observedAt`,
  and exact-detail reads record the time RiverChat received the response. PMS
  does not supply these timestamps; they are not source-record read/update times.
- `WorkOrderDetailResponse` is the validated route response contract. Captured
  exact-detail reads are a separate path and do not by themselves confirm that
  this route is deployed or available to users.
- `WorkOrderInput`: agreed optional input fields. POST additionally requires
  `title`. PATCH supports only `title`, `content`, `status`, `priority`, `date`,
  `due_date`; classification and attachment changes are rejected.
- `WorkOrderMutationResponse`: `{submitted:true,sourceMessage,workOrderId?,snapshotRefreshed,snapshotRefreshError?}`. After a confirmed PMS mutation, the API exact-reads the changed Work Order from PMS and refreshes the shared SQL snapshot. A failed exact read is retried once; if both reads fail, the failure is reported separately and the PMS write is not repeated. A created Work Order must return its source ID before exact refresh can run. Clients receiving an older server response without `snapshotRefreshed` must treat the local sync state as unknown.
- `WorkOrderCreateRequest`, `WorkOrderUpdateRequest`, `WorkOrderErrorResponse`
  express the narrower server contracts. Create also permits the officially
  published `photo_name` and `photo_mime`; `photo_size` and `ai_subtasks_id`
  are not supported by this dedicated route.
- Runtime validators: `workOrderRecordSchema`, `workOrderListResponseSchema`,
  `workOrderDetailResponseSchema`, `workOrderMutationResponseSchema`.

All routes are relative to `/api/auth/leaf`:

| Method | Route                                          | Request                                              | Response                    |
| ------ | ---------------------------------------------- | ---------------------------------------------------- | --------------------------- |
| GET    | `/work-orders/:groupId`                        | optional string `status`, `priority`, `cursor` query | WorkOrderListResponse       |
| GET    | `/work-orders/:groupId/:workOrderId`           | positive integer IDs                                 | WorkOrderDetailResponse     |
| POST   | `/work-orders/:groupId`                        | WorkOrderCreateRequest                               | WorkOrderMutationResponse   |
| PATCH  | `/work-orders/:groupId/:workOrderId`           | nonempty WorkOrderUpdateRequest                      | WorkOrderMutationResponse   |
| GET    | `/work-orders/:groupId/categories`             | authenticated Group                                  | WorkOrderCategoriesResponse |
| GET    | `/work-orders/:groupId/users`                  | authenticated Group                                  | WorkOrderUsersResponse      |
| GET    | `/work-orders/:groupId/:workOrderId/assignees` | exact positive WorkOrder ID                          | WorkOrderAssigneesResponse  |
| PUT    | `/work-orders/:groupId/:workOrderId/assignees` | WorkOrderAssignRequest                               | WorkOrderMutationResponse   |

Category and candidate-user reads are separate endpoints and separate source
read feature gates. There is no combined `/options` endpoint or joint permission
requirement: a denied section does not prevent reading an independently allowed
section, and errors are not substituted with successful empty sections.
Candidate-user options preserve the Group-scoped PMS `legalname` and `email` for
the assignment UI. Numeric user IDs remain internal mutation identifiers; they
are not presented as the person's primary label. Email is optional when the PMS
source omits it.
Unknown list query keys (including offset/limit/q) are rejected. Use the opaque
`nextCursor` from a response with `hasMore:true` to request the next source page;
keep the same Group and filters. `total` and `snapshotAt` are source metadata,
while each response remains `completeness:'source_limited'`. `hasMore:false` is
the source-declared final-page marker, not an aggregate created by this endpoint.

### Work Order pagination contract audit (2026-10-16)

The checked-in `packages/api/src/leaf/mcp/pms.json` advertises
`id_group`, `work_order_id`, `status`, `priority`, and `limit`, but predates the
current cursor field. The 2026-10-07 read-only evidence in
`openspec/changes/leaf-work-order-workspace/verification.md` recorded 50 text
summaries without pagination metadata; it predates the current deployed
contract.

A read-only `initialize` and `tools/list` against the official PMS endpoint on
2026-10-16 advertised `cursor` as optional `string|null`, described as the
opaque `next_cursor` from the preceding page. The same schema reports a maximum
`limit` of 5000. A one-row read using the documented defaults returned JSON
keys `items`, `next_cursor`, `has_more`, `snapshot_at`, and `total`; its item
contained the six summary fields validated by this service. The first page had
`has_more:true` and a string cursor. Passing that exact cursor into a second
one-row read returned one different item and the same source total. The cursor
value and Work Order fields were not retained in this note. A request with only
`id_group` and `limit` also returned the total and summary fields, confirming
the published `include_total:true` and `detail_level:'summary'` defaults used by
this service.

`WorkOrderService` now validates and forwards the cursor unchanged, and the
remote MCP schema explicitly includes the live nullable-string cursor because
the checked-in catalog has not caught up. The service preserves the source page
metadata and still marks each response `source_limited`; a caller must continue
until the source reports `has_more:false` before treating traversal as complete.
The live check verified first and continuation pages, not a final-page response.

### Full Work Order detail contract audit (2026-10-16)

The official PMS MCP `tools/list` response includes `get_work_orders` (HTTP 200,
`result.isError:false`). Its live input schema accepts optional `id_group`,
`work_order_id`, `status`, `priority`, `limit`, `cursor`, `include_total`, and
`detail_level`; `detail_level` is `summary|full` and defaults to `summary`.
The published output schema declares envelope keys `item`, `items`,
`next_cursor`, `has_more`, `total`, and `snapshot_at`, but does not define nested
item fields.

A single read-only exact-detail call used
`get_work_orders({id_group:764,work_order_id:1016,limit:1,include_total:false,detail_level:'full'})`.
It returned HTTP 200 and `result.isError:false`; the response was an object with
one `item` object (not an `items` page), whose `id_group` and `id_work_order`
matched the requested Group and Work Order. The sanitized key/type audit found
these source fields (values were neither retained nor written here):

```text
id_work_order, internal_id_work_order, id_group, created_by_id_user,
reported_by_id_user, reported_by_custom_name, by_id_user, by_id_house_contact,
ai_subtasks_id, id_asset, id_location, id_house, id_company,
id_maintenance_plan, date, entry_date, lastupdate, notice_to_id_user,
chat_enabled, sub_id_category, ticket_number, severity, source, status,
sub_status, status_last_update, scope, reopen_count, in_progress_date,
in_progress_by_id_user, acknowledged_date, acknowledged_by_id_user,
completed_date, completed_by_id_user, resolved_by_id_user, resolved_date,
id_category, title, label, content, button_title, button_url, images_filename,
banners_filename, comment, summary, summary_filename, responded_by_id_role,
priority, arrival_time, due_date, deployment_date, deleted, delete_reason,
deleted_date, deleted_by_id_user, is_auto_generated, linked_id_work_order,
has_linked_id_work_order, created_by_name
```

SHA256 of the exact returned source text:
`c299810eba9712f746df2fe3e4ca6978e846adbd99aa45d0d3a35edf55cad156`.
No raw response or PII/chat-content values were retained. This verifies one
Group-scoped full-detail response only; it does not prove all records, nested
Task/Subtask relationships, or pagination completeness.

The detail parser maps source `id_category` to `categoryId` and
`sub_id_category` to `subcategoryId` only when each is a safe nonnegative
integer (the source may encode the ID as a number or digit string). The client
resolves both values against the category catalog for the same Group and shows
the catalog label. Missing catalog matches are presented as unreturned source
labels; numeric IDs are never used as a display fallback. These fields remain
read-only on existing Work Orders under the current published update contract.

The exact-detail parser also maps the observed scalar fields `comment`,
`summary`, `sub_status`, `lastupdate`, `status_last_update`,
`in_progress_date`, `acknowledged_date`, `completed_date`, and `resolved_date`
to optional read-only detail metadata. The client displays returned remarks,
summary, detailed status and transition timestamps. These timestamps are not a
complete status event history: the verified response does not provide an event
array, and actor IDs are not resolved to people here. `images_filename` was
observed, but filenames alone do not provide retrievable photo URLs or an
upload/attachment contract, so the detail view does not present them as photos.

The same verified full-detail payload includes scalar `ticket_number`,
`severity`, and `source` fields. The detail parser preserves these as optional
read-only metadata, converting a numeric ticket number to its string display
form. The shared Work Order details view renders each field only when the
source returned a value. This does not add fields to the list response or imply
that the values can be changed through the published update operation.

`leaf_get_captured_work_order` is a RiverChat/local captured-snapshot tool name,
not a tool in the official PMS MCP catalog. The verified upstream operation is
`get_work_orders` with an exact Group and Work Order ID. The capture reader now
requests `id_group`, `work_order_id`, `limit:1`, `include_total:false`, and
`detail_level:'full'`; it accepts only a single `item` response, validates the
local detail contract and exact Group/Work Order identity, and preserves the
source JSON for capture. Missing/ambiguous items, source errors, missing required
fields, and identity mismatches fail closed. Synthetic tests cover this
contract; no live record values are included in fixtures. This code change has
not been deployed or accepted through the running RiverChat API, and one live
source response does not prove every record or relationship is complete.

### Category and assignment contracts (2026-10-07 extension)

- `categories(owner, groupId)` returns `WorkOrderCategoriesResponse`
  `{groupId,sourceReadAt,categories}`. Category options are
  `{id,groupId,name,subcategories:[{id,mainCategoryId,groupId,name}]}`.
  Source `id_group=0` remains `groupId:'0'`, not the authenticated Group ID.
- `users(owner, groupId)` returns `WorkOrderUsersResponse`
  `{groupId,sourceReadAt,users,completeness:'source_limited',limit:200}`.
  Candidate options are `{id,name,roles:[{id,name}]}`. Only actual
  `id_user`, `legalname`, `id_role`, and `role_name` are projected;
  email/phone are not exposed by this endpoint.
- `assignees(owner, groupId, workOrderId)` returns
  `WorkOrderAssigneesResponse` `{groupId,workOrderId,sourceReadAt,assignees}`.
  `WorkOrderAssignee` is an unmapped JSON source object, with recursive
  `WorkOrderSourceValue` typing, not a guessed user/name/assignment model.
  Known conflicting nested Group/WorkOrder identities are rejected. Nonempty
  row field semantics are not yet evidenced: UI must not infer preselected
  users from undocumented field aliases.
- `assign(owner, groupId, workOrderId, body)` accepts
  `WorkOrderAssignRequest` `{user_ids:number[],mode:'replace'|'append'}`.
  IDs must be positive, safe, nonempty, unique. `mode` is explicitly required;
  no business default is supplied. Empty replacement (clear all) is not supported
  by the published `minItems:1` contract. Actor and parent overrides are rejected.
  The existing remote client binds `by_id_user` to the authenticated Leaf user.
- Validators: `workOrderCategoriesResponseSchema`,
  `workOrderUsersResponseSchema`, `workOrderAssigneesResponseSchema`,
  `workOrderAssignRequestSchema`. Existing mutation/error schemas remain unchanged.

Readonly discovery used the documented official PMS endpoint, not another
environment. Current live `tools/list` confirms `get_main_category`,
`get_users_by_group`, `get_work_order_assignees`, and
`assign_work_order_assignees`. It does not publish `get_sub_category`,
`get_group_users`, or a `subMainName` parameter. Subcategories are supplied
inside `get_main_category` responses; unknown names/parameters are not guessed.

Actual Group 764 reads with `include_global:true,include_obsolete:false` returned
11 main categories and their nested subcategories, all main Group IDs 0;
`get_users_by_group` with `for_work_order_assignee:1,limit:200` returned 8 users.
The active-assignee reader returned the verified envelope
`{status:'success',status_code:200,message,data:{id_work_order,include_deleted:false,assignees:[]}}`
for exact verified Group/WorkOrder references. Bounded reads found no nonempty
assignment rows; that is not a claim that all Group assignments are empty.
No assignment write was performed. Synthetic positive JSON mutation fixtures
are not evidence of the actual published assignment write response.

#### Live readonly receipts

Endpoint: `https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`.
All calls below returned HTTP 200 with matching JSON-RPC request IDs and
`result.isError:false`. SHA256 values hash the exact source text, not a
reformatted or synthetic payload; no user email/phone payload is retained here.

| Tool and exact arguments                                                      | Read time (UTC)          | Result                                                                                   | Source text SHA256                                                 |
| ----------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `get_main_category {id_group:764,include_global:true,include_obsolete:false}` | 2026-10-07T09:37:28.578Z | 11 main categories; 156 children; main Group IDs `[0]`                                   | `19afc507f34b120ccadc5f4b38ef18f711695a7f7624c915d70a0c439adac276` |
| `get_users_by_group {id_group:764,for_work_order_assignee:1,limit:200}`       | 2026-10-07T09:37:28.812Z | 8 users; keys `id_user,legalname,email,phonenumber,roles`; role keys `id_role,role_name` | `b0a74866ca93e3f9f8e64cb62e0ddf8bdb75e297dbd0fafc2eb467068fe7e30b` |
| `get_work_orders {id_group:764,work_order_id:1016}`                           | 2026-10-07T09:37:28.856Z | exact Group 764 / WorkOrder 1016 verified before assignee read                           | `ec320f793cf55c1b1ac6cebd921b34bb25750c202ccafb346cbcec6e34fa6171` |
| `get_work_order_assignees {id_work_order:1016,include_deleted:false}`         | 2026-10-07T09:37:28.902Z | verified success envelope, exact WorkOrder ID, `assignees:[]`                            | `3347980d10ab97d5700dcb3328b51570fb61d0bf58935b9f65038f258dcc07a5` |

Catalog receipt: `tools/list`, HTTP 200, 2026-10-07T09:36:53.244Z–245Z.
Input-schema SHA256 hashes use `JSON.stringify(inputSchema)` as returned:

- `get_main_category`: `cae0aaa1457c5f258d2ed36cc099ae936f574e084801f3d3ec2990e4cfdd674d`.
- `get_users_by_group`: `585034ef8ccdd79e80d45d62e3bf52b6a7ce6c18e8551ffd31b330b2596ab30b`.
- `get_work_order_assignees`: `aaabbe11bfb14ddc282d2f9427839202ba825afaecdb83a432bf095f2861b3be`.
- `assign_work_order_assignees`: `c1fce48a782cda6061e2c4375cc7e3520b9f150d91bc8c3b74c18b62c4fe2053`.

At that receipt time the local `mcp/pms.json` lacked `get_users_by_group`;
the other three schemas matched the live catalog. The existing remote client
correctly rejected candidate reads as `MCP_TOOL_NOT_ALLOWED`. Main subsequently
authorized adding only this verified official record and its existing MCP test
fixtures/counts. Final live comparison at 2026-10-07T09:41:22.975Z, HTTP 200,
confirmed the entire local record exactly equals the published record, with
the same input-schema hash above. This missing-definition failure is resolved;
no second RPC path or remote-allowlist bypass was introduced. Verified schema:

```json
{
  "properties": {
    "id_group": {
      "description": "Group id from role_type.id_group.",
      "minimum": 1,
      "type": "integer"
    },
    "for_work_order_assignee": {
      "description": "Set to 1 to only include roles that can be assigned to work orders; 0 disables that filter.",
      "default": 0,
      "enum": [0, 1],
      "type": "integer"
    },
    "role_name": { "description": "Optional exact role name filter.", "type": ["string", "null"] },
    "limit": {
      "description": "Maximum number of users to return.",
      "default": 50,
      "minimum": 1,
      "maximum": 200,
      "type": "integer"
    }
  },
  "type": "object",
  "required": ["id_group"]
}
```

Candidate reads and the narrowly aligned existing remote assignment preflight
both explicitly request 200 (published maximum) with no offset/total contract.
Service and shared response validation reject unexpected responses above 200.
The 51st eligible candidate is tested through the real remote client, not a
replacement definition or preflight. Users absent from the fresh scoped source
remain `WORK_ASSIGNEE_SCOPE_NOT_VERIFIED`; resource verification is not bypassed.

The server requests `limit:5000`, the official input schema maximum. Main's
current read-only Group 764 evidence returned 50 rows in one multiline content
block. The user's screenshot shows 111 but is not a same-time population proof.
The response has no source pagination or
total metadata. `limit` is therefore a request value; 50 is a returned count,
not a configured hard limit or complete population. An exact get independently
verifies Group and WorkOrder IDs via the existing source reader.

## Authorization and validation

Routes reuse the parent Leaf router's origin, readiness, native authentication,
bridge session and error handler. Writes from the manually clicked Submit need
no second approval flag. Before write dispatch the service performs a new
high-risk bridge refresh, revalidates the authenticated context, requires
current FRESH membership and the refreshed snapshot version, and parses the
original identity-matched Access Right payload. A failed refresh is not replaced
by a previous snapshot.

The dedicated policy uses exact codes from
`D:/LIN_RD/LEAF/API & MCP/permissions/permissions_flat.csv`:
PMS / Manage Work Order / Create New Work Order, operation paths Create New Work
Order or both Edit (feature 501) and Edit Status / Chat, and only the fields
actually submitted. The existing
fixed disabled-only contract permits omitted restriction paths and exact scalar
`all` consent. Exact `submit` / arrays containing `submit` deny. Arrays containing
`all` remain unconfirmed and deny. A permitted ancestor does not erase child
restrictions. Generic `hasPermission(...execute)` and `foundation.createScope`
write gating are unchanged.

Assignment is available to authenticated employees with read scope for the
selected Group; it does not require the separate Assign User (feature 518) or
Edit (feature 501) feature flags. Candidate and current-assignee reads use the
same Group-scoped work-order read authority. Writes still require a fresh
high-risk bridge refresh, identity-matched Group snapshot, exact Work Order
preflight, and eligible Group-user preflight before dispatch. Create/update
field permissions remain unchanged. Create/update and assignment are
independent mutations, not an atomic combined operation.

Writes use `LeafRemoteClient`, `remoteDefinitions` and official input validation.
Create category/subcategory ownership and global category rules, and update's
exact Group/WorkOrder preflight, remain enforced by that existing client.
Unsupported request fields fail before write dispatch. Missing optional values
are not populated with status, priority, content, category or date defaults.

## Failure and uncertainty contract

All handled errors return `{success:false,error_code,write_allowed:false}`.

| HTTP | Typical codes                                                                                                                | Meaning                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 400  | WORK_ORDER_INVALID_INPUT, WORK_ORDER_INVALID_FILTERS, WORK_ORDER_UNSUPPORTED_FIELD, WORK_ORDER_EMPTY_UPDATE, INVALID_WORK_ID | Invalid/unsupported request; no write                    |
| 401  | SESSION_INVALID                                                                                                              | Native/bridge identity required                          |
| 403  | ORIGIN_REJECTED, PERMISSION_DENIED, GROUP_NOT_AUTHORIZED, WORK_ORDER_SUBMIT_DENIED                                           | Authority denied; no write                               |
| 502  | WORK_ORDER_SOURCE_INVALID, WORK_ORDER_SOURCE_MISMATCH, source transport/protocol failures, WORK_ORDER_AUTH_REFRESH_FAILED    | Source or required fresh authority could not be verified |
| 502  | WORK_ORDER_WRITE_OUTCOME_UNKNOWN                                                                                             | Write success cannot be confirmed; no automatic retry    |
| 503  | WORK_ORDER_SOURCE_UNAVAILABLE                                                                                                | Official PMS destination not configured                  |

Category preflight failures preserve `WORK_CATEGORY_PARENT_REQUIRED`,
`WORK_CATEGORY_SCOPE_NOT_VERIFIED`, `WORK_SUBCATEGORY_SCOPE_NOT_VERIFIED`.
Write uncertainty additionally includes `writeOutcome:'unknown'`,
`retryAllowed:false`, and a generic safe `sourceMessage` / stable
`sourceErrorCode` when available. The response never includes raw upstream text
or payloads. A transport/semantic failure may occur after upstream persistence; the client must
retain the draft and reconcile source state before a human initiates any new
submission.

The current mutation parser requires explicit JSON
`{"success":true,"id_work_order":<optional positive number>}` and accepts
nonessential `message` and metadata fields. The client receives only a fixed
confirmation message on success or a generic verification message when the
outcome is unknown; source response text is not returned. Explicit
error/negative flags and mismatched IDs remain uncertain rather than success.
This JSON shape is covered by synthetic unit fixtures, not claimed as a live
PMS response. The official catalog describes a success **text** for creation but
does not publish its exact format. No live mutation was performed to invent or
discover it. Unknown success-looking text remains outcome unknown. Production
successful text parsing remains blocked until actual response/implementation
evidence establishes the contract.

## Verification and release limits

Tests exercise the real service, summary/mutation parsers, permissions,
`LeafRemoteClient` official validation/preflights, and parent Leaf HTTP router on
a loopback server. Auth/DB/PMS boundaries are explicit unit fixtures. These are
not real database or production acceptance. Loopback servers are closed in
teardown; no browser or live service process is launched.

Focused command (from `packages/api`):

```
node ../../node_modules/jest/bin/jest.js src/leaf/workorders src/leaf/mcp/tools.spec.ts src/leaf/foundation/permissions.spec.ts src/leaf/login/runtime.spec.ts src/leaf/login/readiness.spec.ts --runInBand --coverage=false
```

Historical core result (superseded by the extension run below): 6 suites passed,
342 tests passed, 1 pre-existing test skipped; 53 WorkOrders tests including the
Edit submit restriction and date-order checks. This is not the current extension
test count.
No build, restart, stage, commit, runtime deployment or live
business mutation was performed. Main owns deployment and visible acceptance.

Current categories/assignees extension result on 2026-10-07, using the same
focused command with `--config jest.config.mjs`: 6 suites passed, 401 tests
passed, 1 pre-existing test skipped (402 total), zero failures.
WorkOrders now contains 108 passing tests: the historical 53 core tests plus
55 extension tests. The MCP catalog fixture/required-field cases and explicit
max-200 assignment preflight regression also run in this command. These
overlapping runs are not summed as unique coverage.

Preserved intermediate extension failures: initially 104 WorkOrders tests
had 102 passed / 2 failed because required metadata `id_group` was omitted;
that was corrected. Independent endpoints then had 106 tests, 103 passed /
3 failed because `get_users_by_group` was missing locally; the corresponding
six-suite run was 392 passed / 1 skipped / 3 failed. The explicitly authorized
catalog/test alignment resolved those three failures; no case was skipped or
changed to accept successful missing-source data. An intermediate six-suite
run then passed 398 tests / 1 skipped before the max-200 regressions were added.

Extension checks cover category/global/parent scope, obsolete/duplicate records,
required candidate fields, independent category/assignment feature gates,
exact assignment reads, unmapped raw JSON preservation and identity conflicts,
strict manual assignment inputs, authenticated actor binding, Assign User and
direct Edit submit restrictions, denied candidate membership, the 51st eligible
user with explicit max-200 preflight, excess-candidate rejection, and uncertain
write outcomes/no retry. Service/HTTP tests use real remote definitions and
LeafRemoteClient with explicit external source/auth/DB unit fixtures.

Additional full shared regression requested by Main:

```
node ../../node_modules/jest/bin/jest.js --config jest.config.mjs src/leaf/login src/leaf/mcp --runInBand --coverage=false
```

2026-10-07 result: 7 suites passed, 2 failed, 7 skipped; 297 tests passed,
6 failed, 50 skipped. Five login/concurrency tests require the absent
`LEAF_TEST_DATABASE_URL`; their own guard accepts only the owned loopback
55439/leaf_foundation_test database, so no replacement environment was used.
The remaining login/admission failure is `WHATSAPP_SHUTDOWN_FAILED`: that test
forbids DB connections and mocks other bootstrap methods, while WhatsApp startup
still invokes store bootstrap and shutdown propagates the rejected startup.
No admission/WhatsApp test or runtime was changed to conceal this failure.
The full shared run is therefore not green. These overlapping runs must not be
added together as a count of unique tests.

### Preserved Main regression and isolated PostgreSQL retry

Main reported the broader workorders/login/mcp/foundation run on 2026-10-07:
421 passed, 72 skipped, 6 failed. Preserve this result separately from the
overlapping commands above: five concurrency failures initially lacked
`LEAF_TEST_DATABASE_URL`; the admission failure was
`WHATSAPP_SHUTDOWN_FAILED`. It is not an all-green regression.

The existing same-workspace isolated dependency was then verified against its
current Docker ownership labels (`codex.owner=leaf-access-foundation-construction`,
`codex.purpose=isolated-test-dependency`), running state, and loopback binding:
`leaf-login-g1a-pg-20260929`, `127.0.0.1:55439`, database
`leaf_foundation_test`, user `leaf_test`. A read-only identity query confirmed
the database and user. Actual existing container credentials were passed only
to the Jest child process; no credentials were printed or written to files,
no parent environment was changed, and no production database was used.

Retry command from `packages/api`, with the verified child-process test URL:

```
node ../../node_modules/jest/bin/jest.js --config jest.config.mjs src/leaf/login/concurrency.spec.ts --runInBand --coverage=false
```

Actual retry: 1 suite failed; 1 test passed, 4 failed (5 total), exit code 1.
The original missing-URL condition was resolved, not the remaining assertions:

| Failed concurrency case                                                                               | Location                | Evidence                                     |
| ----------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------- |
| delayed old verify serializes before a second login removes memberships, never restoring final rights | concurrency.spec.ts:376 | expected `current.ok` true, received false   |
| stale authenticate verify completing after newer login cannot reintroduce removed memberships         | concurrency.spec.ts:400 | new login throws `LEAF_AUTHORIZATION_FAILED` |
| lost lease cannot overwrite newer revocation or publish an active stale login session                 | concurrency.spec.ts:488 | new login throws `LEAF_AUTHORIZATION_FAILED` |
| terminated owned lease connection fails unlock, then a separate instance acquires the identity lease  | concurrency.spec.ts:552 | new login throws `LEAF_AUTHORIZATION_FAILED` |

These cases make the source return empty memberships but still expect successful
login. Current `login/bridge.ts` `finishLogin` requires at least one usable Group
snapshot matching this login refresh; `login/runtime.spec.ts` explicitly states
empty membership is denied. The Login/Access foundation test owner should align
these expectations while preserving revocation, stale-writer, and lease-release
assertions. No Login authorization gate or concurrency test was weakened or
changed by this task. Retry teardown closed its loopback server and pools; the
pre-existing isolated PostgreSQL dependency was left running unchanged.

Admission cause: `login/admission.spec.ts` forbids Pool connections and mocks
other bootstrap methods, but not the WhatsApp store/summary startup boundary.
`login/runtime.ts` starts WhatsApp after readiness;
`whatsapp/runtime.ts` awaits store and summary bootstrap. The forbidden DB
connection rejects startup, and `stop()` deliberately propagates that rejection
as `WHATSAPP_SHUTDOWN_FAILED` when the admission test awaits shutdown callbacks.
This is an auth-only fixture boundary mismatch, not evidence to suppress runtime
shutdown errors. Main subsequently added only the missing WhatsAppStore and
WhatsAppSummaryStore bootstrap fixtures to `admission.spec.ts`. The rerun passed
all six admission tests and all 53 WorkOrders tests. Runtime startup/shutdown
error propagation was not changed. The broader command without a child-process
test database URL now reports 422 passed, 72 skipped and five concurrency failures.
The isolated PostgreSQL retry above remains one passed and four failed; neither
run is an all-green regression. Real worker failure assertions remain intact.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication; karpathy-guidelines.

Task Summary: dedicated official PMS WorkOrders core routes, typed contracts,
source-backed field handling and isolated submit authority.

Files Changed: original core workorders/{service.ts,permissions.ts,http.ts,
service.spec.ts,http.spec.ts,README.md}; narrow login/{http.ts,runtime.ts} inserts;
data-provider/src/{workorders.ts,index.ts}. This extension changes only the
WorkOrders files and shared workorders.ts; the existing index export already
covers new types. Main explicitly extended ownership for one official tool
record in mcp/pms.json, the corresponding mcp/tools.spec.ts fixture/counts and
regression, and only the assignment user-preflight block in mcp/tools.ts to set
limit:200. No admission, UI, endpoint helpers, runtime, or startup edits.

Fabrication Risk Removed: no fabricated source detail or totals; no inferred ID,
status, category, priority, date or write success.

Hidden Fallback Removed: none introduced. Missing configuration/source/authority
fails; optional inputs stay absent.

Silent Error Handling Removed: transport, MCP semantic failure and unverified
write evidence are errors, including original source error codes when available.

Cosmetic Reframing / Euphemistic Wrapping Removed: outcome unknown is an error
with no retry; it is not a warning or partial success.

Required Field Handling: positive safe IDs, nonblank create title, strict fields,
nonempty PATCH, valid calendar dates, due date not before date when both are
nonblank in the same request, original authoritative source identities.

Source Evidence Handling: existing official schemas and resource preflights,
six-field/multiline source summaries, source timestamps, fresh version-bound
Access Right payload; this extension's live receipts confirm category/user
shapes and the empty assignment envelope. New readers and manual assignment
dispatch are integrated, without any live assignment write.

Fail-Closed Behavior: mismatches, malformed summaries, malformed permissions,
revoked/missing membership, stale refresh versions, unsupported fields and
unverified results stop success.

Physical Deletion Evidence: the earlier core phase removed its unfinished
optional metadata/assignee draft. This authorized extension physically removes
its initial joint /options method, route, type and schema in favor of independent
categories/users endpoints. No pre-existing implementation was deleted.

Source-Code/Content Inspection Evidence: CLAUDE, Access Right parser/policy,
foundation scope/refresh/snapshot code, Login bridge/router/runtime, PMS catalog,
remote RPC validation and resource checks, summary reader, current API & MCP
documents and permission codes were read as code/content.

Search Evidence: scoped searches cover mock/sample/default/fallback/unknown,
success/error/catch, SQL and obsolete metadata/assignee additions. Remaining
fixtures are explicit tests; outcome unknown is failure; successful returns
require positive evidence. No SQL, direct remote persistence or copied
environment exists in the new module.

Tests Added / Updated: historical core 53 parser/service/submit-policy/loopback HTTP tests,
including malformed/empty inputs, source identity mismatch, denied authority,
fresh-version mismatch, unsupported PATCH fields and write uncertainty/no retry.
The new Edit tests cover scalar/array submit restrictions before any resource
read or write, without turning Edit into a create restriction. Create and update
both reject reversed submitted dates before refresh; equal/later dates and
explicit blank/absent counterparts preserve caller values.
The authorized extension adds 55 tests (108 passing WorkOrders tests total),
plus the narrowly scoped MCP catalog and max-200 preflight regressions. Current
counts and intermediate failure evidence are recorded above.

Blocking Issues: live mutation success text is unverified; repository-wide API
TypeScript currently has unrelated agents/auth/WhatsApp/notebook diagnostics;
the latest broader Main regression has five failures and the isolated concurrency retry
still has four failures documented above; deployment
and visible acceptance remain Main-owned.

Scoped ESLint on the new module, shared types and runtime passes. Including the
entire pre-existing login/http.ts reports one existing formatting diagnostic at
line 63 outside the new inserts; it was preserved rather than reformatted as
unrelated shared work. The full API TypeScript output reports no diagnostics in
the new WorkOrders module or shared WorkOrders type file.

Remaining Risks: PMS list remains source-limited per response; offset is unsupported
and a final-page response was not verified live. Summary omits content/category/dates;
numeric permission identifiers/behavior and accepted
successful source text still need live acceptance. Unknown write outcome may
require source reconciliation rather than resubmission.

Release Decision: extension source/contracts frozen; local scoped verification
passes (401 tests / 1 skip). Live write-success text, deployment/visible acceptance
and the separately documented broad Login regression remain unresolved gates.
Do not relabel this as a verified production submission or an all-green repository.

# Captured Work Order keyword search

`GET /api/auth/leaf/work-orders/:groupId/search?query=leak&limit=25&offset=0`
is a read-only search of the same verified Group system Work Order captures used
by the AI SQL reader. It never searches Task records or per-user legacy captures,
does not trigger synchronization, and does not send guessed keyword arguments to PMS.

`dataService.searchWorkOrders(groupId, { query, limit?, offset?, snapshotToken? })` returns
`WorkOrderSearchResponse`. Text matches Work Order title/content literally and
case-insensitively; a positive numeric query matches only the exact Work Order ID
and reads that ID directly instead of exporting the entire Group snapshot.
Pagination uses the existing captured-search bounds (25 default, 50 maximum).
Use `page.snapshotToken` from the first response in each later page request. If
the snapshot changes, the server returns 409; restart from the first page. Text
searches still have the existing 10,000-record and 32 MiB export limits.
Each result has `kind: 'work_order'`, numeric `id`, `groupId` and `sourceReadAt`.
G can map it to the existing `WorkReference` with
`sourceId: system:work_order:<id>` and an explicit `WO #<id>` label.
The response omits full descriptions, source JSON, and assignee/contact data.

`completeness: captured_work_orders` and `page.total` describe matches in the
captured snapshot, never the live PMS inventory. Preserve `sourceCompleteness`
and `syncStatus` in the UI, including a failed/partial attempt or absent completed
sync. An empty match set does not prove that PMS contains no matching work orders.

Authentication, the exact single Group, and the normal PMS Work Order list/read
permission are required before accessing captures. The runtime reuses the
authorized Group snapshot transaction, which rechecks tenant, identity, session
and membership. Source type/Group/ID/hash validation is preserved; Task rows,
duplicate IDs, mismatched source metadata and operational failures fail closed.
No schema migration or background worker is introduced.
