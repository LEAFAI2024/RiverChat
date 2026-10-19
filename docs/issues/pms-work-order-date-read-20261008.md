# Expose Work Order dates in the existing MCP read response

## Purpose

RiverChat users need to see the actual Work Order dates in the Work Orders list and detail. This request concerns read responses only; no direct MySQL access, database credentials, database schema changes, new permission model or write test is requested.

## Behavior verified on 2026-10-08

> Historical source observation from 2026-10-08. Recheck the live published
> contract before treating these fields or responses as current.

On 8 October 2026, we called the official JSON-RPC endpoint:

`https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`

1. `tools/list`: `get_work_orders` supports `id_group`, `work_order_id`, `status`, `priority` and `limit`. No separate Work Order detail read tool was advertised.
2. `tools/call`, name `get_work_orders`, arguments `{"id_group":764,"limit":1}`: returned Work Order 1164 / Group 764.
3. `tools/call`, name `get_work_orders`, arguments `{"id_group":764,"work_order_id":1142,"limit":1}`: returned Work Order 1142 / Group 764.

Both reads returned `isError: false`, no structuredContent, and exactly these text field labels:

`ID | Group ID | Title | Status | Priority | Created By`

Neither response included `date`, `due_date`, or a creation timestamp. Record titles and personal fields are omitted here deliberately.

The live catalog advertises `date` and `due_date` on `create_work_order` and `update_work_order`, with YYYY-MM-DD semantics. Thus those existing fields can be written, but the current read summary does not expose them. We did not create or modify a Work Order during this investigation.

## Source follow-up (2026-10-18)

The current workspace source now parses and returns source `date` and `due_date` for both Work Order list records and exact full-detail records, and the Work Orders page renders those fields when present. See [the current Work Orders module](../riverchat/modules/work-orders.md), [the reader service](../../packages/api/src/leaf/workorders/service.ts), and [the page](../../client/src/components/Leaf/WorkOrders/index.tsx). This is source-level evidence only: it does not prove that the live PMS response contains the fields or that a deployed UI/API pair has passed acceptance. The 2026-10-08 observation below remains unchanged and historical.

## Requested change (original request, 2026-10-08)

Please include the actual source `date` and `due_date` in both Group-list and exact-ID `get_work_orders` responses, preferably as explicitly named structured fields. Preserve the exact Work Order ID and Group ID in each record and existing authorization behavior.

If an existing creation timestamp is also available, please expose it under its documented field name and describe its semantics and timezone. Do not substitute the start date or request time for creation time. This is not a request to create a new timestamp column if none exists.

Null and missing must remain distinguishable: return a null for a known blank source date; do not fabricate a date/time. Date-only YYYY-MM-DD values must remain date-only. For actual timestamps, document timezone and precision; no midnight time should be added to a date-only value.

Please document the response format so the RiverChat reader can map it without guessing field names or parsing arbitrary prose. If the text format changes, document the migration or versioning behavior for existing clients.

## Why needed

At the time of the 2026-10-08 observation, RiverChat mapped the observed six-field summary and deliberately left unreturned date fields absent. The 2026-10-18 source follow-up above records the later reader and page changes; neither source code nor this note proves that the live PMS currently returns dates or that the deployed UI/API pair has passed acceptance. We will not substitute synchronization time, Task/Subtask dates, ID ordering, current time or another record's date.

## Acceptance criteria (not evidence of completion)

- Authorized Group list returns actual dates for records with dates and explicit nulls for known blank dates.
- Exact-ID read returns the same dates and exact Group/Work Order identity.
- Date-only values remain date-only; timestamps include documented timezone semantics.
- Existing unauthorized Group behavior is preserved.
- No database access or credentials are required by RiverChat.

## Corrections to earlier assumptions

This issue is not the earlier direct-SQL connectivity investigation. Direct SQL access was our integration mistake and is not requested. Group and exact Work Order ID filtering already work in the two tests above and are not being re-requested. The remaining request is specifically to expose source dates in the existing read response.
