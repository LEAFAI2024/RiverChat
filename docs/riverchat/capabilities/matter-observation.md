# Matter observation contract

The primary Agent may return one private Matter observation in the same assistant completion. The observation is an internal annotation, never user-visible content. The stream adapter removes it before emitting deltas, and terminal handling removes it before storing or returning the assistant message.

The annotation has one of two strict forms:

- `{"kind":"no_intent","score":1}` for greetings, acknowledgements, ordinary conversation, or turns with no actionable Matter intent. This form is never captured or persisted.
- `{"kind":"intent","title":"...","intentSummary":"...","score":1,"boundary":"continue"}` for a real intent. The summary is concise English text of at most 20 words. `boundary` is `continue`, `topic_change`, or `complete`.

Only an eligible primary-agent response with a valid `intent` annotation meeting `leafMatter.observationMinimumScore` can enter the existing Matter capture flow. Source conversation ownership, tenant, project access, response-to-user-message relationship, and capture revalidation remain mandatory. Invalid, missing, `no_intent`, or below-threshold annotations do not create a Matter.

There is no `leaf_report_matter_intents` tool, forced empty tool call, or separate model/tool round for observation. The private annotation is emitted within the existing completion and stripped from the stream and persisted assistant message.

The default capture threshold is 3 on the existing 1–5 observation scale. This setting controls admission only; it does not expand the source authorization boundary.
