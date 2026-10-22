# P3 pending handoff recipient change — 2026-10-22

This independent batch starts from `70edd067c322cfc18b31879ee8e1f73ad9923852`. It implements the backend-only sender action to change the recipient of an unclaimed, pending Work Order handoff. It does not create a frontend entry point or send a notification. It does not modify live business data.

## Behavior and limits

- The sender is reauthorized against the current tenant, agent, Group, exact Work Order, and source version. The proposed recipient must be a LEAF user in the same tenant and have current agent and Group/Work Order access.
- Storage compares tenant, sender, handoff ID, current recipient, revision, Group, Work Order and pending status in one update. Claimed, waiting, completed, cancelled, and anomalous draft/result records cannot be retargeted. An unknown write outcome is not reported as success.
- After a successful update, the old recipient loses the handoff from API reads and the new recipient may read it under the normal live authority checks. Previously seen content cannot be recalled. The response exposes only identifiers/status, not the instruction or draft content.
- No claim is made about external notification delivery, browser acceptance, production deployment, or full P3 completion. The recipient-change UI and formal two-user live acceptance remain separate work.

## Modified files

`packages/data-schemas/src/methods/handoff.ts`, `packages/data-schemas/src/methods/handoff.spec.ts`, `packages/api/src/leaf/handoff/service.ts`, `packages/api/src/leaf/handoff/service.spec.ts`, `packages/api/src/leaf/handoff/service.storage.spec.ts`, `packages/api/src/leaf/handoff/http.ts`, `packages/api/src/leaf/handoff/http.spec.ts`, `packages/api/src/leaf/handoff/runtime.spec.ts`, `api/server/services/leaf.js`, and this record.

## Verification

- `packages/data-schemas`: `node ../../node_modules/jest/bin/jest.js --runInBand --silent --testResultsProcessor ../../config/junit.cjs src/methods/handoff.spec.ts` — **25/25 passed**, including Mongo Memory Server recipient visibility, concurrent claim, stale revision and anomalous existing draft.
- `packages/api`: `node ../../node_modules/jest/bin/jest.js --runInBand --silent --testResultsProcessor ../../config/junit.cjs --moduleNameMapper '{"^@librechat/data-schemas$":"<rootDir>/../data-schemas/dist/index.cjs","^@src/(.*)$":"<rootDir>/src/$1","~/(.*)":"<rootDir>/src/$1"}' src/leaf/handoff/service.spec.ts src/leaf/handoff/service.storage.spec.ts src/leaf/handoff/http.spec.ts src/leaf/handoff/runtime.spec.ts` — **69/69 passed** using this worktree's built data-schemas output. Covers authority denial, conflict, unknown write outcome, HTTP errors and real Mongo storage flow.
- Scoped Prettier and ESLint on modified source/tests — **passed**. `git diff --check` — **passed**.
- Full `tsc --noEmit --pretty false` is **not green**: data-schemas reports existing data-provider/message-history and duplicate MongoDB package type errors. The first API run exhausted Node's default 4 GB heap; `node --max-old-space-size=8192 ../../node_modules/typescript/bin/tsc --noEmit --pretty false` completed but reported numerous existing missing module, data-provider, schedule and tool type errors. This is not evidence of a clean typecheck. No compiler errors were observed in the changed handoff paths in the returned output, but the output was truncated and this observation cannot replace a clean typecheck.

## Blockers and next step

Integrate this commit only after comparing path overlap with other P3 batches. Build a separate authorized UI/API client batch and perform two-user live acceptance before claiming recipient change or P3 complete. A quality subagent was requested but could not start because the agent-thread limit was reached; local diff and focused test review were performed, but independent review is not claimed.
