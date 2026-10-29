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
