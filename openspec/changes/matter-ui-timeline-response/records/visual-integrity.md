# Code Integrity Compliance Report — Matter UI

Skill: code-integrity-no-fabrication; leaf-test-plan; leaf-change-impact-map. Visual/accessibility guidance: frontend-skill and saved Modern Web Guidance accessibility guide.

Task Summary: redesigned Matter list/detail and one continuous single-column timeline, retaining immediate authorized navigation and corrected error focus. Existing scope/query/access protections remain.

Files Changed: client/src/components/Leaf/Matter.tsx, MatterPage.tsx, Matter.spec.tsx, MatterPage.spec.tsx, client/src/locales/en/translation.json; this change's tasks/verification and integrity receipts. No backend/schema/prompt/model-facing descriptions modified.

Fabrication Risk Removed: no intentSummary presented as verified factual summary; no timestamp fabricated from request/render time; no guessed source icons/Task/WO/event links; no fake empty/success response. AI candidate fallback remains honestly empty.

Hidden Fallback Removed: none introduced. Loading shell uses only current authorized selected list metadata under Lin/K authorization, never a fake complete detail; error and scope/session/account invalidation suppress private heading. Existing cache timings and polling untouched.

Silent Error Handling Removed: no new suppressed errors. Loading/error/retry/empty states remain distinct. QC focus fix moves focus to the actual error region while removing denied heading.

Cosmetic Reframing Removed: missing event content says unavailable; unconnected source opening says unconnected; synthetic preview prominently labelled and not presented as real customer data or full app deployment.

Required Field Handling: same scope/selected ID ready detail required to show content; current authorized list required for shell; invalid event time displays localized unavailable, never current time. Source locator shape checked by actual property presence because historical conversation locators and stored message-pair locators differ.

Source Evidence Handling: createdAt/updatedAt/sourceOccurredAt and actual event locators are passed through. Kinds map only registered explicit source names to icon+text; unknown kind is unavailable, never inferred from text. Evidence actions are per-event host-supplied references and require an available state plus real callback; recorded locator metadata alone never creates a link.

Fail-Closed Behavior: 403/session/account/project transitions clear private shell; late old selection cannot replace current detail. General503 preserves only the existing authorized hidden list for Back and removes failed detail shell. Tests prove focused error/retry without retaining denied text.

Physical Deletion Evidence: removed separate Intent/AI/manual source/score/large Evidence render blocks and repeated empty Summary panels from detail, not their stored fields/parser. No parallel hidden alternate detail renderer remains. Event-local available Evidence is retained through one disclosure path.

Inspection Evidence: MatterWorkspace selection/focus/list/detail/timeline/evidence rendering; MatterPage query keys, denial invalidation and mapping; data-provider locator union and date fields; Host http/candidate projection source at anchor3e70. No customer raw content or private images copied to artifacts.

Search Evidence: intentSummary/metaScore/importanceScore/aiIntent/genericIntent/catch/fallback/Date/sourceCreatedAt/sourceLocators checked in touched component. Remaining Intent/score matches are unchanged data contracts/manual input and existing list Importance sorting/display; timeline/detail diagnostics are removed. Existing form/page catches visibly report failure. SourceCreatedAt narrowing and no guessed link checked by new tests. No runtime mock or synthetic fixtures added to product paths.

Tests Added / Updated: 47/47 component tests PASS, including rail semantics, true source vs recorded time, unknown source, invalid time, both locator shapes, source disclosure, pending/no-handler Evidence disabled, authorized callback, empty panels omitted, delayed title, Back focus/scroll, race, account/session/project isolation,403/503 error focus. Existing UI assertions changed to assert requested hidden Intent behavior rather than deleting failure coverage.

Verification: full owning client noEmit exit0/zero diagnostics after same-source package builds and correct same-lock client dependency resolution; focused actual-source noEmit0; scoped ESLint/import/Prettier/diff and OpenSpec strict PASS. Preview Vite build PASS (existing bundle-size/plugin-timing notices; no suppression). Source/mock mappers are component-test setup, not a full application build. Candidate package build configs/outDirs were asserted in canonical tree before clean; no shared output changed.

Blocking Issues: none for this local code handoff. Exact-head independent QC and BB2 integration/build/runtime acceptance are separate pending gates.

Remaining Risks: no verified server speedup, real authenticated smoke or production deployment; candidate fallback timeline/source content limitations unchanged. Narrow screenshot/390px and screen-reader/device audit not completed. Preview uses actual component with declared synthetic fixtures and no backend, not a production acceptance receipt.

Release Decision: local source/verification PASS; hand off exact commit to K for independent QC and BB2 controlled release. No claim of deployment, source hydration or business correctness beyond this UI scope.
