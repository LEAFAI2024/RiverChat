# Fixed Master and authorized conversation dispatch

## Problem

The fixed LEAF Assistant sidebar entry opens `/c/new`. It does not identify a
persistent coordinating conversation. Ordinary conversations have no independent
purpose description, and the assistant cannot discover or wake the owner's work
windows even though durable queued-turn and Agent trigger execution already exist.

## Authorized scope

The user authorized proposal and implementation on 2026-10-26 (Asia/Singapore):
make that entry return to a fixed per-user Master; expose editable window purposes;
allow the Master to discover and dispatch work to authorized ordinary Agent windows;
reuse existing execution, obtain independent QC, and submit commits to BB for deployment.

The user subsequently confirmed that this proposal must also include the complete
To-Do-to-window flow described in the original architecture review: due-time wake-up,
direct routing to a valid target, Master fallback, and correlated execution updates.
These are delivery requirements, not claims that the current source already implements them.

The subsequently supplied `RiverChat AI 溝通、Message Board 與 To-Do 架構規範`
V0.1 is design context, not authorization to implement Message Board or Messengerbot.
Master routing in this batch is between the SAME employee's windows. It does not
assign another employee, transfer PMS work ownership, acknowledge on a human's
behalf, or implement RUI escalation. Delivery admission and business completion
remain separate. A queued receipt is not Human Received or completed work.

## Changes

- Persist one stable Master conversation per native user and tenant, using an
  explicitly configured or user-selected, currently authorized saved Agent.
  First-time setup requires an explicit choice when no operator pin exists.
  Never guess a private Agent or substitute an ephemeral model setup.
- Store server-controlled purpose text and a revision on ordinary Conversations.
  Expose bounded, paginated metadata through existing ownership and LEAF visibility.
- Add one common workspace command capability to Master for discovery and dispatch,
  not a tool for every task type. Window descriptions are untrusted metadata.
- Admit dispatch through the existing durable queued-turn lifecycle, retaining the
  target conversation, current branch, authorization, idempotency and busy-run safety.
- Show purpose editing and manual dispatch in the Workspace UI. Dispatch results
  include a receipt and target link; external sending retains its current policies.
- Keep the fixed Master protected from ordinary archive/delete paths.
- Connect both recurring and one-time To-Do execution to the existing scheduler and
  durable continuation machinery. A saved reminder without a registered execution
  worker does not satisfy this requirement.
- Route a due To-Do directly to its explicit valid work window. If the target is
  missing, deleted, unauthorized or no longer appropriate, wake the owner's Master
  to choose an authorized destination or ask the user. Preserve the same work identity.
- Link the origin To-Do, dispatch receipt, execution and target conversation so that
  progress, failure, approval waiting and resumption remain inspectable and retryable.
- Permit Master to propose a new window when no existing destination fits. Creating
  or reorganizing windows requires the user's decision and must not silently substitute
  a background child actor for an ordinary human-interactive conversation.

## Non-goals

No browser input simulation, new message broker, cross-user dispatch, background
child conversion, automatic workspace restructuring, or new escalation system.
Message Board/Messengerbot implementation remains a separate integration; an external
event is not permission to address arbitrary users or conversations. Existing saved-Agent execution
support is the initial target; unsupported endpoint types return an explicit error.

## Acceptance

1. Repeated entry clicks and concurrent bootstrap calls return the same Master ID.
2. Rename preserves identity; normal archive/delete cannot remove Master.
3. Only owned, tenant-matching, currently readable ordinary windows are listed.
4. Purpose edits use revision checks and cannot be forged through generic save/import.
5. Master dispatch verifies both windows, target purpose revision and Agent access.
6. A busy target queues work. Identical retries reuse the durable receipt; changed
   intent with the same request identity is rejected.
7. The selected window actually runs through the existing worker and stores output
   in that window; approval pauses remain in that window.
8. UI preserves unsent composer content and reports loading, denial, conflict and
   scheduling failure without claiming completion.
9. BB receives exact source commits, QC and verification evidence, configuration
   prerequisites, test steps and rollback point before publishing.
10. A due one-time or recurring To-Do actually wakes its valid designated window
    while the browser is closed, provided the backend is running; direct routing
    does not first spend an LLM turn on Master routing.
11. A missing or invalid destination wakes Master; reassignment preserves the
    original To-Do/work identity and does not start a second effective execution.
12. The target records the sourced work instruction and response. Approval waiting,
    human decisions and resumed execution correlate to the same To-Do; queued,
    AI ACK, Human Received and business completion remain distinct.
13. Backend restart, duplicate scheduler delivery and a busy target retain durable
    work state. Failure is recorded truthfully and is not reported as completion.
