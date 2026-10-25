# WhatsApp instruction, draft confirmation and Action Log execution

## Configuration and authority

Enable only in a matched API/frontend release through the service operator:

```yaml
actionGovernance:
  whatsAppActions:
    enabled: true
    outboxBatchSize: 50
    outboxLeaseMs: 30000
    outboxRetryDelayMs: 5000
    outboxFlushIntervalMs: 1000
    outboxRecoveryIntervalMs: 60000
```

Defaults leave this feature disabled. Native tool approval must also be enabled;
the initializer refuses to advertise governed tools without that dependency.
The selected conversation must identify one authorized LEAF Group. Native chat
namespace (including an absent tenant field) and verified LEAF business tenant
are separate; source lookup never falls back between namespaces or migrates chat
records. Fresh role, membership, number assignment and account checks precede
execution. Queries use existing captured data and need no CRS approval.

## Draft confirmation

CRS selects autonomous sending versus human draft review. The current production
composition has no verified contextual factor assessor: missing factors or policy
remain unscorable and require the editable native draft. The six supplied scoring
vectors test the calculator; they are not a message classifier. A configured trusted
assessor may supply complete factors for autonomous eligibility under saved policy.

The original instruction and proposed arguments are persisted before review.
Native confirmation records the real user, claim, time, original argument digest
and final argument digest before authorizing dispatch. Human text edits preserve
exact whitespace and Unicode. Project/account/recipient cannot be changed through
the text editor. Confirmed text is not rescored or rejected because its earlier
CRS policy version changed. Current technical authorization still applies.

## Actual outcomes and reporting

The assigned sender retains the engine's original storage owner while checking
the current human holder's authority. Each tool call uses a stable request ID.
Sender fence and outcome events commit atomically with their SQL audit records.
A started dispatch without a confirmed provider result is unconfirmed; neither
recovery nor audit delivery retries it as a new send. Provider acceptance is not
proof of recipient delivery or reading.

SQL delivery appends immutable Mongo Action Log events in source order. Reporting
is a separate in-app record for the requester, linked to the actual terminal
attempt. Queueing a report does not mean it has been recorded, and this release
does not send external supervisor notifications. Cancellation and expiry settle
pending plans; periodic recovery includes delivered plans without final outcomes.
Workers have no provider-send port. Shutdown drains active work before closing.

## Release, live test and rollback

Build from exact committed source, retain matched frontend hashes and immutable
API image identity, and use the existing single service operator. Do not start a
second receiver/summary worker against the live database. Preserve a verified
[format-5 backup](whatsapp-core-backup.md) covering both action_outbox and
approved_replies; older format-4 evidence does not certify those tables.

In the user's existing visible browser, verify Teow, Hillcrest (764), and the
already-paired +60164154938 assignment. Test an authorized message query, then
let the user choose a real recipient and confirm or edit an outgoing draft.
Inspect original instruction, human confirmation, actual send outcome and report
in Action Log. Do not reset pairing or send unsolicited test messages.

Rollback retains all post-dispatch send and audit ledgers. Reverting the image or
disabling new tools must never erase uncertain/accepted sends or authorize resend.
Previously marked actions still need terminal delivery/recovery. Actual source,
image, container, operator checks and rollback point belong in the release receipt;
this document does not claim deployment or live acceptance.
