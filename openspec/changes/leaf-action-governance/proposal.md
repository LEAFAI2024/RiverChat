# Visible Project CRS policies and instruction-to-action evidence

## Why

Saved WhatsApp send ledgers do not provide a complete human instruction, AI
execution and reporting history. A scoring helper without an injected runtime
source or an administrative editor does not deliver the requested governance.
The owner requires the scoring table to be visible and adjustable in the existing
system management backend, using the supplied V1.0 governance and V0.5 baseline.

## What Changes

- Add immutable owner/tenant-scoped instruction and action evidence, preserving
  actual persisted source IDs and original text. Keep outcomes, approvals and
  reporting distinct, including failures, cancellations and uncertain sends.
- Persist explicitly saved Project policies with optimistic concurrency and
  immutable old/new/actor/time/version history. Project is LEAF Group ID.
- Provide a real system Admin scoring page with factor definitions, configurable
  weights and threshold, mandatory financial approval, six baseline simulations
  and version history. Ordinary users cannot edit these policies.
- Add a read-only Notebook Action Log that enforces current Project membership.
- Connect the primary LEAF agent's company-number lookup, chat lookup, message
  lookup and real text send to persisted instructions, Project CRS, native
  approval receipts, durable outcomes and separate reporting records. A storage
  collection, empty page or simulation alone is not execution evidence.

## Owner clarification: draft review and human confirmation

The owner's 2026-10-25 clarification governs this delivery. CRS determines
whether AI can send autonomously or must present an editable draft. It does not
give CRS a veto over a human's confirmed message. Authorized number/chat/message
queries do not run CRS or require CRS approval; they still produce action evidence.

Sensitive, unscorable or missing-policy sends require native draft review. The
human may edit the text, then confirm its final contents. Preserve the original
proposal, final text, approving user, actual approval claim and time before
dispatch. Execution must send that exact final text without another CRS or policy
version veto. Current account/role/Project authority, recipient binding, generation
validity and uncertain-send deduplication remain technical prerequisites. Changing
Project, account or recipient requires a new proposal, not an unnoticed text edit.

## Execution delivery batch

The native chat namespace and LEAF business tenant are distinct authorities.
Existing native single-tenant messages have no tenant field. Their reader must
explicitly query field absence, exact owner, conversation and human message ID;
named-tenant requests must query that exact tenant. Neither may retry the other
namespace or stamp a business tenant onto existing chat records. Both use the
verified LEAF business tenant and Group ID for company-number authorization and
Action Log policy scope.

The first live-test scope is one selected LEAF Group per conversation. A user can
switch Projects, but an all-Projects action is rejected rather than combining
source bindings that the current immutable log contract cannot represent.

Unknown V0.5 ratings remain unscorable and outbound sends require the real native
draft review surface. Six example vectors are tests, not a classifier. No production scorer
may assign those vectors or A0 merely from a tool name or missing information.

Instruction and planning events are durable before review. The sender's SQL
dispatch fence and provider outcomes enqueue their audit records in the same
transaction. Native cancellation, expiry, denial and generation loss also settle
the plan. A fence already committed means uncertainty, not proof of cancellation
or permission to resend. Reporting delivery only appends immutable events; it
cannot invoke WhatsApp. Recovery includes plans delivered to the log but left
unfinished before a native generation marker was written.

Reporting in this batch means a separate in-app Action Log record addressed to
the requester. It never claims an external supervisor notification was sent.
Provider acceptance never claims recipient delivery or reading.

Enabling the governed mode replaces the old unlogged agent read tools and blocks
the legacy AI-reply approval/send endpoints. Manual human messages and historical
approval reads remain available. The legacy reply sheet directs the user to AI
chat so a second AI send path cannot bypass CRS or Action Log.

## Boundaries

Retain existing Task, Work Order, Daily Log, Memory and R/U/I rules. Do not create
RM boundaries or contextual ratings absent from the supplied standards. Never
use unknown amount as A0. Scoring eligibility does not replace authorization or
approval. Do not enable external automatic sends through a scoring simulation.
Keep Number policy/session/archive independent from Project policy.

## Delivery

Deliver API and system Admin UI as a matched, independently testable batch through
the integration owner. Record exact deployed versions and visible-browser
acceptance before claiming the management table is available. Continue actual
WhatsApp execution/reporting separately without holding the scoring editor.
