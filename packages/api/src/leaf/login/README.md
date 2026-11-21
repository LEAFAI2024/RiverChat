# LEAF device sessions

The Login Bridge keeps each browser profile's RiverChat session independent. The
tenant-wide default allows three simultaneous active sessions per account. An
administrator can change this to an integer from 1 through 20 at
`GET` / `PUT /api/admin/leaf-login-policy` using `{ "maxDevices": 3 }`.
Reducing the limit preserves existing sessions. Further devices receive
`409 DEVICE_LIMIT_REACHED` before LEAF Login is called. Re-authenticating with an
existing live `leaf_bridge` cookie renews that same session.

`GET /api/admin/leaf-login-sessions?riverUserId=...` lists active sessions. The
opaque `id` is a revocation reference, not a session capability. An administrator
can revoke an exact session through
`DELETE /api/admin/leaf-login-sessions/:id` with `{ "riverUserId": "..." }`.
These endpoints enforce the deployment tenant and existing administrator read or
manage permission. Current sessions report channel `web`, including browsers on
phones and tablets. Native mobile authentication is not implemented here.

The encrypted upstream credential belongs to the LEAF identity. Login and refresh
serialize through the same identity lease. Every active session reads the newest
credential, so a later browser login does not leave other sessions using an old
LEAF token. Publishing the new credential precedes native provisioning because
the upstream token has already rotated even if provisioning fails. Logging out
one device preserves the identity credential for remaining devices.

Bootstrap adds tables and backfills session creation times from the first recorded
login audit. It seeds a missing identity credential from the newest recorded live
login without deleting or revoking historical sessions. Accounts with legacy
sessions exceeding the configured limit can continue using those sessions and
administrators can revoke them individually.

The credential store coordinates instances sharing this deployment's PostgreSQL
database. Separate local and AWS deployments sharing one LEAF App registration
still replace each other's upstream token. Use distinct LEAF App registrations
for those environments, or deploy a shared credential authority before claiming
cross-environment simultaneous login support. External services using the same
LEAF App and account can also rotate the upstream token.

Focused real-PostgreSQL regressions use the task-owned isolated database accepted
by `postgres-test-guard.ts`. Set `LEAF_TEST_DATABASE_URL` and run
`devices.postgres.spec.ts`, `bridge.spec.ts`, `session.spec.ts`, and `http.spec.ts`.
The external LEAF and native session boundaries are explicit test fixtures.


## Shared authority consumer

Set both `LEAF_LOGIN_AUTHORITY_URL` (the HTTPS root URL with a trailing slash)
and `LEAF_LOGIN_AUTHORITY_SERVICE_KEY` to enable the shared authority. The key
identifies one configured deployment. These are server credentials, never browser
configuration. A partially configured authority fails startup; it does not revert
to direct LEAF login. When enabled, RiverChat never authenticates or verifies
against LEAF itself. New bridge envelopes contain an encrypted opaque authority
proof, not a LEAF token. Global policy and active devices are read from the
shared authority; administrative session references are UUIDs.

Each Web login attempt supplies an optional UUID `requestId`. The browser must
reuse it for retries of the same credentials, and replace it when credentials
change or login completes. The server records a keyed credential fingerprint,
original cookie binding and encrypted previous proof, without storing passwords.
The same attempt keeps the same local session and central admission even if an
HTTP response is lost or native provisioning needs retry. Clients omitting the
ID cannot recover a response-lost attempt and should be upgraded before cutover.

`context` and write authorization call only the authority's SQL-backed `check`.
Membership refresh calls `verify`. Authority outage or revoked proof fails closed
without deleting or revoking stored local sessions. Logging out calls authority
logout before marking local rows revoked. A global admin revoke makes the proof
unusable across its associated deployment without deleting local history.

Legacy migration is explicit: construct the bridge with the consumer configuration
and invoke `migrateAuthoritySessions(limit, afterSessionHash?)` before cutover.
Do not add it to startup or request handlers. Iterate with `nextCursor` until it
is null; `scanned`, `attempted`, `migrated`, and bounded per-session failure codes
are operational evidence, not a claim that every account recovered. Replay a
failed batch from its original cursor to retry failed rows. The authority verifies
the supplied legacy token's exact LEAF subject and idempotently imports each
session hash without applying the new-device cap. The bridge then encrypts the
proof into the separate nullable `authority_protected_session` column for that exact
session, preserving native user and cookie IDs. The original `protected_session`
is unchanged, so the old reader continues to work before atomic image cutover.
Central readers prefer the explicit import column; malformed or mismatched import
envelopes fail closed without falling back to the retained LEAF token. A later
login/renewal writes the current proof to the main envelope and clears the import
column, avoiding stale proof selection.
Invalid or unavailable legacy tokens remain untouched and need explicit re-login.
Old shared credential records remain preserved for a separately reviewed cleanup;
new authority-mode logins do not update or use them outside explicit migration.

Consumer regression suite `authority-consumer.postgres.spec.ts` exercises the
real authority HTTP service and isolated PostgreSQL with a deterministic LEAF
fixture. It includes both deployment keys, combined admission, revocation,
authority/app response-loss retries, cursor migration and grandfathered sessions.
No offline grace, passkey, or authority-outage bypass is implemented here.
