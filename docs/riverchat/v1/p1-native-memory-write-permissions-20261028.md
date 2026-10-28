# Native automatic memory write permissions

Base: `16e9a0edc61f60d2043f00df1b5221b14b746e92`. Status: focused checks completed; integration and real-service validation pending.

Automatic memory tools are being changed to check the user's existing memory permissions before each write: `USE + CREATE + UPDATE` for the upsert and `USE + UPDATE` for deletion. Missing identity or role lookup, opt-out, disabled memory and role lookup failure must deny the write. Read-only memory retrieval is unchanged. The write checks do not reuse the original request's role cache.

Changed files: `packages/api/src/agents/memory.ts`, `packages/api/src/agents/memory.spec.ts`, `api/server/controllers/agents/client.js`, and `api/server/controllers/agents/client.test.js`.

Checks, using existing dependencies from worktrees with the same lockfile (workspace package build artifacts are from that other checkout):

- `node ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --runTestsByPath src/agents/memory.spec.ts` in `packages/api`: 62 passed, including role matrix and request-cache revocation checks.
- `node ../node_modules/jest/bin/jest.js --config jest.config.js --runInBand --coverage=false --testResultsProcessor '../config/junit.cjs' --runTestsByPath server/controllers/agents/client.test.js --testNamePattern 'passes the configured character limit to automatic memory processing' --silent` in `api`: 1 passed, 309 skipped. This checks the memory agent wiring.
- `node --max-old-space-size=8192 ../../node_modules/typescript/bin/tsc --noEmit --pretty false` in `packages/api`: failed. The same command with the same dependencies against clean base `16e9a0edc` failed with the same diagnostics apart from checkout paths; no diagnostic references the modified memory files. This is not a clean typecheck.
- `git diff --check`, `node --check` on changed JS files, scoped Prettier, and TypeScript `transpileModule` syntax diagnostics on changed TS files passed. Transpilation is not typechecking.
- Independent review identified the original request-role cache risk; a follow-up read-only review found no further concrete blocker in the patch.

Tests use synthetic identities; no real model or live database has been exercised. The baseline typecheck overlapped another owner's Jest run despite prior lane release; the coordinator reported the overlap and no further heavy checks were started.

Limitation: role permission checks use a fresh role lookup, but the request's user identity, role name and opt-out values remain request snapshots. This does not guarantee immediate revocation of a user's changed role, opt-out, or tenant during a long-running request, nor atomic revocation against an in-flight database write. Cross-tenant isolation and real-service acceptance remain separate work.

Next: integrate independently and verify against real isolated services and runtime identity/tenant controls before enabling private memory.
