# Direct Agent messages

The existing Master conversation accepts a direct command or a narrowly structured natural-language instruction:

```text
#DM Staff Agent
Hello
```

The inline form is also accepted, including a lowercase recipient name:

```text
#DM給staff agent 請幫忙計算 3+90。
```

`你幫我傳#DM給staff agent 請幫忙計算 3+90。` is accepted as well. A malformed message that starts with this command is rejected before model initialization; it does not fall through to tool search.

The payload order is `#DM`, recipient, then message body. The existing inline introduction `你幫我傳` may precede `#DM`, as shown above. Other explicit requests to send through `#DM` in an unsupported form are rejected before model initialization; ordinary discussion such as `說明#DM是什麼` remains a normal chat message.

Traditional and Simplified Chinese send prefixes are accepted. A compact single-recipient mention such as `#DM@staff agent hello` is accepted when its boundary is clear. `@` makes the following saved Agent name literal, so `#DM@To Agent: hello` addresses the exact `To Agent` contact. Without `@`, leading `To `, `給`, or `给` followed by a name is always syntax and is removed before exact recipient lookup. To address a saved Agent whose name begins with one of those prefixes, use `@`; the parser does not ask the contact list to choose between the prefixed and unprefixed names. If a name contains another `Agent`/`Assistant` suffix or the recipient/body boundary is unclear, use a colon or a new line to separate them, for example `#DM@Staff Agent Assistant: hello`. Ambiguous compact multi-recipient forms are rejected; use a recipient header line and put the body on the next line.

For multiple saved Agents, separate exact names with `、`, `和`, `及`, `跟`, `,`, or `and`:

```text
#DM Staff Agent 和 Operating Agent
Please pay special attention to the recent complaints.
```

The same terminal route recognizes a one-way instruction such as `請以 OpenIM DirectMessage 分別單向通知 Staff Agent 和 Operating Agent，每位只傳一次以下內容：「請特別注意這兩天來的抱怨。」`. It extracts the exact quoted body and recipient names before model initialization.

The `#DM` header names exact saved recipients; its following text is the message body. The first explicit colon or supported inline instruction boundary separates recipient from body. If the first line has a colon, that first colon always separates recipient from body, including when more lines follow; all text after it, including later lines, remains the body. A saved Agent name containing a colon cannot be addressed with this grammar. Later punctuation in the body, including time colons, URLs, and Chinese colons, is retained as body text; if it also forms another exact saved-Agent interpretation, the command is rejected as ambiguous. A name lookup is case-insensitive but must still resolve to exactly one saved Agent in the tenant. If both the full header and a split-recipient interpretation resolve, the command is ambiguous and rejected; use a clearer recipient separator. Missing, duplicate, or ambiguous recipients are rejected. The natural-language form requires a quoted message body. These commands terminate before endpoint/model initialization and tool discovery. Ordinary text continues through the existing chat path. It requires the existing protocol v2 client and the existing OpenIM receiver setting.

The sender is the server-resolved Master binding of the authenticated user's conversation. Sender edit and recipient view permission, identity tenant, and the existing LEAF pinned chat binding are checked. OpenIM acceptance is displayed as a system status; it does not assert receipt.

Before network sending, the command and pending status are inserted without overwriting an existing message. A durable authenticated pinned route is stored in the existing SocialReplyAttempt database collection under an OpenIM-prefixed key. This is a local storage reuse; no Hub endpoint is called. The route/session hash is never returned in chat messages.

The receiving SDK event supplies both client and server message IDs. The receiver checks the transport identities, stored route, exact body hash, current user permission/ban, current pinned binding and existing target conversation. It writes to that same user's existing Staff conversation through the deterministic chat writer. It does not create a new fire conversation, invoke a model or send an automatic reply. A verified incoming event can reconcile the durable sending record if it arrived before the sender recorded acceptance.

Repeated client requests do not send again; unknown network outcomes remain unknown. Multi-recipient sends store one status per recipient and never resend an accepted recipient if another recipient fails. Duplicate receipt uses the same database message identity. A busy conversation, including terminal persistence still pending, is retried by the existing receiver. The busy check is not a conversation lock: simultaneous user writes after the check remain a concurrency limitation requiring integration review.

Direct Agent sends do not create or expose a model tool. Master-to-Agent messages are parsed and sent by the server before model initialization. The former Messenger Hub Agent-send tool and its instruction are removed from Master chat; Hub's separate routes remain separate.

Verification for this batch is recorded with the handoff. Source commits, integration, deployment and live acceptance are separate states. No live acceptance is implied by focused tests.
