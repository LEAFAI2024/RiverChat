# P3 recipient authority batch — 2026-10-22

This is an implementation progress record, separate from `RC-V1-BUILD-001.md`. It is **not** P3 acceptance or authorization to deploy.

## Scope and tests

- Branch: `codex/v1-p3-recipient-authority`; parent: `deafff3907c2cdcc6cdab79d488ae2973fb9a320`.
- `packages/api/src/leaf/foundation/service.ts`: added a session-independent read check for an offline recipient. It resolves the exact tenant, River user and Group from verified identity plus non-revoked membership, calls existing Access Right MCP for that LEAF user and Group, validates the response with existing `parseAccess` and `hasPermission`, then rechecks the mapped identity/membership. Missing membership or denied read returns false; transport, malformed response and SQL failures propagate. The sender's session is not borrowed.
- `packages/api/src/leaf/foundation/recipient.spec.ts`: focused synthetic tests for exact query arguments, absent membership, mid-read revocation, disabled read, malformed permission, mismatched Access Right identity, empty packages, Access Right outage and database outage.
- `packages/api/src/leaf/foundation/postgres.spec.ts`: optional real-PostgreSQL regression for wrong tenant/user/Group and membership revocation. This test is **not executed** in this environment because the isolated test server at `127.0.0.1:55439` is unavailable.
- Focused Jest command: `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --runInBand --coverage=false --silent --runTestsByPath packages/api/src/leaf/foundation/recipient.spec.ts packages/api/src/leaf/foundation/permissions.spec.ts packages/api/src/leaf/foundation/snapshots.spec.ts packages/api/src/leaf/foundation/postgres.spec.ts` — 76 passed; the 24 PostgreSQL tests were skipped because the isolated test service is unavailable. The suite uses the repository's guarded JUnit processor and an ordinary XML name outside the checkout.
- Scoped import sorter, Prettier, ESLint and `git diff --check` passed. `node node_modules/typescript/bin/tsc --noEmit --pretty false -p packages/api/tsconfig.json` ran twice and returned exit 2 with 294 diagnostic lines from the broader workspace; no diagnostics named the changed paths. Workspace-wide typecheck is **not** green.
- Independent read-only subagent review found no confirmed blocking defect in this unexposed foundation-only batch; it specifically required the PostgreSQL and external tenant-binding gaps to remain visible.

## Not yet proven or wired

The new method is not called by the handoff runtime and no route is exposed. The current Access Right API receives a LEAF user ID and Group ID but no tenant ID. The PostgreSQL mapping is tenant-scoped; before enabling cross-tenant deployments, establish whether this external ID pair is globally unique or obtain a tenant-bound Access Right contract. This is an unresolved boundary assumption, not evidence of a current bypass. The check is not atomic with a later Mongo write; recipient source and authorization must be rechecked at claim and before any external side effect. A Group read check does not prove access to a particular Work Order. No live LEAF service or cross-user end-to-end test ran, and no customer data or external messages were used.

The repository's `npm run lighthouse` gate has not been run for this unexposed batch: this interactive task cannot launch a headless or hidden browser without separate approval, and no visible-browser lighthouse lane has been established. The gate remains open before runtime release.
