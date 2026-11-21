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
