# LEAF To-Do storage foundation

> Historical design proposal, not a completion report. The current implementation
> and remaining wake/dispatch boundary are summarized in
> [RiverChat To-Do review](../riverchat/modules/todos.md); this proposal alone
> does not prove every item below shipped or is active in a deployed service.

## Scope

MongoDB model `Todo`, collection `leaf_todos`, registered through `createModels`.
This change adds owner-scoped HTTP list/create/update endpoints and a sidebar
To-Do page at `/todos`. The initial editor creates personal timed reminders,
with rescheduling, completion and cancellation. It does not add an MCP endpoint,
scheduler, recurrence expansion, event subscription, or outbound delivery.
No production collection or business reminder is seeded by this change.

## Contract

- Every entry has an owner, explicit status/action, purpose, source reference and
  original instruction. Memory-derived and agent-proposed entries retain their
  source; a source reference is not execution permission.
- Personal reminders may omit `work`. Official continuation requires a Group
  and Task or Work Order reference. Subtasks require the parent Task ID.
- Source IDs are opaque strings, never guessed or coerced to replacement IDs.
- Time wakes require `nextWakeAt`; event wakes require `waitingFor` and may
  also carry a timed follow-up. Dates represent UTC instants; an explicit valid
  timezone preserves the user's scheduling context.
- `deadlineAt` is separate from the next wake time. Completion requires an
  explicit completion timestamp; completion of a reminder does not complete PMS work.
- Work refs are pointers, not duplicate PMS plans. A future executor must reread
  authoritative Task/Subtask/Work Order state and confirm MCP writes before
  reporting a source update as successful.
- `contextRefs` point to supporting records/files. `lastResult` is a local
  execution summary, not proof that an external action succeeded.

## Integration boundaries

Use document `save()` for edits: full document validation and optimistic
concurrency prevent stale writes. Query updates do not provide the same cross-field
validation or revision protection and must not be exposed as an editing API.
Existing tenant isolation is applied. HTTP operations scope reads and edits to
the authenticated owner and reject client-supplied owner/work fields. Future work
link creation must validate existing LEAF Group access; the model by itself is
not an authorization gateway.

New items are persisted with `status: pending`; this is only an initial record
state, not evidence of scheduling, notification authorization, or delivery.
Timezone, work IDs, and notification permission are not fabricated.
`external_action` records intent only; an executor must separately establish
authorization, delivery receipts, idempotency and ambiguous-result handling.

Next stage: live deployment acceptance, then durable time/event dispatch and
Agent tools. Sub-agents may propose or create entries through those same scoped
tools, not bypass validation or run as an independent permission system.
