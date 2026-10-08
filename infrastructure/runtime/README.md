# Native runtime consolidation

Status: **implementation in progress; not the active deployment**.
Do not start this stack alongside the existing Windows API/WhatsApp writer.
The root launcher still uses acceptance artifacts. It has not been retired.

## Target contract

`compose.yaml` defines one API, browser gateway, administration panel,
application MongoDB and LEAF PostgreSQL. Browser 33090 and administration 3050
reach the same API on 33080. The API runs the image's ordinary
`npm run backend` entry and serves its paired frontend build through nginx.
No resolver preload, host API bridge, foreign project environment or PMS SQL
connection is part of this contract.

RAG/vector/search services are not added to this stack: enabling those optional
services requires their own verified configuration. LEAF PostgreSQL is not the
old RAG pgvector database. Do not point LEAF at that database.

## Build

Build from the repository root with the normal Dockerfile and npm lockfile:

```powershell
docker build --build-arg NODE_MAX_OLD_SPACE_SIZE=4096 -t riverchat:native .
node --test infrastructure/runtime/compose.test.cjs
```

Run only one memory-intensive build at a time. Record the resulting image ID
and source revision. The release configuration must use the immutable image
digest, not the mutable build tag. Build the administration image from its
documented pinned upstream revision and patch; its permissions contract must
be tested against the same API before activation.

## Private configuration

Prepare `private/release.env`, `private/api.env`, `private/librechat.yaml` and
the verified Linux `private/wacli` executable. These files are excluded from
Git and Docker build context. Do not print `docker compose config` with resolved
secrets. Use `config --quiet` for private validation.

The official v0.20.0 Linux/amd64 download is glibc-linked and is not the
executable for this Alpine runtime. Build the fixed official source using
`wacli.Dockerfile`, which follows the
[official CGO/SQLite FTS5 Alpine recipe](https://github.com/openclaw/wacli/blob/v0.20.0/Dockerfile):

```powershell
docker build -f infrastructure/runtime/wacli.Dockerfile --target artifact --output type=local,dest=infrastructure/runtime/private infrastructure/runtime
```

Before exporting, ensure the destination does not already contain a different
release binary. Record its SHA256 and verify it inside the paired API image
with network disabled and no account/store mounts. CLI help is binary loading
evidence only; it is not session-migration or messaging acceptance.

`release.env` must provide the required substitutions declared in compose:
immutable application/admin image digests, public origin, application database
name, administration public origin, LEAF PostgreSQL DSN/user/password, preserved administration session
secret and its HTTP/HTTPS cookie setting, existing Mongo/config/PostgreSQL
volume names, application data/upload/image/Skill/log directories and Linux wacli
SHA256. The DSN must use the `leaf-postgres` service name and the preserved
database, not localhost or a remote PMS database.

`api.env` must preserve JWT, JWT refresh, credential-encryption and LEAF-session
keys, tenant ID, LEAF Login API/app secret, Access Right MCP URL/key, work/SOP
MCP configuration, provider credentials and WhatsApp bindings/settings.
Do not generate replacement keys during consolidation. Do not require test
user lists or read another project's `.env` at service startup.

`scripts/prepare-native-runtime.ps1 -CheckOnly` currently verifies preserved
credential sources in memory without publishing files or rotating keys. It is
an incomplete migration preparation tool, not the startup path. Publication
is blocked until source ACLs, atomic publication and WhatsApp relocation are
verified. Multiple bindings must be processed individually; no Windows store
path may be treated as migrated merely by substituting a Linux path.

The published Access Right MCP currently uses HTTP at `/api/mcp`. Preflight
accepts its existing client's HTTP/HTTPS contract, without changing the source
endpoint. Login and work service URLs still require HTTPS. Access credentials
on this HTTP transport are not encrypted; this risk remains unresolved and
must not be described as secure transport. SOP persistent configuration is not
verified; do not substitute the Access token or claim SOP acceptance.

Run `node infrastructure/runtime/preflight.cjs` before Compose validation. It
does not start services or authorize migration; missing/invalid configuration
returns failure codes without printing secrets. Native startup requires all
four configured credential keys and does not generate replacements. The image
directory is mounted separately so avatar/image uploads survive recreation.
Administration callbacks use the explicit administration origin (local 3050),
not the chat origin (local 33090). The gateway permits the native default
512 MiB file size; the API's configured file policy still enforces its own limits.

## Required cutover sequence

1. Inventory both application databases and identify all required users,
   roles, conversations, Notebook/To-Do records, files and explicit settings.
   Resolve conflicts explicitly; no permanent dual-read account lookup.
2. Back up the retained Mongo and LEAF PostgreSQL data, WhatsApp SQLite/session
   stores, media, uploads and private keys. Verify restoration into isolated
   storage before taking the sole writer offline.
3. Finish the WhatsApp platform/path migration. Preserve account/owner IDs;
   update `connections.store_path`, `accounts.source_account_ref`,
   `accounts.canonical_source_ref`, message media paths and upload references
   in a checked transaction where applicable. Preserve the real files and
   verify SQLite integrity. Never disable source/ownership verification.
   The existing personal binding uses a user-profile store outside the repo;
   migrating only the acceptance `wa` directory is insufficient.
4. Verify Linux wacli v0.20.0, architecture, executable digest, store locking,
   receiver/send behavior and media handling. Windows `.exe` is not a Linux
   deployment artifact. Never allow Windows and Linux writers simultaneously.
5. Validate the paired release and intended role grants. Fresh-install USER
   feature defaults remain false. The user-authorized existing USER migration
   preserves supported operations for wholly absent blocks only; preserve
   explicit denials and verify scoped cache refresh. See the admin-panel policy.
6. Stop only the proven owned API/frontend/WhatsApp receivers and retained
   database containers. Do not stop other projects or delete their volumes.
   Reattach the existing data volumes to Compose; never create empty replacement
   volumes. Do not attach an active database volume to two writers.
7. Validate and start the sole stack:

   ```powershell
   docker compose --env-file infrastructure/runtime/private/release.env -f infrastructure/runtime/compose.yaml config --quiet
   docker compose --env-file infrastructure/runtime/private/release.env -f infrastructure/runtime/compose.yaml up -d --wait --wait-timeout 180
   ```

8. Test visible login/reload, both chat histories after refresh, Task/Subtask/
   Work Order navigation, Notebook save without duplicate approval, To-Do,
   Contacts, administration access/revocation and WhatsApp continuity. Verify
   denial returns 403 rather than a login loop. Then stop/start and repeat.
   Health checks alone do not satisfy acceptance.
9. Only after acceptance, replace the root/default deployment callers with this
   single contract and physically remove executable acceptance launchers and
   resolver chains. Archive sanitized evidence, not live code or credentials.
   Search scheduled tasks, package scripts and documentation for old callers.
   Commit the reviewed integrated source without runtime data or secrets.

For an AWS deployment, replace loopback publishing with the approved TLS/load
balancer ingress, set the exact public origin and secure cookies, and provision
verified deployment storage. Local Compose parsing is not AWS acceptance.

## Current verification and remaining work

Compose parsing without secret resolution and eight contract tests pass.
The Dockerfile now includes the shared client workspace manifest before npm
install and fails immediately if the frontend build fails; previously its
semicolon-separated build/prune/cache commands could conceal a failed build.
The build also establishes owner-write permission on the application workspace
directories inside the image. The Windows source directories have the ReadOnly
attribute; changing ownership alone did not permit the native build to create
its outputs. Runtime user permissions and database authorization are unchanged.
Local `dist` outputs are excluded so every workspace is built from source.

An initial Docker context transfer exceeded 1.94 GB before it was cancelled.
It included the local Code Interpreter Python data tree. After excluding runtime
data, a complete context transfer was 161.61 MB. Subsequent incremental transfer
sizes are cache-dependent and are not the total context size.

Read-only database inventory confirmed four users, twelve conversations,
eighty-two messages, four To-Do records and six notebooks in the retained Mongo
database. LEAF PostgreSQL contains two WhatsApp accounts; one registered,
authenticated account requests a running receiver and stores its canonical
reference under the acceptance directory. The other uses a user-profile store.
These are database facts, not proof of current external WhatsApp connectivity.
The WhatsApp `preferences.daily_summary_enabled` column is absent in the live
catalog but present in current source bootstrap. Foundation migration journal
versions 1–3 therefore do not prove complete WhatsApp schema readiness.
Five other tenants have stored records and must not be deleted during cleanup.
Counts were read while the service was writing and are not a frozen cutover
baseline.

Native image `riverchat:native-20261008` built successfully, image ID
`sha256:0a83069f92d237484cf8842736778c8171ebe0fe8965efd5490678ccd7afe342`.
An ephemeral network-disabled container resolved `@librechat/api` normally,
verified the LEAF runtime, Notebook and To-Do exports and frontend index, and
confirmed `/app/.codex-temp` is absent. Result:
`NATIVE_PACKAGE_AND_FRONTEND_SMOKE_PASSED`; the container exited and was removed.
This is module/artifact proof, not database-connected or browser acceptance.

The build reported npm dependency audit findings: 49 total, including one
critical. These require dependency/reachability review; no automatic force
upgrade or vulnerability-free claim was made. PWA precache emitted icon warnings
before post-build icon copy; offline icon behavior has not been accepted.

Private configuration migration, data restore proof,
WhatsApp platform/path migration, permission/browser acceptance, stop/start,
old-launcher removal and final integration commit are **not completed**.
No live service or database was switched by preparing this contract.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; governance and test-plan checks.
- Task Summary: native build and complete target Compose contract preparation.
- Files Changed: Dockerfile, .dockerignore, .gitignore; runtime compose, nginx,
  contract tests and this runbook; native-runtime-consolidation OpenSpec files.
- Fabrication Risk Removed: no invented account, permission or migration data.
- Hidden Fallback Removed: no resolver fallback in the new contract. Active old
  startup is not yet removed; missing settings/volumes fail instead of creating
  replacement application data.
- Silent Error Handling Removed: frontend build failure now stops the Docker
  layer; health-check exceptions return failure exit status.
- Cosmetic Reframing Removed: offline success is explicitly distinguished from
  deployment, restore and live acceptance.
- Required Field Handling: Compose requires image, database, secret, storage and
  executable-digest values; bind mounts cannot create missing host directories.
- Source Evidence Handling: inspected native Docker/npm/package exports,
  launcher, DB mounts/catalog and WhatsApp source/connection/media/upload checks.
- Fail-Closed Behavior: missing deployment inputs cannot start the target stack;
  source/account checks are retained without a cross-project/old-data fallback.
- Physical Deletion Evidence: no old executable has been deleted this round.
  Build-context exclusion is not claimed as deletion or archival completion.
- Source-Code/Content Inspection Evidence: actual startup env injection, package
  entrypoints, connection/store/source verification and bootstrap source read;
  database inventory obtained read-only by the scoped reviewer.
- Search Evidence: temp, historical ports, host bridge and catch patterns searched
  in infrastructure/runtime; only test assertions and fail-status health handling
  remain. Old active root launcher dependencies remain outside that contract.
- Tests Added/Updated: eight contract tests; secret-free Compose parsing; complete
  native image build and isolated ordinary-package/frontend smoke check passed.
- Blocking Issues: private config/data/WA migration, restore and live/restart
  acceptance, old caller retirement and reviewed integration commit outstanding.
- Remaining Risks: cross-platform WA identity/locking/media, current schema gap,
  native USER feature grants, dependency audit findings and PWA warnings.
- Release Decision: **blocked for live cutover**; offline build checks passed.
