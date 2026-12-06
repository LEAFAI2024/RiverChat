# OpenIM Agent receiver sidecar

This small process uses the official OpenIM Go SDK to keep one Agent account
connected and forward direct text messages and Hub pointer events to its
RiverChat parent process.

## Input

The parent starts the process with stdin and file descriptor 3 as pipes. It
writes one JSON line to stdin:

```json
{"type":"start","userID":"<openim-agent-id>","token":"<short-lived-openim-token>","apiAddr":"https://<openim-api>","wsAddr":"wss://<openim-websocket>","dataDir":"<private-runtime-directory>"}
```

The token is read from stdin and is never printed to stdout. Use a private,
per-Agent data directory with restricted filesystem permissions. Send an
interrupt to stop the receiver cleanly.

## Output

Each event is one JSON line on file descriptor 3. Standard output and standard
error are reserved for SDK/process diagnostics and are not part of the protocol.
`receiver.ready` is emitted only after the SDK reports a successful WebSocket
connection; lifecycle events report later connection and sync state.
Startup failures emit `receiver.failed` with a stable error code and no raw SDK
error text or credential material.
`receiver.stage` events name only the current startup stage so the parent can
classify an abrupt process exit without logging SDK output.
For accepted direct messages the sidecar emits only:

```json
{"type":"openim.pointer.received","delivery":"online","openIMUserId":"<recipient-agent-id>","clientMsgID":"<id>","serverMsgID":"<id>","pointer":{"schemaVersion":2,"hubConversationId":"<id>","hubMessageId":"<id>"}}
```

The RiverChat parent verifies `openIMUserId` against the child Agent it started,
then passes only `pointer.hubMessageId` to the existing saved-Agent processor.
That processor looks up the canonical Hub message and recipient before running
the Agent, writes the Hub receipt/ACK, and sends any reply through Hub/OpenIM.
The OpenIM pointer and OpenIM login token do not grant Hub message access.

For Hub pointers, the receiver accepts only custom message type 110 addressed
directly to its logged-in OpenIM user, with no group ID, and a version 2 pointer
containing both Hub IDs. Online/offline SDK callbacks are deduplicated in memory
by OpenIM server message ID (falling back to client message ID); durable
idempotency remains the Hub / RiverChat worker's responsibility.

Direct Agent messages accept only OpenIM one-to-one text messages (session type
1, content type 101, no group ID), addressed to the logged-in OpenIM user. The
sidecar forwards the message text and sender/recipient OpenIM IDs to RiverChat;
RiverChat resolves those transport IDs to active saved Agent identities and
queues one Agent execution. This is one-way: it does not send a reply to the
sender.

## Local checks

From this directory:

```sh
go test ./...
go vet ./...
GOOS=linux GOARCH=amd64 go build -o /tmp/openim-agent-receiver .
```

This verifies the SDK adapter and Linux compilation. It does not prove an
OpenIM login, a real pointer callback, Hub authorization, ACK, or Agent reply;
those require a configured runtime and the end-to-end POC.

## Existing RiverChat deployment

The repository Dockerfile builds this binary in the `openim-agent-receiver-build`
stage and copies it into the RiverChat image at `/usr/local/bin/openim-agent-receiver`.
Merge those stage and COPY instructions into the existing deployment image without
replacing its other build stages or changing other services. The Go build needs
CGO, a C compiler, and the repository's pinned `go.mod` and `go.sum`.

For direct one-way Agent messages (`#DM`), enable
`SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED` only after the Social routes, persistent
data directory, and OpenIM connectivity are ready. Receivers are discovered from
the configured tenant's saved Agents, rather than `SOCIAL_OPENIM_AGENT_RECEIVER_IDS`.
Existing and newly saved Agents use the same trusted platform registration before
their receiver starts. Deleted Agents and identities that fail current authority
checks have their receivers stopped; revoked identities are never reactivated.
`leafAgentMessaging.reconcileIntervalMs` in `librechat.yaml` controls the inventory
refresh (default 30000 ms). Registration failures are reported as stable error codes
and retried by reconciliation; they are never reported as receipt or delivery.
The API process uses `OPENIM_API_URL` for its internal OpenIM API connection and
`OPENIM_AGENT_WS_URL` for the receiver's internal WebSocket
connection. Set these to addresses reachable from the RiverChat API container;
do not use browser-facing loopback URLs for the receiver. The token issuer also
uses the public API and WebSocket URLs, admin user ID, and secret from protected
runtime configuration; never put tokens or secrets in this file. The receiver
uses `SOCIAL_TENANT_ID`
when set and otherwise `LEAF_TENANT_ID`, matching the Social Agent service.
Configure `SOCIAL_HUB_API_BASE_URL` for the existing restricted OpenIM identity
provisioning service as well as optional Hub pointer messages (`#Note`). Native
`#DM` delivery uses OpenIM directly after registration; no model tool call is needed.
Confirm the built image contains the executable and run same-version sender and
receiver checks before enabling it.

## Hub authority wiring

The Hub must reach the RiverChat Social routes through an existing trusted HTTPS
origin; configure the certificate and DNS so the Hub runtime verifies the host.
The Social router exposes JWKS at `/api/social/v1/oidc/jwks`, and its Hub
resolver endpoints include `platform-agents:provision`,
`hub-receipt:authorize`, `hub-capability:authorize`,
`hub-agent-receive:authorize`, and `hub-authorization:check` under
`/api/social/v1/`. These endpoints require their existing signed authorization;
the URL or network membership alone does not grant access.

RiverChat-issued tokens use issuer `urn:leaf:riverchat-social`. The Hub-facing
audiences used by the current source are `leaf-messenger-hub`,
`leaf-messenger-hub-agent-send`, `leaf-messenger-hub-agent-receive`,
`leaf-messenger-hub-receipt`, `hub-reply-authority`,
`leaf-messenger-hub-openim-user-provision`, and
`leaf-messenger-hub-openim-user-session`. Hub-issued resolver tokens use issuer
`urn:leaf:messenger-hub`, audience `riverchat-social-resolver`, and scope
`riverchat.identity.resolve`. Match each configured Hub audience to its specific
operation and supply signing keys via protected deployment configuration.
An issuer is a token claim; it is distinct from the HTTPS JWKS URL.
Hub callback scopes are operation-specific: `platform-agents:provision` uses
`riverchat.agent.provision`, `hub-receipt:authorize` uses
`riverchat.receipt.authorize`, `hub-capability:authorize` uses
`riverchat.capability.authorize`, and `hub-agent-receive:authorize` and
`hub-authorization:check` use `riverchat.authorization.check`.
`riverchat.identity.resolve` is for identity resolution only. JWKS publishes
only the public verification key and does not use these callback scopes.
