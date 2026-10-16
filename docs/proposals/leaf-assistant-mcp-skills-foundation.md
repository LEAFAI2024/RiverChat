# LEAF Assistant: MCP and Skill foundation

Date: 2026-10-05. Three deployment Skill files are authored in this change. Tool connection, live execution and the three end-to-end acceptance cases remain unverified. No service was restarted and no business record was changed.

## Product scope

1. Meeting preparation: find relevant meetings, conversations, Tasks, Subtasks, Work Orders and reports; resolve gaps with the user; deliver a usable PDF with sources.
2. Motor sourcing: obtain a supplied or source-backed model, research suppliers, compare compatibility and practical availability, and deliver an evidenced recommendation.
3. Active daily work: wake, read current work, propose a plan, incorporate human feedback, arrange the next wake, assist execution and retain the outcome.

The first two accept a bounded deliverable. The third maintains a changing work plan. All three need current source access, progress records, human interaction and a verified delivery or action result.

PMS already derives formal Subtasks using SOP and may link them to Work Orders. These records remain authoritative. Daily timing, proposed order and follow-up arrangements belong to the assistant's execution plan; a plan change is not an implicit rewrite of formal Subtasks.

## Existing foundation and ownership

| Responsibility | Existing location | Integration decision |
|---|---|---|
| Identity and Group access | `packages/api/src/leaf/login`, `packages/api/src/leaf/foundation` | Use the authenticated LEAF identity and source permissions; Skill selection grants no additional access. |
| Task/Subtask captures and relationships | `packages/api/src/leaf/work`, existing `LEAF_DATABASE_URL` | Reuse source snapshots, IDs and Group-scoped reads; preserve all returned fields and coverage. |
| Instructions for working methods | Existing `skill/` deployment directory; `packages/api/src/skills/deployment.ts` | Add the three focused Skill files below; deployment loading is separate from live acceptance. |
| Event delivery and Agent admission | `packages/api/src/agents/triggers` | Reuse the Mongo-backed queue, leases, retries and stable delivery IDs. Successful admission does not prove the business work is complete. |
| Periodic wake | `packages/api/src/schedules` | Check current runtime support before wiring. Scheduled chats are experimental/default-off; documented cadences are hourly/daily/weekdays/weekly and currently target a new Agent chat. One-time timing and existing-conversation continuation need additional wiring or a verified existing LEAF schedule route. |
| Knowledge, RUI and Mindset | Existing Knowledge/Skill and Memory facilities | Define maintained business meanings once, with provenance and scope. Keep personal observations in the existing Memory/history facilities; avoid a separate ad-hoc knowledge database. Actual authoritative RUI/Mindset content is still to be connected. |

Before adding a persistent execution-plan record, map the existing host generation/checkpoint, schedule and work-history records to its required fields. Reuse supported mechanisms; retain explicit state for waiting for a user, a generated result and an undelivered result where the existing records do not cover them. Do not introduce another scheduler or permission policy merely to support these cases.

## Tool inventory and evidence

The provided `D:\LIN_RD\LEAF\API & MCP\MCP\AI MCP\api_mcp.md` records a 2026-09-25 catalog. Its listed tools are candidates, not proof that RiverChat currently exposes them. The local Python registry was also inspected at `D:\LIN_RD\LEAF\LEAF_AI_chatBot\Chatbot_master_latest\src\tools\local_registry.py`. That registry belongs to the existing chatbot service, not automatically to RiverChat.

| Capability | Published or implemented candidates | What to verify before wiring |
|---|---|---|
| Work discovery and detail | Local `list_tasks`, `get_task`, `list_subtasks`, `get_subtask`, `aggregate_tasks`, `aggregate_subtasks`; remote `get_ai_tasks`, `get_ai_task_details`, `get_work_orders` | Actual catalog/input schemas, authenticated Group scope, pagination, assignments, completeness and returned fields. Current RiverChat Work Order adapter stores summaries; retrieve richer source data only where the tool actually provides it. |
| Conversations and mail | `fetch_thread_messages`, Task `chatroom_url`, `source_email`, `source_external_id`, `source_detail_url` | Thread discovery and permitted history range. A detail reader or URL field does not provide a cross-conversation search index. |
| Meetings, files and reports | `get_eqp_bookings_by_group`, Task `appointment_details`, `attachments_urls`, `generate_report_v2`, report-job APIs | Confirm whether bookings represent the requested meeting. Find existing report/file readers and source discovery, distinguish report generation from report search, and verify attachment access. |
| Document output | `generate_and_upload_file`, `generate_report_v2`, RiverChat code execution/file attachments | The local file tool implements PDF output, but its current `_write_pdf` replaces non-ASCII characters with `?` and retains only the first 45 wrapped lines on one page. This implementation cannot meet a Chinese multi-page meeting-pack requirement. Verify another existing output route or repair that writer before selecting it. Verify upload/download permission and delivery back to the originating chat. The `handlers.ts` PDF TODO concerns reading a PDF as model content; it does not establish a PDF-generation failure. |
| Model and supplier lookup | `get_eqp_items_by_group`, `get_vendors_by_group`, `get_vendor_users_by_vendor`, `get_work_orders` | Equipment-item semantics and actual model fields. Locate a genuine ERP model reader if needed; do not relabel a facility list as ERP. |
| Public supplier research | RiverChat `web_search`, an assigned browser MCP if provided | Enablement, actual page inspection, source links, locations, specification evidence and freshness. Current tool availability in this Codex chat does not imply availability in RiverChat. |
| Follow-up timing | `create_schedule_job`, `get_schedule_job`, `list_schedule_jobs`; RiverChat schedules and trigger delivery | Exact user/timezone, cadence, target conversation, returned schedule ID, persistence, cancellation and observed wake. Select one owner for each follow-up; do not schedule it through two engines. |
| Work updates and assistance | `update_ai_task`, `update_ai_subtask`, `update_work_order`, assignment tools, notification tools | Source authorization and returned result/receipt. Preserve source `ai_editable`, `ai_auto_apply_allowed` and change-log requirements where applicable. |
| Forms and procedures | `sop_list_tree`, `sop_read_file`, `sop_smartio_list_forms`, `sop_smartio_get_form`, `sop_smartio_submit_form`, `list_form_modules`, `resolve_form_module`, `query_form_table` | Authenticated Wiki MCP source-level reads were verified on 16 October 2026: the two requested forms were found with 1 and 6 submissions, respectively; all seven records are marked `form-preview`. This verifies source discovery only—not RiverChat runtime registration, shared-Group authorization, formal submission status, or write behavior. The Active Work Skill may use these tools only after those runtime and authorization boundaries are accepted. |

## MCP integration rules

- Discover actual tools and use their current input schemas. Preserve published names and contracts rather than inventing a parallel API for an existing capability.
- Connect the already-published remote MCPs or the existing local registry through a scoped adapter where necessary. RiverChat must supply the authenticated user/Group context; the model must not manufacture that context or credentials.
- Keep source payloads and native paging markers; add transport/error mapping only where the existing contract requires it. Identify incomplete, missing and failed reads accurately.
- Reads follow the source system's permissions. Write operations additionally follow the actual user request and source governance. A document-generation request authorizes generating that deliverable, not unrelated email, assignment or procurement actions.
- Use actual operation IDs/receipts for generation jobs, schedule jobs, submissions and external writes. Recovery should reconcile an existing result before retrying an ambiguous side effect.

## Skill files

- `skill/leaf-meeting-preparation/SKILL.md`
- `skill/leaf-motor-sourcing/SKILL.md`
- `skill/leaf-active-work/SKILL.md`

These are ordinary deployment Skills with `name` and `description` frontmatter. They follow the existing shared directory and load on demand rather than applying every procedure to every chat. They contain no credentials, new endpoint promises, RUI definitions or artificial Task-count limits.

## Work that follows this foundation

First connect and verify authorized work reads and the existing file/report output route. Demonstrate Task/Subtask retrieval and a readable downloadable PDF in the originating RiverChat conversation. In parallel, resolve the actual ERP/model reader and connect source-backed web/browser research for the motor case.

Then connect a real scheduled wake to the Active Work Skill and the existing trigger path. Verify a daily briefing, a human plan adjustment, persistence of that adjustment and one real follow-up in the intended conversation. Add work-completed events and narrowly defined condition alerts to that same path. Before RiverChat uses Wiki forms, verify the adapter's form-ownership versus `shared_with_groups` checks, authenticated Group scope, runtime tool registration and actual submission authorization. The live `get_form` responses contain no `group_id`, `id_group`, or `shared_with_groups`; the adapter must establish the form's Group share from the exact `list_forms` record rather than infer authorization from `get_form`. The successful source-level reads do not satisfy those runtime gates.

## Acceptance outcomes

| Case | Observable result |
|---|---|
| Meeting | Real source records are read; a material gap can pause for user input; the answer is incorporated; a readable, complete, sourced PDF is delivered and can be reopened. |
| Motor | The exact input/source model is retained; candidates have inspected source pages; compatibility and unknown stock/prices are accurately represented; a useful recommendation reaches the user. |
| Active daily work | An observed wake reads current work; the user changes a proposal; the agreed plan is retained; the next wake uses current state; available forms are prepared; receipts and unfinished work are recorded. |
| Shared recovery | At a controlled interruption, stored progress and results are retained, work continues without duplicating verified actions, and failed delivery remains pending until reconciled. |

Authoring or loading these Skills passes none of the end-to-end cases by itself. Record actual evidence separately for tool connection, successful live reads, outputs, wakes and interruption recovery.
