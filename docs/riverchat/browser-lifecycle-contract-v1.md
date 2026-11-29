# User Browser lifecycle contract v1

Product requirements confirmed by Lin on 2026-11-29 (Asia/Singapore).
Implementation, deployment and visible acceptance remain separate milestones.
The [simplification audit](browser-simplification-audit-20261129.md) inventories
confirmed duplicate work, conflicting state transitions and remaining gaps.
This document specifies the intended contract; its presence does not assert that
the API or Engine already implements it or authorize a new deployment path.

## Scope and authority

Persistent lifetime applies only to a Hub-authorized user actor with
`run_source: "browser_ui"` and the RS256-signed claim
`session_lifetime: "until_closed"`. An unsigned request field cannot select it.
Ordinary chat/task Browser runs retain their existing bounded lifetime.

Hub and Engine reject an ambiguous persistent grant containing `run_deadline_at`.
The API must not supply `CapabilityExecutionContext.deadlineAt` for this lifetime.
The initial open grant may omit `session_id`; later session operations must bind
the exact session. Tenant, actor, run, source reference/revision and action remain
validated. Short operation grants retain their expiry and fresh single-use JTI.
Persistent lifetime never makes an expired grant usable.

## Operations and state

| User action or event                             | Required behavior                                                                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open                                             | Resolve the owner's existing session before creating; serialize duplicate opens within the same scope. Do not share across owners.                                                                                             |
| Hide                                             | Release the visible stream subscription; preserve session, page and controller.                                                                                                                                                |
| Show or reconnect                                | RiverChat supplies its verified request context and internal connection credential for the same live session. Do not introduce a second user authorization flow. A failed viewer handshake does not imply process termination. |
| Operation authorization expires                  | Deny the operation, retain the session and allow fresh current authorization for that same identity.                                                                                                                           |
| Elapsed idle or former lease limit               | Do not close, retire, cancel or forget the persistent session/run.                                                                                                                                                             |
| Background renewal                               | Do not schedule lifetime-renewal timers, requests or retry loops for persistent sessions, including Viewer exchange.                                                                                                           |
| Close                                            | Confirm once, serialize with pending open/action, send one close request and verify cleanup before declaring success.                                                                                                          |
| Close failure or uncertain response              | Preserve the true state and safe failure code; allow leaving the panel, with no automatic close resubmission.                                                                                                                  |
| Host shutdown, crash or confirmed Engine closure | Report the real reason. Never claim the session survived or silently create a replacement.                                                                                                                                     |

An established authorized Viewer subscription must not be deliberately disconnected
at each short credential expiry and rebuilt as a lifetime-renewal mechanism.
Expired Viewer credentials still cannot initiate new HTTP access. Persistent subscription
authorization must explicitly cover the owner/run/session and support termination
on actual authorization revocation, Hide or Close. The API/Engine adapter must
demonstrate that revocation path before claiming this behavior implemented;
removing an expiry timer without that authority is not sufficient verification.

An established persistent MCP transport must likewise remain connected without a
300-second teardown or background replacement. Its original transport credential
may identify only that exact already-authenticated transport after its initial
expiry; it cannot initialize another transport or select another owner/session.
Each tool call still requires a fresh valid operation grant. Validate the service
credential once per incoming request, with the established server-owned transport
binding determining continuation, rather than failing one check and repeating it.

Current permission checks apply on each operation. Losing authorization must not
be translated into a false `session ended` report or authorization-timeout cleanup.
An explicit security or administrative termination remains a distinct operation,
with its own authorization and recorded reason.

### Actual account or permission revocation

RiverChat owns the authoritative signal after a logout, account removal/disable,
or Browser permission change has actually committed. A failed database request,
policy-service outage, internal credential expiry or network timeout is not a
revocation signal. Browser must not discover this by polling another permission
service or introducing a parallel user login.

The matched API/Engine implementation must deliver that trusted signal to the
exact tenant/actor/run/session, invalidate its existing Viewer credentials and
unredeemed tickets, and end the Viewer subscriptions. Preserve the Browser
session and page. A stale ticket must not restore access after revocation;
fresh authorization from RiverChat may restore viewing of that same session.
Failure to deliver the signal is a recorded failure, not a successful revocation.

The matched generation field is `viewer_access_revision`, a positive safe integer
owned by the API runtime for the exact tenant/actor/run/session. A committed
revocation fences in-flight exchanges synchronously, signs the revoked generation
R and advances the current generation to R+1. A request captures its generation
before asynchronous RiverChat authorization; an older request cannot restore
access after the fence. New authorized issue grants use R+1. Engine revokes only
access at or below R; a delayed R event cannot terminate R+1. Clear the API's
revoked marker only after the authorized Viewer exchange succeeds.

The revoke RPC is `POST /v1/sessions/{sessionId}/viewer/access/revoke` with `{}`
and a signed, session-bound `browser_viewer_access_revoke_v1` lifecycle grant.
It uses cleanup authority after the mutation, without requiring the affected
user to retain Browser USE. The response must match run, session and fixed
`BROWSER_ACCESS_REVOKED` code. The operation never calls Browser stop/close.

Current run ownership and the access generation are process-local. API restart
does not restore an old runtime from a client-supplied run/session ID: missing
state remains unavailable, never ended. Durable same-session restoration across
API/Engine restart is not implemented by this contract and must not be claimed.

The Viewer notifies its parent with
`{ type: "leaf-browser-viewer:access-revoked", sessionId, code: "BROWSER_ACCESS_REVOKED" }`.
The Panel validates its existing frame origin/source and exact session binding,
removes the view and access credential, shows a localized access message and
does not automatically reconnect, close the session or start a replacement.
Its shared state is unavailable/error, not ended. This event contract describes
the intended matched implementation; fake callbacks alone do not prove that
RiverChat's real auth lifecycle is connected.

The frontend must reconcile local viewer errors with authoritative lifecycle
state. Connecting, usable, view disconnected, closing and ended must agree across
the header, rail, footer, controls and dialogs. A confirmed ended session cannot
offer a retry advertised as reconnecting its old view. Starting a replacement is
an explicit action and must discard stale controller/access state.

## Backend diagnostics

Record session-open requested/succeeded/failed, last accepted activity,
viewer-connected/disconnected, operation authorization rejected, close requested,
cleanup succeeded/failed and host termination. Include UTC timestamp, service
revision, event version, safe fixed reason/outcome, session-open and last-activity
timestamps, elapsed time and cleanup verification result where applicable.

Use a consistent non-secret correlation scheme across Hub/API/Engine so support
can associate the same run/session without reading page data. Do not log tokens,
headers, passwords, page bodies, submitted forms, raw upstream errors or URLs
containing query/fragment secrets. Missing evidence stays unknown; process absence
alone is not a verified cleanup receipt. Log retention/access follows existing
service policy; this batch does not invent an unlimited retention policy.
Prefer the existing signed operation `request_id`: API records its association
with its diagnostic correlation ID, and Engine records the same value as
`request_ref`. Independently generated diagnostic IDs or process-local HMACs do
not establish a cross-service join. Test this parity before claiming support can
follow an operation across services.

API lifecycle events use a structured Winston message with
`event: "browser_lifecycle"`, not a JSON string subject to the generic
150-character debug-message limit. Both file and console formatters retain the
complete already-redacted event, including stage, request reference and cleanup
result. Ordinary string-message limits and secret redaction remain in force.
Verify the rendered log output as well as the producer's logger call.

## Reminders and resumption

Display the actual elapsed open duration and offer Continue or Close in a reminder.
Continue acknowledges the reminder; it neither creates a session nor renews a
lifetime lease. One hour was an example, not an approved fixed reminder interval.
The reminder interval and handling of an unanswered reminder require a product
decision. Until specified, do not introduce an automatic close deadline.

After real closure, offer a distinct choice to start from the last location or
start fresh only when the approved stored metadata is available. A screenshot or
last URL is not a live-session restore and cannot promise cookies, login state or
unsaved form restoration. Storage of screenshots, profiles or credentials and
their retention must be separately specified; do not add it implicitly.

## Delivery and acceptance order

Obsolete persistent-session expiry and renewal implementations must be physically
deleted together with their callers, dedicated types, configuration and tests.
A disabled switch, unreachable branch, bypass or renewal endpoint that only
returns an error is not removal. Shared bounded-task code may remain only where
its current caller and distinct lifetime are documented. Review the final source
and residual references, not only the behavior of the default configuration.

RiverChat owns the user/Project decision and reuses it within that same explicit
operation. Status display does not repeat that decision. Engine owns validation
of RiverChat/Hub service credentials and exact session binding; it does not
reconstruct Master/Agent context or create another user permission flow.
Credential validation must not retire an already established Browser session.

1. Remove persistent idle/lease cleanup and lifetime renewal in both API and Engine.
2. Verify fresh operation authorization and same-session reconnect after expiry.
3. Consolidate open/close/hide and fix contradictory terminal/viewer states.
4. Verify correlated backend logs for success, refusal, failure and cleanup.
5. Publish a matched API/Engine candidate through the existing release procedure.
6. Use visible UI to open, use, close and reopen; test duplicate open, Hide/Show,
   stream reconnection, expired grant rejection and fresh authorization of the
   same session. Do not alter ERP business data during lifecycle acceptance.
7. Run actual elapsed-time checks past both former 30-minute and one-hour limits;
   confirm session identity retained and absence of renewal/expiry cleanup calls.
   Fake-clock tests do not substitute for this observation.
8. Implement reminders/resumption after their remaining policy decisions.

Each result identifies exact source revisions/images, test command/result,
observation start/end UTC, relevant safe diagnostic evidence and outstanding
limitations. Unit tests, committed source, deployed images and user acceptance
must never be reported as interchangeable completion states.
