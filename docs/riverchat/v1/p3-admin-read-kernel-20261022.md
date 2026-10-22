# P3 administrative handoff read kernel — 2026-10-22

This is a preparatory, **unexposed** batch based on `ec4bf5fd839899aaba85f51c24774b0861476a70`. It does not complete the administrator UI or HTTP route and must not be used to claim P3 acceptance.

## Scope and behavior

- `getScopedWorkHandoff` requires the authenticated tenant plus exact handoff ID, Group ID, and Work Order ID. It does not grant permission itself.
- `readAdministrative` requires a separate administrator authorization callback and an independent administrator-scoped source-read port. It checks the returned tenant, Group and Work Order IDs, then awaits a caller-provided audit callback before returning full handoff content. The audit event carries actor, sender and recipient IDs, plus resource IDs, but no instruction body; the eventual durable writer must add its server timestamp. A denied grant, source-read failure or mismatch, missing scoped record, or audit-write failure returns no content. The callback contracts are **not yet wired** to real grants or a durable writer.
- Existing sender/recipient reads and mutations are unchanged. No request path calls this method yet; the current user-facing behavior remains unchanged.

## Verification and remaining work

- Focused storage test uses MongoDB Memory Server to verify cross-tenant and wrong Group/Work Order queries return no record. Service tests use synthetic callbacks to verify authorization order, non-Group-member administrator flow, source mismatch/failure, and audit failure. These are not live grant/audit integration evidence.
- Changed paths: `packages/data-schemas/src/methods/handoff.ts`, `handoff.spec.ts`; `packages/api/src/leaf/handoff/service.ts`, `service.spec.ts`, `runtime.spec.ts`; and this record.
- From `packages/data-schemas`: `node ../../node_modules/jest/bin/jest.js --runInBand --coverage=false --silent --runTestsByPath src/methods/handoff.spec.ts --testResultsProcessor ../../config/junit.cjs` — 22/22 passed. From `packages/api`, the same guarded Jest command on `service.spec.ts` and `runtime.spec.ts`, with a CLI module-name mapping to this worktree's built data-schemas output, passed 42/42 after review corrections. The normal API Jest run without that mapping passed 30/32 service tests but failed two older conflict tests because the borrowed primary-checkout data-schemas build did not export `WorkHandoffConflictError`; that dependency skew was not concealed.
- `node ../../node_modules/tsdown/dist/run.mjs` built data-schemas locally. Scoped ESLint, Prettier, import-sort and `git diff --check` passed. `tsc --noEmit --pretty false` was attempted in API and data-schemas with an 8 GiB heap; both workspace checks **failed** with hundreds of unrelated/mismatched borrowed-dependency diagnostics. The initial API run also exposed three new missing mock methods in `runtime.spec.ts`; those were added and the focused runtime suite rerun successfully. No workspace-wide typecheck pass is claimed.
- Tests borrowed the primary checkout's installed dependencies via worktree-local ignored junctions (`node_modules`, `packages/api/node_modules`, `packages/data-schemas/node_modules`). Worktree-local `packages/data-schemas/dist` and guarded JUnit output are generated, uncommitted artifacts; no generated bundle is part of the handoff.
- The next batch must resolve the real administrator entitlement (role alone is insufficient), bind a tenant-scoped fail-closed audit writer, expose only a guarded read route, and provide a user-facing entry point. The route must not treat ordinary Work Order read as permission to view other users' instructions. Real two-user and cross-tenant tests remain required.
- No live service, production data, or external message send is part of this batch. P4 remains untouched.
