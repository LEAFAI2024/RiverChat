# Native runtime consolidation

Status: **the formal Compose path and controlled launcher are documented; current runtime health is not asserted here, and full acceptance remains in progress**.
Do not start this stack alongside the existing Windows API/WhatsApp writer.
The root `start-leaf-chat.ps1` delegates to
`scripts/start-native-runtime.ps1`. Local startup is manual only; the Windows
`LEAF Local Chat Startup` logon task is disabled. `-InstallStartupTask` and
`-FromStartupTask` are blocked by the helper while this policy is active. Start
on demand with `./start-leaf-chat.ps1`; use `-CheckOnly` for read-only checks.
Recorded startup checks below show the native API, browser gateway and
administration panel reached readiness and passed paired-page checks at those
verification times. They do not establish current runtime health or complete
browser, messaging, cold-boot or security acceptance.

All formal runtime containers use Docker restart policy `no`. The five service
definitions do not currently set per-service memory or CPU limits; the running
containers inspected on 2026-10-15 report `HostConfig.Memory=0` and
`HostConfig.NanoCpus=0`. Startup records the current Docker memory, CPU count,
and Windows free memory. It rejects unavailable readings, but does not use the
unverified legacy thresholds of 8320 MiB, 7 CPUs, and 10368 MiB as an admission
gate. Those values were not approved allocations and were not container caps.
The previous
`RUNTIME_BUDGET projectMemoryMiB=8320 projectCpus=6.25` output was misleading:
6.25 was not used by the former gate, and neither value was applied to containers.
Per-service limits remain pending measured peaks and an approved allocation.
Optional local Compose stacks are not started by the formal launcher. AWS
deployment restart policy is managed separately.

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

Build from the repository root with the normal Dockerfile and npm lockfile.
Set the explicit local-build admission for this one invocation; the build helper
refuses overlapping calls and does not retry a failed build:

```powershell
$env:LIBRECHAT_LOCAL_BUILD_APPROVED = '1'
$env:LIBRECHAT_LOCAL_IMAGE = 'riverchat:native'
& 'C:\Program Files\Git\bin\bash.exe' utils/docker/docker-build.sh
$buildExit = $LASTEXITCODE
Remove-Item Env:\LIBRECHAT_LOCAL_BUILD_APPROVED, Env:\LIBRECHAT_LOCAL_IMAGE
if ($buildExit -ne 0) { throw "Local Docker build failed (exit $buildExit)." }
node --test infrastructure/runtime/compose.test.cjs
```

The Dockerfile already defaults `NODE_MAX_OLD_SPACE_SIZE` to 4096 MiB. If the
build fails, investigate the failure before retrying; do not start another
build in parallel. Record the resulting image ID and source revision. The
release configuration must use the immutable image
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

Real-time voice is configured by an authorized administrator on the 3050
`/voice` page. The Engine URL and service key are submitted to the API and
stored server-side in LEAF PostgreSQL; the key is encrypted at rest with the
existing credential key and is never returned to the browser. The API reads
the latest saved configuration for each request, so changing it does not require
an API restart. A saved key does not grant voice access: global and exact
LEAF Group ID switches must both be enabled. There is no company-level switch.
The page's connection test reports actual Engine capabilities or a failure;
it is not a live microphone or media-session acceptance test.

For the local Engine test entry, the startup wrapper includes
`voice-compose.yaml` when the trusted public CA path is present in the formal
release configuration. This is one-time infrastructure wiring, not the
administrator's Engine key-entry mechanism. The overlay adds
only the API container to the external `leaf-voice-control` Docker network and
mounts the public CA from `RIVERCHAT_VOICE_CA_FILE` in the protected
`private/release.env` at `/opt/voice-control/ca.crt`, read-only. Node uses that
file through `NODE_EXTRA_CA_CERTS`; TLS verification remains enabled. The
matching local base URL is `https://leaf-voice-control:8443/`. The CA file
must be the public `ca.crt` only, not the TLS private key or its directory.
Startup fails if the selected overlay, CA file or external network is absent.
When this local voice overlay is selected, normal RiverChat startup also verifies
the existing `leaf-voice-control-proxy` container belongs to the voice-control
Compose project, has no published ports, and is attached to that network. It
starts the stopped container only after a clean exit, then checks from the API
container that the TLS proxy reaches the Engine endpoint before reporting
`RUNTIME_READY`. A missing, foreign, crashed or unreachable proxy fails startup
instead of claiming voice is ready. `-CheckOnly` does not start the proxy.
The proxy remains Engine-owned; this does not build, configure or restart the
Engine backend, worker, LiveKit or Kokoro.
This local test endpoint is not an AWS/public deployment address. Engine Test
environment activation and service-key issuance still require an authorized
operator in the Engine's own administration UI. Do not enter an unissued key
or enable RiverChat voice before that step.

`scripts/prepare-native-runtime.ps1 -CheckOnly` verifies the preserved
onboarding inputs under `private/preserved-onboarding` in memory, without
publishing files or rotating keys. Those inputs must remain owner-only; this
check walks each input's path beneath the preserved root, verifies the root and
every nested directory ACL as well as the file ACL, and rejects outside-root or
reparse-point paths. Private directories require protected owner-only ACLs with
inheritance to both files and child directories. The check does not use
candidate or test directories. Check-only remains available
after `private/api.env` and `private/librechat.yaml` have been published.
Publication requires `-RelocationManifestPath` and
`-RelocationManifestSha256`, validates relocation targets and private output
ACLs, and refuses to overwrite either existing file. Its readiness scope is
private API/YAML publication only; it does not attest the ACLs of external
official credential sources, publish `release.env`, migrate database rows, or
start services. Multiple bindings are processed individually; substituting a
Linux path alone is not relocation proof.

The published Access Right MCP currently uses HTTP at `/api/mcp`. Preflight
accepts its existing client's HTTP/HTTPS contract, without changing the source
endpoint. Login and work service URLs still require HTTPS. Access credentials
on this HTTP transport are not encrypted; this risk remains unresolved and
must not be described as secure transport. SOP persistent configuration is not
verified; do not substitute the Access token or claim SOP acceptance.

Run `node infrastructure/runtime/preflight.cjs` before Compose validation. It
checks the exact formal storage roots and rejects symbolic links in every path
component through the filesystem root. On Windows, the native launcher also
checks the repo/runtime/private paths and configured storage roots for any
reparse-point component, including junctions. Preflight does not start services
or authorize migration; missing/invalid configuration returns failure codes
without printing secrets. Native startup requires all four configured
credential keys and does not generate replacements. The image directory is
mounted separately so avatar/image uploads survive recreation.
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
   ./start-leaf-chat.ps1 -CheckOnly
   ./start-leaf-chat.ps1
   ```

8. Test visible login/reload, both chat histories after refresh, Task/Subtask/
   Work Order navigation, Notebook save without duplicate approval, To-Do,
   Contacts, administration access/revocation and WhatsApp continuity. Verify
   denial returns 403 rather than a login loop. Then stop/start and repeat.
   Health checks alone do not satisfy acceptance.
9. The root caller replacement is implemented. After acceptance, verify all
   remaining default deployment callers use this contract and physically remove
   executable acceptance launchers and resolver chains. Archive sanitized
   evidence, not live code or credentials.
   Search scheduled tasks, package scripts and documentation for old callers.
   Commit the reviewed integrated source without runtime data or secrets.

For an AWS deployment, replace loopback publishing with the approved TLS/load
balancer ingress, set the exact public origin and secure cookies, and provision
verified deployment storage. Local Compose parsing is not AWS acceptance.

The helper's `-CheckOnly` performs read-only preflight, quiet Compose validation,
local image/existing external-volume checks and running-container/port ownership
checks. For storage, it checks inside the running API when available; after a cold
stop it uses a short-lived nonroot, network-disabled container from the pinned
API image to inspect the same mounted directories through read-only mounts without
applying ownership changes. Cold read-only verification checks path, owner and
mode metadata and safe log-tree structure; it explicitly does not claim effective
write access. Normal startup verifies effective nonroot write access through the
read-write mounts after initializing only the approved directory roots. The
isolated check container is removed before the command returns.
It refuses foreign or duplicate database-volume mounts. Normal startup
uses `up --no-build --pull never --wait`, then checks the frontend/API pair and
administration `/health` before reporting ready. Logs use the configured formal
log directory. `-Stop` verifies the exact owned containers and their cooperative
shutdown proof, sends SIGTERM to the selected services in dependency order,
confirms they exit, and preserves volumes. It refuses unverified targets.
Automatic task installation is blocked under the manual-start policy. Do not
invoke Compose directly to bypass these checks.

## Current verification and remaining work

Run the portable runtime contract suite with `npm run test:runtime:contracts`.
It runs the unified launcher, Compose, frontend/API pairing, and preflight
contract tests without starting databases, Docker, or services. Run the
PowerShell startup and release helper suite on Windows with
`npm run test:runtime:windows`; it is intentionally separate from the Ubuntu
portable CI job. The storage initializer's real-container test is opt-in and
is skipped by default. These local contract tests do not establish live Docker
Desktop/WSL cold-start or authenticated-service acceptance.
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

The inventory/build results above are historical evidence, not a refreshed
maintenance baseline. Private publication and database migration tooling are
implemented; their presence does not establish completed production migration.
Main API activation, permission/browser acceptance, stop/start acceptance,
remaining old-launcher removal and final integration completion still require
parent cutover evidence. This documentation update does not start or switch any
service or database.

## October 9 native startup verification

The formal root startup completed with `RUNTIME_READY` using API image
`sha256:87d5a9d1ea5814b4d3b5354d4f110bea2817e5f9378126c8f980b6f661d84177`.
The API is healthy and the 33080/33090 HTML pairing check passed. The existing
browser session survived reload; this is not full authentication acceptance.

`scripts/update-runtime-image.ps1` changes only the immutable API image value
in the protected release file, retaining an exact private backup. Supply the
current release file SHA256 explicitly and run `-CheckOnly` before applying.
Startup initializes only the verified upload/log directory roots, then verifies
their permissions as UID 1000 before Compose starts. It does not recursively
rewrite existing files or change database contents.

Storage verification initially failed because Docker omitted the optional
`Config.Volumes` property. StrictMode-safe inspection and empty cleanup-output
handling were repaired and the live initialization and startup both passed.

Remaining acceptance items include A/B conversation navigation (the browser
title changes but the URL/content can remain on A), credential compatibility,
all-page functional testing, cold boot, old-launcher retirement and integration
commit. Credential keys match the original runtime, but all four stored marker
fingerprints already disagreed before cutover. Do not rotate keys or overwrite
the marker without proving compatibility with existing encrypted data.

### October 9 verification integrity report

- Skill: code-integrity-no-fabrication.
- Task/files: formal image updater and tests; storage/startup helpers and tests;
  Dockerfile plugin-directory isolation and this runbook.
- Fabrication risk: service pairing, live startup and partial browser checks are
  reported separately; full QC and 500ms performance acceptance are not claimed.
- Hidden fallback: no substitute database, mutable image or foreign env source.
- Silent errors: storage failures expose bounded phase/type/line diagnostics,
  without printing private settings; failure prevents Compose activation.
- Cosmetic reframing: deployment success is not all-page acceptance.
- Required fields/source evidence: exact image identity, protected release hash,
  original credential comparisons and owned storage mounts verified.
- Fail closed: image/config/ownership mismatch stops the workflow.
- Physical deletion: only owned ephemeral storage containers/fixtures removed;
  old launchers and preserved database volumes have not been deleted.
- Inspection/search: root/helper, Compose, image, storage and conversation
  navigation paths inspected; historical marker mismatch verified independently.
- Tests: 30 runtime contract/preflight/pair/relocation checks passed; the refreshed
  updater/storage/startup suite passed 52 checks with one opt-in container test
  skipped in the default run. The storage author separately ran the opt-in check.
  Live storage/startup passed again after timeout and readiness repairs.
- Blocking issues: conversation navigation acceptance remains unresolved.
- Remaining risks: credential compatibility, cold boot, broad functional QC,
  dependency findings, old entrypoint retirement and integration commit.
- Release decision at the time of this report: native deployment operational;
  overall QC incomplete.

Independent QC identified a storage subprocess timeout leak, lack of bounded
Docker readiness waiting, and incorrect readiness failure phases. The helpers
now terminate and await the timed-out client process tree, retain an unverified
outcome on timeout, wait within a 60-second budget for Docker without launching
it, and report separate storage/Compose/pair/admin phases. These changes passed
offline regressions and the formal live startup. Actual reboot remains untested
and the scheduled startup task remains disabled during acceptance.

## Historical preparation Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; governance and test-plan checks.
- Task Summary: native build and complete target Compose contract preparation.
- Files Changed: Dockerfile, .dockerignore, .gitignore; runtime compose, nginx,
  contract tests and this runbook; native-runtime-consolidation OpenSpec files.
- Fabrication Risk Removed: no invented account, permission or migration data.
- Hidden Fallback Removed: no resolver fallback in the new root/helper contract;
  missing settings/volumes fail instead of creating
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
  remain. The root no longer references acceptance artifacts or resolver chains;
  repository-wide old caller retirement is still a separate acceptance item.
- Tests Added/Updated: eight contract tests; secret-free Compose parsing; complete
  native image build and isolated ordinary-package/frontend smoke check passed.
- Blocking Issues: private config/data/WA migration, restore and live/restart
  acceptance, old caller retirement and reviewed integration commit outstanding.
- Remaining Risks: cross-platform WA identity/locking/media, current schema gap,
  native USER feature grants, dependency audit findings and PWA warnings.
- Release Decision: **blocked for live cutover**; offline build checks passed.
