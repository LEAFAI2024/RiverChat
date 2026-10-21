# P3 durable supervisor draft — delivery record

## Scope

This independent batch adds a tenant- and recipient-scoped MongoDB work-product record for a claimed Work Order handoff. It is storage only. The existing recipient authorization service must still verify the live LEAF identity, Group, Work Order and source version before calling `saveWorkHandoffDraft`; no route, agent, notification, approval or external-send path is connected here. A saved draft is not an approval, delivered message or completed Work Order.

Changed paths: `packages/data-schemas/src/types/handoffDraft.ts`, `src/schema/handoffDraft.ts`, `src/models/handoffDraft.ts`, `src/methods/handoffDraft.ts`, `src/methods/handoffDraft.spec.ts`, the model/method/type registration indexes, `src/methods/createMethods.registration.spec.ts`, and the existing handoff type/schema/method for `lastDraftId` and completion fencing.

## Contract and safety

- A new draft requires a syntactically valid tenant-scoped recipient, UUID draft/handoff/claim IDs, non-empty content, and an unexpired running claim at the supplied revision. The stored Group, Work Order and source version come from the existing handoff; the caller cannot invent or override them.
- The draft is first inserted as `committed: false`. A conditional update on the same handoff/claim/revision/lease sets its `lastDraftId`. If that fence fails, the provisional draft is removed and the write fails. A verifier accepts only a committed draft whose exact tenant, recipient, handoff, Group, Work Order, source version and ID match the handoff's current `lastDraftId`.
- An exact retry of an already committed draft may return the saved record after cancellation or expiry; it never creates a new draft. An unconfirmed provisional draft may resume through the same live claim; one whose `lastDraftId` was already fenced may be finalized after an interrupted response. Reusing an ID with different content or context fails.
- The record is immutable by API contract: there is no content update method. A later draft supersedes the previous `lastDraftId`; the earlier draft stays in storage but no longer verifies as the current result. No external effects are triggered.
- The claim-marker update is the save's ordering point. Cancellation after that point does not erase the saved work product, but `verifyWorkHandoffDraft` requires the handoff still to be running, and the completion service performs its own current-claim CAS. A successful save means durable work product, not completion or a promise that a later revision cannot supersede it.
- A completion transition carrying `draft:<id>` now matches `lastDraftId` in its MongoDB compare-and-swap. This closes the interval in which a newer draft could replace the verified draft before completion. Other result-reference schemes keep their existing contract and still depend on the caller's result verifier.

## Verification plan and evidence

Required focused checks: real `mongodb-memory-server` insertion, exact retry, changed-content conflict, cancellation interleaved before and after the claim fence, new write denied after cancellation, cross-tenant/user/group/source/ref denial, latest-draft-only verification and completion-CAS comparison, method registration, scoped formatting/lint/import sorting, and data-schemas typecheck. Mocked LEAF Access Right or source reads do not establish full P3 authorization.

Focused Jest command from the worktree root: `node node_modules/jest/bin/jest.js --config packages/data-schemas/jest.config.mjs --rootDir packages/data-schemas --runInBand --coverage=false --silent --runTestsByPath packages/data-schemas/src/methods/handoff.spec.ts packages/data-schemas/src/methods/handoffDraft.spec.ts packages/data-schemas/src/methods/createMethods.registration.spec.ts` with guarded JUnit output under `D:\LIN_RD\_tmp\LibreChat`.

Result after the completion-CAS edit: **23/23 passed** across the three focused suites. Direct `node ../../node_modules/tsdown/dist/run.mjs` from `packages/data-schemas` built CJS, ESM and declarations successfully after making the public draft input type explicit; this is a build, not a workspace-wide typecheck. Data-schemas `tsc --noEmit` with an 8 GiB heap **failed** in unrelated paths using borrowed installed dependencies; the final filtered diagnostic run reported **zero** errors under changed draft/handoff/model/registration paths. Scoped Prettier, import sorting, ESLint and `git diff --check` passed after the last code edit. The subagent inspected the final completion CAS and found no confirmed new storage blocker; it did not run tests.

`npm run static-checks -- --against origin/dev` was attempted and **failed**. The borrowed dependency layout lacks `rimraf` for the client-primitives build; the broad candidate comparison also reports unrelated formatting and import-sort failures. This does not turn scoped checks or the build into a global pass.

## Remaining gates

This batch does not complete P3. Runtime recipient authority must be connected to this store and `WorkHandoffService.complete`; supervisor review, user intervention, approval, external delivery, receipt and end-to-end cross-user authorization remain separate. `npm run lighthouse` is not run because the interactive task forbids headless/hidden browser launch without prior explicit approval. No production data or service was changed.
