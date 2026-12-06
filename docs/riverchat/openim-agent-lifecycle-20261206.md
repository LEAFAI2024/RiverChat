# Saved-Agent messaging lifecycle

The saved Agent inventory in the configured tenant is the receiver authority.
Pinned sidebar entries are navigation preferences; they do not grant messaging
permission or define transport registration. Human sender/recipient VIEW checks,
tenant ownership, conversation binding, session revalidation and message fences
continue to run at their existing boundaries.

## Executable path

`socialOpenIMAgentReceivers.js` supplies scoped database and transport dependencies
to `createAgentReceiverHost`. The host loads `leafAgentMessaging` from the actual
application configuration and starts `createAgentReceiverLifecycle`.

Each reconciliation loads the saved Agent IDs for exactly the configured tenant.
For each Agent it verifies the active platform peer and its exact active address.
Missing registrations use `provisionPlatformSocialAgent`, whose existing sequence
reserves the platform identity, ensures the OpenIM user through the restricted
provisioning service, reserves the address, activates the pending identity and
reads back the result. A revoked identity or conflicting address is rejected.
Registration changes neither Agent ACLs nor human owners.

Only then does the host start that Agent's existing OpenIM receiver supervisor.
Each Agent has independent receiver readiness and recovery, so one unavailable
registration does not hold all other Agents' inbound queues.

New saved Agents are discovered on the next reconciliation. The default bound is
30 seconds after the previous reconciliation completes, configured with
`leafAgentMessaging.reconcileIntervalMs` (1000–300000). Deletions and current
identity/address authority failures stop the corresponding receivers. An inventory
query failure marks readiness false and stops owned receivers. A shutdown that
cannot be confirmed retains process ownership; another receiver is not spawned
over it. Shutdown waits for reconciliation and owned receiver termination.

## Delivery and release

Native delivery remains OpenIM transport. Registration is programmatic and does
not invoke an LLM tool. A receiver being registered or ready is not evidence that
a particular message arrived or was answered.

The retired `SOCIAL_OPENIM_AGENT_RECEIVER_IDS` setting is no longer consumed by
the API or required by the candidate runtime helper. Existing environment files
may contain the unused key until the release operator updates protected runtime
configuration. The changed runtime helper must pass the formal host toolchain
review/synchronization process before installation; candidate Git contents do
not update the installed authority pins.

Release must preserve exact source/test receipts, current live ancestry and the
previous image. Provisioned platform identities are persistent registrations;
rolling back an application image does not undo them. Do not delete them as an
image rollback operation. An old image may still use its old receiver list, so
rollback to such a version must be recorded as loss of automatic discovery.

Acceptance requires all saved eligible Agents' registration and receiver counts,
new-Agent automatic discovery without editing a list, negative tenant/revocation
checks, and new synthetic native messages with durable recipient ingress and an
actual correlated response. Never replay an old unknown-outcome message.
