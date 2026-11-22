# To-Do wake execution

## Registered path

Both server entrypoints initialize the thin `services/TodoWake.js` adapter after the existing Agent trigger service is ready. Lifecycle, identity policy and terminal settlement live in `createTodoWakeHost` under `packages/api/src/todo/host.ts`. It uses `createTodoExecutionRuntime`, the existing idle-recovery loop and durable queued-turn lifecycle. It does not manipulate browser input or start a separate broker. Shutdown stops the producer before generation teardown.

Activation requires `workspace.enabled: true` and `workspace.todoWake.enabled: true`. Defaults remain disabled. All scheduled Agent work uses the configured saved Master Agent and a started, accessible Master conversation as the trusted handoff source. A reminder created in a fixed Special Agent chat still targets that server-resolved Agent and its dedicated conversation; the due-time worker rechecks both and fails if either changed. Master is the source authority, not a fallback destination for a changed Special Agent target. Deployment and authenticated acceptance are still required; source registration is not proof that the deployed server is running this version.

## Creation and authority

A new one-time To-Do may explicitly select Master through the user endpoint. That endpoint rejects arbitrary conversation targets. The chat capability tool binds a reminder to the Special Agent active in the current fixed-Agent chat, or Master from other chats. The server binds the current native principal creation timestamp, identity tenant, native content namespace, original LEAF session reference and Master Agent. Public input cannot set these authority fields. Legacy `notify_user` records remain reminders; they are not silently converted to executable work. Legacy assigned wakes without a server-bound Agent ID fail closed, move to `needs_attention`, and are removed from due scans. The UI offers a replacement flow to recreate one as a Master reminder because the legacy Agent identity cannot be recovered safely. Task and Work Order wakes are deferred in this release; due records requiring their official work authority move to `needs_attention` and are removed from due scans instead of retrying on every poll.

At each scan, the worker re-reads the principal, deletion fence, namespace authority, current role/config and exact original LEAF session. Native storage operations use explicit owner/tenant predicates; identity role checks stay in the identity tenant. Expired or revoked authority blocks execution, and the failure is logged with the To-Do ID. No replacement login/session is selected.

## Reservation and recovery

A due timed record is atomically moved to running with a durable occurrence containing source revision, due time, selected window, description revision, parent branch and stable client request key. This CAS increments the document version and competes with HTTP edits. Active occurrences cannot be edited or manually marked complete; the user handles approvals in the work chat. The outbox is recovered after restart using the same key/branch. Queue acceptance followed by a failed source receipt save does not authorize a fresh key.

The destination and current permissions are revalidated at queued admission. A trusted To-Do provenance record permits waking Master itself only when the queue claim matches the durable source outbox; public request metadata cannot grant this exception. Ordinary Master self-dispatch stays forbidden.

## Progress

Queued, admitted, waiting-for-approval and terminal states are separate. Queue admission never means completion. The monitor compares the exact queued receipt generation ID/creation timestamp, owner, identity tenant and conversation against the generation manager. A complete AI turn completes the occurrence; approval waits in the same chat. Missing or replaced generation evidence becomes `needs_attention` with an explicit failure code, not fabricated completion or automatic duplicate execution. The To-Do shows a link to the actual work chat.

## Scope and verification

Recurring schedules retain the existing Schedule service. This change adds one-time timed To-Do execution; it does not add automatic WhatsApp/email sending or upgrade existing reminder-only rows. A rollback must retain the `/api/todos` guard that rejects `wake.target === 'window'`; reverting to a pre-guard binary would restore arbitrary chat targets. Feature activation, current-role/session scenarios, restart and real UI acceptance must be checked before release. Unit and data-store tests are source validation only; record the exact executed suites/counts in the owner handoff.
