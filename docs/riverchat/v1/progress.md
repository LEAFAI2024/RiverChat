# RC-V1-BUILD-001 implementation record

## 2026-10-21 — P0 baseline

- Source proposal: `RC-V1-BUILD-001.md` in this directory; copied from the supplied 476-line attachment. Only line endings and three Markdown hard-break trailing spaces were normalized for repository whitespace checks; the proposal wording is unchanged.
- Primary checkout: `D:\LIN_RD\LEAF\LibreChat`, branch `codex/leaf-access-foundation`, HEAD `83b5ade605137285d5394968ef78ceb401b148a1`; 197 changed/untracked paths at inspection. No primary-checkout edits are part of this batch.
- Isolated implementation worktree: `rc-v1-memory-p1`, based on `be303f9941ddd7589a0fbdbc0e648406e0128212`. The managed worktree was clean before this batch.
- Existing repository rules: root `AGENTS.md` checked; temporary worktree, focused tests, API typecheck, scoped commits and handoff apply.
- RiverChat version declared by root package: `v0.8.8`; `@librechat/api` declares `1.7.52`. Runtime compose declares MongoDB `mongo:8.0.20`; actual running database version and data were not inspected.
- Tencent source checkout: `D:\LIN_RD\LEAF\Skill_Routing_Lab\TencentDB-Agent-Memory`, HEAD `8b86874a2daea49e3ff0fb53d699203146c5c77d`, package `1.0.2-beta.1`. Its untracked `MemoryCore/leaf-lab.ts` belongs to the existing checkout and was not changed.

### Reuse and gaps

| Status | Evidence and V1 implication |
|---|---|
| Reuse | Native Memory persists entries with `userId` and optional agent partition in `packages/data-schemas/src/schema/memory.ts` and `methods/memory.ts`; existing set/delete and request context are in `packages/api/src/agents/memory.ts`. |
| Reuse | Notebook has owner/tenant checks and chat tools; To-Do, Agent runs, Daily Log scheduler, and WhatsApp summary code exist in the integration baseline. Their end-to-end behavior is not inferred from file presence. |
| Small fix | Native request-memory cache in `packages/api/src/agents/memory.ts` keyed only by agent partition within one request. A second user ID on the same request could receive the first user's cached result. P1-01 adds the owner dimension and an isolation regression test. |
| Not connected | Bounded search found no Tencent MemoryCore client in `packages/api/src`, `api/server`, or `packages/data-provider/src`. The local Tencent Skill Routing Lab report is not proof of chat-memory integration. |
| Blocked for private data | Local Tencent `MemoryCore/src/core/profile/profile-scope.ts` collapses L2/L3 to Team + Agent when `teamId` exists, ignoring user ID. The v3 API document describes required Team/Agent/User dimensions but local write/read/background behavior still needs end-to-end isolation tests. No private data is sent to it in this batch. |
| Later V1 batches | Source/version/revocation contract, shared Project/Work Order scope, fixed assistant entry, chat pagination, agent handoff, Daily Log cross-source coverage, and actual reminder wake require separate implementation and acceptance evidence. |

### P1-01 verification target

- Two distinct users in the same request and same agent partition must receive their own memory. A repeated read by the first user should reuse only that user's result.
- Invalidating a partition must cause re-read; other partitions keep their existing behavior.
- Run focused Jest for `packages/api/src/agents/memory.spec.ts` with guarded JUnit configuration and `npx tsc --noEmit` in `packages/api`. Record actual commands/results below after execution.
- Mocked repository calls in this test establish cache partition behavior only. They do not establish Tencent service integration, real Mongo isolation, or deployment readiness.

## P1-01 execution

- Files changed: `packages/api/src/agents/memory.ts`, `packages/api/src/agents/memory.spec.ts`, this progress record, and the saved proposal.
- Implementation: **completed and focused Jest verified**. The cache now partitions by user ID and agent partition inside the request. Invalidation of one agent partition clears that partition for all users on the request.
- Test commands actually executed:
  - `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --runInBand --coverage=false --runTestsByPath <absolute path to packages/api/src/agents/memory.spec.ts>` with `JEST_JUNIT_OUTPUT_FILE=<worktree>/memory-cache-junit.xml`: **51 tests passed** after final source edit. The guarded JUnit processor is selected by the existing Jest config.
  - `node node_modules/eslint/bin/eslint.js packages/api/src/agents/memory.ts packages/api/src/agents/memory.spec.ts`: **passed**.
  - `node node_modules/prettier/bin/prettier.cjs --write packages/api/src/agents/memory.ts packages/api/src/agents/memory.spec.ts`: **completed** (spec formatted).
  - `git diff --check`: **passed**.
  - `node node_modules/typescript/bin/tsc --noEmit -p packages/api/tsconfig.json`: **failed before diagnostics**, Node default approximately 4 GiB heap exhausted.
  - `node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit -p packages/api/tsconfig.json`: **failed with 111 TypeScript diagnostics in other API/source files**; no diagnostic named either changed `memory.ts` or `memory.spec.ts`. Examples include missing `~/tenant/policy` in `admin/diagnostics.integration.spec.ts` and existing agent/schedule type mismatches. This is not an API-wide typecheck pass. The worktree borrowed the primary checkout's installed dependencies through a temporary junction; version drift may contribute to the diagnostics.
- Blocking/limited evidence: Full API typecheck is red; Tencent live service, real Mongo isolation, L0–L3 write/search/delete, backup reactivation and formal deployment were not tested. This batch must not be described as complete P1 or deployed V1.
- Cleanup status: removing this batch's generated `memory-cache-junit.xml` and its worktree-local `node_modules` junction was rejected by the execution environment's automatic policy. Both remain local and are excluded from the intended commit. The shared dependency target was not changed. No alternative destructive command was attempted.
- Next: commit the four intended files and hand the SHA, tests, typecheck failure, and local cleanup blocker to the new integration coordinator. Next P1 batch should verify Tencent v3's effective per-user L0–L3 scope using two users in the same Group and fail closed before any private production data flows.

## 2026-10-21 — P1-02 Tencent isolation and deletion gate (read-only validation)

- Source under test: `D:\LIN_RD\LEAF\Skill_Routing_Lab\TencentDB-Agent-Memory` at `8b86874a2daea49e3ff0fb53d699203146c5c77d` (`MemoryCore` 1.0.2-beta.1). Its existing untracked `MemoryCore/leaf-lab.ts` was not changed. No Tencent server was started, configured or sent user data. This batch changes only this progress record in an independent RiverChat worktree.
- **Result: blocked for per-user Tencent integration, not an acceptance pass.** Two synthetic users U1/U2 under the same team T and agent A produce the same L2/L3 scope `team:T|agent:A`. `profileScopeFilter` gives both `{teamId:T,agentId:A}`, and `profileRowInScope` considers U2's row visible to U1. The implementation explicitly treats L2/L3 as team+agent-level profiles (`MemoryCore/src/core/profile/profile-scope.ts`). Supplying `user_id` in an HTTP request does not change that behavior.
- `/v3` data-plane strict checking is wired to `V3_STRICT_ISOLATION`, whose runtime default is false (`MemoryCore/src/utils/env-config.ts`, `gateway/server.ts`). `gateway/v2-schemas.ts` still fills absent user/agent/session identifiers with a default bucket. Strict checking can reject missing fields when enabled; it cannot make team+agent L2/L3 profiles private to each user.
- L0/L1 SQLite in-memory test with real `VectorStore(':memory:', 0)` wrote distinct synthetic U1/U2 records. L1 filtered reads returned only the matching user's ID; U1's attempt to delete U2's L1 ID returned false and U2's row remained. L0 U1 cross-delete of U2's ID likewise returned false and U2's row remained. This proves those specific SQLite store paths, **not** gateway authentication, search, all backends, background compaction, or a running service. The raw `queryL0ForL1` method returned both users' rows for the shared synthetic session key, so its callers also require a scope audit before relying on this path for multi-user capture.
- TCVDB L1 deletion is a separate blocker: `gateway/v2-router.ts` passes an isolation filter to `store.deleteL1`, but `core/store/tcvdb/memory-store.ts` implements `deleteL1(recordId)` and calls `deleteDoc` with only `documentIds`. It does not apply the supplied filter. Mongo and SQLite deleteL1 implementations do apply isolation filters. TCVDB was not contacted live, so this is a confirmed source-contract mismatch, not a live exploit demonstration.
- L2 `scenario/rm` deletes scoped storage, then calls `deleteProfilesFromVdb` on a best-effort basis: failure is logged while the route can still return success. Therefore end-to-end deletion/withdrawal is not verified. Bounded search of `MemoryCore/src/gateway`, `core/record` and `core/profile` found no source-linked cascade proving that revoking an L0 source invalidates its L1/L2/L3 derivatives; absence of a matching name is not proof of absence across the whole system.

### Commands and observed results

- `node --import tsx --input-type=module -e <profile-scope test code>` from `MemoryCore`: **exit 0**; `sameScope:true`, U1/U2 filters identical, `user2RowVisibleToUser1:true`. The first `tsx.cmd -e` attempt failed due PowerShell/native quote handling and made no assertion; the subsequent Node command produced the reported result.
- `node --import tsx --input-type=module -e <resolveV3StrictIsolation test code>` from `MemoryCore`: **exit 0**; unset flag returned `false`, flag `1` returned `true` in separate Node processes.
- `node --import tsx --input-type=module -e <SQLite L1 write/read/delete test code>` from `MemoryCore`: **exit 0**; both writes true, U1 saw `a`, U2 saw `b`, U1 cross-delete of `b` false, U2 `b` remained.
- `node --import tsx --input-type=module -e <SQLite L0 write/read/delete test code>` from `MemoryCore`: **exit 0**; both writes true, raw shared-session query returned both, U1 cross-delete of `b` false, U2 `b` remained. Node reported its standard experimental SQLite warning.
- Source inspection: `profile-scope.ts`, `v2-schemas.ts`, `v2-router.ts`, `env-config.ts`, `gateway/server.ts`, SQLite/Mongo/TCVDB memory-store implementations, and L1 record types. No mock was used for the SQLite tests; all identifiers and content were synthetic.

### Gate and next step

- Do not connect Tencent to RiverChat private memory or call P1/T01 complete. The proposal requires two-user isolation across all enabled layers and deletion/revocation before formal data flows. No live Tencent listener was available in this environment, and TCVDB, Mongo, gateway authentication, background derivation and source withdrawal remain untested.
- If V1 must enable L2/L3 as **per-user private memory**, the current team+agent scope formula and its storage/index callers need a core change, with a compatibility and data-migration analysis. That exceeds this safe batch; obtain the user's direction first. An explicitly limited deployment that disables affected layers is also a product decision, not something to silently mark complete.
- Independently fix/test the TCVDB L1 delete isolation contract before any TCVDB-backed user deletion. This would touch external MemoryCore core storage and should be scoped and approved before implementation. Continue unrelated safe RiverChat V1 work in separate batches; retain this evidence as a release gate.

## 2026-10-21 — P1-03 Daily Log source revocation (independent batch)

- Worktree: `daily-source-revocation`, based on integration candidate `56289669faeb5870755b5b43f0b7dca98d31b511`. The primary checkout was not edited. No production service or customer data was touched.
- Files changed: `packages/api/src/notebook/daily.ts`, `handlers.ts`, `daily.spec.ts`, `generate.spec.ts`, and this progress record. The original proposal remains separate and unchanged.
- Daily Log generation and replay now compare each recorded note/message against the current owner- and tenant-scoped source and conversation. Edited, archived, deleted, expired, or inaccessible evidence revokes the derived snapshot. The list and replay API return `DAILY_LOG_SOURCE_REVOKED` without the copied source text; source-read errors remain failures, not successful empty results. No automatic deletion or replacement of a revoked journal is attempted.
- Verification: focused Jest from `packages/api` with the guarded `config/junit.cjs` processor, `--runInBand --coverage=false --silent --testPathPatterns='src/notebook/(daily|generate|handlers)\\.spec\\.ts$'`: **67/67 passed** (three suites). `node node_modules/prettier/bin/prettier.cjs --check` and `node node_modules/eslint/bin/eslint.js` on the four changed API files passed after formatting; scoped `node scripts/sort-imports.mts` completed; `git diff --check` passed.
- API-wide `node ../../node_modules/typescript/bin/tsc --noEmit --pretty false` first exhausted Node's default approximately 4 GiB heap. Re-running with `NODE_OPTIONS=--max-old-space-size=8192` produced numerous diagnostics in unrelated paths, including missing `~/tenant/policy` and agent/schedule type mismatches. A filtered rerun showed **no diagnostics under `src/notebook/`**, but the workspace typecheck remains **failed**, not passed. This worktree borrows the primary checkout's installed dependencies via a local `node_modules` junction; dependency/worktree skew may contribute.
- Remaining limits: React Query may display a previously cached Daily Log until refetch; cross-service derived memories are not cascaded by this API guard. No live-service, browser, production or Tencent integration test was run. Tencent L2/L3 private isolation remains blocked as recorded above. Do not mark V1 released on the basis of this batch.
- Next: commit this scoped batch and hand exact SHA, path scope and test evidence to the integration coordinator; integrate only after checking overlap and deploy/build safety. Separately decide source-revocation UX/cache treatment and Tencent core/migration policy before private memory activation.
