# Native automatic memory: character limit

Base: `9556333d8b21b877e307552a61e962b0a6acd1a1`.

The automatic memory agent now passes the configured per-value character limit
through the processor to the existing memory tool. Previously the inline tool
received this setting but the automatic agent did not. This does not enable
memory or change any deployment configuration.

Changed paths: `api/server/controllers/agents/client.js`, its `client.test.js`,
and `packages/api/src/agents/memory.ts` and `memory.spec.ts`.

Verification in this worktree with dependencies reused from worktrees with the
same lockfile (workspace dependency artifacts are not this checkout's build):

- `node ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --runTestsByPath src/agents/memory.spec.ts` in `packages/api`: 52 passed.
- `node ../node_modules/jest/bin/jest.js --config jest.config.js --runInBand --coverage=false --testResultsProcessor '../config/junit.cjs' --runTestsByPath server/controllers/agents/client.test.js --testNamePattern 'passes the configured character limit to automatic memory processing'` in `api`: 1 passed, 309 skipped. Initial attempt could not resolve an API dependency; rerun used the existing API dependency directory.
- `node --check` on the changed JS files and `git diff --check`: passed.
- `node --max-old-space-size=8192 ../../node_modules/typescript/bin/tsc --noEmit --pretty false` in `packages/api`: failed. The same command on a clean checkout of the base using the same dependencies produced the same diagnostics apart from checkout paths; no diagnostic names the changed memory files. This is not a clean typecheck. A first attempt using the default heap ran out of memory.
- Independent subagent reviewed the diff and requested test improvements; a second read-only review found no further concrete issue. It did not run tests.

Remaining: automatic memory write permissions require validation and repair;
`charLimit: 0` has inconsistent existing semantics across entry points. No
real model, live service, tenant isolation, or production acceptance was tested.
The private memory integration must remain disabled until separately verified.
