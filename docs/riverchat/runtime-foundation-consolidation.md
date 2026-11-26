# Runtime foundation consolidation

Status: installed on the local formal host on 2026-11-27. The public entry passed
real CheckOnly and warm startup without restarting any of the five core services
or Matter. A real machine cold boot and the remaining artifact relocations below
have not been performed.

## Scope and authority

The accepted change unifies the host runtime foundation and startup contract.
The integration source starts at RiverChat `928aa512dcb64cb4808d54096b143a31994f65fa`.
Application feature changes from other windows are outside this change.
The existing shared checkout is evidence, not a source tree to copy wholesale.

The public entry remains `start-leaf-chat.ps1`. Package commands, the logon
task, interactive startup, inspection, controlled stop and image activation must
reach the same implementation. Preparation, image pin updates and storage
initialization are subordinate operations, not alternative full launchers.
Confirmed callers are `start:deployed`, `stop:deployed`, `backend:stop` and the
Windows `LEAF Local Chat Startup` task.

## Required result

- A committed host implementation and versioned protected runtime profile form
  one release record, alongside each service's immutable image and source revision.
- Startup reads an explicit profile. Missing or inconsistent state fails before
  service mutation; it does not select an older workflow based on file absence.
- The profile can reproduce the installed configuration without historical
  task worktrees, candidate overlays or environment values borrowed from a
  running container. Secrets stay outside source control and diagnostic output.
- Existing API, Web, Admin, database, OpenIM, Voice, Email, FileX, OnlyOffice and
  Matter connections are preserved where evidenced by the installed runtime.
- Updating a named service cannot start or recreate unrelated dependencies.
  A cold start uses the same profile with explicit dependency ordering.
- Structural requirements (networks, mounts and protected inputs) are distinct
  from optional feature readiness. Preserve ordinary chat when a previously
  optional Voice, Email, FileX or Matter service is unavailable. Feature-specific
  activation checks that feature's readiness; a routine API update does not turn
  every connected service into a new global availability gate.
- One documented lifecycle policy covers manual start, logon and Docker restart.
  Installing that policy is distinct from proving a real machine cold boot.
- Superseded executable routes are removed only after their registered consumers
  have moved and residual references have been explained.

## Migration sequence

1. Capture the current service identities and ordered configuration inputs under
   the runtime operation lock. Protect source inputs during rendering.
2. Render each service with its verified authoritative context. Reject conflicting
   shared network, volume, config or secret definitions rather than choosing one.
3. Compile the resolved configuration into a protected profile. Verify a second
   render against the original effective configuration, mounts,
   networks, image digests, ports and service set.
   Record the old and new Compose hashes explicitly: removing interpolation or
   changing representation can change a hash despite equivalent service semantics.
4. Publish profile and manifest atomically with expected prior hashes and ACL
   checks. Record an explicit interrupted state if publication is incomplete.
5. Run the actual public entry in check-only mode against that installed profile.
6. Perform the scoped transition and verify every excluded service is unchanged.
7. Verify repeated check/start and a missing-API recovery using that same profile.
   A real full cold-start exercise needs a scheduled service interruption.
8. Retire the replaced runtime references. Historical receipts remain evidence;
   unresolved or active worktrees and their contents are not cleanup targets.

The migration command is a one-time configuration conversion, usable before the
new profile exists. Daily startup never invokes the old implementation to create
or recover a missing profile. Migration completes only when cold-start inputs
are self-contained and no executable profile reference points to an old task tree.

## Acceptance evidence

| Invariant | Required evidence |
| --- | --- |
| One entry | Package/task/direct callers traced to the root command |
| No silent fallback | Actual root invoked with absent, partial and invalid profile state |
| Configuration preservation | Old and compiled profile render equivalence for every service |
| Secret boundary | Protected output ACL and diagnostics containing no resolved values |
| Scoped update | Real command arguments and excluded-service identity/config comparison |
| Cold recovery | No running API environment required to resolve the profile |
| Lock ownership | Contention and cleanup behavior across all mutating participants |
| Failure state | No readiness claim after failed or interrupted operation |
| Forward-only behavior | No implicit application image rollback or automatic old-version restore |
| Clean delivery | Exact parent, intended paths, independent review and same-tree checks |

## Observed before-state, 2026-11-27

The API ran `928aa512…` / `sha256:59fa757e…`; Matter ran
`25d90eca…` / `sha256:9691bfdb…`. Their source revisions are independent.
Docker recorded 231 API Compose entries (226 unique), 209 Web entries
(204 unique), 17 Admin entries and two entries for each database. These inputs
must be migrated before deletion. The Windows logon task was disabled, the five
RiverChat containers used restart policy `no`, and Matter used `unless-stopped`.
These observations are not a promise that later live state is unchanged.

## Migration evidence

The coordinator independently read the protected probe receipt on 2026-11-27:
`D:\LIN_RD\_secrets\runtime-profile-probe-20261127-e\receipt.json`, SHA256
`28cdc71b2a7383153d05135c05d3e21d30c55fafd0d4ed1b80bb19102ff85af2`.
It records `CHECK_ONLY_PASSED`, all five core services, render equivalence,
matching service hashes, unchanged live identities and `releaseLockHeld=true`.
It explicitly records `activation=false` and `profilePublished=false`.
This proves the probe conversion, not installation of the final launcher.

The final schema was rechecked under the runtime lock. Probe F receipt SHA256
`04e615cdc70d818ee8a9757e2bae8f17d6f6a31510047258748ef94721e93fdd`
records the same five-service equivalence and no publication or activation.
The safe review summary records 13 bind mounts, five migration identities,
seven feature dependency entries and one owned dependency group.

## Remaining artifact borrowers

Compact configuration removes historical Compose input dependencies. It does not
by itself relocate existing file bind sources. These two paths still have proven
live consumers and must not be deleted as obsolete worktrees:

| Source | Consumer target | Retirement condition |
| --- | --- | --- |
| `D:\worktrees\XYZ\BB2\wacli-b641\wacli` | API `/opt/wacli/wacli` | Publish byte-verified formal artifact and migrate the API bind in a scoped release |
| `D:\worktrees\XYZ\BB2\native-voice-gateway-0a6aafe-20261125.conf` | Web `/etc/nginx/conf.d/default.conf` | Publish verified formal config and migrate the Web bind in a scoped release |

All worktree dependencies have not been removed. Changing these bind sources is
an explicit service configuration transition, not an incidental file cleanup.

## Installed result

The coordinator installed the reviewed host files with exact prior/source hash
checks under the canonical operation lock. Original dirty host files were preserved
in protected evidence before replacement; unrelated shared-checkout files were not
copied into the clean integration branch. The old release.env image writer was
physically removed from the formal scripts directory.

The formal protected profile was published by the installed exporter with fresh
five-service render/hash/identity equivalence. The installed root then completed
CheckOnly and ordinary warm startup, reporting
`RUNTIME_READY; existing_runtime_preserved=true`. Six container identities, images,
start times and running states were unchanged. The logon task remains disabled;
installation did not silently enable it or change Docker restart policies.

The final source includes a real Windows drive-root regression fix: path ancestry
terminates at a null parent while keeping ACL/reparse checks. Its targeted test
reproduces the old failure and passes the correction. The new mainline had 17
independent passing checks before that isolated fix; retained startup suites had
120 passes, zero failures and one Windows file-symlink permission skip, with
unchanged source hashes during execution.

Protected installation/publication evidence is retained under
`D:\LIN_RD\_secrets\runtime-foundation-install-20261127` and
`D:\LIN_RD\_secrets\runtime-profile-formal-bootstrap-20261127`.
The application image remains `sha256:59fa757ecfee97e451a9a79feb9002ca0f1f56e6165005364f514ce57303028a`
at application revision `928aa512dcb64cb4808d54096b143a31994f65fa`.
This host release contains no new Matter, Browser, Agent or other application
feature candidates. Subsequent work uses the clean integration ref and records
both its host revision and the actual application image revision.
