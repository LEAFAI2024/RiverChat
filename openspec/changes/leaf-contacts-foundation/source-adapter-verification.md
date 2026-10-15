# Contacts PMS and Wiki source adapter verification

Recorded 8 October 2026 (Asia/Singapore). Scope: source adapters, not activated Contacts UI or a completed community directory.

## Verified sources and implementation

- Live Group 764 PMS `get_users_by_group` returns a JSON array of 22 role-linked users. Observed fields: numeric `id_user`, `legalname`, `email`, nullable `phonenumber`, and roles with `id_role`/`role_name`. Five records have no phone. This is not proof of all registered residents.
- Live scoped Wiki `sop_list_tree`, `path: User_Profile`, discovers 695 canonical file paths without a 100-file cap. An earlier unscoped root request exceeded the existing 1 MiB client bound; scoped discovery succeeds. No API change is requested for that failure.
- Exact discovered `User_Profile/user-1.md` contains explicit Group ID 764/User ID 1; 438 UTF-8 bytes, SHA-1 `ee7b91c08c7c3549873026c32ec4bdddba34ad89`. This sample is not the logged-in user's identity.
- New `community.ts` validates the observed PMS format and retains bounded coverage. New `discovery.ts` binds canonical paths to one Group/run. New `profiles.ts` verifies source success, exact path, unchanged raw/data, bytes/hash and explicit body identity before returning a Wiki reference. Shared DTOs are in `communitycontacts.ts`.
- No name/phone guessing, cross-source merge, invented roles or new access-right system. Each production caller must use the existing native/source authorization port.

## Verification plan

Acceptance: validate observed formats; reject missing/ambiguous IDs, foreign Groups/runs, path traversal, duplicate identities, invalid source flags and content receipts. Exercise optional phone absence, large directory discovery, revoked source access and bounded depth/bytes. Run three focused suites serially with Node heap 2048 MiB, no coverage/cache/JUnit; scoped TSC and seven-file ESLint. Independent reviewer owns a separate report. A failing invariant blocks adapter acceptance.

Live replay: user-provided Wiki MCP credential, read-only Group 764 discovery/exact sample read; PMS existing community client read; run the actual new parsers on responses in memory. Print only counts, source identities and receipt metadata. Do not persist raw profiles, contacts or credentials. Do not change shared service pins/builds/browser while the deployment owner is testing.

## Execution and failures retained

1. Initial unit loading failed because a Zod refinement was followed by `.min()`. Reordered validation; initial 130 PASS did not constitute a full suite pass.
2. First complete focused run: 177 tests PASS. Initial lint found control-character regex and formatting errors; scoped TSC found an unused expected-error annotation. Repaired and reran, not hidden as green initial results.
3. Independent QA confirmed two additional P2 defects despite 177 PASS: code fences/HTML comments could supply apparent body identity; profile timestamps accepted formats rejected by the discovery ledger.
4. Repair: constrain the observed identity header to a flat unindented metadata list/blank lines; reject comment delimiters and arbitrary Markdown there. Require canonical UTC ISO timestamps with exactly three fractional digits and round-trip calendar validation. Added five context and five timestamp regression cases. Normal section body remains unchanged.
5. Post-repair scoped TSC PASS; seven-file ESLint with zero warnings PASS. Independent reviewer reran three exact suites: **187 PASS (68/62/57)**, plus original five identity and six timestamp probes. Seven frozen file hashes matched before/after. F1/F2 closed; source-adapter review PASS. Full disposition is recorded in `source-adapter-review.md`; this is not deployment acceptance.
6. Actual parser replay PASS at `2026-10-07T17:50:13.523Z` / `.803Z` (8 October Singapore): reader discovers 695 paths and verifies the exact 438-byte sample; existing `LeafCommunityReadClient` plus new PMS parser returns 22 users, five without phone, `bounded_source_response`, request limit 200. Temporary probe initially used a nonexistent local tool alias and failed `COMMUNITY_TOOL_NOT_ALLOWED`; corrected to the actual `leaf_get_group_users` definition and reran successfully. No source failure was disguised as empty results.

## Remaining work and release boundary

These adapters are not yet mounted into Contacts HTTP/persistence/UI. Resident house/unit membership, verified community relationship persistence, actual logged-in user permission acceptance, deployed browser refresh/account-switch tests and <=500 ms feedback measurements remain unfinished. Google remains later scope. Do not add these tests to the previous 718 as a single joint release result. No services restarted, runtime pins changed, remote writes performed, browser processes launched, staging or commits made.

## Code integrity compliance

Skills: code-integrity-no-fabrication, leaf-repo-governance, leaf-test-plan. Files changed: the three adapters/specs, shared communitycontacts DTO, this evidence/checklist and local read-only replay tooling; review report is reviewer-owned. Fabrication risk removed: example/comment identity acceptance. Hidden fallback removed: none introduced; source failures throw. Silent error handling removed: failures retained above. Cosmetic reframing: unit/source success explicitly separated from deployment. Required fields: IDs, canonical timestamps, source success and exact receipt enforced; optional contacts remain absent. Source evidence: live metadata only, no PII body copied. Fail closed: ambiguous/foreign identity, bad paths/receipts/source denials fail. Physical deletion: none. Inspection/search: scoped adapter/spec source, observed payload fields and existing community tool definition. Tests added: ten regressions; independent final counts/disposition in separate report. Blocking issues: HTTP/persistence/UI and live permission/browser acceptance remain release gates. Remaining risks: bounded PMS users are not complete residents; Wiki discovery is not authorization or freshness proof. Release decision: source work only; no whole-feature or runtime acceptance claim.
