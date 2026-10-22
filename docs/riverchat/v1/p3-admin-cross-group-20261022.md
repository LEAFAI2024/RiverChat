# P3 administrative handoff cross-Group list — 22 October 2026

This batch exposes the already authorized tenant-wide administrative handoff list without requiring an active Work Orders Group. The Group shown on each row and used by its exact detail request comes from the validated server record. The access check and audited detail route remain in place; this does not grant broader access.

The implementation uses the existing data-provider endpoint and service. Its Group argument is now optional for the tenant-wide route; an explicit Group still produces the prior URL. Changed paths: `client/src/components/Leaf/WorkOrders/AdministrativeHandoffs.tsx`, its test, Work Orders page, `client/src/data-provider/Leaf/adminHandoffs.ts`, its test, `client/src/locales/en/translation.json`, `packages/data-provider/src/api-endpoints.ts`, `packages/data-provider/src/data-service.ts`, and the endpoint test.

Verification: the two focused client Jest suites passed 14/14; the data-provider endpoint Jest suite passed 22/22; scoped ESLint, import sorting, Prettier, and diff whitespace check passed. `node ../../node_modules/typescript/bin/tsc --noEmit` in `packages/data-provider` passed. Client workspace `tsc --noEmit` remains red in this borrowed-dependency worktree because of missing chat declarations and stale provider declarations; it is not claimed to pass. No live service or production data was used.

Remaining P3 validation: full manager workflow against a running authorized tenant and denied cross-tenant cases is not established by these mocked UI tests. The recipient-selection batch is separate and not included here. Integration and deployment are pending.
