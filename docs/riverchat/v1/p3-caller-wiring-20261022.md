# P3 handoff caller wiring — delivery record

This is a partial implementation checkpoint for `RC-V1-BUILD-001`, not P3 acceptance or approval to activate the feature with customer data.

## Scope

Branch `codex/v1-p3-caller-wiring-integrated` starts at integrated candidate `d7c167cf8083da92000e0c2a87fd5c9900a544fa`. The LEAF CJS caller injects the existing handoff store, durable-draft methods, tenant-bound recipient authority, and base application-config reader into the TypeScript runtime. The CJS file only wires existing dependencies. `leafHandoff.enabled` defaults to `false`; `claimLeaseMs` defaults to 60,000 and is validated by the shared config schema. Because the YAML loader validates but returns the raw object, the runtime also applies the 60,000 default when the lease is omitted. The handoff service is resolved lazily from `getAppConfig({ baseOnly: true })`, whose YAML fields are nested under `config`. Every handoff request reads the current **cached** base config; a changed switch or lease is observed only after the existing config cache is invalidated/refreshed or the service is restarted. A failed config read propagates as a non-success response and is retried on the next request.

Changed paths: `api/server/services/leaf.js`, `packages/api/src/leaf/handoff/{http,runtime}.ts` and their specs, `packages/api/src/leaf/login/{http,runtime}.ts`, `packages/data-provider/src/config.ts` and its spec, and this record.

Development config is explicit and off by default:

```yaml
leafHandoff:
  enabled: false
  claimLeaseMs: 60000
```

## Verification

- Focused API Jest: `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --runInBand --silent --runTestsByPath packages/api/src/leaf/handoff/runtime.spec.ts packages/api/src/leaf/handoff/http.spec.ts` — **15/15 passed** after the final lease-default edit with a locally built and linked `data-schemas` package. An initial run against the primary checkout's stale compiled `data-schemas` failed even existing HTTP cases; its missing handoff error exports were confirmed and the isolated worktree dependency was corrected before the passing run. This is synthetic HTTP/service verification, not a live two-user test.
- Data-provider Jest: `node node_modules/jest/bin/jest.js --config packages/data-provider/jest.config.js --runInBand --silent --runTestsByPath packages/data-provider/src/config.spec.ts` — 516/516 passed.
- `node node_modules/typescript/bin/tsc --noEmit -p packages/data-provider/tsconfig.json` — passed. API `tsc --noEmit` with the default 4 GiB Node heap stopped from out-of-memory. With an 8 GiB heap it completed with 275 diagnostic lines across the broader integration checkout, so API typecheck is **not** a pass; the reported failures require separate integration triage.
- Scoped ESLint passed for the eight changed code/test files excluding `packages/api/src/leaf/login/runtime.ts`. Including that file fails on four pre-existing `no-nested-ternary` diagnostics at lines 758, 822, 824 and 918, outside this batch's new lines. Scoped import-sort, final scoped Prettier, and `git diff --check` passed.
- `npm run static-checks -- --against origin/dev` failed on the 1,341-file candidate diff: client-primitives build could not run its `rimraf` command through the borrowed dependency setup, and broad Prettier/import-sort checks reported unrelated files. ESLint and design-rule suppression lanes were blocked by that build. This is not a repository-wide static-check pass.
- Direct `tsdown` build of `packages/data-schemas` passed. Direct API `tsdown` emitted CJS but failed declaration generation at existing `packages/api/src/leaf/workorders/permissions.ts:12` (`TS9015`, spread-object inference under isolated declarations). Therefore the API build is **not** a pass; its declaration failure needs integration triage.
- Two read-only subagent reviews found that the first draft read the wrong config level and cached the enabled service indefinitely; then found an omitted YAML-default gap and an overclaim about immediate YAML reload. The code and this record were corrected. Tests use the actual nested AppService config shape and cover outage retry, default lease, and disable/lease changes after a simulated config-cache refresh. The subagents did not edit files or access a live service.

## Release gates and next step

The route remains disabled by default and this batch is not deployed. No production data, customer message, external send, schema migration, or browser process was used. Existing native LEAF users may lack a verified `tenantId`, so recipient authority intentionally denies them rather than inferring tenant membership. Live two-user and denied-third-user checks, authenticated product entry point, supervisor intervention, external-send receipt handling, T08–T11 end-to-end acceptance, API-wide typecheck remediation, visible-browser startup/rollback evidence, and P1 private-memory isolation remain open. `npm run lighthouse` was not run because this task forbids its headless-browser lane without explicit approval. Rollback is to omit or revert this isolated caller-wiring commit; leaving `leafHandoff.enabled: false` prevents route use but does not replace code rollback.
