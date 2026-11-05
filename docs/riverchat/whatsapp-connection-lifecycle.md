# WhatsApp connection lifecycle

This document describes the single supported receiver path in RiverChat. It separates application health, account connectivity, and AWS process supervision so a healthy API is not presented as proof that WhatsApp is connected.

## Ownership and call path

```text
Authenticated user / admin action
  -> /api/auth/leaf or company-line route
  -> packages/api/src/leaf/whatsapp/connectionHttp.ts
  -> WhatsAppConnections
  -> PostgreSQL lease + advisory lock
  -> one pinned wacli process for the account store
  -> WhatsApp provider socket and captured message store
```

`api/server/services/leaf.js` only wires dependencies. `packages/api/src/leaf/whatsapp/runtime.ts` owns startup and shutdown. `connectionProcess.ts` is the only receiver process launcher. Sends, read-only auth checks, capture, and media operations are separate paths; a media download or native forward may briefly stop and resume the receiver because those operations need the provider store lock.

The PostgreSQL lease and advisory lock elect one RiverChat receiver owner. The wacli store lock is a second guard against concurrent access to the same account store. A second unsupervised receiver is not a failover strategy.

## State transitions

| Event                                          | Owner action                                                                                                                                            | Persisted meaning                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| User requests pairing                          | Authorize, claim account lease, start `wacli auth --follow`                                                                                             | `pairing`; QR expires; pairing process has a bounded lifetime    |
| Provider confirms pairing                      | Verify identity, stop auth process, persist authentication, start `wacli sync --follow`                                                                 | `reconnecting` until the receiver reports `connected`            |
| Receiver reports connected                     | Validate authorization and identity; renew lease                                                                                                        | `connected`, `verifiedConnected=true`                            |
| Socket is stale or disconnects                 | wacli detects stale keepalive and reconnects; RiverChat reports `reconnecting` on the `stale`/disconnect event until a provider event confirms recovery | Durable user consent remains enabled; no QR flow is started      |
| Receiver process exits unexpectedly            | Stop only the owned process, release/finish lease, preserve durable consent for retryable failures                                                      | `stopped`/`reconnecting`; retry uses bounded per-account backoff |
| User revokes connection or identity is invalid | Stop receiver and clear durable consent                                                                                                                 | `stopped` or `failed`; automatic recovery is not allowed         |
| API process or host exits                      | PostgreSQL lease eventually expires; a newly started API instance can recover consented accounts                                                        | Requires deployment supervisor to restart the API task           |

The active receiver uses the pinned wacli `sync --follow --stale-threshold` behavior (default 90 seconds; bounded by configuration below 140 seconds). Pairing does not use this sync-only option. The provider process detects a silent socket stall; Node's database heartbeat proves lease ownership only and must never be treated as proof of provider connectivity. See the [pinned sync documentation](https://raw.githubusercontent.com/openclaw/wacli/v0.20.0/docs/sync.md).

## Intended user-visible status contract

- `connected`: the current receiver emitted a successful connected event and the identity check passed.
- `reconnecting`: the account remains authenticated and desired-running, but the provider has not reconfirmed its socket.
- `stopped` or `failed`: no active receiver is confirmed. A stable error code explains whether recovery is expected.
- API `/readyz`: the application can serve requests; it does not assert account connectivity.
- A temporary status API error should be “status unavailable,” not “WhatsApp disconnected.” The UI may show the last confirmed state as stale, but sending requires a fresh server-side authorization/state check. The current UI still needs acceptance against this distinction.

Startup bootstraps the local schema, stores, uploads and worker, then launches account recovery asynchronously. One account's binding/launch failure must be recorded and skipped so it does not prevent other accounts from recovering. API requests must not await an unbounded receiver recovery promise.

## Configuration and operational boundary

`leafWhatsApp.receiverStaleThresholdMs` is an application configuration with a 90,000 ms default and a 1,000–139,000 ms range. It tunes the provider keepalive threshold, not the database lease.

AWS must supervise the API process/task and restart it after process failure. It must not run a second receiver for the same account outside the PostgreSQL election. Account health should be monitored from the account state endpoint/metrics, separately from process liveness. The inspected local Compose file has restart disabled and says AWS policy is managed separately; the AWS service definition and its restart/health policy still need to be verified against the actual deployment target before release.

## Acceptance checks

1. Start pairing and verify a fresh QR appears only for the pairing session; after authentication verify the receiver changes to connected without keeping a pairing timeout active.
2. Simulate `disconnected`/`stream_replaced`; verify status becomes reconnecting and returns to connected only after a provider confirmation.
3. Simulate a silent stale socket; verify wacli's stale threshold initiates provider recovery without a second receiver process.
4. Kill the receiver process; verify the owned process is cleaned up, consent remains, retry backs off, and the account returns to connected after recovery.
5. Make one account's binding invalid while another is healthy; verify recovery continues for the healthy account.
6. Stop the API task and verify the deployment supervisor replaces it; then verify PostgreSQL election allows only one receiver for each account.
7. Compare `/readyz` with per-account status during provider outage; application readiness must not falsely report account connectivity.
