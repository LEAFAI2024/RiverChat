# WhatsApp Action Log outbox

`WhatsAppActionOutbox` in `packages/data-schemas/src/methods/whatsappActionOutbox.ts`
is a PostgreSQL delivery queue, not a sender or an authorization service. Its
caller supplies the verified tenant/owner and a real `ActionLogItem`. The caller
must resolve durable instruction text, Project authorization, CRS and approval
before producing execution events. The queue does not invent those decisions.

Call `bootstrap()` before accepting producer transactions. `enqueue(client, ... )`
uses the caller's transaction: the producer must execute `BEGIN` and commit the
send fence/outcome and event together. An autocommit call cannot provide that
atomicity and is outside this contract. `enqueueEvents({tenantId,userId,events})`
provides a separate atomic transaction for a nonempty pre-execution instruction/planning
batch, rolling back all earlier events if a later event fails. `enqueue` validates the shared schema,
canonicalizes object keys, and stores immutable TEXT. An exact duplicate is a
no-op; the same tenant/owner/event ID with any different payload is a coded
conflict. `get` returns the original event for replay, returns `null` only for an
absent scoped record, and throws on database failures or corrupt records.

The source stream is calculated inside the store from source kind, persisted
message/conversation or account/request IDs, and Project/Group scope. It is not a
client parameter. Per-stream transaction advisory locks serialize producers
before sequence allocation through commit. Instruction and tool/action/report
events therefore share source ordering even when their action IDs differ.

`claim` requires server worker authority and generates a fresh server UUID nonce for each lease. Limits are
explicit caller arguments: batch size 1–1000 and lease duration at least 1000 ms.
The caller owns configuration of these values and retry delays. Database time
governs leases. `FOR UPDATE SKIP LOCKED` claims at most one outstanding event per
source stream; an undelivered predecessor blocks that stream, including when it
is leased or delayed. Other tenants, owners and source streams can proceed.
Callers do not choose lease nonces; no token-history table or growing per-row token array is required.

For each claimed row, append the exact event to Mongo using the existing
`appendActionLogEvent` port, then call `ack(id, leaseToken)`. If Mongo accepted the
event but acknowledgement failed, re-delivery must append that same immutable
event and use exact idempotency. `retry` accepts only a machine-safe uppercase
error code, clears the active lease and retains the event as undelivered until
its delay expires. A conflict must remain visible for operator investigation; it
must never become a fabricated delivered/reported event. Both mutations reject
expired or replaced leases. The consumer has no provider-send capability.

`ack` means only that the Action Log event was persisted. It does not mean a
WhatsApp message was sent, a person approved an action, or mandatory reporting
was delivered. Those facts require their own real evidence. A reporting event
must refer to its actual terminal attempt and source. Retrying this queue must
never call the sender, generate a replacement request ID, or reinterpret an
uncertain dispatch as a failed send.

## Release boundary

The original storage batch did not wire producers or workers. The subsequent
[execution composition](whatsapp-action-execution.md) supplies those components
behind an explicit disabled-by-default configuration flag. This queue alone
does not enable them. The [format-5 backup companion](whatsapp-core-backup.md)
must be integrated before deploying a producer; it covers
`leaf_whatsapp.action_outbox` and `approved_replies` with versioned
source/isolated-restore comparison. Existing format-4 core snapshots
enumerate accounts, connections, manual sends and uploads; they do not certify
those two tables. The paired logical dump containing their data is not, by
itself, evidence that their restored rows were compared. Historical backups must
not be relabelled as having this coverage. Company table-set versions are
independent and must not be repurposed for these core tables.

The colocated `whatsappActionOutbox.postgres.integration.ts` suite uses Node's
test runner in an isolated container and refuses any database hostname except
the dedicated synthetic PostgreSQL container. It tests the actual store and
shared schema. It does not perform provider calls or a live acceptance test.
