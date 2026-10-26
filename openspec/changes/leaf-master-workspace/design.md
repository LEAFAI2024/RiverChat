# Design

## Existing paths

`PrimaryAssistant` currently invokes `useNewChat`. Conversation metadata and
ChatProject already live in Mongo; LEAF Group visibility is separately verified by
the existing foundation/history integration. Business SQL data is unaffected.
Schedule firing already publishes Agent trigger envelopes. `queuedTurns` persists
ordinary conversation continuations, waits for active generations, and revalidates
the persisted Agent. External event bindings instead reserve special child actors
and must not be repurposed for human-interactive ordinary windows.

## Data ownership

Conversation gains `workspaceRole`, `workspaceDescription`, and a description
revision. A deterministic UUID based on native owner and tenant identifies Master,
with the existing conversation identity unique index resolving concurrent creation.
Normal writers cannot set these server-owned fields. Master role is never inferred
from title. Purpose text does not confer access or contain executable instructions.

Workspace reads accept allowed LEAF conversation IDs BEFORE pagination; exact
reads/edits/dispatch revalidate visibility. Dispatch is same owner and tenant only.
Target Group comes from its existing binding, never the Master's current UI choice.

## API and execution

`POST /api/workspace/master` ensures the configured saved-Agent Master and binds
its initial authorized LEAF room using the existing capture contract.
`GET /api/workspace/windows` lists metadata. `PATCH /windows/:id` updates purpose
with CAS. `POST /dispatch` validates source Master, target, description revision,
current Agent access and request identity, then uses `handleAgentQueuedTurnEnqueue`.
The host input identifies the Master and source work; it is not inserted into a
browser draft or represented as a human approval.

The Master receives a common workspace capability through request-scoped dependency
injection only after its stored identity is verified. Normal rooms do not receive
cross-window coordination authority. Worker execution retains current authorization.

## Configuration and rollout

`workspace.enabled` defaults false to preserve existing deployments;
`workspace.masterAgentId`, when configured, pins an authorized saved Agent. Otherwise
the owner explicitly chooses an accessible saved Agent once in Workspace setup;
the persisted binding becomes authoritative on subsequent entry. Bounded page,
description and dispatch sizes are configurable within schema security ceilings.
BB enables this explicitly; users without a saved-Agent binding receive an actionable
setup selector and the existing Agent Builder entry. Missing Agent setup is never
replaced by an inferred model/Agent fallback.

This batch does not equate queue admission, AI receipt, human acknowledgement and
business completion. Message Board can later deliver authenticated source events
through the existing trigger boundary without replacing the internal queue.

## To-Do wake-up and Master fallback

Both one-time To-Do and recurring Schedule paths must be traced from registration
through due-time execution to a persisted target response. The existing one-time
`wake.ts` preparation is not a registered worker and is not proof of execution.
Reuse the existing scheduler/trigger/queued-turn path instead of adding browser
typing, a second broker, or an external loopback webhook for internal dispatch.

The persisted work identity belongs to the To-Do/work record, independently of the
window title. It retains the original instruction, authorized owner/native namespace,
relevant business references, origin window, optional destination, purpose revision,
due occurrence, receipt and execution references. Use existing stores where their
contracts fit; these concepts do not prescribe new tables or a duplicate task engine.

At due time, validate an explicit destination's current ownership, Group visibility,
Agent access, availability and intended purpose. A valid destination receives the
durable work directly without first invoking the Master LLM. A missing or unsuitable
destination instead wakes the stable Master with the same work reference. Master
reads window purposes and chooses a suitable authorized window, or asks the user
when ambiguous. It can propose a new window; user-approved workspace changes remain
explicit and never repurpose an event child as an ordinary conversation.

Reassignment must retain one effective execution per work occurrence. Scheduler,
Master and destination retries reuse a correlated durable identity rather than each
minting a new independent job. Revalidate authority before execution; do not guess
the current user's rights from the To-Do's old snapshot or a window description.

The destination stores the sourced instruction and subsequent responses. Human
approval pauses stay in that destination and resume the same work; user drafts stay
untouched. The work record links execution, approval waiting, failure and completion,
while instruction delivery/Human Received remains a separate status. Master provides
progress and links without absorbing all business conversation into its own history.

Backend execution must not depend on an open browser. Backend downtime, duplicate
delivery and restarts need explicit persisted failure/retry behavior. The current
proposal requires these cases to be verified and does not assert existing exactly-once
provider or external-send guarantees.

## Native identity and LEAF continuation

Business identity and native storage namespace are resolved independently. Queue
records, receipt lookup and worker envelopes use the authenticated native namespace;
Agent/Group authorization retains the authenticated business principal.

The existing queued-turn models use identity tenancy. The Master-specific adapter
runs only exact owner/tenant/conversation-scoped receipt lookup, enqueue and active
queue listing through an injected storage runner. Conversation reads, current Agent
ACL checks, principal checks and scheduling keep their original request context.
The public queue API and global queue model tenancy are not changed.

For a LEAF handoff only, trusted queue provenance carries the hash of the exact
bridge session authorized at dispatch. It never contains the session secret or
remote token. Loopback admission must prove the exact queued-turn admission fence
before resolving that reference through the existing encrypted session store.
Expired/revoked sessions fail; no latest-session substitution or permission bypass
is permitted. Restored session context is request-owned and never sent to the
browser or model. Source and target Group visibility and Agent access are renewed.

## Purpose edits, retries and admission

Accepted receipt lookup precedes mutable execution gates, after current metadata
disclosure authority has been checked. A retry compares the immutable handoff
intent and reuses its original branch and session reference. It cannot create a
second instruction or turn a changed instruction into the old accepted request.

A server-owned Conversation admission marker compares-and-sets the target purpose
revision after message preparation and before beginning queue execution admission.
A purpose edit that wins before this fence prevents the old work from starting.
Once that fence wins, the work is considered started; editing purpose affects
future dispatches and is not a cancellation command. The trusted loopback proves
the same marker and queue claim. Admission-indeterminate retries reconcile their
existing identity rather than being rejected as new work based on later edits.
