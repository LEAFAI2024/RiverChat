# P3 administrative handoff-read audit batch (2026-10-22)

This batch adds an append-only `work_handoff.read` audit action in the `handoff` category and a fail-closed adapter for the existing administrative handoff read kernel. The adapter records the tenant, administrative actor, handoff target, Group ID, Work Order ID, sender ID and recipient ID. It does not record the handoff instruction, draft or result body. The existing audit writer supplies `createdAt` and the tenant hash chain.

The adapter requires an injected `recordAuditEntry` implementation and calls it with `failClosed: true`. A missing/null result, writer exception, absent required identity, wrong persisted scope/actor/target/outcome or blank tenant produces `WORK_HANDOFF_AUDIT_UNAVAILABLE`; the administrative read method awaits this audit before returning the record. BB's review identified missing ID and persisted actor/target checks in the initial commit; the follow-up commit adds these checks and nine focused regression cases. This batch does not wire an HTTP route, grant check, administrative Work Order reader, or frontend, and therefore does **not** complete P3 access acceptance.

Verification in this worktree:

- `node ../../node_modules/jest/bin/jest.js src/leaf/handoff/audit.spec.ts src/leaf/handoff/service.spec.ts --runInBand --coverage=false --testResultsProcessor ../../config/junit.cjs --moduleNameMapper '{"^@librechat/data-schemas$":"<rootDir>/../data-schemas/dist/index.cjs"}'` from `packages/api`: 46/46 passed after the review fix, using this worktree's data-schemas build.
- `node ../../node_modules/jest/bin/jest.js src/methods/auditLog.spec.ts --runInBand --coverage=false --testResultsProcessor ../../config/junit.cjs` from `packages/data-schemas`: 48/48 passed using MongoDB Memory Server; includes exact persisted handoff metadata and hash-chain verification.
- Prettier, scoped ESLint and `git diff --check`: passed.
- `tsc --noEmit` from both changed workspaces: **not passed**. Data-schemas reports existing dependency/version skew, including `messageHistory` missing from the borrowed data-provider and duplicate MongoDB driver types. API first exhausted a 4 GB heap; an 8 GB retry completed with numerous unrelated dependency/checkout errors (including missing `~/tenant/policy`). This is not a clean workspace typecheck.
