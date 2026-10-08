# Retained database backup and isolated restore gate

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
pwsh -NoProfile -File scripts/verify-runtime-backup.ps1 -BackupRun 20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec
pwsh -NoProfile -File scripts/verify-runtime-backup.ps1 -BackupRun 20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec -ExecuteRestore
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
No such operation is authorized or implemented here.
