# LEAF native scope DB authority

LEAF native content scope comes from the Foundation DB registration. The identity tenant and
content scope are separate; registration does not grant Agent access. A freshly verified login
registers a named scope for a user without a DB row using the verified login binding and the
server-loaded native principal. It never takes the user or tenant from the client. Existing DB
registrations, including absent scopes, are retained. Pending identity and DB failures remain
closed. The DB writer records whether the original native User had a tenant field; it does not
claim that older content used the newly registered namespace.

Requests and background workers require a complete matching DB scope and identity/login binding.
An unregistered or incomplete user is denied until a verified fresh login succeeds. Existing
sessions and workers must be handled during activation. The obsolete `registered-first` setting
is rejected at startup; no LEAF request falls back to the YAML/JSON namespace authority. A LEAF
principal is denied when LEAF login is disabled; the JWT boundary returns 503 because the DB
resolver is unavailable in disabled mode. Non-LEAF providers retain their own authority.

Before release, inspect the exact target runtime profile: `LEAF_NATIVE_SCOPE_ROLLOUT` must be
unset or `strict`; `registered-first` and any other value stop startup with
`NATIVE_SCOPE_ROLLOUT_INVALID`. Do not silently substitute another setting. The current runtime
passes the same configured tenant value as business tenant and identity tenant; behavior for
deployments where those domains differ has not been established and must not be assumed.

Registering a named namespace does not migrate older content. Content in a different namespace
will not be visible under the new DB scope. Before enabling, establish the actual local rollout
boundary, assess effects on non-test data and active sessions/background jobs, and confirm DB
backup and recovery. The owner has permitted local testing content to be discarded; this does not
establish that every user's data is test content. AWS data and configuration are not in scope.
Code and tests alone are not evidence that the runtime was switched or users were verified.
