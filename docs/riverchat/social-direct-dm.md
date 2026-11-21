# Direct Agent messages

The existing Master conversation accepts this explicit command:

```text
#DM Staff Agent
Hello
```

The first line names an exact saved recipient. The remaining text is the message body. Missing or ambiguous recipients are rejected. This command terminates before endpoint/model initialization and tool discovery. Ordinary text continues through the existing chat path. It requires the existing protocol v2 client and the existing OpenIM receiver setting.

The sender is the server-resolved Master binding of the authenticated user's conversation. Sender edit and recipient view permission, identity tenant, and the existing LEAF pinned chat binding are checked. OpenIM acceptance is displayed as a system status; it does not assert receipt.

Before network sending, the command and pending status are inserted without overwriting an existing message. A durable authenticated pinned route is stored in the existing SocialReplyAttempt database collection under an OpenIM-prefixed key. This is a local storage reuse; no Hub endpoint is called. The route/session hash is never returned in chat messages.

The receiving SDK event supplies both client and server message IDs. The receiver checks the transport identities, stored route, exact body hash, current user permission/ban, current pinned binding and existing target conversation. It writes to that same user's existing Staff conversation through the deterministic chat writer. It does not create a new fire conversation, invoke a model or send an automatic reply. A verified incoming event can reconcile the durable sending record if it arrived before the sender recorded acceptance.

Repeated client requests do not send again; unknown network outcomes remain unknown. Duplicate receipt uses the same database message identity. A busy conversation, including terminal persistence still pending, is retried by the existing receiver. The busy check is not a conversation lock: simultaneous user writes after the check remain a concurrency limitation requiring integration review.

The former leaf_openim_dm_send factory, registration, discovery entry and tool-use prompt are removed. There is no disabled copy of that tool.

Verification for this batch is recorded with the handoff. Source commits, integration, deployment and live acceptance are separate states. No live acceptance is implied by focused tests.
