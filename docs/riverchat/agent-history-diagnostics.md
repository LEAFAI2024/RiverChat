# Scoped agent history diagnostics

This server-only diagnostic compares the message identities supplied to a new
Run with those presented to each LangChain chat-model call after SDK pruning.
It does not capture provider HTTP bodies or prove provider receipt.

The default is disabled. Select only the conversation being investigated in
`librechat.yaml`; there is no client request switch or global debug requirement:

```yaml
endpoints:
  agents:
    historyDiagnostics:
      conversationIds:
        - '<exact conversation UUID>'
```

Use a synthetic conversation with an authorized test account. Apply and remove
this configuration through the normal service operator and deployment process.
Remove the diagnostic block after collecting the required evidence. Existing
conversation, Group, tool and document authorization is unchanged.

The `[AgentHistoryDiagnostic]` server records contain:

- Conversation ID, Run ID, and the declared root Agent ID.
- Phase: `before_run` or `before_model`.
- Model-call and parent-call IDs, plus the callback Agent ID only when it belongs
  to the configured Run's agents.
- Call kind: agent, summary, or unknown. Summary flags and exact SDK graph node
  identities distinguish summaries even when they share the root Agent ID.
- Ordered message IDs, roles, and the SDK's source-lineage status and IDs.

No content, prompt, tool arguments, headers, credentials, arbitrary metadata or
attachments are recorded. Missing IDs remain null and missing/invalid lineage
is explicitly labelled; neither proves a source message was dropped. Model-call
IDs distinguish multiple calls in a Run. A missing Agent ID must not be inferred
to mean the root call; summaries and fallback models can also invoke callbacks.
The approved projection is serialized into the log message itself, so ordinary
plain console output retains it without requiring global debug or JSON logging.

Projection or snapshot-recording failures emit the stable
`AGENT_HISTORY_DIAGNOSTIC_FAILED` code with phase and run identities through the
failure reporter. A failed or missing snapshot is unavailable evidence, not an
empty model input. Diagnostic collection does not reject the business request.
If the failure reporter also fails, no record can be emitted; the missing phase
remains unavailable evidence and must never be interpreted as a successful capture.

For the correction regression, compare the correction and acknowledgement IDs
in the `before_run` record with each relevant `before_model` record. Investigate
provider conversion separately if both identities and ordering remain intact.
Do not change prompts, replay cached answers, or claim a fix from these records
alone. Diagnostic records are operational metadata, not customer-facing chat.
