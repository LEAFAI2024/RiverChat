# LEAF MCP inventory

Inventory baseline: 6 October 2026. Wiki MCP read-only source verification added 16 October 2026. Scope: LEAF assistant integrations, not unrelated tools installed in Codex.

## What the numbers mean

An MCP server is a connection; a Tool is one function on that server. A catalog entry does not prove that a user is authorized, that its database is reachable, or that RiverChat has registered it.

| Connection | Catalog count | Evidence | RiverChat use |
|---|---:|---|---|
| PMS / community MCP | 24 | Live `tools/list` succeeded today | Community/facility read adapters; exact Task and Work Order capture adapters |
| Access Right MCP | 5 | Authenticated live `tools/list` succeeded today | Login/access infrastructure; not freely exposed to the chat model |
| Local Work Read MCP | 4 | Live `tools/list` succeeded today; accepts JSON and SSE | Task/Subtask listing. Previous live data calls failed with source MySQL error 1130; catalog success is not database success |
| Wiki / SOP / application forms MCP | 23 | Authenticated live `tools/list` and read-only form/submission calls succeeded 16 October 2026 | Source-level reads verified; this does not establish RiverChat runtime registration or authorization acceptance |

**4 live-discovered connections, 56 catalog Tools.** These are server catalog entries, not 56 working or RiverChat-accepted chat tools.

The running local 33090 assistant registers **13 read-only LEAF chat tools** (9 community/facility + 4 work tools), increased from 11. Today's authenticated chat successfully executed leaf_find_houses, leaf_find_house_members and leaf_get_facility_items without caller-supplied limits. The get_houses source read also succeeded today. These four verified read paths are not proof that all 13 tools or all records have been tested. Deployment and live acceptance are recorded separately in the OpenSpec verification file.

WhatsApp Wasender is a separate REST API, not an additional MCP server. No sending tool is enabled by this change. Skills are also separate from MCP Tools.

## PMS / community MCP: all 24 Tools

Endpoint: `https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`

| Official Tool | Purpose | Current integration / acceptance |
|---|---|---|
| get_ai_tasks | AI Task list by status | Catalog available; not registered as an unscoped Group-wide chat list |
| get_ai_task_details | Exact Task details | Capture adapter; source response can be incomplete for Subtasks |
| get_houses | Units/houses | Registered; live Group 764 source read succeeded today |
| find_houses | Search unit/address/lot | Registered; today's authenticated chat succeeded; output filtered by verified returned Group |
| get_house_members | Residents in a house | Registered; requires a same-run verified house. Not a Group-wide population count |
| find_house_members | Search residents by name/phone/email | Registered; today's authenticated chat diagnostic search succeeded after verifying the house. No global resident search or message send |
| get_users_by_group | Users assigned to Group roles | Registered. These are not synonymous with all residents |
| find_users_by_group_role | Role-based user search | Registered |
| get_main_category | Main/subcategories | Catalog only; not registered in this change |
| get_feedback_category | Feedback categories | Catalog only; not registered in this change |
| create_category | Create category | Write tool; not enabled or tested |
| update_category | Update category | Write tool; not enabled or tested |
| get_vendors_by_group | Group vendors | Catalog only; not registered in this change |
| get_vendor_users_by_vendor | Vendor contacts | Catalog only; not registered in this change |
| get_work_orders | Work Order list/summary | Exact Group + Work Order capture adapter; source summary is not full workflow/detail |
| create_work_order | Create Work Order | Write tool; not enabled or tested |
| update_work_order | Update Work Order | Write tool; not enabled or tested |
| get_work_order_assignees | Work Order assignment/history | Catalog only; not registered in this change |
| assign_work_order_assignees | Assign/reassign staff | Write tool; not enabled or tested |
| get_eqp_items_by_group | Facility/equipment catalog | Registered; earlier authenticated chat execution succeeded |
| get_eqp_bookings_by_group | Facility bookings | Registered; live data acceptance not established by catalog discovery |
| get_eqp_availability_by_group | Facility availability | Registered; live data acceptance not established by catalog discovery |
| create_facility_booking | Create booking | Write tool; not enabled or tested |
| update_facility_booking | Update booking | Write tool; not enabled or tested |

17 read-oriented Tools and 7 mutation Tools. This classification is not an authorization grant or a statement that all 17 reads have passed live tests.

## Access Right MCP: all 5 Tools

| Tool | Purpose / state |
|---|---|
| health_check | Server health; catalog discovered |
| sum_numbers | Diagnostic arithmetic; catalog discovered |
| list_modules | Module inventory; access infrastructure |
| get_user_access | User/Group access; access infrastructure |
| check_module_access | Check module access; catalog discovered |

Credential material is deliberately excluded. The confirmed disabled_only / ALL semantics remain unchanged.

## Local Work Read MCP: all 4 Tools

Endpoint: `http://127.0.0.1:8000/work-read/mcp`

| Tool | Purpose | Integration |
|---|---|---|
| list_tasks | Signed Group-scoped Task list | Chat and sync reader |
| get_task | Exact Task | Catalog available; not a separately registered chat tool |
| list_subtasks | Signed Group-scoped Subtask list | Chat and sync reader |
| get_subtask | Exact Subtask/reference | Catalog available; not a separately registered chat tool |

The source chooses its page sizes (currently documented defaults 50 Tasks and 100 Subtasks). RiverChat no longer injects its own 50-record page size. Group sync follows all validated source pages; one page is not the whole inventory.

## Wiki MCP: all 23 live-discovered Tools

Endpoint: `https://doc.leaf.com.my/api/ai/sop/mcp`

| Area | Tools |
|---|---|
| SOP read/version discovery | sop_list_tree, sop_read_file, sop_list_masters, sop_changes_since |
| SOP mutations | sop_write_file, sop_create_file, sop_create_folder, sop_delete_file, sop_create_master |
| Error/manifest management | sop_list_errors, sop_get_error, sop_get_manifest, sop_resolve_error |
| Form conversion/layout | sop_smartio_crop_to_form, sop_smartio_update_form_layout |
| Form definitions/submissions | sop_smartio_list_forms, sop_smartio_get_form, sop_smartio_submit_form, sop_smartio_list_submissions, sop_smartio_get_submission |
| Form Tasks | sop_smartio_list_tasks, sop_smartio_get_task, sop_smartio_complete_task |

### Read-only form/submission verification, 16 October 2026

Authenticated calls to the official Wiki MCP endpoint succeeded for `tools/list`,
`sop_smartio_list_forms` (`with_counts=true`) and `sop_smartio_list_submissions`
(`include_data=false`). The two requested forms were found:

| Form | Shared with Groups | Fields | Submission count | Submission evidence |
|---|---|---:|---:|---|
| Business Operating Hours Form | 764 | 24 | 1 | Group 764; `active`; `platform` and `source` are both `form-preview`; 16 October 2026 |
| Vendor Staff Registration Form | 764, 1, 114 | 9 | 6 | All six are Group 764; `active`; `platform` and `source` are both `form-preview`; 16 October 2026 |

These are source-level MCP results. The `form-preview` attribution means the
records are not established as formal operational submissions; do not present
them as verified real vendor or business-hours reports. Full answer data was not
requested or retrieved. This check does not prove that RiverChat has registered
these tools, enforces the required shared-Group authorization, or passed runtime
acceptance. A subsequent read-only `sop_smartio_get_form` call for each exact
form succeeded, but its response contains no `group_id`, `id_group`, or
`shared_with_groups` field. The tool's `list_forms` response is the observed
source for shared-group scope; `get_form` alone cannot establish authorization
for the current Group. Form ownership (`group_id`) and `shared_with_groups`
must be treated as distinct scope signals by any RiverChat adapter.

## The 13 LEAF tools registered for the chat model

1. leaf_list_tasks
2. leaf_list_subtasks
3. leaf_get_captured_task
4. leaf_get_captured_work_order
5. leaf_get_houses
6. leaf_find_houses
7. leaf_get_house_members
8. leaf_find_house_members
9. leaf_get_group_users
10. leaf_find_group_users_by_role
11. leaf_get_facility_items
12. leaf_get_facility_bookings
13. leaf_get_facility_availability

The two captured-data tools read our database snapshots, not fresh remote detail. The other tools retain source and completeness information. Registration is restricted to the authenticated primary LEAF agent and authorized Group/module.

## Existing chatbot local registry: separate, not automatically RiverChat MCP

Source inspected: `D:/LIN_RD/LEAF/LEAF_AI_chatBot/Chatbot_master_latest/src/tools/local_registry.py`.

The active dictionary contains **41 Python tools**. Several overlap the MCP catalogs; do not add 41 to 56 and claim that many distinct working MCP tools.

| Area | All active names |
|---|---|
| Email/files (7) | send_email, get_jmb_mc_emails, draft_approval_artifact_for_subtask, draft_email_for_subtask, send_approved_subtask_email, fetch_thread_messages, generate_and_upload_file |
| Forms (4) | list_form_modules, resolve_form_module, describe_form_table, query_form_table |
| Tasks/Subtasks (22) | get_task_schema, get_subtask_schema, get_task, list_tasks, count_tasks, count_tasks_in_period, aggregate_tasks, list_roles_by_group, create_task, rederive_task_from_source_content, assign_task_assignees, get_subtask, resolve_subtask_reference, assign_subtask_assignees, rederive_followup_subtasks, list_subtasks, count_subtasks, aggregate_subtasks, update_ai_subtask, update_ai_task, send_task_chatroom_update_notification, send_task_assignment_push_notification |
| Additional notifications (2) | send_whatsapp_update_notification, send_chat_update_notification |
| Schedule/date (4) | create_schedule_job, get_schedule_job, list_schedule_jobs, get_today_date |
| SOP/report (2) | search_sop, generate_report_v2 |

This is source inventory only, not proof that these are hosted, authorized or usable in RiverChat. Commented-out `list_sop_group_tree` and `index_sop_group` are excluded.

## Record-limit policy

- No adapter default of 20, no locally imposed 50/200 ceiling, no fixed Task/Subtask capture or association total ceiling.
- A caller may explicitly request a page size; the remote server validates remote limits. Omitted remote limits are omitted, not replaced with another local number.
- Local UI pagination remains navigation, with totals and next-page access; it is not a cap on all accessible records.
- Source restrictions still exist. Today's official catalog sets houses/members up to 50, Group-role users/facilities up to 200 and bookings up to 500. Removing our ceilings does not remove these server rules or prove a complete resident census.
- Authorization, tenant/Group isolation, identity/hash validation, byte/depth/JSON resource protections and clear errors remain. Oversized replies fail explicitly; they are not silently shortened to the first N records.
- Finding a named resident follows exact unit lookup and a scoped member search. A send still requires uniquely verified recipient/contact, approved content and an enabled sending integration.
