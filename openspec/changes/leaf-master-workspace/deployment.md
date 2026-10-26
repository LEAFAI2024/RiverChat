# Master wake deployment and acceptance

This is an owner implementation checklist, not evidence that the running service has changed.

## Operator configuration

Use an existing saved Agent with the intended model and capabilities. Do not substitute an ephemeral Agent or guess a database ID.

```yaml
workspace:
  enabled: true
  masterAgentId: <actual saved Agent ID>
  todoWake:
    enabled: true
    pollIntervalMs: 5000
    batchSize: 25
```

Keep the existing namespace authority configuration. The worker re-resolves it; do not move old native-absent content into the business identity tenant. The operator-level flag must be enabled before per-user settings can offer executable To-Dos. HTTP creation also checks that the producer actually initialized.

The user needs the formal LEAF_TODOS USE/CREATE grant and current access to the saved Master/target Agent. All execution paths revalidate the authenticated owner. LEAF work uses the exact original session reference; an expired or revoked session blocks execution and is shown as a failure code. This change never chooses another login session.

## Minimal user test

1. After BB deploys the verified commit/image, click the fixed top-left LEAF Assistant entry. Configure the saved Agent if required. Send one message and wait for its answer so that a real parent branch exists.
2. In To-Do, add a one-time entry with instruction `Say hello and identify this scheduled To-Do`, a time about one minute ahead, and wake target LEAF Assistant (Master). Save once.
3. Close the browser tab while keeping the backend running. Reopen Master after the due time. Confirm one sourced work instruction and its actual AI response exist in that same chat.
4. Inspect the To-Do. Queued/running/waiting/completed refer to that precise execution, and the link must open the work chat. `AI turn completed` does not claim a business workflow or external send succeeded.
5. Repeat with an existing started work window. Change its description before the due time and verify routing to Master. A revoked visibility grant must reject rather than be mistaken for deletion.
6. BB-controlled restart/duplicate-publication testing must demonstrate that a reserved outbox is recovered with the same occurrence key and branch. An acceptance receipt must not create a second generation.
7. Exercise an actual approval-required action: the work waits in its chat and resumes through the existing approval path. No automatic WhatsApp/email send is introduced here.

## Rollout boundaries

The new timed worker is instruction-only one-time execution. Existing recurring Schedule records keep their existing engine; recurring Master fallback/correlation is not established by these tests and remains an explicit proposal task. Structured `work`/`resume_work` To-Dos are rejected until their official Group/resource authorization verifier is connected. Free-text instructions may query only through the Agent's existing authorized data paths.

Missing/changed generation evidence produces needs-attention rather than fake completion. Durable terminal-host settlement writes the result before the generation is cleaned up; repeated settlement must preserve the original completion time and revision. A rejected source/result write retains the existing terminal-host recovery evidence.

## Rollback

## Compatibility and delivery unit

Both activation flags default to false in `packages/data-provider/src/workspace.ts`.
`packages/api/src/todo/runtime.ts` returns before constructing a producer unless
both are enabled. Loading the new server adapter alone does not start timed work.
Conversation workspace metadata and To-Do execution/occurrence fields default to
undefined; existing documents do not require a backfill or gain executable intent.

Ship the data-provider contracts, data-schema methods, API package, server wiring
and frontend together. Workspace dispatch depends on queued-turn provenance and
the original-session admission binding; the To-Do host additionally depends on
the same queue and durable occurrence methods. Content cleanup uses the same native
namespace boundary: `user/erasure.ts` requires `nativeDataScope`, supplied by
`user/erasureAuthority.ts` through the admin resolver, self-deletion controller and
`config/delete-user.js`. Do not ship the required contract without those callers,
or ship dispatch without its server-owned provenance and Master protections.

This is additive persisted metadata, not proof of arbitrary mixed-writer safety.
Do not run old and new workers concurrently over executable records. Before an
older binary rollback, disable admission, settle or explicitly inspect active
generations, and retain source/queue receipts. An older schema may not understand
new execution state; do not edit those records using an older writer. No destructive
schema migration or authority substitution is part of this release.

## Rollback procedure

Disable `workspace.todoWake.enabled` and deploy/restart under BB's normal maintenance procedure. This stops new producer admissions; it does not retract an already-admitted generation. Preserve the durable To-Do occurrence and queued-turn receipts for investigation. Never delete an outbox or reset a running occurrence merely to make a retry appear successful.

Record the final source SHA, image/bundle IDs, focused test counts, final-SHA independent QC, and observed acceptance result in the BB handoff. Any unexecuted integration or live scenario must remain listed as a verification gap.
