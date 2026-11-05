# PMS Work Order editor field parity proposal

**Status:** Contract request for the PMS/KpiSync API owner; no new API fields are assumed to exist.

**Scope:** Existing Work Order read, update, assignments, findings, attachments, and readback in the authorized Group.

**Reference:** PMS Work Order editor screenshots supplied by the user and the current RiverChat/KpiSync MCP contracts.

## Purpose

RiverChat's Work Order operating page should present the same operational fields as the PMS editor. Staff and AI-assisted updates must be saved to PMS and then read back from PMS before RiverChat presents them as current. A locally edited value or successful transport status alone does not establish that PMS stored it.

This proposal asks the PMS owner to identify the existing supported operation or provide an approved contract change. It does not authorize direct database writes or invent MCP field names.

## Current contract evidence

The local published `update_work_order` contract currently accepts only `id_work_order`, `title`, `content`, `status`, `priority`, `date`, and `due_date`. Assignment has separate read/write tools. Work Order detail may return Category/Subcategory IDs, Asset/Location IDs, Area/Scope, Comment, Summary, and selected status milestone timestamps. `create_work_order` accepts one already-uploaded photo URL and photo metadata; local documentation does not define binary upload or adding attachments to an existing Work Order.

These details are source/documentation evidence. They do not establish that the live PMS endpoint currently has other capabilities.

### Archived KpiSync source review

Read-only inspection of `D:/LIN_RD/LEAF/KpiSync/KpiSync-main.zip` found legacy routes in `routes/api.php`, including `POST /v1/update-submission-work-order` and `POST /v1/on-save-work-order`. The update controller accepts a JSON `workorder_data` payload and updates an Announcement by `id_announcement`; neither the controller nor its token middleware checks the authorized Group. This archived source does not prove either route is deployed, and these routes are not safe to call from RiverChat as-is. The PMS owner must confirm a supported Group-scoped operation or provide one with field allowlisting, actor authorization, and exact-ID readback.

The archive contains Work Order photo metadata in models but no matching upload/attachment route or handler was found in the scanned PHP/JS/TS source. This is not proof that a live service lacks one; it means this archive cannot supply the missing upload contract.

### Additional legacy LeafWeb source evidence

Read-only inspection of `D:/LIN_RD/LEAF/LeafWeb/LeafWeb-master` found related legacy behavior that can guide the PMS/MCP contract, but does not prove the live MCP exposes it:

- `api/flight-work-order.php` updates only title, description, status, priority, start date, and due date. Its route-level Group guard is commented out, and the update loads by announcement ID; do not call or expose this route as a Group-safe MCP operation without a separate authorization audit.
- `resources/Leaf/Database/Announcement.php` configures Work Orders to support `feedback_summary` and summary photos, including assignee photo uploads; the configured limits are 15 MB per image, up to 9 images, with GIF/JPEG/JPG/PNG accepted.
- `ajax/announcement/viewed-get.php` accepts a summary image one at a time, appends it to the existing summary-photo metadata with `summary_remark`, and checks manager or assignee access. This is session-backed legacy AJAX behavior, not a confirmed external upload contract. An MCP adapter must derive the actor from trusted authentication, enforce Group and assignment scope, and return a verifiable receipt.
- `Announcement.php` reads `feedback_status_history` for the legacy timeline. The official MCP detail response observed so far exposes selected milestone timestamps, not the complete event list or actor display names.

This evidence shows that some requested workflow concepts exist in the legacy PMS source. The next API request should ask the PMS owner whether these operations are available behind a supported, Group-authorized MCP/API boundary, or whether that boundary must be added. It does not authorize direct database access or use of the legacy endpoints from RiverChat.

## Field contract requested

For every field, please provide the exact supported operation and field name, type, allowed values, Group authorization behavior, null/clear semantics, validation, sanitized request/response examples, and the exact-ID readback method.

| PMS editor section | Contract requested | RiverChat requirement |
|---|---|---|
| Main Category / Subcategory | Readable names and valid parent/child IDs; update operation and whether both IDs must be sent together. | Display names, preserve Group scoping, and only enable edit when PMS confirms update support. |
| Status / Priority | Enumerated source values and mapping to visible labels, including `medium` versus `normal`. | Preserve source values and show the authoritative value returned after update. |
| Work Order Date / Due Date | Date/time and timezone semantics, accepted format, clearing behavior. | Display and update without timezone shifts or silently clearing unreturned values. |
| Assign Users | Canonical user display name and email fields; assignment read/write receipt and add/replace semantics. | Show people by name and email; preserve the existing separate assignment operation. |
| Asset / Location / Area | Asset and Location lookup by authorized Group, human-readable names, writable IDs; clarify whether Area maps to `scope` or another field. | Render the same recognizable asset/location/area choices as PMS; do not show opaque IDs as if they were names. |
| Remark / Comment | Append or replace behavior, authorship/time metadata, maximum length, exact readback field. | Record staff progress in the PMS Remark/Comment channel and preserve earlier updates when the source is append-only/history-based. |
| Findings / Summary | Findings collection schema, photo association, add/edit semantics, and relationship to Summary/Comment. | Support multiple findings entries where PMS does, each with its own evidence and remark. |
| Photos / evidence | Authorized upload operation, supported image types/size/count, mobile camera-compatible flow, attachment association, receipt and readback. | Capture or select multiple photos on the operating page and associate them with the correct Work Order/finding. |
| Timeline / status history | Full event schema, ordering, actor identity, event types and read operation. | Show source-authoritative status and work history with actor and time where supplied. |

## Required update/readback behavior

1. Validate the requested Work Order ID and Group using the existing PMS authorization boundary.
2. Return an explicit success receipt containing the affected Work Order ID and enough source revision/timestamp information to identify the committed change, or a typed failure that distinguishes rejection from an unknown transport outcome.
3. Provide an exact-ID, Group-scoped read after mutation that returns the authoritative updated field values and associated attachments/history.
4. Define retry/idempotency behavior for timeouts so RiverChat cannot accidentally duplicate a remark, finding, or photo.
5. Keep Task, Subtask, Work Order, assignment, and attachment relationships explicit in the response; do not require title-based fuzzy matching.

## Requested sanitized evidence

- Current `tools/list` (or equivalent official schema) for the relevant read, update, assignment, lookup, findings, and upload operations.
- One exact-ID detail response with representative nonempty fields, with personal data removed or replaced by safe fixtures.
- One controlled update receipt and the matching exact-ID readback.
- One rejected Group/permission request and its safe error response.
- For attachments, upload receipt, association response, and readback showing multiple files attached to the intended Work Order.

Until this contract is supplied and verified, RiverChat should keep unsupported fields clearly identified as unavailable/read-only and must not report them as saved to PMS.
