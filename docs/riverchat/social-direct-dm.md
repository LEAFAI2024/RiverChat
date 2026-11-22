# Direct Agent messages

The existing Master conversation accepts a direct command or a narrowly structured natural-language instruction:

```text
#DM Staff Agent
Hello
```

For multiple saved Agents, separate exact names with `、`, `和`, `及`, `跟`, `,`, or `and`:

```text
#DM Staff Agent 和 Operating Agent
Please pay special attention to the recent complaints.
```

The same terminal route recognizes a one-way instruction such as `請以 OpenIM DirectMessage 分別單向通知 Staff Agent 和 Operating Agent，每位只傳一次以下內容：「請特別注意這兩天來的抱怨。」`. It extracts the exact quoted body and recipient names before model initialization.

The `#DM` header names exact saved recipients; its following text is the message body. Missing, duplicate, or ambiguous recipients are rejected. The natural-language form requires a quoted message body. These commands terminate before endpoint/model initialization and tool discovery. Ordinary text continues through the existing chat path. It requires the existing protocol v2 client and the existing OpenIM receiver setting.

The sender is the server-resolved Master binding of the authenticated user's conversation. Sender edit and recipient view permission, identity tenant, and the existing LEAF pinned chat binding are checked. OpenIM acceptance is displayed as a system status; it does not assert receipt.

Before network sending, the command and pending status are inserted without overwriting an existing message. A durable authenticated pinned route is stored in the existing SocialReplyAttempt database collection under an OpenIM-prefixed key. This is a local storage reuse; no Hub endpoint is called. The route/session hash is never returned in chat messages.

The receiving SDK event supplies both client and server message IDs. The receiver checks the transport identities, stored route, exact body hash, current user permission/ban, current pinned binding and existing target conversation. It writes to that same user's existing Staff conversation through the deterministic chat writer. It does not create a new fire conversation, invoke a model or send an automatic reply. A verified incoming event can reconcile the durable sending record if it arrived before the sender recorded acceptance.

Repeated client requests do not send again; unknown network outcomes remain unknown. Multi-recipient sends store one status per recipient and never resend an accepted recipient if another recipient fails. Duplicate receipt uses the same database message identity. A busy conversation, including terminal persistence still pending, is retried by the existing receiver. The busy check is not a conversation lock: simultaneous user writes after the check remain a concurrency limitation requiring integration review.

Direct Agent sends do not create or expose a model tool. Master-to-Agent messages are parsed and sent by the server before model initialization. The former Messenger Hub Agent-send tool and its instruction are removed from Master chat; Hub's separate routes remain separate.

Verification for this batch is recorded with the handoff. Source commits, integration, deployment and live acceptance are separate states. No live acceptance is implied by focused tests.
