# P3 runtime adapter batch — 2026-10-22

This is a partial implementation checkpoint for `RC-V1-BUILD-001`, not P3 acceptance or deployment approval.

## Scope

Branch `codex/v1-p3-runtime-adapter`, based on integrated candidate `382c64239366e07cb0ccec47312345d07f18db9c`. The LEAF runtime can now construct the existing `WorkHandoffService` from caller-injected store, draft, recipient, agent-authority, and lease dependencies. It reuses the existing Work Order reader and verifies the recipient's Group read right through `LeafFoundation` before the service reads or creates a handoff. With no injected dependencies, the optional HTTP route remains absent.

Changed paths: `packages/api/src/leaf/login/runtime.ts`, `packages/api/src/leaf/handoff/runtime.ts`, `runtime.spec.ts`, and this record.

## Verification and remaining work

- Focused test: `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --runInBand --coverage=false --silent --runTestsByPath packages/api/src/leaf/handoff/runtime.spec.ts` — **3/3 passed** after the final test edit. It uses synthetic identities and mocked authority. An allowed recipient Group check precedes an authorized Work Order read and a saved handoff with a source hash; denied Group read and a thrown foundation outage stop Work Order read and handoff creation. This is not live Access Right or two-user acceptance.
- Scoped Prettier and final import-sort check passed for all three changed code/test paths. Scoped ESLint passed for the two new files; running it on all three paths failed on four pre-existing nested ternaries in `login/runtime.ts` at lines 758, 822, 824 and 918, not in this batch's added lines. `git diff --check` passed. Direct `tsdown` API CJS/declaration build passed; this is not a full typecheck. Final API `tsc --noEmit --pretty false -p packages/api/tsconfig.json` with an 8 GiB heap **failed** with 300 diagnostic lines in unrelated paths; none named `leaf/handoff/runtime` or `leaf/login/runtime`. An intermediate test revision imported `WorkHandoffRecord` from a borrowed, older built package and produced one changed-path type error; that import was removed, the focused test rerun passed, and the final full typecheck no longer names changed paths. This is not an API-wide typecheck pass.
- Read-only subagent quality review found no confirmed blocker in the adapter. It identified allowed-recipient and foundation-outage tests as evidence gaps; both were added and passed after the review. The agent did not run tests or change code.
- The actual CJS caller in `api/server/services/leaf.js` does **not** yet inject these dependencies, so the route is not active. Do not claim P3 is available in a running service.
- `npm run lighthouse` was not run because its lane launches a headless/isolated browser, which this interactive task's browser-safety instruction forbids without explicit approval. No browser process was created. Live startup and visible-browser acceptance remain release checks.
- Native LEAF user creation currently does not persist `tenantId`, while `WorkHandoffService` requires an explicit matching recipient tenant. Existing recipient identity/tenant migration, agent authority, configurable lease, CJS composition, two-user permission tests, and user-facing workflow remain separate work. Do not infer a missing tenant or use sender authorization for recipient work.
- No production service, customer data, external message, or schema migration was changed. Rollback is this isolated adapter commit.
- The guarded Jest XML was copied to `D:\LIN_RD\_tmp\LibreChat\v1-p3-runtime-adapter-records\runtime-adapter-junit-20261022.xml`; source and copy SHA-256 matched at copy time (`73A65D044D6D5F3E37534ABCD36F63F0765B4DD0E01F753183EBB0FE4EBE5112`).
