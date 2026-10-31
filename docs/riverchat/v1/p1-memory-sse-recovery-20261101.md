# Memory SSE draft recovery — 2026-11-01

## Scope

This is an independent recovery branch, `codex/memory-sse-recovery-20261101`, based on `ff01c08379026020fecee22c5f60e561e198b999`. It contains only the Memory SSE projection invalidation change and its focused tests. The legacy edit-session preservation fix is being developed in a separate branch and must be validated together with this branch before delivery.

## Change

After a successful Memory update/delete event, reset the exact Memories query so the next authorized fetch replaces the stale projection. Do not reset after a failed write event. The list exposes read failure and retry instead of presenting an empty state. Draft continuity across the resulting refetch relies on the separately developed stable edit session; the combined behavior is not considered verified until both batches run together.

The unused client-side `handleMemoryArtifact` projection helper has been physically removed. SSE write events now invalidate the server projection rather than synthesizing a client-side record. The previously described `reauthorize.ts` helper is not present in this branch's tracked source and was not removed by this change. No private Memory integration is enabled by this change.

## Verification status — 2026-11-01

- Installed this worktree's dependencies from the repository lockfile with `npm ci --include=dev --ignore-scripts --no-audit --no-fund` (2,929 packages); no dependencies were borrowed from another worktree.
- Built workspace dependencies in this worktree with `npm run build:data-provider`,
  `npm run build:client-package`, and `npm run build:chat`; all passed.
- `npm exec -- jest --runInBand --coverage=false --runTestsByPath src/hooks/SSE/__tests__/memoryProjection.spec.tsx src/components/SidePanel/Memories/__tests__/MemoryList.spec.tsx` from `client`: **2 suites, 6/6 tests passed**. The MemoryList test confirms a read failure renders a retry action and invokes the supplied retry callback. Expected simulated network failure is logged by the SSE test.
- `npm run typecheck` from `client`: exited **0**. The repository script used `tsc --noEmit` because Bun was unavailable.
- `git diff --check` and the focused Prettier check passed.
- Combined SSE event plus edit-dialog draft recovery: not yet run; requires the separately reviewed edit change.
- Real API authorization, live SSE, browser flow, and production data: not tested.

## Next steps

1. Cherry-pick the exact, separately reviewed legacy edit commit into this branch only for combined verification.
3. Run the panel and SSE tests together, then record the result and remove the verification-only cherry-pick before making the SSE-only commit.
4. Submit the distinct SSE and edit commits to BB with exact test evidence. Keep private Memory disabled until its independent authorization and revocation requirements pass.
