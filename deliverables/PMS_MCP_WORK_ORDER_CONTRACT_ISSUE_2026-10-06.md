# Issue: Work Order detail and complete Group enumeration in PMS MCP

**System:** LEAF PMS MCP (`https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`)
**Observed:** 6 October 2026
**Priority:** Integration blocker for a complete local Group Task and Work Order mirror; exact Task lookup and Work Order summary lookup work.
**Scope:** Read-only MCP contract. This issue does **not** concern our internal MySQL connectivity.

The live `tools/list` catalog was rechecked on 6 October 2026 after the local integration repair; the three input schemas below are still as described. No source data was changed.

## What already works

The published `get_work_orders` tool now accepts both `id_group` and `work_order_id`. Please do not treat those filters as missing. We called it with Group **764** (Hillcrest) and Work Order **1016**:

```json
{
  "jsonrpc": "2.0",
  "id": "verify-wo-1016",
  "method": "tools/call",
  "params": {
    "name": "get_work_orders",
    "arguments": { "id_group": 764, "work_order_id": 1016 }
  }
}
```

The call succeeded (`isError: false`) and returned exactly this text:

```text
ID: 1016 | Group ID: 764 | Title: Inspect reported issue at Block B Unit 21-1 | Status: pending | Priority: medium | Created By: System
```

This confirms an exact, Group-filtered **summary** read. It does not establish that the Work Order's full source record, workflow, form/worksheet, assignment, or Task/Subtask relationships are available. We currently store this response as `summary_only` and must not present it as full detail.

## Gap 1 — exact Work Order detail

Please identify the published read-only tool/API that returns the **complete available source record** for an exact `id_group + work_order_id` pair. If no such tool exists, please expose one, or extend `get_work_orders` with a documented detail mode. Keep the source's real field names and values; do not synthesize missing fields.

The response needs to make these distinctions explicit:

- The Work Order exists in the requested Group versus does not exist or is not authorized.
- A field/relationship is genuinely absent in PMS versus omitted by a summary projection.
- Related Task/Subtask IDs, assignees, workflow/status history, and form/worksheet references are returned **only when the source actually contains them**. If another existing tool owns a relationship (for example, `get_work_order_assignees`), document the join key and how to obtain the complete data safely.
- The returned `id_group` and `id_work_order` match the request, so our local capture can reject cross-Group or mismatched records.

We do **not** assume every Task has a Work Order, or every Work Order has each of these relationships. Null/empty values are acceptable when explicitly defined.

## Gap 2 — proving a complete Group Work Order inventory

The published `get_work_orders` input schema has `id_group`, `status`, `priority`, and `limit` (default 100, maximum 5000), but no documented cursor/offset/page or `total`/`has_more` output contract. Please confirm how a client should retrieve **all** accessible Work Orders in one Group without silently stopping at the limit. If the Group can exceed 5000 records, a stable page/cursor and a completeness marker are needed. If another existing endpoint already solves this, please point us to its published contract and a working read example.

## Gap 3 — proving a complete authorized Group Task inventory

The live `get_ai_tasks` input schema accepts only `status`; it has no `id_group`, cursor/offset/page, or date-window inputs. A read-only `get_ai_tasks(status=pending)` call returned 500 text rows, with no `total`, `has_more`, or continuation token. An exact `get_ai_task_details(ai_tasks_id=2061, include_subtasks=true, subtask_limit=20)` call returned the requested Task and three Subtasks, but its contract likewise has no Subtask total or completion marker. These results do not prove that 500 Tasks or 20 Subtasks are complete source inventories.

The existing authenticated PMS Task Management page for Group 764 showed **Total Tasks: 418** after selecting Assignment = All on 6 October 2026. This is UI evidence that the earlier local capture of 100 Tasks is not the complete displayed Group inventory. The browser sent `POST /pms/livewire-ce9b4916/update` when the filter changed; that endpoint is the page's internal Livewire transport, not a published integration API. RiverChat will not use it as a hidden scraping/sync substitute. The UI total is an observed page count, not proof of an independently documented API contract or of future source completeness.

Please point us to an already published, read-only Group-scoped paginated Task list, if one exists. Otherwise, add `id_group` and stable pagination with an explicit completion marker to `get_ai_tasks`; document how it applies the authenticated LEAF user's permissions and the source date/status fields needed for all pending Tasks plus a rolling next-30-day window. For Task details, document whether `subtask_limit=20` is complete for an exact Task or provide pagination/total for larger Tasks. We must not fetch an unscoped list and silently filter it locally, and must not label a partial capture as the Group total.

## Acceptance examples requested

1. A documented, read-only exact detail call for Group 764 / Work Order 1016, including the complete response shape and field meanings.
2. A Group 764 inventory example showing how the client detects and reads every page and knows when enumeration is complete.
3. Explicit behavior for nonexistent, unauthorized, and cross-Group Work Order IDs.
4. Clarification of which published tool supplies any Task/Subtask links and assignee/history records, if those links exist.
5. A complete, authorized Group 764 Task-list example showing every page and its completion marker, plus Subtask completeness for a Task with more than 20 Subtasks if such a Task exists.

No database credentials or production mutations are required for this issue. We can adapt our local reader to the confirmed contract and then run an authenticated end-to-end sync test.
