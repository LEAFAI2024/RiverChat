# P3 pending handoff instruction intervention — 2026-10-22

This is a separate delivery batch under `RC-V1-BUILD-001`, not a replacement proposal. It follows the sent-handoff list and cancellation batch at `9581254d202597e9e61151a1fd40ec5f785a8955`.

## Scope

- The sender may read a limited detail projection for an authorized Work Order handoff and revise its instruction only while the handoff is pending. The sender, Agent, Group and Work Order are reauthorized at read/write time. The source Work Order version must still match. The storage update compares tenant, sender, handoff ID, revision and pending status atomically, so a concurrent recipient claim, cancellation or revision wins at most once.
- The Work Orders sender queue exposes an explicit edit action. It loads detail on demand and keeps a locally edited instruction mounted while the sender list revalidates. A missing/uncertain update never appears as success. The user must refresh and explicitly save again; the latest saved instruction is shown beside the proposed edit. No external message is sent.
- Detail and revision responses project only sender-facing fields; recipient draft/result/waiting references remain absent.

## Files changed

`packages/data-schemas/src/methods/handoff.ts`, `packages/data-schemas/src/methods/handoff.spec.ts`, `packages/api/src/leaf/handoff/{service,http}.ts`, their `.spec.ts` files, `packages/data-provider/src/{leaf,keys,api-endpoints,data-service}.ts`, `packages/data-provider/src/handoffDetail.spec.ts`, `client/src/data-provider/Leaf/{sentInstruction.ts,sentInstruction.spec.tsx}`, `client/src/components/Leaf/WorkOrders/{SentHandoffs.tsx,SentInstruction.tsx}`, their component tests, and `client/src/locales/en/translation.json`.

## Verification so far

- Data-schemas focused Mongo Memory Server Jest: **18/18 passed**.
- API handoff service and HTTP Jest: **36/36 passed**.
- Client hooks and component Jest: **11/11 passed**, including switching between two pending handoffs without leaking the first editor draft.
- Data-provider endpoint Jest: **2/2 passed**; its `tsc --noEmit`: **passed**.
- Local direct data-schemas, data-provider, client primitives and API `tsdown` builds passed, including API declaration generation after the source projection adjustment.
- Full API `tsc --noEmit` initially exhausted a 4 GB Node heap; an 8 GB rerun completed with broad errors outside this slice. Full data-schemas `tsc` failed on broad dependency/provider diagnostics. Full client `tsc` failed on broad errors, including stale declarations resolved from the primary checkout. A temporary local typecheck config pointed to this worktree's freshly built data-provider declarations: **0 diagnostics in changed client paths**, 29 diagnostics elsewhere, exit 2. The temporary config was removed after the check. No full-workspace typecheck pass is claimed.
- Two read-only quality-subagent passes found four issues: sender response overexposure, missing source-version check, lost editor draft on list refetch, and draft carry-over when switching handoffs. All four were corrected, with focused tests rerun. The sender cancellation response was also narrowed to exclude recipient references.
- Scoped ESLint, Prettier, import sorting and `git diff --check` passed after these corrections.
- `npm run static-checks -- --against origin/dev` completed with exit **1** and reported ESLint, Prettier, import-sorting and design-suppression violations in other project areas (1,357 files in the comparison). It is not a pass for the whole repository; scoped checks for this batch passed.

## Remaining gates

Final focused Jest rerun after import sorting: data-schemas **18/18**, API **36/36**, data-provider **2/2**, client **11/11** passed. Scoped `node node_modules/prettier/bin/prettier.cjs --check <changed files>`, `node node_modules/eslint/bin/eslint.js <changed TS/TSX files>` and `git diff --check` passed. Complete final diff review, then commit and hand the SHA to BB for integration. This batch does **not** implement changing recipients or pausing running work. P3 A→B live acceptance, real multi-user authorization, external send receipt, and formal deployment are not claimed. `leafHandoff` remains capability-gated. No browser or live customer operation was launched in this batch.

## Reproduction commands

Run each Jest command from the named workspace (using the existing guarded Jest configuration):

- `packages/data-schemas`: `node ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --silent --runTestsByPath src/methods/handoff.spec.ts`
- `packages/api`: `node ../../node_modules/jest/bin/jest.js --config jest.config.mjs --runInBand --coverage=false --silent --runTestsByPath src/leaf/handoff/service.spec.ts src/leaf/handoff/http.spec.ts`
- `packages/data-provider`: `node ../../node_modules/jest/bin/jest.js --config jest.config.js --runInBand --coverage=false --silent --runTestsByPath src/handoffDetail.spec.ts`
- `client`: `node ../node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --coverage=false --silent --runTestsByPath src/components/Leaf/WorkOrders/__tests__/SentInstruction.test.tsx src/components/Leaf/WorkOrders/__tests__/SentHandoffs.test.tsx src/data-provider/Leaf/sentInstruction.spec.tsx`

Other checks: `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` in `packages/data-provider` passed. `npm run static-checks -- --against origin/dev` from the repository root failed as described above. The full API check was rerun with `node --max-old-space-size=8192 ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`; it did not pass. The local client changed-path diagnostic check used an uncommitted temporary tsconfig mapping this worktree's freshly built data-provider declarations and was removed afterward.
