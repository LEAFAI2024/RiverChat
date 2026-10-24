# Action Log and CRS policy storage

Authority: RiverChat CRS governance V1.0 and calculation baseline V0.5 supplied by
the user. This layer persists evidence and configuration; it does not invent CRS
scores or classify an unknown situation by matching one of the six test cases.

## Trusted composition

The caller injects its Mongoose instance into `createActionGovernanceMethods`.
Every method requires a verified, nonempty tenant. Logs additionally require their
owner's canonical user ID. Scope must come from authenticated server context, not
request-body fields. No missing tenant is translated into an unscoped query.

`createOwnedActionSourceMethods(mongoose)` uses the Message and Conversation
models already registered on that injected instance. Its resolver requires
`maxChainLength` from the caller's validated configuration on every invocation.
The models-injected resolver is available separately for isolated tests. It
checks conversation ownership, follows only the selected assistant's exact
parent-message chain and returns the first true user-authored ancestor. It never
uses a nearby message, a client-supplied quote or AI output as human instruction.
Missing source/text, unfinished/error messages, cycles and exhausted bounds fail
explicitly; operational database errors reject.

## Immutable event evidence

Instruction events preserve their complete original text and real source IDs.
Message instructions use the persisted user message ID; manual WhatsApp requests
use their durable client request ID/account scope and do not claim chat-message
provenance. An authenticated requester is not proof of human-authored text;
`contentOrigin` records that distinction.

An append is idempotent only when tenant, owner, event ID and complete validated
payload match exactly. A conflicting payload is rejected. One durable instruction
cannot be re-written through a second event ID. AI actions must reference the
previously recorded instruction and the same source/Project/Group scope. Retry
attempts are distinct events. Reports must match an existing terminal outcome for
the same action and attempt, independently of approval. Completed, failed,
blocked, cancelled and unconfirmed outcomes are never collapsed into success.

## Versioned Project policies

Policy creation uses expectedVersion 0. Updates require the exact current
version. Concurrent writes append one new version or fail with an explicit
version conflict. Every version retains the old input, new values, actor and time;
existing records are never overwritten. A missing policy returns an empty result
and does not manufacture a score, default policy or execution permission.

Project configuration is the V1.0 primary scope (LEAF Group ID, e.g. 764). Existing
group/role scope types remain representable for the previously specified
contracts. Reporting is always required. R/U/I/S/E/C/D/L integer weights,
financial weight, amount points, threshold and automatic-execution controls are
stored as explicit values without source-code business defaults. No RM amount
boundary or incomplete risk grading definition is fabricated here.

The new collections store strictly validated canonical JSON plus indexed identity
and scope fields. Historical event and policy bodies are immutable. Existing
Task, Work Order, Daily Log and Memory collections are not changed. No production
migration, seed, external send or live-data operation belongs to this source batch.


Follow-up guarantees: source readers return the stored human/assistant creation
times, never the current clock as the original instruction timestamp. The direct
`resolveOwnedUserInstruction` port reads the exact owned human row during an
executing turn. Every source node must be non-temporary, finished, error-free,
free of subagent control markers and have a real stored timestamp; private/redacted
rows without an owner-view original are rejected rather than treated as raw text.

An atomic, uniquely indexed ActionIdentity reservation binds each tenant/owner/
action ID to one source and Project/Group. Concurrent different instructions cannot
claim the same action identity. A failed event write leaves its reservation bound
for a retry of that same source, without claiming the event succeeded. Reports also
verify the terminal event's source. Required unique indexes are awaited before
these append/CAS writes.

When `authorizedProjectIds` is supplied by the trusted caller's current membership,
log queries intersect every explicit Project/Group filter with that set. An empty
set returns no events. These membership-filtered queries return Project records
only; unscoped manual requests are excluded until an explicit separate authorized
Number-owner policy is supplied by the composition owner. Owner history alone
never overrides a membership filter.


Before a first action reservation, all existing rows for that tenant/owner/action
are validated against the same source. A legacy or corrupted mixed history is
rejected before binding or appending; it is not reassigned. Unique indexes for
log IDs, action bindings and policy versions are explicitly created/awaited by the
write readiness gate, including when connection-level autoIndex is disabled.
Index failure rejects the request; no index is dropped or silently bypassed.


The invariant audit also covers execution outcomes: one uniquely indexed,
definitive completed/failed/cancelled/blocked event is allowed per action attempt.
Awaiting approval is not a definitive blocked result. Unconfirmed evidence may be
followed by an actual confirmed outcome, but success and failure cannot race into
two contradictory final records. A later retry must use a new attempt. Existing
canonical bodies remain authoritative for historical status when the newer index
projection is absent; conflicting historical outcomes are rejected before writes.
Exact idempotent re-reads also pass the source/history/binding checks. Active
request tenant context cannot be replaced through source-reader parameters.
