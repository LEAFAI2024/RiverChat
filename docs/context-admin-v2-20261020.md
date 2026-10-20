# Context diagnostics v2 candidate receipt

## Status and ownership

Source-only candidate, not merged into the shared checkout, built, or deployed.
This window owns the prior sidecar and this mechanical replay. BB owns integration
and release. This candidate is separate from the chat-continuity image `131e2c`.
Memory remains research/proposal only.

- Base: `5c57734d7acb7356c3b6ff11d75ad711eae1c641`.
- Source commit: `225ff53825a97780f53ec6d99c3c37752a8b769e`.
- Complete source tree: `48c06c7e42476a1e0cb29176f068c83f601aed78`.
- Isolated branch: `codex/context-admin-v2`.
- Worktree: `C:/Users/LIN SHIH WEI/.codex/worktrees/context-admin-v2/LibreChat`.
- Existing external evidence root:
  `D:/LIN_RD/_tmp/LibreChat/context-20261020/admin-bb-merge`.
- Patch: `sidecar/backend/context-endpoint-v2.patch`, SHA-256
  `27216b03f222adb076ffad0502939fd2b432abd4b17fbfee10638aec19a62e32`.
- Manifest: `sidecar/backend/v2-manifest.json`.

The historical scoped tree `178b770f303e82ad3c76281e130a0ae3466503ea` is
not a complete application tree. The complete commit above replaces that ambiguity.
Do not copy mixed shared-checkout files or replace newer cost-usage routes wholesale.

## Exact source scope

Nine runtime/registration paths and three test paths, with no other source delta:

```text
api/server/experimental.js
api/server/index.js
api/server/routes/index.js
api/server/routes/admin/usage.js
packages/api/src/admin/diagnostics.ts
packages/api/src/admin/diagnostics.spec.ts
packages/api/src/admin/diagnostics.integration.spec.ts
packages/api/src/admin/index.ts
packages/data-schemas/src/methods/contextMetrics.ts
packages/data-schemas/src/methods/contextMetrics.spec.ts
packages/data-schemas/src/methods/index.ts
packages/data-schemas/src/schema/message.ts
```

This replay passed ordinary `git apply --check` and application, `git diff --check`,
and exact twelve-path verification. All twelve LF-normalized SHA-256 values and
staged Git blob IDs matched the original v2 manifest before the normal Git commit.
No source behavior or test assertion was changed during packaging.

## Existing test evidence, not a new execution

The existing final sidecar reports were reopened and checked: API handler/boundary
23 passed; real-Mongo query/validation 21 passed; zero failed or pending. These
44 tests were **not rerun** for this mechanical source commit. Their test-file
hashes equal the committed files. The original external launcher uses existing
host dependencies and a test-only singleton adapter; it is not a rebuilt package.

Reports below are relative to `sidecar/bounded-checks/` under the evidence root:

| File | SHA-256 |
| --- | --- |
| api-verified.json | 536b3db831d5816304f4ec61d91976a7448bf6c6cbb9338c564db887aa284e8f |
| api-verified.receipt.json | 591e65c75c4f8dc58452b7c010298f9b29053f3aaa7a9455744c3c2758c507f4 |
| api-verified.xml | 5865608e7db8bd9655dfa0beeb8663577976540dd0e319dc2028ed570a19f8f4 |
| schema-verified.json | 055b66c8b49b5031e83430564f56df997c303ac4ecde5436e039d65e6975dc8d |
| schema-verified.receipt.json | 14e46d7ac98006d30c21b8a4d2958bf0edd577c136bba52d75588288cffc6b23 |
| schema-verified.xml | cbc14b3d7cc504321a4bcaee4fb926aa5b60180ca5648c9750b4828e53918bb0 |

Host Node was v24.14.0; existing MongoDB 8.2.1 binary SHA-256 was
`ce3273d57cb0cbe61293ca7650b04f0ae4f9017532e083df97d722cbc905db19`.
The boundary suite supplies authenticated identity after authentication; it does
not prove JWT signature checking, normal login, or a compiled HTTP route.

## Contract and remaining release gates

The method uses canonical server-resolved tenant policy. Scoped reads cannot see
another tenant; non-strict absent scope reads only absent-tenant legacy records;
strict missing scope and SYSTEM are rejected. No synthetic tenant or new permission
system is introduced. Both ACCESS_ADMIN and READ_USAGE remain required. Invalid
persisted tool accounting fails with a safe HTTP 500 rather than a filtered 200.
Optional absent measurements are not presented as measured zeros. No message or
prompt text is projected by the endpoint.

The twenty-row limit is a recent diagnostic snapshot view, not a limit on stored
history, tool discovery, or work-data synchronization. Shared registration hunks
need review against the integration owner's current source; no whole-file overwrite.

Required before release: complete changed-workspace API/schema typechecks,
lint/static checks, data-schemas then API builds, compiled-route and JWT checks,
paired Admin UI/build provenance, permission/tenant regression and visible-browser
acceptance. None is claimed by this packaging receipt. No image was built here.

The new worktree has no node_modules or generated `.husky/_/pre-commit`; normal
Git commit therefore did not execute hooks. Hook configuration was not disabled
or overridden. This absence is not a static-check pass. No dependencies were
installed to package the existing source. Shared index and formal services were
not changed; no browser or test container was launched by this packaging step.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication, leaf-repo-governance, leaf-test-plan.
- Task/files: mechanical twelve-path replay plus this documentation-only receipt.
- Fabrication, fallback, silent errors, cosmetic failure wrapping: no new changes;
  v2 rejects corrupt counts instead of silently omitting them. No new business data.
- Required fields/source: existing validation preserved; manifest and source blobs
  matched; test provenance and incomplete checks remain explicitly distinguished.
- Fail closed: malformed accounting, invalid scope and missing capabilities reject;
  incomplete release evidence blocks promotion.
- Physical deletion: no user data/files deleted. Historical v1 is not the target.
- Inspection/search: complete patch, manifest, handler/query and middleware tests,
  canonical-policy evidence and test receipts inspected; twelve paths checked.
- Tests: existing 44 passes retained, not rerun. No full typecheck/build/live claim.
- Blocking issues/remaining risk: integration, complete checks and paired live
  acceptance above remain outstanding; shared source mixes unrelated work.
- Release decision: blocked; source candidate committed, not released.
