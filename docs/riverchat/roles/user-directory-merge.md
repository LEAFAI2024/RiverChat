# USER role directory consolidation

The USER and ADMIN definitions share the verified `LEAF_TENANT_ID` definition while local
and LEAF users retain their original identity and content namespaces. This is not a user or
tenant migration. The host derives the canonical mapping from that existing deployment setting;
no tenant value is embedded in source. If `systemRoleDirectory.user` is also configured, it must
match that tenant and include the unscoped identities, otherwise startup fails. Deployments without
a LEAF tenant and without a directory policy retain their existing independent behavior.

Before enabling the candidate, verify the selected USER permissions against the approved Teow
snapshot and ADMIN voice READ against the approved setting. A new installation seeds missing canonical definitions only when no corresponding base definition exists. If a base definition exists but its canonical counterpart is missing, startup fails before the listener opens, preserving the existing permissions for explicit review. Other tenant identities and custom roles keep their own scope.
Older application versions do not enforce this mapping, so they cannot run during a merged rollout.
The authority check runs after Mongo connects and before lifecycle background workers and the
HTTP listener start. Initializing ADMIN and USER is sequential, not a single transaction: a failure
may leave one canonical definition seeded. A retry preserves already stored permissions and fills
the missing definition. The preflight and per-role locks do not fence an old or external writer;
rollout still requires verified writer quiescence and an approved rollback plan.

## Current deployment status

This candidate is not ready for a live merge. The current deployment was reported by BB as
`USE_REDIS=false` with no Redis container. The shared-lock adapter therefore rejects execution.
The adapter coordinates only participating versions; it cannot stop old writers or clear their
process-local caches. An old API version can also recreate the retired unscoped roles on startup; all mixed-version startup and writers must remain stopped until a verified compatible rollout or rollback. The deployment owner must establish and verify writer quiescence, cache
lifecycle, backup and rollback before any actual migration. ACL and system grants retain their
native scope; tenant grant reads also include platform grants, so verify the intended effective
rights separately before rollout. An isolated test also found that, when tenant isolation strict
mode is off, an unscoped identity can match an ACL from another tenant by resource ID: the tenant
plugin passes unscoped queries through. This behavior exists before and after role consolidation;
base-to-LEAF ACL isolation is therefore not established. These conditions are not established by
isolated tests.

## Operator migration

`createUserRoleMergeMethods` is an explicit operator utility. It has no startup call and no
public HTTP entry. The caller must be in the existing system operator context and provide:

1. A directory reader using the verified base deployment configuration.
2. `persistBackup`, which durably stores and independently verifies the exact full BSON/EJSON
   plan before it returns its backup reference. The backup contains both complete definitions.
3. `withRoleWritersFenced`, a trusted server-owned fence covering legacy and canonical USER
   writers **and cache publication by in-flight readers** for the complete operation. An
   operator-supplied boolean, a mutex in a different process, or before/after cache eviction
   is not a writer fence. If the deployment cannot provide this fence, do not apply the merge.

`prepare` takes exact legacy and retained role IDs, retained tenant ID and an optional roleName (USER by default; ADMIN requires that the retained role grants LEAF_VOICE.READ and the two permission snapshots differ only in that flag). It is read-only.
Review its full snapshot and the retained permission set. It does not union permissions.
Only apply after the user has selected the retained definition and a verified rollback backup
exists. Configure and verify the canonical resolver before retiring the legacy definition.

`apply` verifies the plan hash, persists the backup, fences the retained version and permissions,
and deletes only the exact unscoped USER ID/version/permission snapshot in a MongoDB transaction.
Concurrent edits abort the transaction. Selected role base and canonical cache entries are invalidated
before and after the operation. No users, memberships, grants or tenant fields are updated.

`rollback` restores the complete legacy BSON definition only if the retained USER has not been
edited since this merge. A conflict aborts instead of overwriting a later administrator change.
Restore the definition and mapping/configuration in a coordinated rollback; restoring a record
alone does not undo the configured alias. Preserve the plan, backup reference and merge receipt.

### Command-line operator

After building matching API and data-schemas packages, the operator entry is
`node api/manage-system-roles.js`. It accepts `dry-run USER|ADMIN <legacy-id> <canonical-id>
<tenant-id> <absolute-record-dir>`, `apply <absolute-plan> <absolute-record-dir>`, and
`rollback <absolute-receipt> <absolute-record-dir>`. It uses the same base configuration reader,
role cache and lock adapter as the API, and stores a verified snapshot and receipt before reporting
success. Run only in the coordinated operator environment; the command is not a service startup step.
The default mode requires the shared Redis lock. The live environment currently has
`USE_REDIS=false`, so default apply and rollback reject that missing lock. The separate
`--offline` mode checks a Linux namespace containing only `lo`, a loopback Mongo connection,
Mongo's explicit `--bind_ip 127.0.0.1` and `--dbpath`, and a held `mongod.lock` at that path.
It repeats these checks during the transaction. An environment flag alone cannot satisfy them.

Before offline mode, the single maintenance owner must stop the API and all other writers,
disable and verify automatic restart tasks, stop the original mongod, make and verify a full
backup and rollback plan, start one maintenance Mongo on the original volume in `--network none`,
and run the operator in its network namespace with a read-only mount of that exact same volume
at the same dbpath. The owner must exclusively control Docker/container namespace attachment
and scheduled startup for the whole operation. The checks do not prove that the mounted lock file
belongs to the database reached by the socket and do not prevent another administrator from
joining the namespace. Nor do they stop a same-owner process modifying the operator record path.
Keep the protected operator record directory on persistent storage outside the Mongo data volume,
so the backup, plan and receipt remain available after the maintenance container is removed.
If these preconditions cannot be verified, do not execute the offline operation. Only the new
application version may start afterwards; restoring an older version requires restoring the
pre-merge data first.

### Callable file operator

The built package exports `createUserRoleMergeFileOperator`. Invoke it from the approved operator
host, using that host's existing Mongo connection/models, role cache, verified configuration
reader and actual writer-fence adapter. The callback is mandatory and must not be replaced by
`operation => operation()` in a live deployment. That fixture-only callback is used in isolated
tests where there are no other processes.

```ts
const operator = createUserRoleMergeFileOperator(mongoose, {
  recordDirectory,
  getUserRoleDirectory,
  getCache,
  withRoleWritersFenced: roleMethods.withSystemRoleWritersFenced,
});

// Phase 1: exact IDs and tenant come from the verified database inventory.
const { plan, planPath } = await runAsSystem(() =>
  operator.dryRun({
    legacyId,
    canonicalId,
    tenantId,
  }),
);
// Review the plan and permission decision. No database write has happened.

// Phase 2: only within the approved operator window, after the fence is available.
const { receipt, receiptPath } = await runAsSystem(() => operator.apply(plan));

// Phase 3: if rollback is required, verify no later permission edit has happened.
await runAsSystem(() => operator.rollback(receipt));
```

The built-in record storage verifies owner-only permissions on POSIX, rejects symlinks and
writable ancestor directories, and creates files with mode 0600. The immediate parent directory
must already exist. Windows ACLs are not verified by this implementation: on Windows the operator
returns `USER_ROLE_MERGE_STORAGE_ACL_UNVERIFIED` before writing a plan or snapshot. A trusted
host ACL verifier is required before Windows use; a POSIX mode argument alone is not evidence.
The test-only storage adapters are not suitable for a live operator.
Plan and receipt input must reside directly inside that same directory; reads validate permissions,
open without following the final symlink where the OS supports it, and compare the opened file to
the directory entry. Path checks do not provide a complete descriptor-relative filesystem fence:
no other process with the same owner (including privileged processes) may rename or modify the
record directory or its ancestors during the operation. The operator must establish this condition.

All records are placed in the supplied absolute directory. Backups use exclusive file creation,
flush and byte-for-byte readback; existing files are reused only when their contents match exactly.
The plan and receipt stay separate from application source. Connection credentials never belong
in these files or command-line arguments. `USER_ROLE_MERGE_COMMITTED_RECEIPT_WRITE_FAILED` means
the database transaction committed but the receipt was not verified on disk. Do not retry apply.
Keep the plan and verified before snapshot, stop writers, and inspect the exact legacy and canonical
IDs, tenant, permissions and version against the plan. Do not overwrite a conflicting receipt.
The existing CLI cannot reconstruct a missing receipt; rollback remains blocked until a verified
receipt recovery procedure is available. `USER_ROLE_MERGE_ROLLBACK_COMMITTED_RECORD_WRITE_FAILED`
means rollback committed but its audit record could not be verified; inspect both role records and
preserve the original receipt before taking further action. A cache or lock failure can also leave a
transaction outcome uncertain; inspect the database and backup before any retry.

## Acceptance evidence required

- Admin list/count/detail/update consistently address the retained USER.
- Existing scoped and legacy users receive the selected permissions without a new identity.
- Backend gates, native content, MCP authority and role principal search keep their own scopes.
- Permission revocation is observed by an already-open frontend after its configured refresh.
- Role initialization never recreates an unscoped USER while mapping is active.
- Other tenants and role membership filtering remain isolated.
- Backup failure, CAS conflict, rollback conflict and missing canonical definition fail explicitly.

Source tests are not deployment or live data migration evidence. Record exact release, backup,
fence, before/after counts and user-facing verification separately before claiming completion.

The file operator accepts base definitions whose tenant field is absent or explicitly null. Its compare-and-swap preserves that distinction and refuses a change between those states. The injected writer and cache-publication fence is an interface only: test fixtures are not evidence that a live cross-process fence exists.
