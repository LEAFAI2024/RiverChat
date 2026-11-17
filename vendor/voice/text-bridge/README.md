# RiverChat text bridge 0.1.10

Optional `turn.request.input_context` preserves separate native LiveKit user items:
`{source: 'livekit-chat-context-v1', selected_item_id, items: [{item_id, text}], revision_of_request_id?}`.
The selected item must be last and its text must match outer `text` exactly.
Accept 1–16 unique ASCII item IDs (letters, digits, underscore, hyphen; at most
128 characters each) and at most 8192 UTF-8 text bytes in total. Unknown fields,
duplicate sources, mismatched selection and invalid revision UUIDs are rejected.
The consumer verifies known accepted revisions and persists the entire source
chain before starting a generation; the adapter never joins source texts.
Deploy this package with the matching RiverChat input persistence consumer and
Engine source-context producer. This contract does not prevent an earlier
generation or tool call that was already dispatched.

Sender rejection retains UNAUTHORIZED_VOICE_SENDER when stopping the reader
raises AbortError. The reader failure is retained as the cause. Authorization,
stream limits and timing are unchanged.

RiverChat-owned revision of the vendored 0.1.2 text adapter. No Engine files,
audio processing, endpointing, segmentation or timing parameters are changed.

Build: `node ../../../node_modules/typescript/bin/tsc -p tsconfig.json`
Pack from this directory: `npm pack --pack-destination ..`

Send promises now require both local delivery and the existing Engine event.result.
One event is outstanding per Room; cancellation/disposal releases the waiter.
There is no retry, new timer, sentence splitter or Engine change. Results are
validated against an outbound event ledger registered before each send.
Valid rejection/failure acknowledgements end one turn, not the session.
Malformed, unbound, unknown or mismatched acknowledgements fail the session.
An active stale/terminal rejection cancels only its bound turn; cleanup failure
remains a session error. The ledger retains at most 1024 requests per session.

An offered generation is distinct from the Engine acceptance ACK. Before that
ACK, a cancel without generation is matched by the exact known request. After
the ACK, a missing generation is invalid. A supplied mismatched generation is
always invalid. Known ended requests cannot cancel the current generation.

The existing ACK has no sequence/stream ID. Matching uses request and event type
under Engine's one-ACK-per-event/no-retry behavior. Same-type duplicate ACKs
cannot be distinguished; this adapter does not claim sequence-level correlation.
