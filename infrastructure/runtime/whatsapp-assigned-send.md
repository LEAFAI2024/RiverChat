# Assigned company WhatsApp action sender

The server-only `runtime.sendAssignedCompanyLineAction` port accepts the verified
actor, exact Group, account/chat/text/request ID, SQL audit producer and a live
`authorizeWrite(client)` callback. It is not an HTTP endpoint and never accepts
audit functions or an actor identity from model/HTTP JSON. The caller still owns
instruction provenance, role/bridge write authority, CRS, native consent and
request identity. The callback must revalidate those facts for the same actor
and Group, including while the sender holds its transaction client.

The port additionally checks current Project membership, number assignment,
active verified phone identity, receiving policy and engine readiness. It pins
the line/generation and engine storage identity for the attempt and repeats the
checks before entering the external provider. Revocation, handover, source-path
change or disconnection refuses dispatch. Missing policy is a missing-policy
failure, not an invented disabled policy.

A phone's original provider/ledger binding is retained when its holder changes.
The current actor's authorization is checked independently. The readiness
resolver uses that actual actor, while the provider and durable manual-send
ledger use the original engine storage owner. No account, chat or historical
ledger is copied to pretend the new actor owns it. Audit closures must retain
the actual actor and must not derive it from the engine storage binding.

The existing HTTP router and this internal action port share one manual-send
service and one reset-on-failure bootstrap promise. HTTP input still uses its
strict existing schema; the internal port constructs only the text-send fields
and does not register or fabricate an `approvedReply`. Legacy approval-source
registration is unchanged and is outside this port.

The returned `sent` receipt means native provider acceptance, not recipient
delivery or reading. Unconfirmed dispatch remains uncertain. Replaying its
request must not choose a new ID or call the provider again. The SQL audit
producer and its backup companion must be integrated with this port; source
delivery to Mongo and mandatory reporting remain the action executor's jobs.

The colocated PostgreSQL integration suite exercises the actual runtime,
company/Project/assignment stores, engine registry, manual sender and outbox.
Only external transport and authenticated bridge boundary are supplied by the
test. It uses a dedicated internal-network database and does not start runtime
recovery, background workers, a browser, or an external WhatsApp process.
