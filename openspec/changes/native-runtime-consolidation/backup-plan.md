# Retained database backup and isolated restore gate

> Historical cutover evidence, not the current maintenance runbook. Historical
> commands and evidence below are retained unchanged. Post-cutover native
> WhatsApp backup/isolated restore uses
> [the formal native backup contract](../../../infrastructure/runtime/whatsapp-backup.md).
> The former Windows receiver plan is not accepted by the current entrypoint.

Status: main reviewed and executed the logical dump; this task subsequently executed
the explicitly authorized isolated restore for the exact run below. Strict all-module QC,
application-level restored-data acceptance and final writer quiescence remain release blockers.
Historical initial status: "No backup or restore executed by this task" applied only
to the earlier preparatory implementation, not the current restore evidence.

## Verified inventory (2026-10-08)

Read-only `docker inspect`, Mongo `listDatabases`, and PostgreSQL `pg_database`
queries established these retained sources. No credentials or document rows were printed.

| Engine        | Exact retained container        | Exact volumes                                                                                                |
| ------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Mongo 8.0.20  | `leaf-login-g1a-mongo-20260929` | `leaf-login-g1a-mongodata-20260929` at `/data/db`; `leaf-login-g1a-mongoconfig-20260929` at `/data/configdb` |
| PostgreSQL 17 | `leaf-login-g1a-pg-20260929`    | `leaf-login-g1a-pgdata-20260929` at `/var/lib/postgresql/data`                                               |

Both Mongo application databases are required:

- `leaf_app_g1b2_20260929`
- `leaf_app_g1b2_v2_20260929` (current application database named in the active launcher)

All non-template PostgreSQL databases are required, without tenant/schema/table filters:

- `leaf_app_g1b2_20260929`
- `leaf_app_g1b2_v2_20260929`
- `leaf_foundation_test`
- `leaf_foundation_test_continuation_20260929`
- `postgres`

PostgreSQL initialization variables are `POSTGRES_DB=leaf_foundation_test` and
`POSTGRES_USER=leaf_test`. The initialization database is **not** a substitute
for the current application database. Actual tools report Mongo Database Tools
100.16.0 and PostgreSQL dump/restore 17.11. Any inventory/tool/mount drift blocks
the script rather than silently changing the preservation scope.

## Executable steps after main review

From repository root, first perform the script's read-only plan:

```powershell
pwsh -NoProfile -File scripts/backup-runtime.ps1 -CurrentDatabase leaf_app_g1b2_v2_20260929
```

Only after reviewing that output and approving private disk capacity/ACLs:

```powershell
pwsh -NoProfile -File scripts/backup-runtime.ps1 -CurrentDatabase leaf_app_g1b2_v2_20260929 -ExecuteBackup
```

The only output root is `infrastructure/runtime/private/backups/<UTC>-<GUID>`.
The script rejects reparse-point ancestors, applies owner/SYSTEM/Administrators
private ACLs, never overwrites an existing artifact and writes:

- `mongo-1.archive.gz`, `mongo-2.archive.gz`: complete per-DB logical dumps;
- `postgres-1.dump` through `postgres-5.dump`: full custom-format DB dumps;
- `postgres-globals.sql`: roles, memberships and tablespace definitions;
- `manifest.json`: exact database mapping, source IDs, byte lengths and SHA256s.

Role passwords and user/session data can exist **inside** these private backups.
Do not print archives/globals/logical rows, attach them to chats, stage them or
copy them into an image. Native diagnostic output is captured and never printed.
PostgreSQL credentials remain inside the source container's environment, not
host command arguments. Authenticated Mongo is intentionally blocked before its
dump: private credential-file handling requires another review, not a password
argument workaround. Current retained Mongo uses the unauthenticated local route.

Binary stdout is copied directly to a FileStream; PowerShell text redirection is
not used for dump bytes. Sources are read by `mongodump`, `pg_dump` and
`pg_dumpall`; no source DDL/DML/bootstrap commands are issued. PostgreSQL client
sessions force `default_transaction_read_only=on`. The script does not stop,
restart, delete or start containers, nor terminate a timed-out docker exec.
Timeout/failure leaves incomplete private artifacts for review; absence of a
complete manifest means no completed backup set. Never resume by overwriting them.

The resulting flags remain `restore_verified=false`, `cutover_allowed=false`,
`whatsapp_backed_up=false`. Successful dump creation is not restore acceptance.

## Executable isolated restore verifier and evidence

The authorized run is `20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec`.
`scripts/verify-runtime-backup.ps1` accepts only this run; another run requires
reviewed scope changes. Read-only preflight, then the explicitly authorized restore:

```powershell
$dockerPath = '<reviewed absolute Docker CLI path>'
$dockerSha256 = '<reviewed lowercase SHA256 for that executable>'
pwsh -NoProfile -File scripts/verify-runtime-backup.ps1 -BackupRun 20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec -DockerPath $dockerPath -DockerSha256 $dockerSha256
pwsh -NoProfile -File scripts/verify-runtime-backup.ps1 -BackupRun 20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec -DockerPath $dockerPath -DockerSha256 $dockerSha256 -ExecuteRestore
node --test scripts/verify-runtime-backup.test.cjs
```

Preflight checks private file/directory ACLs, reparse ancestors, required manifest
fields, exact file/database mappings and all eight SHA256/length pairs. Source
container IDs must match the manifest. Restore containers use the sources' exact
image IDs, run sequentially, and are limited to 1 GiB RAM, one CPU, 128 PIDs and
1 GiB per database tmpfs mount. Every exec/start/removal is guarded by the assigned
container ID, unique label, image, network, resources and read-only backup mount.
Container cleanup is verified by exact ID absence, not a broad deletion filter.
Any timed-out Docker operation leaves remote status unverified and blocks success
even if observed containers are removed; late creation must not be called clean.
Private create-new `restore-verification-<GUID>.json` reports do not change the
original manifest; stdout exposes aggregates only. Errors never print native
stderr or database content. A failure or failed cleanup cannot produce restore success.

Source image IDs actually used:

- Mongo: `sha256:098862b1339f031900ca66cf8fef799e616d6324fa41b9a263f2ec899552c1ef`
- PostgreSQL: `sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24`

Actual isolated execution restored both Mongo databases (92 collections, 410
documents, 577 indexes combined). Document totals matched mongorestore's archive
restore summaries; each restored collection passed Mongo validation. Globals restored
with ON_ERROR_STOP, and the restored non-bootstrap role count matched CREATE ROLE
statements. All five PG archives restored without owner/ACL/schema/table filters
or ignored errors. PG catalog totals: 99 user tables, 175 indexes, 284 constraints,
zero sequences/large objects and five extension instances across the five databases.
The archived `postgres` database legitimately has zero TOC entries and zero user
tables; full `pg_restore --create` still succeeded. An earlier verifier attempt
stopped on this overly strict empty-TOC check; its disposable containers were
removed before correcting the check and rerunning. Failed evidence is retained,
not rewritten as success. Both retained source containers remained running under
their original IDs, and verification containers were confirmed absent.
The private-path walker also failed closed in an initial preflight before any
container creation; file/DirectoryInfo traversal was corrected and regression-tested.

Focused tests exercise the real PowerShell parser, path walker and isolation guard
(including identity, labels, network, resource, mount and missing-field failures)
plus source invariants. These tests are distinct from the actual Docker/DB proof.
Catalog aggregates and successful full logical restoration do not prove live-source
row equality, business acceptance, cross-system consistency or all-module QC.

## Isolated restore contract (execution requires explicit approval)

No restore into retained volumes or live containers is permitted. Main should:

1. Verify all eight archive/globals file hashes and lengths against the manifest.
   Use a reviewed run directory only; reject path escape/reparse points.
2. Use the source containers' **image IDs**, not a freshly pulled floating tag.
   Create uniquely named verification containers with `--network none`, no
   published ports, no restart policy, a unique verification label, private fresh
   tmpfs storage and the chosen backup run mounted read-only at `/backup`.
   Neither verification container may mount any retained volume or application
   data directory. Do not attach an API or wacli to this environment.
3. For Mongo, use the same 100.16.0 tools. After readiness, execute the following
   only against the inspected, labelled isolated Mongo container, once per archive:

   ```text
   mongorestore --host 127.0.0.1 --archive=/backup/mongo-1.archive.gz --gzip --drop --preserveUUID --stopOnError
   mongorestore --host 127.0.0.1 --archive=/backup/mongo-2.archive.gz --gzip --drop --preserveUUID --stopOnError
   ```

   Require both original DB names, collection/index definitions and restored
   document counts. Compare against an archive-derived inventory, not guessed
   values or a concurrently changing live source. Report only aggregate results.

4. For PostgreSQL, initialize isolated tmpfs with a verifier-only bootstrap role
   and DB whose names do not conflict with source globals. Trust authentication
   is acceptable only inside this network-disabled, portless disposable cluster.
   Restore globals first with `psql -X -v ON_ERROR_STOP=1` from the mounted file.
   Do not omit globals, ownership, large objects or tenants to avoid restore errors.
   PostgreSQL initializes an empty `postgres` DB: drop **only that isolated DB**
   before restoring the archived `postgres` DB with `--create`.
   For each of the five archives, inspect TOC with `pg_restore --list`, then:

   ```text
   pg_restore --exit-on-error --create --dbname=<isolated-verifier-db> /backup/postgres-1.dump
   ```

   Use each archive filename from the manifest. `--create` selects its original
   DB name. Do not combine it with `--single-transaction` (CREATE DATABASE cannot
   run inside a transaction). Require all five names, all schemas/tables,
   sequences, constraints/indexes, extensions, roles/ownership and large objects.
   Check tenant/account/permission/WhatsApp reference coverage inside the restored
   data without printing identifiers or content. Missing tablespace directories,
   unavailable extensions or role conflicts are blockers, not skip options.

5. Record private verification evidence and masked aggregate results separately
   from the dump manifest. A `pg_restore --list` pass alone is not a restore test.
   Verification containers may be removed only after checking their exact IDs,
   verification labels, network isolation and absence of retained mounts. Never
   use a broad name match, `compose down`, volume prune or source cleanup.

## Consistency and WhatsApp exclusions

Mongo is retained as a standalone server; these per-DB dumps do not provide a
replica-set oplog snapshot. Live writes can change collections while dumping.
Each PG dump has its own consistent snapshot, not one global cross-database or
Mongo/PG snapshot. Isolated restoration proves restorability of that dump set,
not an atomic cross-system state. Final migration requires a separately approved
writer-quiescence boundary, final dumps and isolated restore verification again.

Main's read-only inventory reported two accounts/connections, an active receiver,
lease/advisory lock, WAL/SHM on two stores and ten unsupported translations.
This script deliberately does **not** copy live SQLite, WAL/SHM, WhatsApp media,
uploads, private configuration or unrelated application files. No SQLite/session
preservation or whole-runtime backup completion may be inferred from its result.
WhatsApp needs separate quiescence and consistent session/mirror/media capture,
plus explicit source/canonical/upload identity migration and live acceptance.
No WhatsApp quiescence or capture has been executed by this task. The following
preparatory script is implemented only; it is not evidence of a completed WhatsApp backup.

## Bounded cold WhatsApp filesystem backup (implementation only)

Owned files are `scripts/backup-whatsapp-runtime.ps1` and
`scripts/backup-whatsapp-runtime.test.cjs`. The existing inventory is
`scripts/whatsapp-relocation-preflight.cjs`, not a `.ps1` script. Its inventory
always declares external quiescence unverified; it is not an execution approval.
The new script reuses its mandatory PG columns, read-only transaction and actual
receiver-lock hashing. It additionally checks capture-account and canonical-source
locks. No runtime/bootstrap imports, DB writes, receiver stop, wacli execution,
messages, browser operations or live SQLite connections are performed by this script.

### Exact execution prerequisites (main owns maintenance and approval)

1. Main must independently establish and maintain an exclusive writer fence for
   the entire dump/copy window. This includes API/manual capture, receivers,
   send/media/voice operations, upload writers/cleanup, background jobs and remote
   PG/filesystem clients. Cancel or disable automatic revival using the reviewed
   runtime mechanisms; this script **does not** change any controller or lease.
   Supply a private, SHA256-reviewed plan with an approval reference and a fence
   established/expiry interval of at most 30 minutes. An operator attestation is
   required for external writers; a JSON boolean alone is not independent proof
   of network isolation or a durable maintenance barrier.
2. Exact configured tasks must already be Disabled; configured services must
   already be Stopped with Disabled startup; configured writer containers must
   match full ID/name/image and be stopped with restart policy `no`. No native
   `node.exe`, `wacli.exe`, configured wacli filename or listed writer executable
   filename may be running. This is intentionally conservative, including unrelated
   Node processes: it blocks rather than exempts unverified writers. Do not stop
   unrelated processes just to pass; resolve maintenance scope with main first.
   All running Docker bind mounts are inspected for overlap with store/upload or
   private roots; ambiguous source paths block. Only the explicit Docker Desktop
   `/run/desktop/mnt/host/<drive>/...` representation is recognized for this check;
   this never changes source identities or authorizes Windows/Linux migration.
3. PG registry must already have `desired_running=false`, no lease token or lease
   timestamp (including stale leases), and only idle/stopped/expired/failed phases.
   Receiver, capture and canonical advisory-lock counts must be zero. The PG role
   must have unredacted monitoring rights (superuser or immediately usable,
   inherited `pg_read_all_stats` privileges) and
   permission to read `pg_control_system()`. Any other client backend on this PG
   cluster blocks capture. Checks occur again after the copy; failures are fatal.
4. Supply the exact PG connection URL through `LEAF_DATABASE_URL`, never a CLI
   argument. It must include an explicit username/password/port/database, with no
   implicit routing/authentication defaults. The private plan must pin its SHA256,
   actual PG role and system identifier,
   current database `leaf_app_g1b2_v2_20260929`, retained PG container ID and image
   ID. Required connection/account/upload columns must exist. Every PG account
   must match the explicit tenant/user/account/store/canonical plan identity;
   registered stores must match `<configured-store-root>/<account-id>`, and
   non-registry accounts must have exact operator bindings. All operator bindings
   must match; no machine-global or previous account is selected.
5. Runtime `LEAF_WHATSAPP_STORE_ROOT`, `LEAF_WHATSAPP_UPLOAD_ROOT`,
   `LEAF_WHATSAPP_EXECUTABLE_PATH`, `LEAF_WHATSAPP_EXECUTABLE_SHA256` and optional
   operator `LEAF_WHATSAPP_BINDINGS` must reflect reviewed source configuration,
   not translated paths. Configured roots must have no unreferenced entries.
   Every upload row, including expired rows, is retained; receiving/deleting
   uploads block. Ready/bound rows require the exact payload length/SHA256 and
   matching account/source/staging identity. Missing payloads block.
   Any configured voice encoder path/hash must also appear exactly in the pinned
   writer-executable inventory; an omitted encoder cannot evade process checks.
6. Execute on native Windows with PowerShell 7.2+ and SHA256-pinned Node 24.16.0.
   The installed `packages/api` PG dependency and Node SQLite support must be
   available; no dependency install/build is performed. Invoke as the exact service
   SID that owns the source trees. Source owner/group/DACLs are inspected; ACLs
   granting access outside that SID, SYSTEM and Administrators block. Reparse
   ancestors, symlinks/hardlinks, UNC/POSIX/relative/ADS/traversal paths and
   overlapping sources/output roots block. No source ACL is changed.
7. During the **same maintained fence**, main must take the full logical backup
   described above, after the fence establishment time. Pin that run's manifest
   SHA256 in the plan. All eight logical artifacts are hash/length checked;
   the PG source container identity must match. The earlier live run
   `20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec` is not a substitute for a
   new quiesced dump. Main must separately verify paired logical restoration and
   complete combined application/session acceptance.
8. Both `wacli.db` and `session.db` must exist for every account. Any retained
   WAL/SHM pair is copied **together with its database**, without checkpointing or
   opening source SQLite. A one-sided WAL/SHM group, `.send.sock`, or any source
   file that cannot be held with `FileAccess.Read`/`FileShare.None` blocks before
   output creation. All source files stay exclusively held through validation.
   The script never clears a lock, socket or journal to make a backup pass.

### Private plan contract and bounded output

The plan must already exist under `infrastructure/runtime/private`, with private
ACLs and no reparse ancestors. It is not generated by the script. Required fields:

| Object            | Mandatory fields                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Top level         | `format_version=1`, `host_name`, `service_sid`, `fence`, `pg`, `node`, `store_root`, `upload_root`, `executable_path`, `executable_sha256`, `accounts`, `logical_backup`, `max_entries`, `max_bytes`                                              |
| `fence`           | GUID in 32-hex form `id`, `established_utc`, `expires_utc`, `approval_ref`, `exclusive_maintenance=true`, `external_writers_fenced=true`, explicit arrays `tasks`, `services`, `containers`, `executables`                                        |
| Fence inventories | tasks `{path,name}`; service names; containers `{id,name,image}`; executables `{path,sha256}`. Empty task/service/container arrays mean main reviewed that no such controllers apply, not automatic discovery proof. Executables cannot be empty. |
| `pg`              | `url_sha256`, `system_identifier`, `database`, `role`, `container_id`, `image_id`                                                                                                                                                                 |
| `node`            | `path`, `sha256`                                                                                                                                                                                                                                  |
| Every account     | `tenantId`, `riverUserId`, UUID `accountId`, exact `storePath`, exact lowercased Windows `canonicalSourceRef` ending in `wacli.db`                                                                                                                |
| `logical_backup`  | reviewed `<UTC>-<GUID>` `run`, `manifest_sha256`                                                                                                                                                                                                  |

Sources are limited to 100 explicit accounts, 10,000 total filesystem entries and
32 GiB total source bytes (the plan must choose explicit limits at or below these
ceilings). Source paths remain private metadata; stdout reports aggregate counts
and fixed failure phases only. Private native stderr, PG URL/passwords, ownership
IDs, paths, filenames and message content are never printed. Required fields,
pin drift, unavailable probes, source changes or integrity failures cannot return
success. Failure may leave a private incomplete run, with no completion manifest;
no automatic deletion, overwrite or resume occurs.

After **separate execution-time approval**, main may first run the read-only plan
using the reviewed real private plan path and SHA256, without `-ExecuteBackup`.
Only an explicitly approved invocation adding that switch can create a backup:

```text
pwsh -NoProfile -File scripts/backup-whatsapp-runtime.ps1 -PlanPath <reviewed-absolute-private-plan> -PlanSha256 <reviewed-plan-sha256>
```

Do not execute this command with the documentation's parameter notation. No plan
or live backup command was run during implementation. Offline tests are:

```text
node --no-warnings --test scripts/backup-whatsapp-runtime.test.cjs
```

Output is create-new under `private/backups/whatsapp-<UTC>-<GUID>`: complete
`store-N` trees, the complete uploads tree and a private manifest mapping every
file to its original absolute identity, bytes/SHA256, timestamps, attributes and
original owner/group/DACL SDDL. Destination ACLs are protected/private; source
SDDL is preserved as restore metadata, **not** claimed to have been identically
applied to the backup. SACL/audit policy, ADS, live receiver revival and whole-host
backup are outside this script's preservation/acceptance claim.

SQLite integrity and required message/media columns are checked only in separate
private `validation-N` working copies. Those are not the raw restore artifacts:
SQLite may update working-copy SHM while reading WAL. Source SQLite is never
opened. Active retained media references must resolve inside the original store's
`media` subtree and match the copied file's length/hash; paths are never rewritten.
Every staged upload payload must match PG evidence. Original raw copies are hashed
again before the completion manifest. Expect disk capacity for at least twice the
source byte count plus reserve; the script checks this before output creation.

Successful cold capture does not assert session-login validity, Linux migration,
cross-system restore acceptance or all-module QC. `restored_session_verified=false`
and `cutover_allowed=false` remain explicit. Runtime execution and combined restore
proof are release blockers. Current tests are offline parser/pure-validator/source
invariants plus synthetic temporary SQLite/media/upload/hardlink fixtures, not PG,
controller, private-ACL or actual WhatsApp preservation proof.
