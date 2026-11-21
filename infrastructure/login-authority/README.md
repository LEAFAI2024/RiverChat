# LEAF central login authority

This service owns the encrypted LEAF token and total active device admission count
in AWS. It persists exclusively in the `leaf_login_authority` PostgreSQL schema.
Each application deployment keeps its existing feature data and native cookies.
Applications store only their encrypted authority session proof and contact the
authority to validate, verify, or revoke an admission.

Build `packages/api`, then build this Dockerfile using the exact deployed runtime
image as `RUNTIME_IMAGE`. Run its standalone server entry. Configure the following
secrets through the deployment's existing protected configuration mechanism.

- `LEAF_AUTHORITY_DATABASE_URL` points to the AWS PostgreSQL authority database.
- `LEAF_AUTHORITY_ENCRYPTION_KEY` contains a canonical base64-encoded 32-byte key.
- `LEAF_AUTHORITY_DEPLOYMENTS` contains JSON records with `id`, `key`, and
  `administrative`. Each deployment receives its own random bearer key of at least
  32 characters. Keys must remain server-side. An administrative deployment may
  forward policy/session administration only after its normal administrator checks.
- `LEAF_LOGIN_API_BASE` and `LEAF_LOGIN_APP_SECRET` configure the fixed upstream API.
- `LEAF_AUTHORITY_PORT` defaults to 33190. Publish through the existing HTTPS proxy.
- `LEAF_AUTHORITY_SESSION_TTL_MS` defaults to the current three-year session TTL.

`GET /health` reports initialization status. All application operations use
authenticated JSON `POST /v1/...` requests. `authority-client.ts` defines the exact
client contract. `/check` consults central admission validity without calling
LEAF. `/verify` calls the LEAF profile and group APIs. A LEAF transport failure or
token denial returns its failure and preserves the central admission, allowing
applications to keep native authentication distinct from LEAF availability.

Login accepts a UUID `requestId` for idempotent retry. The encrypted replay record
contains the returned proof. Its input comparison uses a keyed fingerprint and
does not retain passwords. Reusing that ID with changed credentials is rejected.
Three devices are admitted by default across all deployments. Renewing a valid
proof from its original deployment retains that device slot. A fourth admission
is rejected before a known account's upstream login can rotate its token.

Migration accepts an existing LEAF token, exact expected subject, and original
session hash. The authority verifies that token upstream before importing it.
Migration preserves the original local session and creates a deployment-bound
authority admission. Stale tokens require reauthentication. Existing verified
imports are grandfathered even above the cap; new logins obey the global cap.
A saved migration response is replayed only for the same deployment, subject,
source-session hash and keyed token fingerprint, including after later rotation.
Neither bootstrap nor a policy decrease revokes existing
central admissions automatically.

The authority's HTTP failure codes remain distinct. `AUTH_REAUTH_REQUIRED` means
the central proof is invalid, expired, or revoked. `AUTHORITY_UNAVAILABLE` means
the central service could not complete the request. Upstream LEAF denial and
transport errors must remain visible without being converted to native logout.

The fixed LEAF login endpoint has no distributed transaction with this database.
Idempotency covers completed, durably recorded responses, not a lost upstream
response or process/database failure before the rotated token is saved. Such an
ambiguous login returns a transport/service failure, never a fabricated success.
If the token response arrived but persistence failed, the service reports
`AUTHORITY_ROTATION_RECOVERY_REQUIRED`. Existing central admissions are retained;
LEAF verification may fail until an explicit password reauthentication obtains
and stores a new token. No passwords are retained to retry silently.

The pre-login cap check is guaranteed for an email already mapped to its central
subject. An unknown or changed email cannot reveal its subject before the fixed
upstream login. In that case the authority stores the newly rotated token, then
checks the subject's cap and can reject admission while preserving existing
devices. The final admission transaction holds a shared policy-row lock; a
committed policy decrease is rechecked after the upstream call before admitting.

`HttpLeafLoginAuthorityClient` expects the authority root URL ending in `/` and
appends `v1/` itself. The central service is a separate process/container; running
this entry does not start the RiverChat feature API or any browser process.
