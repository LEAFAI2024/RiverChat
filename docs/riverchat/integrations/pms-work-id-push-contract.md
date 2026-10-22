# PMS Task / Work Order ID push contract

**Status: integration proposal for the PMS API owner; not implemented or deployed.**

This document describes the first of the three PMS integrations discussed with
the RiverChat team: a trusted PMS-side caller tells RiverChat which Task and/or
Work Order IDs have changed, so RiverChat can refresh those exact records for
subsequent assistant queries. It is distinct from (a) reading generated reports
and (b) writing Task/Subtask/Work Order progress back to PMS.

## Requested request body

The original request names two optional arrays:

```json
{
  "new_task_list": [2022, 2061],
  "new_wo_list": [1224, 1230]
}
```

- `new_task_list`: optional list of newly created or changed Task IDs.
- `new_wo_list`: optional list of newly created or changed Work Order IDs.
- At least one list must be present and non-empty. If both are absent or empty,
  reject the request; do not report an empty successful sync.
- Each ID must use the identifier type agreed with the official PMS API. The
  example uses integers only illustratively; it is not evidence of the source
  schema.

### Group scope must be resolved before implementation

The current capture system is Group-scoped. The PMS owner and RiverChat owner
must choose one of these contracts before enabling the endpoint:

1. Add required `id_group` to the body; or
2. Bind the service credential to exactly one Group and derive the Group from
   that credential.

Never trust a body Group that is outside the authenticated caller's allowed
scope. The endpoint must reject an unresolvable or unauthorized Group.

## Proposed behavior

1. Authenticate the PMS service caller using a service-to-service credential
   (the credential format and rotation owner are still to be agreed). Do not
   expose or reuse a staff user's browser/JWT credential as the integration
   secret.
2. Validate the Group and both ID lists, then enqueue an exact-ID refresh.
   Fetch canonical records from the official, Group-scoped PMS source; do not
   accept record contents or status changes from this ID notification body.
3. Process each ID independently and return a receipt with per-kind accepted,
   captured, and failed counts/IDs. An unavailable or mismatched source record
   is a failure for that ID, not a successful capture.
4. Make retries idempotent for `(Group, record kind, source ID, source version
   or payload hash)`. Duplicate IDs in one request must not create duplicate
   rows or duplicate work.
5. Preserve Task → Subtask → Work Order links only when confirmed by source
   data. A Work Order ID by itself does not establish its Task/Subtask parent.
6. Keep the overall result truthful: queued is not captured; partial failure is
   not full success. Provide a status/readback mechanism if the work is
   asynchronous.

Exact route, credential/header name, queue durability, response schema, retry
window, and source identifier types are intentionally **TBD** for the owning
teams to agree. Do not treat the example below as a deployed endpoint.

### Suggested asynchronous response shape (proposal only)

```json
{
  "accepted": true,
  "run_id": "<server-generated receipt>",
  "status": "queued",
  "requested": { "tasks": 2, "work_orders": 2 }
}
```

The caller should poll a separately agreed status endpoint until a terminal
status. The final result must include per-kind captured/failed totals and safe
failure codes. Do not include credentials or raw provider error payloads.

## Existing implementation boundary (verified in this repository)

The current RiverChat work module already has:

- `POST /api/auth/leaf/work/capture`: a user/session-authorized, Group-scoped
  exact Task capture. It does not provide a service-to-service push contract.
- `POST /api/auth/leaf/work/sync/captured-orders`: captures Work Order IDs
  already referenced by that account's captured Tasks/Subtasks; it is not a
  general endpoint accepting a new `new_wo_list`.
- A separate system-owned scheduled Group sync, which is not proof that this
  new ID-push event contract exists.

Therefore the incoming JSON contract above is **not currently implemented by
these existing endpoints**. In particular, a caller-supplied list of new Work
Order IDs needs a deliberate exact-ID source read path, Group authorization,
and a receipt/status contract before colleagues can call it. Do not tell the
PMS team that the proposed body is live yet.

## Owner handoff checklist

- [ ] PMS API owner confirms ID type and whether both lists refer to create
      events, change events, or both.
- [ ] Both teams choose explicit `id_group` versus a credential bound to one
      Group.
- [ ] RiverChat owner specifies route, authentication, payload limits, and
      asynchronous receipt/status schema.
- [ ] Implement exact Task and Work Order reads under the verified Group;
      define how related Subtasks are refreshed from authoritative data.
- [ ] Add idempotency, per-ID failure reporting, request authentication tests,
      cross-Group rejection tests, and retry tests.
- [ ] Deploy to a test environment and verify a real PMS event end to end
      before calling the integration available.
