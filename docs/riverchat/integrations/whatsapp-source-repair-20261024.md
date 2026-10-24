# WhatsApp source validation repair

The live connection previously stopped with `WHATSAPP_INVALID_SOURCE_BATCH`.
Read-only replay against the existing wacli SQLite source inspected 4,120 non-deleted
messages without retaining message bodies, phone numbers or chat identifiers in
the diagnostic output. It used the candidate's actual conversion and validation
functions, extracted without invoking the application startup or database writers.

There were 161 own-group history rows with `from_me=1` and `sender_jid=chat_jid`.
The group address is a conversation identity, not an individual sender. Source
validation now accepts only this exact own-group combination and removes that
non-person `senderId` from the application message. It retains `fromMe`, content,
message ID, conversation ID, timestamp and other metadata. It does not invent a
sender phone or modify the provider source. Incoming group aliases, mismatched
conversations, group quoted-sender IDs and malformed identifiers still reject the
entire batch. Persisted application messages retain the stricter sender contract.

After this group-only repair, eight device-LID rows still require a separate
contract correction. This commit alone does not restore the complete source.
The number registry, user assignment and provider-account association are separate
changes; no live account, permission or provider connection is modified here.

Focused Jest covers own-group conversion, malformed/incoming/mismatched senders,
mixed-batch rejection, source ownership, SQLite snapshots, retries and cleanup.
The workspace typecheck could not resolve its required type libraries in this
new checkout. A passing build or focused Jest run is not a full typecheck result.

## Device-address correction

The remaining eight rejected rows use `user:device@lid` sender addresses. The
pinned [wacli v0.20.0 dependency contract](https://github.com/openclaw/wacli/blob/v0.20.0/go.mod)
uses whatsmeow revision `35ae40906e74`.
[NewADJID and String in that revision](https://github.com/tulir/whatsmeow/blob/35ae40906e74/types/jid.go)
map LID, hosted and hosted-LID domains to a server plus device and serialize them
as `user:device@server`. Sender validation now accepts those documented forms.
Raw agent addresses remain restricted to `s.whatsapp.net`; zero device, numeric
overflow, legacy `c.us` device addresses and unknown servers remain rejected.
Direct-chat IDs and destination authorization are unchanged.

With both corrections, the same read-only replay validates all 4,120 source
messages with zero rejected batches. This is validation evidence, not proof of
database capture, a running receiver, sending, or a live end-to-end test.
