# Todo wake integration gate

Status: blocked and unactivated. `wake.ts` prepares the existing durable trigger delivery
shape and provides a source guard, but no production `TodoWakeSource`, enqueue caller,
worker hook, runtime initialization, or completion writer has been installed.

Independent quality review found that a generic verifier exception is retryable in the
delivery engine. The callback now has an explicit boolean contract: `false` denotes a
permanent authorization denial and is mapped to a nonretryable coded error; exceptions
remain retryable for transient verifier failures. This contract alone does not install
or validate a production verifier.

## Current source disposition

- The recurring To-Do view uses the existing Schedule UI/service. The API initializes
  that Schedule engine, and Schedule firing publishes through the existing durable
  agent-trigger service. This execution path is for Schedule records; it does not read
  or dispatch `leaf_todos`.
- The one-time To-Do handler stores `action=notify_user`, does not explicitly bind an
  `agentId` or `tenantId`, and does not enqueue a trigger. A tenant plugin may provide
  ambient tenant context; the handler does not require it. A stored `pending` Todo is
  therefore not evidence that a notification was delivered or agent work was scheduled.
- After verifying the scoped Todo identity, the wake adapter rejects `notify_user` as
  `TODO_WAKE_NOTIFICATION_PATH_UNAVAILABLE`, before requiring an agent binding. Without
  an ambient tenant, the handler-created record fails the tenant-scope check first. The
  action must not be mapped to `prepare_content` or `resume_work`; those actions dispatch
  agent work and are not a notification contract.
- No notification recipient/channel, persistence/acknowledgement contract, or production
  Todo worker is defined in the inspected To-Do scope. Until those exist, delivery stays
  unavailable; the API continues to support storing/listing/editing the one-time Todo
  record only.

## Verified contracts

- `handlers.ts`: create fixes `action` to `notify_user`; input accepts only title,
  purpose, time and timezone. There is no explicit agent binding. In the handler test
  context there is also no tenant binding. This record is not enqueued by create.
- `handlers.ts`: update reads the owner's Todo, compares `__v`, rejects `running`,
  then saves. `schema/todo.ts` enables optimistic concurrency for competing saves.
  A read is not a claim. The queue never transitions this Todo to `running`.
- `agents/triggers/service.ts`: enqueue persists a prepared envelope; the worker's
  dispatch checks the active principal and calls the existing host directly. There
  is no source guard dependency. A Todo-only wrapper outside that worker is insufficient.
- `methods/triggerDelivery.ts`: the delivery-key unique index plus fingerprint
  comparison deduplicates identical ingress retries. Queue claim/settlement fences
  operate on the delivery document, not the Todo document.
- The service exposes user-wide drain/purge, not cancellation by Todo/revision.
  The queue terminal statuses are `succeeded` and `dead`, not `cancelled`.
- The host forwards source metadata and obtains current endpoint authorization,
  but metadata itself neither revalidates nor fences the source.
- The wake guard now requires an injected current Group authority verifier before
  dispatching a work-linked Todo. With no verifier it rejects
  `TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE`; a verifier rejection propagates before
  host admission. Its callback returns `true` for current authority, `false` for
  permanent denial (`TODO_WAKE_WORK_DENIED`, nonretryable), and throws on a verifier
  outage so the delivery engine can retry. No production verifier or worker
  composition is installed.

## Concrete unsafe sequence

1. Worker reads an active Todo at revision N.
2. A cancellation/reschedule saves revision N+1 successfully.
3. A read-then-callback source still dispatches its revision-N envelope.

The delivery lease, ordering lane, another source read, process-local mutex, or an
uncommitted Mongo transaction around an HTTP call does not make that sequence atomic.
An HTTP admission cannot be rolled back by aborting a database transaction.

Using `status=running` alone is also insufficient: without occurrence identity,
claim fencing and recovery rules, a crash strands the Todo, or a retry incorrectly
rejects an already-admitted occurrence. Restoring the old status unconditionally
would overwrite newer source decisions. No such substitute is implemented.

## Required integration work before activation

1. Define a notification recipient and channel contract for `notify_user`, or separately
   define explicit authenticated agent/action/tenant binding for agent execution. Keep
   personal notifications separate from agent execution; do not guess a default agent,
   tenant, recipient or conversation. Decide the treatment of tenantless existing records.
2. Add durable occurrence admission state and a compare-and-set transition scoped by
   tenant, user, Todo id, source revision, due time and exact occurrence identity.
   Cancellation/rescheduling must contend with this same state and define which
   decision wins at admission. Audit all writers, not only the HTTP handler.
3. Define cross-replica claim recovery and ambiguous-admission handling. Reuse the
   existing host idempotency key. Preserve ambiguous claims; compensate only when
   non-admission is definite. Lease expiry alone must not authorize a stale dispatch.
4. Implement the resulting source contract in data-schemas and opt-in guard composition
   in the trigger service's actual worker dispatch path. Keep principal checks,
   host authorization, tenant context and shutdown/abort behavior intact. The present
   `withCurrentTodo` callback requires edit serialization through admission; a plain
   `findOne` implementation is explicitly invalid.
5. Add durable Todo-to-queue publication/reconciliation. Saving a Todo and then
   enqueueing separately has a crash gap. Queue staging recovery only repairs rows
   already inserted; it cannot reconstruct an occurrence never enqueued. Reschedule
   must publish the replacement and reject/retire the superseded occurrence.
6. Treat queue `succeeded` with host result `started` as admission evidence, not Todo
   completion. Bind completion/failure to the exact occurrence and validated result.

This spans Todo types/schema/persistence, edit/input contracts, trigger service and
potential host admission/lifecycle hooks. It is not a safe change confined to `wake*.ts`.

## Verification gate

`wake.integration.spec.ts` uses an isolated MongoMemoryServer, real Todo handlers and
real queue persistence. It starts no worker and sends no agent HTTP request. It proves
durable ingress deduplication and demonstrates that cancellation/rescheduling neither
fence an acquired read nor automatically retire/publish queue occurrences.

Before activation, require replica-backed tests for concurrent edit/admission, lease
reclaim, restart between source-save/publication, ambiguous host acceptance, shutdown,
scope/authorization denial and exact-occurrence completion. Reject rollout if any
cancelled/superseded occurrence can be newly admitted after its edit wins.
