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
