# Native WhatsApp backup and isolated restore

This is the formal Windows-host/native-Docker maintenance contract, including
the explicitly verified pre-migration schema-absent case.
The old Windows receiver/launcher relocation plan is **not** accepted. Existing
historical backups/manifests are not rewritten. No tool stops or starts the live
API, disables tasks/services, clears leases, restores into live storage, sends a
message, or invokes wacli. Parent/operator owns maintenance approval and recovery.

## Ownership and backup set

`scripts/backup-whatsapp-runtime.ps1` and
`scripts/verify-whatsapp-runtime-backup.ps1` use
`scripts/native-whatsapp-backup.ps1` and `.cjs`.
The shared helper imports a whitelist of ACL/ownership/isolation functions from
existing `backup-runtime.ps1` and `verify-runtime-backup.ps1` via PowerShell AST;
their executable entrypoints are never dot-sourced. The existing logical restore
entrypoint is invoked only after explicit `-ExecuteRestore` authorization.

Two paired, immutable-by-convention backup runs must be retained:

- `private/backups/<logical-run>`: existing logical manifest and all eight DB
  artifacts (two Mongo archives, PostgreSQL globals, five PostgreSQL dumps).
- `private/whatsapp-backups/<native-run>`: raw `data/whatsapp` (every session DB,
  wacli DB, WAL/shm, media and other regular files), raw `data/whatsapp-uploads`
  (payloads and derived artifacts), a duplicate of the logical artifacts,
  hash-pinned worker, registry snapshot, and native manifest. Restore verification
  requires the original paired logical run too; moving only the native folder is
  not a complete restore set.

Format-4 native manifests record full accounts/connections/manual_sends/uploads rows,
preserving IDs, settings, desired_running, authenticated and original POSIX
references. There are no account aliases, guessed canonical paths or cross-project
environment imports. The current schema requires store paths
`/app/data/whatsapp/<account UUID>` and canonical refs ending `/wacli.db`, and
upload staging root `/app/data/whatsapp-uploads`. Paths outside these roots,
unregistered stores, symlinks, nonregular files (including leftover IPC
sockets), inconsistent leases, missing session/store DBs and unexpired missing
upload payloads fail closed. A source file with exactly two hardlinks is accepted
only when the native backup's Windows inventory confirms its sole external alias
is under `D:\LIN_RD\.tmp.driveupload`, that alias exists, and the complete alias
inventory remains unchanged throughout the source copy. Source files are held
open against writes while copying; copied archive and restored files must have
one link each. Unknown aliases, three or more links, or changed aliases block
the backup. IPC failure requires operator review, not an automatic delete.
Legitimately absent expired uploads are evaluated at the fixed fence
establishment time, never at a later restore date. All remaining upload files are
copied and hashed regardless of ledger expiry.

The same manifest also contains a bounded, read-only `company_tables` snapshot.
Table-set version 0 is allowed only when the `leaf_whatsapp_company` schema is
absent before migration; its table map must be empty. Discovery rejects a present
but partial or extra-table schema. Isolated PostgreSQL restore must verify that
the schema remains absent, so version 0 is not a substitute for the version-1
table comparison. Table-set version 1 is the exact legacy 17-table set. Version 2
is the exact 18-table set, which adds `source_scan_state`. Version 3 adds the
company line policy table. Discovery reports the exact matching version;
any other present table set fails closed. These sets are tied to
`packages/api/src/leaf/whatsapp-company-lines/postgres.ts`; adding or removing a
schema table requires updating the backup contract and its schema-parity test:

- `leaf_whatsapp_company.lines`
- `leaf_whatsapp_company.identity_generations`
- `leaf_whatsapp_company.identity_generation_events`
- `leaf_whatsapp_company.source_state`
- `leaf_whatsapp_company.source_scan_state` (version 2 only)
- `leaf_whatsapp_company.chats`
- `leaf_whatsapp_company.messages`
- `leaf_whatsapp_company.contacts`
- `leaf_whatsapp_company.chat_preferences`
- `leaf_whatsapp_company.staff_profiles`
- `leaf_whatsapp_company.offboarded_platform_users`
- `leaf_whatsapp_company.staff_profile_events`
- `leaf_whatsapp_company.admin_audit_events`
- `leaf_whatsapp_company.line_assignment_events`
- `leaf_whatsapp_company.line_policies` (version 3 only)
- `leaf_whatsapp_company.project_lines` (version 3 only)
- `leaf_whatsapp_company.line_grants` (version 3 only)
- `leaf_whatsapp_company.project_line_events` (version 3 only)
- `leaf_whatsapp_company.line_enrollment_attempts` (version 3 only)
- `leaf_whatsapp_company.line_enrollments` (version 3 only)
- `leaf_whatsapp_company.summary_state` (version 3 only)
- `leaf_whatsapp_company.daily_summaries` (version 3 only)
- `leaf_whatsapp_company.user_chat_preferences` (version 3 only)
- `leaf_whatsapp_company.analysis_work_items`
- `leaf_whatsapp_company.analysis_checkpoints`
- `leaf_whatsapp_company.legacy_migration_ledger`
- `leaf_whatsapp_company.legacy_migration_quarantine`

The snapshot is captured in the fenced repeatable-read, read-only PostgreSQL
transaction. Each table is ordered by its declared primary key and queried with a
100001-row sentinel; more than 100000 rows in any one table, an absent table, an
unknown/missing table-set entry, or a changed source snapshot blocks backup. The
format-4 manifest stores each table's row count and deterministic ordered row
fingerprint, not a second copy of row contents. Both source and restored read-only
transactions set the session timezone to UTC before computing the fingerprint. The
fingerprint is an MD5 chain of PostgreSQL JSONB row encodings, used for
accidental/data-parity checks only; it is not a cryptographic collision-resistance
claim. The paired logical PostgreSQL dump remains SHA-256 pinned and contains the
actual table data. This covers line identity
and generations, chats/messages/contacts/preferences, staff assignments and audit
events, analysis work/checkpoints, and both migration ledger and quarantine.
Fingerprint metadata retains the native manifest's private-directory protections.

For `-ExecuteRestore`, after the existing full logical restore verification, the
native verifier restores the paired `leaf_app_g1b2_v2_20260929` PostgreSQL dump
into a second disposable container and compares all 17 legacy company-line table
counts and ordered fingerprints for version 1, all 18 current table counts and
ordered fingerprints for version 2, or verifies schema absence for version 0.
It requires the exact pinned PostgreSQL image, no network,
no published ports, a read-only archive bind, a read-only container root, bounded
resources, and private tmpfs-only database/socket/temp storage. Missing or extra
tables, row-count overflow, any row drift, container identity/isolation drift,
or cleanup failure blocks the restore report. A hash-only check does not claim
that these rows were restored: `company_tables_restore_verified` remains false
until the isolated database comparison completes. Successful reports include
the verified table names and row counts, not row contents.

Historical native manifests are not rewritten. Only format-4 manifests carry
this company-line snapshot contract; an older manifest cannot be reported as
having company-line snapshot/restore coverage.

## Parent establishes the fence first

Before any logical dump, use the approved root maintenance workflow to stop the
owned API and disable its revival routes. This document does not authorize that
live action. Keep the fence in place through both logical and native backup.
An API merely reporting no lease while still running is insufficient.

The private reviewed JSON plan must contain **actual observed values**, not the
examples/guesses of another environment. Supply the SHA256 of its exact bytes.
Required contract:

| Field                                         | Required value/source                                                                                                                                                                                             |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format_version`, `kind`                      | `4`, `native-whatsapp-maintenance`                                                                                                                                                                                |
| `host_name`                                   | Current Windows host name                                                                                                                                                                                         |
| `approval_ref`, `fence_id`                    | Human maintenance approval reference, fresh 32 lowercase hex token                                                                                                                                                |
| `established_utc`, `expires_utc`              | Explicit UTC instants; established before DB dumps, not future; expiry after now; total fence <=30 min                                                                                                            |
| `external_writers_fenced`                     | Boolean true only after reviewing all external/manual revival routes                                                                                                                                              |
| `tasks`                                       | Complete reviewed `{name,path,actions_sha256,repo_scoped}` inventory of every Scheduled Task on the host; exact identities and action hashes must match live enumeration. Every repo-scoped task must be Disabled |
| `services`                                    | Reviewed array of exact service names; each must exist, be Stopped and Disabled; may be empty only if no additional services exist                                                                                |
| `release_sha256`                              | Exact private/release.env hash                                                                                                                                                                                    |
| `api_container_id`, `image_id`                | Exact stopped `/riverchat-api-1` ID and release-resolved immutable image ID                                                                                                                                       |
| `postgres_container_id`, `mongo_container_id` | Exact running owned riverchat-leaf-postgres-1 and riverchat-mongodb-1 IDs                                                                                                                                         |
| `node_path`, `node_sha256`                    | Absolute approved Ops Node executable path and hash (Node24 with node:sqlite)                                                                                                                                     |
| `docker_path`, `docker_sha256`                | Absolute approved Docker CLI executable path and SHA256; never resolve Docker from inherited `PATH`                                                                                                               |
| `logical_run`, `logical_manifest_sha256`      | Logical run created within this same fence, using current containers and v2 manifest                                                                                                                              |
| `max_entries`, `max_bytes`                    | Explicit positive integer limits, <=100000 entries and <=1 GiB total raw source bytes; use ample tmpfs headroom                                                                                                   |

The helper repeatedly verifies plan/release pins, Compose project/service/file
labels, exact source bind and original volumes, stopped API, absent API33080
listener, disabled repo startup tasks (including `LEAF Local Chat Startup`),
disabled/stopped repo services, absent scoped host command lines/wacli processes,
and absence of other running containers mounting overlapping binds or preserved
DB volumes. It does not mutate other projects. A conservative host-writer rejection
must be reviewed; do not stop an unrelated project merely to bypass a guard.
This scan covers known task/service/container routes and visible host command
lines; it cannot prove that an unrelated process with an unavailable or relative
command line is not writing. A successful check therefore reports the known
writer scan and operator fence attestation, not a verified universal writer
fence. The actual backup additionally compares source files and database
snapshots before and after copying and fails on drift.
The task inventory must exactly cover every Scheduled Task on the host, not only
repo-scoped tasks. Each item is keyed by its exact task path and name and pins a
SHA-256 of the complete action object serialization plus an operator-reviewed
`repo_scoped` Boolean. A missing, extra, duplicate, changed-action, or
failed-to-enumerate task blocks the fence. Before approving the inventory, inspect
every task's action, including encoded PowerShell, environment-variable or
relative/aliased paths, and COM handlers; mark `repo_scoped=true` whenever an
action can start or revive this service. Unknown or ambiguous actions block
approval. The runtime also checks names and literal action fields for repository
paths, and any match must be Disabled. Generate a read-only candidate inventory
with:

```powershell
. .\\scripts\\native-whatsapp-backup.ps1
Get-ScheduledTask | ForEach-Object {
  $_ | Select-Object TaskName,TaskPath,State,Actions | Format-List
  [pscustomobject]@{
    name=$_.TaskName
    path=$_.TaskPath
    actions_sha256=(Get-NativeTaskActionsSha256 $_.Actions)
  }
} | ConvertTo-Json -Depth 8
```

Review the displayed actions and add the exact Boolean classification to each
plan entry; do not infer `repo_scoped=false` from an action's name or executable
alone. A changed action hash or an enabled task classified as repo-scoped blocks
the fence. An empty inventory is accepted only when the live host task
enumeration is also empty.
Every Docker process uses the plan's absolute `docker_path`; the path and SHA256
are validated before the writer fence relies on Docker. The version-4 backup
manifest retains that executable pin so restore verification cannot fall back to
PATH-based lookup.

The reviewed Codex CUA runtimes `a9ba6825a525118c` and `78fb63cda1a9e2b2` are distinguished from an app
writer only when the full Windows argv, inline bootstrap SHA256, kernel/worker
source SHA256, exact executable path and node_repl -> cua-repl supervisor chain
match one complete version-bound source-pin tuple in the helper; mixing hashes across versions is rejected. The repository argument is then
only `--working-dir` / trusted-worker cwd, not an application entrypoint. Extra
arguments, changed code or unknown repo processes remain blocking; no basename
or parent-PID-only exemption exists. This classification does not claim CUA lacks
filesystem capabilities: the operator must still prevent automation from writing
the source throughout the declared external-writer fence. A CUA runtime update
requires source review and new explicit pins, never automatic acceptance.

PostgreSQL inspection runs inside only the exact owned PG container with its own
existing POSTGRES credentials, no credential diagnostics. It is a READ ONLY
transaction with statement timeout and queries all actual registry rows. Any other
client session on the current database, any advisory lock, live/ambiguous lease,
foreign scope/reference or registry drift blocks backup. No lease is forcibly
expired or cleared. Preserve desired_running/authenticated, even when true.
Each registry table is limited to 10000 rows; the query retrieves a 10001st row
to detect overflow and reject, never silently truncate a successful backup.
Source regular files are held with Windows read-only sharing locks during raw
copy; file hashes/tree inventories and registry rows are compared before/after.
SQLite is **never opened at the live source**, even read-only (WAL/shm may change).
The external operator fence remains necessary: software probes cannot prohibit
an administrator from launching a new writer between checks.

## Commands (parent only after arranging required approval)

Offline tests, no Docker/DB/runtime access:

```powershell
node --no-warnings --test scripts/backup-whatsapp-runtime.test.cjs scripts/native-whatsapp-backup.test.cjs scripts/verify-runtime-backup.test.cjs
```

After the approved fence is established, obtain logical dumps with the existing
DB backup tool, then finish the plan with its exact returned run/manifest hash.
Do not use a pre-fence logical backup. A CheckOnly-style invocation (no execute
switch) is nonmutating but still requires the existing fence and performs owned
Docker inspect/readonly DB queries and raw file reads; it creates no container:
Run these commands directly in the current PowerShell process, not through a
nested `pwsh -File` invocation whose parent command line contains the repository
path. The host-writer fence treats that extra process as an unreviewed writer.

```powershell
& .\scripts\backup-whatsapp-runtime.ps1 -PlanPath <absolute-reviewed-private-plan> -PlanSha256 <exact-plan-sha256>
```

Explicit backup creates a fresh private run; never replaces an existing run:

```powershell
& .\scripts\backup-whatsapp-runtime.ps1 -PlanPath <absolute-reviewed-private-plan> -PlanSha256 <exact-plan-sha256> -ExecuteBackup
```

The native worker stages `whatsapp` and `whatsapp-uploads` together beside the
new run's `data` directory, verifies both copies, then publishes `data` with
one directory rename. An interrupted copy before that rename leaves no
published `data`; after it, both trees exist. An incomplete run has no valid
manifest and must not be restored. The writer-fenced next backup may remove
only a verified orphan staging directory under its exclusive backup lock;
prior completed runs are never replaced. The isolated restore still copies
into its disposable `/app/data` mount and rolls back a failed partial publish.

Using its returned native run and manifest hash, check the archive without
containers or SQLite opens:

```powershell
pwsh -NoProfile -File scripts/verify-whatsapp-runtime-backup.ps1 -BackupRun <native-run> -ManifestSha256 <native-manifest-sha256>
```

Only with parent approval, perform isolated restore verification (live API may
already be resumed; only private backup artifacts are mounted):

```powershell
pwsh -NoProfile -File scripts/verify-whatsapp-runtime-backup.ps1 -BackupRun <native-run> -ManifestSha256 <native-manifest-sha256> -ExecuteRestore
```

The native verifier uses the archived immutable release image, overrides its
entrypoint with Node, no live env/config/wacli mount, network=none, no ports,
read-only rootfs, all capabilities dropped, no-new-privileges, user1000:1000,
bounded CPU/memory/PIDs and a 1GiB private tmpfs at `/app/data`. The only bind is
the archive, read-only. It copies raw bytes into tmpfs, verifies session and wacli
SQLite integrity/foreign keys, media references/hash/length and upload hashes,
then enforces directories0700/files0600 on that disposable copy. No SQLite path
rewrites, checkpoint of source, WhatsApp login/network, receiver or sends occur.

The existing logical DB restore verifier restores all DB artifacts into separate
network-none tmpfs containers; no retained volume is attached. Native caller
supplies a fresh verification token so even a child timeout can independently
inspect the exact owned name/image/label/isolation before rm (without `-v`). All
local process timeouts kill the entire client tree and wait boundedly; remote
outcome stays unverified, never success. Cleanup failure blocks restore_verified.
Archive/manifest hashes are rechecked after verification and a fresh private
verification report is added without changing the backup manifest.

## Acceptance and limitations

`backup_executed=true` means fenced bytes and logical artifacts were copied and
hashed, **not** that restore or external WhatsApp auth was tested.
`restore_verified=true` requires native SQLite/media/upload verification, complete
logical DB restore and verified owned-container cleanup. `session_network_verified`
always remains false: session byte integrity is not provider authorization.
This verification never authorizes deployment/production restore or proves reboot,
browser or human WhatsApp operation. Failed new runs may contain private partial
artifacts; they are preserved for review, never reported as complete.

Live CLI acceptance is performed by parent, not by the authoring agent. No live
backup/restore/stopping has been executed during implementation.


Company table set V4 matches the current bootstrap (32 tables): it excludes the retired
line-grant table and adds the six independent registry tables:
`leaf_whatsapp_company.companies`, `leaf_whatsapp_company.company_numbers`,
`leaf_whatsapp_company.project_companies`, `leaf_whatsapp_company.registry_events`,
`leaf_whatsapp_company.number_user_assignments`, and
`leaf_whatsapp_company.number_user_assignment_events`.
V1, V2 and V3 snapshots retain their original table sets; restoring an older snapshot
requires a matching isolated target table set and does not restore registry data absent
from that snapshot. A schema with additional tables is rejected rather than silently
inventing or retaining unverified registry relationships.

V5 is the explicit V4 variant for databases retaining the historical line-grant table:
that table is included with its rows whenever present. V4 never creates it on a fresh
schema. Unknown extra tables are rejected; neither variant drops a table. Restoration
must match the exact versioned set captured in the manifest.


V6 adds `leaf_whatsapp_company.line_display_name_events` to V4; V7 adds the
same audit table to V5 for databases retaining historical grants. V1¡VV5 manifests
retain their original sets and never claim to contain later name-audit rows.
