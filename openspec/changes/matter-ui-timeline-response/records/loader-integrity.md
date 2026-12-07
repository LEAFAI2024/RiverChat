# Loader code integrity and verification

Owner: matter_ui_speed; source base 3e70cbc90b0af53104324d13ef3eeaa53df0f585; sole UI branch codex/matter-ui-timeline-20261207. K explicitly released this loading batch after BB2 found no ready prior title-first candidate. This is independent of visual redesign.

## Changed behavior and paths
`client/src/components/Leaf/Matter.tsx`: select current authorized list metadata as heading shell immediately, while full detail still loads independently; validate same selected ID/scope, clear shell on error, focus heading once per selection and return focus to preserved row. No cache duration/query/polling/server/authorization changes.
`client/src/components/Leaf/MatterPage.spec.tsx`: add delayed promise, out-of-order detail, project/account/session change and denied detail fixtures. All values are labelled synthetic test data; no provider/real service.

## Evidence
- Focused client Jest: 2 suites, 42/42 tests PASS after scoped formatting. Logs/JUnit: D:/worktrees/XYZ/envs/matter-ui-timeline-20261207/loader-jest.log and loader.xml. Test config extends this candidate's native client config with same-lock immutable external tools; mock module targets use this candidate source because no built package exists. This is component testing, not a production bundle check.
- Focused production source noEmit: exit 0/zero diagnostics. `loader-source-noemit.json` extends client compiler options and resolves the actual candidate Button implementation plus actual shared cn utility, localize/date source; no fake declarations or borrowed workspace dist. This checks this presentation change only.
- Full owning client noEmit: exit 2, 3852 diagnostics, predominantly missing candidate workspace dist/types. Changed presentation file reports missing @librechat/client; test import reports missing data-provider. Not green, not excused as zero changed errors. Correction after broader workspace inventory: the initial check looked only in root node_modules. tsdown 0.22.2 exists in workspace-specific same-lock dependencies and in the anchor lock; candidate-only provider/client/chat builds subsequently succeeded. No install or shared output was used. See the visual closeout for final full owning type result. Exact log client-noemit.log retained.
- Direct scoped ESLint exit 0; scoped import sorter/check pass; Prettier write/check pass; strict OpenSpec pass; diff check pass.
- No Lighthouse run: this changes Matter presentation only, not auth/startup/file/message loading. No browser was launched; no click/network latency or backend speed improvement claimed. Delayed promise proves heading-before-data, not real server timing.

## Code Integrity Compliance Report
Skill: code-integrity-no-fabrication, leaf-test-plan, leaf-change-impact-map.
Task summary: display source-backed authorized navigation metadata immediately without pretending full detail loaded.
Fabrication risk removed: no synthetic detail record, inferred content, invented date or seeded fake success.
Hidden fallback removed: no new fallback; list metadata shell is explicitly authorized by Lin/K, limited to current scope/selection and visibly coexists with loading/error. It does not stand in for detail content.
Silent errors/cosmetic reframing: unchanged existing error/retry UI remains; no exception suppression added.
Required fields/source evidence: current selected ID/scope and ready authorized list/detail required for shell; error suppresses it.
Fail-closed: denial/session/scope changes clear private heading/detail; tests cover all.
Physical deletion: original delayed-only header location removed, replaced by one heading outside detail-content gate; no dead alternate header.
Inspection: MatterWorkspace selection/focus/detail render; MatterPage scope keys/query/denial invalidation; source DTO/router/candidate projection inspected during Propose.
Search: catch/fallback/previous/cached/placeholder/default/unknown/return-null in changed component/test; remaining matches are existing form/page failure handling, synthetic mocks and explicit unknown-capture tests, not new successful fallback.
Tests: delayed resolve, selected-heading focus, list scroll/back, earlier late response, project/account/session isolation, denial clearing plus all prior 36 tests.
Blocking issues: full owning typecheck lacks same-source dependency declarations; independent QC and BB2 integration/build safety pending.
Remaining risks: network/data-ready latency unchanged; AI projected fallback timeline remains empty; no deployment/visual acceptance.
Release decision: component and focused source checks PASS; formal release blocked until K/BB2 assesses/resolves full workspace type/build environment. Commit is reviewable code, not deployment approval.

Final gate addendum: workspace-specific same-lock tools and correct client dependency precedence resolved all owning client diagnostics. Exact 235a product source noEmit exit0/zero diagnostics, log loader-235a-client-noemit.log. MUI-FOCUS-01 corrected in235a with43/43 component tests. Prior environment-failure records above are historical; local source/type verification now PASS, with independent QC/integration/release owned by K/BB2.
