# Documents Nextcloud Files read batch

Branch: `codex/documents-current-20261029`; implementation base:
`307d0b53303b9b5f9722e7cd46a8d800ff92e2b7`. No deployment or BB contact.

The user confirmed that administrators register separate Files and Calendar app
passwords, encrypted on the server and assigned to LEAF Projects. This batch covers
Files only. It adds an admin resource registration and Project assignment, directory
listing, bounded file reads and supported inline previews. The old Files WIP was used as
reference, not as an integrated dependency.

Every read requires an authenticated LEAF session, the matching tenant and user, Files
USE and READ role permissions, and a live LEAF Project access check. Before returning
data, the handler checks the role and Project access again and verifies the assigned
resource revision has not changed. Provider requests reject redirects, constrain DAV
paths, bound response size and timeout, and use SSRF-safe DNS/connection checks. Secrets
are AES-GCM encrypted and are not returned by the resource API. An absent encryption key
does not prevent startup but does prevent credential registration and reading.

## Verification and limits

- Focused API and isolated database integration: 99 tests passed; LEAF runtime membership
  wiring: 1 test passed; data-schema methods: 6 tests passed.
- Client Files, preview, shared workspace and admin resource components: 42 tests passed.
- Existing experimental route registration test: 25 tests passed. The staged static
  check passed ESLint, Prettier, import sorting and package validation; its remaining
  tree-wide checks were interrupted.
- Data Provider and Client typechecks passed. Full API and Data Schemas typechecks failed
  on off-scope cross-workspace and type errors; they are not green.
- The `origin/dev` static-check scope includes 1,909 existing branch-diff files and
  reported unrelated ESLint, Prettier and import-sort failures. The remaining checks
  were interrupted; it is not a passing branch-wide check.
- Tests use local fixtures and isolated test databases, not a real Nextcloud or LEAF
  instance. No live provider acceptance or deployment was performed.
- Lighthouse was not run: it requires a browser and running services, which are outside
  this task's explicit browser and service constraints.

This is not a deployment or product acceptance. Integration must verify current LEAF
membership revocation, administrator provisioning, tenant isolation, real DAV listing
and preview against an authorized test environment before release. Roll back the batch
commit to restore the disconnected Files shell; preserve any provisioned encrypted
resource records according to the operator's existing data-retention procedure.

## QC follow-up

Files resource create and update now write the resource and its audit entry in one
MongoDB transaction. Audit failure aborts the transaction; a MongoDB deployment that
does not support transactions cannot perform these changes. An assistant performed a
read-only `db.hello()` on the production MongoDB and reported `setName: rs0` and
`isWritablePrimary: true`; this does not verify application connectivity or acceptance.
The default standalone Compose MongoDB does not support these transactions and requires
a replica-set-capable configuration before these writes can work. The active-Project unique
index and expected revision protect repeated create/update attempts while the original
resource remains active and the original revision is reused, respectively. They are not
a durable idempotency key: a later create after deactivation, or an update resubmitted
with a fresh revision, can repeat an operation. An unknown commit
or network result is not presented as a confirmed failure: the UI closes the form,
refreshes the list and asks the administrator to verify the current state before
retrying. This cannot confirm whether an in-flight request will commit after the refresh.
Existing Company Mailbox behavior is unchanged.

The Project directory contains LEAF-observed Project records, including historical
observations, not a complete authoritative Project inventory. Absence from this list
does not establish that a Project does not exist. The admin screen explains the limit
and recommends having a current member refresh LEAF membership before retrying; this
cannot guarantee that every Project will appear.

Files list refresh failures close the selected preview, revoking its object URL on
unmount; a later successful retry does not reopen the old selection.

QC verification: 29 focused client tests and 15 admin handler tests passed. Client
typecheck passed. The full API typecheck remains blocked by unrelated baseline errors;
the prior batch's missing-key test also had an API type error, corrected in this
follow-up by passing an explicit empty key. Scoped ESLint and import sorting passed.
The `origin/dev` static check was started but interrupted; no branch-wide pass is
claimed. Lighthouse and live provider checks were not run.
