# RiverChat module permissions in the admin panel

This patch targets ClickHouse/librechat-admin-panel commit
`64bc4b6151894b080694f5953f7b31aa99bc2cc4`, the revision reported by the installed
admin-panel image on 2026-10-08. It includes both new test files.

## Scope

Tasks, Work Orders, To-Do List, Notebook, WhatsApp and Contacts expose
USE / READ / CREATE / UPDATE / DELETE in the existing role editor.
Calendar and Email are listed as **Not available yet** with disabled switches;
the API also rejects enabling them. A permission bit is not evidence that an
unimplemented operation exists.

This is an application feature gate, not a replacement for LEAF Login,
Group membership, Access Right, document ownership, or account ownership.
Both checks must pass before accessing LEAF data.

## Reproducible preparation

Clone the official repository into a dedicated build directory, check out the
exact revision above, then apply `riverchat-features.patch` using `git apply`.
Use its pinned Bun version and frozen lockfile as specified by its Dockerfile.
Run the two included Vitest suites, TypeScript checks and the production build
before creating a paired admin/backend/frontend release. Do not use an
unversioned `latest` image as proof that this patch is present.

## Deployment gate

The administration service on port 3050 and frontend on 33090 now both target
the retained API on 33080. The retired 3080 API container has been removed.
Administration reads the same application database through that API; it must
not connect to a separate application database or another project's environment.
This routing is verified, but the complete reproducible release and restart
acceptance remain open. See `docs/unified-runtime-status-20261008.md`.

The backend must include the shared enums, Mongo role schema, admin validation,
HTTP and AI-tool authorization, and frontend access/action gates from this
change. Deploying the admin patch alone does not enforce permissions.

Role initialization adds missing blocks to ADMIN and USER while preserving
explicit settings. ADMIN receives implemented feature bits; USER receives
false bits on a fresh installation and custom roles receive no implicit grants.
On 2026-10-08 the user explicitly authorized preserving existing functionality
while making it revocable in administration. An existing USER role therefore
receives supported operations only for feature blocks entirely absent from its
raw database record. An empty, partial or explicitly denied block is preserved;
repeat startup must not restore a revoked grant. This is a role-level migration:
present and future members of that migrated USER role inherit its policy.

The retained operations are USE/READ plus: local capture/link CREATE and unlink
DELETE for Tasks (not upstream Task mutations); CREATE/UPDATE for Work Orders,
To-Dos and Contacts; CREATE/UPDATE/DELETE for Notebook and WhatsApp. Calendar,
Email and custom roles receive no migration grants. Role initialization refreshes
the scoped role cache after persistence; cache failure fails initialization.
This source policy is tested, but has not been applied to the live database.

## Acceptance

Verify a read-only role can read but cannot create, update or delete, including
direct URLs, direct API calls and AI tool calls. Verify revoked permissions
take effect without waiting for stale user-document caching, and that denied
operations return 403 rather than forcing a login loop. Verify LEAF Group and
owned-account checks still reject out-of-scope data.

No live role grants, service restarts or deployment are performed by preparing
this patch.
