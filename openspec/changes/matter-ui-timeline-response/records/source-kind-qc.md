# Source-kind render crash — independent QC follow-up

Base: 3df967fd3729986e2c22859fb5f723e154d73ac3. Sole owner/tree/branch unchanged. Independent QC found that arbitrary sourceKinds strings such as toString, constructor and __proto__ passed the ordinary object's inherited-property `in` lookup. Their values do not contain a registered Icon, causing a render crash.

Minimal fix: use Object.hasOwn(source, kind) before reading a registered source entry. Only registered own keys select an icon; inherited or unrecognized names render the existing localized source-unavailable state. No source kind is guessed, dropped from storage, or remapped to a known source.

Product/test scope: client/src/components/Leaf/Matter.tsx and Matter.spec.tsx only. Three explicit inherited-name fixtures assert successful timeline rendering, unavailable source and no invented link.

Checks after final code edits:
- Focused native-config component suites: 2/2, 50/50 tests PASS, exit0. External task logs source-kind-qc-jest.log / guarded source-kind-qc.xml.
- Full owning client noEmit with same-source package artifacts and correct same-lock client-specific dependency resolution: exit0, zero diagnostics; source-kind-qc-client-noemit.log. Same compiler options, external incremental metadata only; no exclusions or borrowed workspace declarations added.
- Scoped ESLint, import check, Prettier, diff check and OpenSpec strict PASS. No source edits followed these checks.
- No provider/DB/container/production operation or dependency install. Existing synthetic preview still serves its prior visual bundle; this follow-up is source/test verified, not a newly rebuilt browser or deployment receipt.

## Code Integrity Compliance Report
Skill: code-integrity-no-fabrication, with existing scoped test/impact plan.
Task Summary: prevent unregistered inherited source names from selecting invalid React icons.
Files Changed: two paths above and this receipt.
Fabrication Risk Removed: unregistered inherited values cannot masquerade as registered source entries.
Hidden Fallback Removed: none; existing explicit unavailable state now handles all non-own source names truthfully.
Silent Error Handling Removed: no catch/suppression added; the invalid selection is rejected before render.
Cosmetic Reframing Removed: no false valid-source or successful-data label introduced.
Required Field Handling: valid registered own entry required before Icon/label use.
Source Evidence Handling: stored sourceKinds/schema remain unchanged; known direct source mappings preserved.
Fail-Closed Behavior: unknown/inherited kind renders unavailable, without fabricated source/link or render crash.
Physical Deletion Evidence: replaced the inherited-property `in` condition, leaving one own-key guard; no alternate old lookup.
Inspection Evidence: actual MatterSource mapping/guard/render and real component fixtures inspected, not file-name inference.
Search Evidence: exact `kind in source` runtime check removed; Object.hasOwn guard present; the three inherited-name tests cover the reported failure. Remaining data/source behavior unchanged.
Tests Added / Updated: toString, constructor, __proto__ regressions; all existing47 cases still pass.
Blocking Issues: no local code/check blocker. New exact-head independent QC and BB2 controlled integration/release remain separate gates.
Remaining Risks: existing hydration/source-open/server-latency limits from visual receipt unchanged. No new production/browser acceptance claim.
Release Decision: local verification PASS; hand off new exact commit to K/BB2, not 3df967 as the final release head.
