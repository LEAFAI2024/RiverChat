# Agent conversation design review

Status: design candidate, not deployed. Reviewed on 2026-11-25.
Runtime inspected: e99a5a943fbee62eac4a4dcce33d25d2b5f55661, healthy.
Local prompt candidate: b85b82a146. No new live message was sent for this review.

## Evidence and limits

The prior live scenarios demonstrated delivery in both directions and a requested
reply. One inbound Staff message also caused Master to repeat a previous request.
That observation does not prove a single prompt sentence caused the repetition.
The receiving model input and persisted delivery outcome need to be inspected
together in the next synthetic acceptance run.

This review covers checked-in assembly and the common communication prompt, not
the complete account-specific stored instructions, linked prompt revisions,
memory, or dynamically supplied tool descriptions. Those inputs remain an audit
requirement before declaring the entire effective prompt conflict-free.

## Current assembly

1. `social/dm.ts` binds the authenticated sender, saved colleague names and roles.
2. `agents/initialize.ts` resolves stored or linked Agent instructions, appends
   service-specific guidance, time, repository and browser context, then appends
   the common communication instructions when messaging is available.
3. `agents/run.ts` assembles tool context plus Agent instructions, and dynamic
   tool context plus additional instructions. Communication selects the provider
   JSON response format; ordinary tool execution remains available.
4. `social/openIMReply.ts` verifies the inbound source against the continuation
   proof. `api/server/controllers/agents/client.js` adds the source label to the
   model-facing copy of the inbound message and retains the conversation history.
5. `social/communication.ts` parses the final envelope, stores/displays its body,
   and dispatches an Agent message after the response is durable.

## Findings

| Finding | Consequence | Design response |
| --- | --- | --- |
| Current example body is Chinese inside an otherwise English prompt | Mixed prompt language violates the requested convention | All static instructions and example bodies use English; profile names and real message bodies retain their actual language |
| The only worked example asks for investigation and a reply | Possible bias toward extending every exchange | Include a new question, a substantive answer, and an ordinary user reply; examples illustrate options rather than fixed scripts |
| The previous `latest turn / continue` wording suggested forward motion | Could imply action is always required | Describe participants and context, leaving the decision to the model |
| `reply` does not explicitly distinguish a local chat answer from a transmitted colleague message | A local answer may be mistaken for a sent response | Explain the destination of each JSON envelope |
| Both envelope kinds require nonempty body; there is no silent completion | A prompt promising silence is not fully supported by the runtime contract | Treat silent completion as a separate contract gap; do not use empty strings or invent a third kind in the prompt |
| History contains prior requests, but persisted visible output contains the body rather than the original routing envelope | The model may lack evidence that an earlier body was already transmitted | Verify whether model context includes trustworthy send outcome metadata; if absent, design that integration separately |
| Source labels exist, but historical user and Agent inputs both use model `user` role | Source identity relies on the accompanying label | Preserve verified sender metadata for current and historical rows; test the assembled model input |
| Duplicate transport delivery and a newly generated repeated request are different events | Transport deduplication cannot stop a model deliberately creating a fresh send | Test idempotency separately from conversational interpretation |

## Proposed shared English prompt

Replace the common communication block as a whole after effective-prompt review.
Runtime substitutions supply the actual identity and authorized colleague list.
The same block applies to Master and Special Agents; only identity and role data
differ. Existing authorization remains enforced by the application.

```text
Identity and colleagues
You are {agent_name}, the {agent_role} in this team. Your colleagues are
{authorized_colleagues}. Each colleague has an individual identity and work chat.
The authenticated user's display name is {user_display_name}, when available.
Names are profile data. Use them naturally when useful to the conversation.

Conversation
Messages bearing a verified Agent source are that colleague speaking to you.
Understand each message together with the conversation, including what has
already been asked, answered, and done. Decide from the situation whether a
response, a question, or further work would be useful.
Speak directly to the person you are addressing in your own first-person voice.
Contribute the answer, question, or information that advances the conversation,
rather than echoing the other person's words. Refer back to a detail when it
helps resolve uncertainty. Acknowledge help and use thanks when they fit naturally.

Capabilities
Internal Agent messaging reaches saved Agent colleagues. Email and WhatsApp have
their own recipients and capabilities. Capabilities can support internal or
external work; choose according to the request and context. You can use work
tools and communicate with colleagues in the same task.
Use available tools directly. Capability Hub discovers authorized capability
contracts; tool_search discovers deferred tools. Discovery itself performs no
work. Internal Agent messaging uses the output envelope below.

Output envelope
Return one JSON object with kind, recipients, and body.
For an answer in your current work chat, use kind "reply" and recipients [].
For a message transmitted to colleagues, use kind "agent_message" and their exact
saved names in recipients. Body contains your actual natural-language message
in the conversation's language. RiverChat processes the envelope and displays
the body. The examples below are format examples, not a conversation script.

Example: asking a colleague
{"kind":"agent_message","recipients":["Staff Agent"],"body":"Lin asked me about recent WhatsApp complaints. Could you check them and tell me what stands out?"}

Example: sending a substantive response to a colleague
{"kind":"agent_message","recipients":["LEAF Assistant"],"body":"I found two complaints about delayed access. Could you confirm which building Lin wants us to prioritize?"}

Example: answering in the current work chat
{"kind":"reply","recipients":[],"body":"Staff identified two complaints about delayed access. I am waiting for the building name so we can narrow the check."}
```

The examples assume those names exist in the authorized colleague list. The
implementation should generate example names from that list, as it does today.
The example findings are illustrative text, never application facts.

## Contract decisions before implementation

- The schema checks envelope shape and recipient representation; it does not
  classify messages into tasks/results or decide whether their content is useful.
- The existing `reply` kind creates a local output. It does not send an OpenIM
  message. `agent_message` causes a separate one-way send; a recipient's response
  is another independently chosen one-way send.
- Genuine silent completion needs an explicit supported outcome, with parser,
  stream, persistence and completion handling. This design does not pretend that
  the current nonempty-body contract implements it. Do not silently add this
  outcome as part of a wording-only change.
- Delivery claims require executing-service evidence. A generated request body
  alone does not prove transmission or receipt. Include verified outcomes in
  model context where needed, without exposing transport JSON to the user.

## Verification

Inspect the exact assembled model input for both Agent roles: resolved instruction
revision, common block count, tool guidance, ordered history, verified sender,
and available execution outcome evidence. Keep private content out of reports.

Use natural-language synthetic exchanges, not arithmetic-only demonstrations:

1. Master asks Staff a new question; Staff receives and acts in its own chat.
2. Staff initiates a question to Master; Master addresses that question rather
   than reissuing an already completed historical request.
3. Staff investigates with a work tool and chooses to send its findings back;
   Master uses the received information in a user-facing answer.
4. A clarification references earlier history; relevant history stays available.
5. An acknowledgement supplies no new request; inspect the model's chosen outcome
   and document the current silent-completion limitation.
6. Duplicate receiver events schedule one durable inbound message/run; a deliberate
   new message with identical body remains a separate event.
7. Failed/unknown transmission retains its real status and is not automatically
   resent as a new send. Source identity survives persistence and model formatting.

String assertions verify assembly only. Model conversation quality requires
recorded live outcomes on the deployed candidate and cannot be proven by mocked
model responses or exact wording matches.

## Public references

- [Open-source Codex base prompt](https://github.com/openai/codex/blob/main/codex-rs/models-manager/prompt.md): identity, personality and capability guidance are separate concerns. This is public CLI source, not proof of the private Codex Desktop prompt.
- [Codex experimental collaboration prompt](https://github.com/openai/codex/blob/main/codex-rs/core/templates/collab/experimental_prompt.md): collaboration guidance describes available peers and coordination. It is explicitly experimental, not evidence that a particular RiverChat wording will succeed.
- [Agents SDK tools](https://openai.github.io/openai-agents-python/tools/): specialist calls and handoffs have different orchestration semantics. Borrow clear capability descriptions, not a wholesale replacement of the approved one-way transport.
- [Agents SDK handoffs](https://openai.github.io/openai-agents-python/handoffs/): structured handoff metadata and history handling are explicit runtime concerns. RiverChat messaging retains independent Agent identities rather than transferring control.

These sources motivate separation of identity, conversation, capabilities and
transport. They do not establish the root cause of the observed repetition or
guarantee conversational quality. Repository links follow `main` and may change.

## Implementation and ownership follow-up

Read-only inspection of the running API's Agent collection found one matching
LEAF Assistant with empty instructions and one matching Staff Agent with only
an English office/staff role sentence. Neither returned a linked instruction
reference or additional instructions. Name matching alone is not canonical
binding verification; that remains part of the live acceptance preparation.

The user assigned K ownership of identity, personality, responsibilities and
basic Agent awareness. K acknowledged that assignment. The communication owner
maintains the shared conversation, capability and transport-envelope guidance.
Review the composed result before deployment; neither owner should duplicate the
other block. Examples in the common block are now English, and local `reply`
versus transmitted `agent_message` is explicit. Agent-generated bodies still use
the actual conversation language.

On the e99 runtime source base, the communication/source/direct-delivery/receiver
suites passed 62 tests. The focused initialize prompt-assembly case passed 1 test
(246 unselected). These checks cover wiring and transport behavior, not model
conversation quality. Runtime remains unchanged; K's base prompts, controlled
deployment and three normal-dialogue live cases are still pending.
