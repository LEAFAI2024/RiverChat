# Updated MCP task read verification

Checked at 2026-09-29T09:55:23.773Z (UTC). Read-only business calls; no LEAF
record was changed. This evidence is a bounded sample, not a complete task sync,
formal Login Bridge acceptance, or a grant for another account.

## Source and request

- Supplied documentation: `D:/LIN_RD/LEAF/API & MCP/MCP/AI MCP/ai_tasks_schema_and_flow.md`.
- Official Module MCP: `https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`.
- Fresh `tools/list`: HTTP 200, 24 tools.
- Read tool: `get_ai_task_details`, `include_subtasks=true`, `subtask_limit=20`.
- Exact requested IDs came from the user's Group 764 task screenshot. No ID range
  enumeration, unscoped task/work-order list, alternate endpoint, Access key,
  personal login, or mutation tool was used.
- Every successful payload was checked for the requested `ai_tasks_id`,
  `id_group=764`, and each subtask's matching parent before accepting its data.

```json
{
  "jsonrpc": "2.0",
  "id": "riverchat-known-2060-20260929",
  "method": "tools/call",
  "params": {
    "name": "get_ai_task_details",
    "arguments": {
      "ai_tasks_id": "2060",
      "include_subtasks": true,
      "subtask_limit": 20
    }
  }
}
```

The text-content JSON has actual top-level keys `ai_tasks`, `assigned_admin`,
`ai_subtasks`, not `task` or `data`. Initial shape inspection did not publish
business data until that structure and Group were verified. An initial batch
parse failed on a not-found text reply; the next read retained explicit per-ID
failures rather than filling empty successful tasks.

## Actual bounded results

| Task ID | Result    | Group        | Task fields | Assigned admin                        | Returned subtasks | RUI index | House ID |
| ------- | --------- | ------------ | ----------- | ------------------------------------- | ----------------- | --------- | -------- |
| 2060    | Read      | 764          | 63          | 237784 — Qhaliq                       | 2                 | 156       | 159836   |
| 2059    | Not found | Not verified | —           | —                                     | —                 | —         | —        |
| 2058    | Not found | Not verified | —           | —                                     | —                 | —         | —        |
| 2049    | Read      | 764          | 63          | 237587 — NURUL AIN BINTI MOHD TAJUDIN | 3                 | 176       | 159818   |
| 2046    | Read      | 764          | 63          | 237203 — Aazeen                       | 2                 | 116       | 160047   |
| 2043    | Read      | 764          | 63          | 237786 — Tan Yoke Hong                | 2                 | 156       | 0        |
| 2042    | Read      | 764          | 63          | 235764 — Management                   | 2                 | 116       | 160229   |
| 2038    | Read      | 764          | 63          | 237785 — Ken Teow                     | 2                 | 108       | 159846   |
| 2037    | Read      | 764          | 63          | 237587 — NURUL AIN BINTI MOHD TAJUDIN | 3                 | 240       | 0        |

Seven reads succeeded; two requested IDs returned `AI task with ID ... not
found.` as non-JSON text. HTTP 200 alone is not successful task retrieval. This
does not prove either record was deleted, the screenshot was wrong, or a user
lacks permission. All seven successful tasks were `pending`. House ID `0` is
the documented unlinked state, not an inferred resident identity.

## Task 2060 example

Source title: Water Leakage at Unit A-13-6 Master Bedroom Bathroom.

- Source: email; priority: medium; assigned admin: Qhaliq (237784).
- Risk score 36; urgency 60; importance 60; RUI index 156.
- Assessment version: `4.2.8-v1.7-task-capture`.
- `end_date=null`, but `expected_completion=2026-09-29 00:04:24`,
  `first_response_due_at=2026-09-29 01:05:04`, and
  `resolution_due_at=2026-10-01 21:05:04` are present. These are source datetime
  strings; timezone is not yet established, so no overdue calculation was made.
- Three source SOP references are present, including
  `2.3-Hillcrest-Complaint-Work-Order-V1.1.md`.
- `ai_editable=1`, `ai_auto_apply_allowed=0`. These are record governance flags,
  not a replacement for the user's Access Right or a mutation authorization.

| Step | Source action summary                                             | Assigned user           | Owner role        | Linked Work Order |
| ---- | ----------------------------------------------------------------- | ----------------------- | ----------------- | ----------------- |
| 1    | Inspect leakage on site and capture evidence                      | 209183 — Teow Wei Yoong | maintenance_ops   | 1141              |
| 2    | After inspection verifies the source, notify the upper-unit owner | 235764 — Management     | management_office | None (`null`)     |

Both returned steps are pending. Their response order was step 2 then step 1;
display/analysis must use `step_index` and actual dependencies, not array order.
These action summaries are shortened from returned text, not new instructions.
Subtask assignment is nested under
`assigned_users[].ai_subtasks_users.id_user` and
`assigned_users[].usertb.legalname`; it is not a flat `assigned_users[].id_user`.
Source internal subtask IDs are not exposed as user-facing references here.
Contact fields were returned but are not reproduced in this report.

## Boundaries still needing evidence

1. `get_ai_tasks` still advertises only `status`; no explicit Group, limit or
   cursor. Do not fetch every Group and filter afterwards to obtain 20 samples.
2. `get_ai_task_details` advertises recent subtasks with a maximum of 20, without
   total/has_more/cursor. Sixteen returned steps are not proof of all steps.
3. `get_work_orders` still advertises status/priority/limit (max 50), without
   Group, exact Work Order ID or cursor. Linked IDs are not full Work Order reads.
4. RUI aggregate scale/formula, datetime timezone, full pagination, update cursor
   and per-user business visibility still need authoritative contracts/evidence.
5. This endpoint accepted these reads without an Access key. Its tenant/user
   enforcement must be confirmed before integration; do not treat unauthenticated
   catalog/business success as a complete production security contract.

No full raw business snapshot, cloud work table, scheduler, or task connector was
created. Only this bounded, contact-minimized verification report is retained.
