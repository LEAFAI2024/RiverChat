# P3 native LEAF tenant binding — 2026-10-22

This is a separate implementation record for RC-V1-BUILD-001. The proposal is unchanged.

## Scope and result

- New LEAF native users now receive the trusted `LEAF_TENANT_ID` at creation. The native user create call runs in that tenant context. The value is supplied by the login runtime, not by a browser request.
- Provisioning rejects an existing LEAF native user whose persisted tenant differs from the trusted tenant before refreshing its profile. It continues to reject a provider or source-user mismatch.
- Existing LEAF users with **no** persisted tenant remain unchanged and can still pass the existing login path, but the P3 handoff authority intentionally denies them. This batch does **not** migrate or silently bind those accounts. P3 handoff is not accepted for legacy users.
- No Tencent MemoryCore connection, customer data, production deployment, external message, or tenant-wide migration was performed.

## Changed paths

- `packages/api/src/leaf/login/provision.ts`: tenant-aware create contract and existing-tenant conflict check.
- `packages/api/src/leaf/login/runtime.ts`: pass the trusted configured tenant to provisioning.
- `api/server/services/leaf.js`: pass the tenant into the native user create and run it in tenant scope.
- `packages/api/src/leaf/login/provision.spec.ts` and `runtime.spec.ts`: synthetic tenant propagation and conflict coverage.
- This record only; shared `progress.md` and the source proposal are not changed in this batch.

## Verification actually performed

- `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --runInBand --silent --runTestsByPath packages/api/src/leaf/login/provision.spec.ts packages/api/src/leaf/login/runtime.spec.ts`: **2 suites passed; 54 passed, 1 skipped**. This covers the callback/runtime behavior using synthetic fixtures, not Mongo persistence or a live LEAF login.
- `node node_modules/prettier/bin/prettier.cjs --check packages/api/src/leaf/login/provision.ts packages/api/src/leaf/login/provision.spec.ts packages/api/src/leaf/login/runtime.ts packages/api/src/leaf/login/runtime.spec.ts api/server/services/leaf.js docs/riverchat/v1/p3-native-tenant-binding-20261022.md`: passed before the final documentation edit; rerun before commit.
- `node scripts/sort-imports.mts --check packages/api/src/leaf/login/provision.ts packages/api/src/leaf/login/provision.spec.ts packages/api/src/leaf/login/runtime.ts packages/api/src/leaf/login/runtime.spec.ts`: passed after sorting only `provision.ts`.
- `git diff --check`: passed before the final documentation edit; rerun before commit.
- Scoped ESLint of the four changed TypeScript files plus `leaf.js` failed on four pre-existing `no-nested-ternary` errors in `runtime.ts` at lines 761, 825, 827 and 921. Re-running ESLint on the other four changed code files passed. The touched runtime hunk is at line 330; this is not a full lint pass.
- `npm run static-checks -- --against origin/dev`: **failed**. This comparison spans 1,342 files because the implementation baseline is far ahead of `origin/dev`. The ESLint/design-rule steps could not build the client package because the borrowed Windows dependencies lack the `rimraf` command; Prettier and import-sort also reported many files outside this batch. The scoped changed-file checks above are the batch evidence, not a substitute for the repository-wide gate.
- `node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit -p packages/api/tsconfig.json`: **failed with pre-existing workspace diagnostics**, including unresolved `~/tenant/policy` and unrelated agent/schedule type errors. A second run filtered for the changed login paths yielded no matching diagnostics, but the API workspace typecheck is **not passed**.
- Independent read-only quality review found the legacy-user and strict-mode limits below. They remain explicit release blockers; no reviewer finding was treated as a test pass.

## Remaining blockers and next batch

1. Existing unbound native users need a deliberate, identity-guarded tenant binding or migration. Such a migration must specify ownership, cache invalidation, rollback and cross-tenant conflict behavior before modifying old records. Do not infer authorization from a successful legacy login.
2. The pre-existing `findNativeUser`, profile update and native-session read paths do not all run in a tenant context. `TENANT_ISOLATION_STRICT=true` therefore still blocks complete LEAF login. A separate strict-mode batch must scope the full path and test new/existing users.
3. Full API typecheck, live Mongo tenant persistence, legacy account migration, handoff acceptance, and integration/deployment remain unverified. The coordinator should integrate this narrow batch only after checking path overlap and build safety; it is not a P3 release sign-off.

The implementing branch is `codex/v1-p3-tenant-binding`; record its final commit SHA and any local ignored artifacts in the handoff after commit.
