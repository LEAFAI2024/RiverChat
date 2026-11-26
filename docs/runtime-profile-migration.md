# Compact runtime profile migration

The sole startup consumer is `start-leaf-chat.ps1`. A profile points to one immutable, protected
resolved Compose JSON document. It does not point to historical candidate overlays or a task tree.
The profile uses schemaVersion 1 with project, projectDirectory, composeFile, composeSha256,
services (name -> image/configHash), logRoot, volumes, and dependencies. Dependency entries describe
name, containerNames, health, startOnColdStart=false and requiredFor explicit activation modes.
Ordinary startup reports optional feature availability; it does not fail because an unrelated
feature is offline. Structural network/mount/certificate checks remain mandatory.

`export-runtime-profile.ps1` requires explicit RuntimeRoot, protected ContextFile, fresh
ExpectedApiRevision, OutputDirectory and DependencyPolicyPath. ApiBaselineOverlay is an explicit
migration input for the already-promoted Matter environment. It is not a normal startup input.
CheckOnly and Publish are mutually exclusive. Both acquire the canonical release lock with
CreateNew/FileShare.None, pin Compose/context/release/env-file inputs and release owned handles
and marker in finally. They never run Compose up, start containers, or write a database.

For every service, the tool renders its own ordered historical Compose list and requires the
live config hash. It combines resolved services and top-level resources, rejecting name collisions.
Compose's existing dollar escaping is preserved, not escaped again. It renders this compact JSON
again and requires deep service/resource equality and all five original hashes. Container IDs,
images and config hashes are rechecked. The output directory is new, has owner/SYSTEM ACL and
must have no reparse ancestor. Resolved data must never be logged, committed or copied to reports.

CheckOnly leaves a protected candidate profile/compose and a value-free receipt. Publish copies
verified Compose to a new immutable file under RuntimeRoot/private, flushes it, then atomically
CAS-replaces `runtime-profile.json` only after a fresh baseline check under the same release lock.
An interrupted attempt may leave an unreferenced immutable file; the old profile remains complete.
There is no automatic old-version rollback. The caller must preserve its launcher's prior profile
identity and record failed publication rather than guessing the current state.

Read-RuntimeProfile takes an AssertProtected callback owned by the launcher and returns Data,
ProfileInputLock and ComposeInputLock. The launcher must hold both handles through render/start/
postcheck, verify actual rendered hashes against service metadata, and dispose both in finally.
API image updates create a new immutable Compose/profile transaction, not a release.env override.

After publication, old overlay files cannot be deleted until (1) the canonical launcher consumes
this profile, (2) normal/check/API-update/cold startup prove equivalent behavior, (3) all current
container labels have migrated, and (4) no mount, task, external consumer or other profile references
them. Keep source and evidence records separately from executable configuration. This tool does not
bulk-delete or overwrite historical files and does not treat an unreferenced filename as proof.

During migration a service may retain `migration` evidence: containerId, original ordered configFiles,
configHash and imageRef. The launcher may accept those labels only for that exact existing container
identity/image/hash. These paths are evidence, never Compose render inputs; they are not checked for
existence or used to recover a missing container. Once recreated from compact Compose, a service uses
canonical labels. This supports host CheckOnly before disruptive service recreation. Evidence references
may be pruned after every service has canonical labels; source dependencies are already absent.
