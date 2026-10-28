# Native memory tool key validation

Base: `5d5f198978bcead62d6a110cb32b6e16e8656d57`. Focused tests completed; integration and real-service validation pending.

The native `set_memory` tool is being changed to reuse the existing schema key validator before invoking the upsert. Auto and inline tool calls share this implementation. Invalid keys are rejected without normalization, a database write, or a success artifact. Existing content filtering remains before the new check. The delete and read paths are unchanged.

Compatibility: auto and inline writes to previously saved keys that do not match the schema will be rejected; their existing read and delete paths are unchanged. REST has its own legacy-key update rules. The number of affected historical keys is unknown and has not been checked against actual data. This patch does not modify old records.

Changed paths: `packages/api/src/agents/memory.ts`, `packages/api/src/agents/memory.spec.ts`, and `packages/api/src/agents/__tests__/memory.test.ts`. Existing token-budget test keys were changed to conform to the existing key schema; new negative cases cover invalid strings that are also on the configured allowlist. A field-filter test now uses a valid key that still matches the detector, preserving the value-only filter assertion.

Verification, using an existing dependency tree with the same lockfile (workspace artifacts come from another checkout):

- `node ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --runTestsByPath src/agents/memory.spec.ts src/agents/__tests__/memory.test.ts` in `packages/api`: 91/91 passed on rerun. The first run passed 90/91; the remaining existing direct `processMemory` filter test needed an explicit authorized callback after the preceding permission change. The test now supplies it; the product's fail-closed behavior was not weakened.
- `node --max-old-space-size=8192 ../../node_modules/typescript/bin/tsc --noEmit --pretty false` in `packages/api`: failed. The diagnostics match the prior permission batch's clean `16e9a0edc` baseline with the same dependency tree, apart from checkout paths; no diagnostic names the files changed in either batch. This is not a full typecheck pass.
- `git diff --check`, Prettier and TypeScript `transpileModule` syntax diagnostics passed. Transpilation is not a typecheck. Independent source and diff reviews identified a field-filter fixture conflict; the corrected fixture retains the value-only assertion. A follow-up review found no additional concrete issue. Real data compatibility and browser presentation have not been tested; deletion assertions use mocked data methods.

An invalid configured `validKeys` entry remains listed to the model alongside the format requirement, but cannot be written. No Docker or online tests were started.

Next: integrate separately; verify unchanged deletion against an isolated database and review existing key/config compatibility before deployment.
