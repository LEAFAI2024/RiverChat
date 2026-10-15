# Contacts source adapter independent review

Review date: 2026-10-07. Status: independent source review and frozen-source verification complete; 3 suites / 177 tests passed; two confirmed adapter findings remain.

## Scope and execution boundary

Reviewed only `packages/api/src/leaf/contacts/{community,discovery,profiles}.ts`, their three adjacent specs, and `packages/data-provider/src/communitycontacts.ts`. Read AGENTS.md, CLAUDE.md, code-integrity-no-fabrication/SKILL.md and leaf-test-plan/SKILL.md completely. No implementation or spec edits. This report is the only file created by this reviewer.

The parent changed files during initial inspection, then supplied an explicit seven-file freeze. Re-read the frozen discovery implementation/spec and latest profiles implementation/spec. The earlier recursive Zod tree schema is no longer present. Do not treat that earlier recursion hazard or the resolved `text.min` load error as outstanding findings.

After the freeze, ran only the three exact source specs and in-memory synthetic probes. The existing Jest configuration and File-polyfill setup were inspected solely to configure the authorized test run and exclude shared JUnit output; no tooling files were edited. No formatter, build, service/runtime operation, DB, browser, network, credential or other-chat operation was performed. Tests/probes ran serially with a 2 GiB Node heap. Seven source/spec/type hashes before and after execution match exactly (see below).

## Evidence supplied by the task

These are parent/user-provided live observations, not independently replayed receipts:

- Group 764 `get_users_by_group`: 22 rows in a JSON array; numeric `id_user`; string `legalname` and `email`; string or null `phonenumber`; roles with numeric `id_role` and string `role_name`.
- Scoped `sop_list_tree` at `User_Profile`: 192188 bytes, 695 files, one directory; `ok: true`, `status: 200`, `group_id: 764`, `path: User_Profile`; root directory has `name` and `relative` equal to `User_Profile` and a `children` array.
- Exact `user-1.md` read: first heading `# User Profile`, explicit `- Group ID: 764` and `- User ID: 1`; successful payload, exact path, `used_fallback: false`, `data` equals `raw`, 438 bytes, matching SHA-1, `is_empty: false`, `parse_error: null`, `kind: md`.
- Unscoped root listing exceeds 1 MiB. This is not evidence of a missing colleague API; the reader already requests the scoped directory.
- These adapters are not HTTP-wired/deployed. There is no resident-house membership adapter in this scope.

No real contact names, email addresses, phone numbers or profile body were copied into this report. Examples below are synthetic.

## Confirmed source findings

### F1 [P2] Fenced example text can satisfy profile body identity

Location: `profiles.ts:149-169` in the snapshot below.

`verifyContactProfile` collects every line before the next ATX heading, then searches for lines beginning with `- Group ID:` and `- User ID:`. It does not track Markdown fences or comments. The following body has no actual identity list; the two matching lines are code-block text:

~~~~markdown
# User Profile

```text
- Group ID: 764
- User ID: 1
```
~~~~

With the existing successful envelope shape and SHA-1/byte count calculated from this exact body, each current body-identity predicate is satisfied for expected Group 764/User 1. The result is labelled as a verified user profile. A post-freeze probe using the actual parser confirmed acceptance of both this fenced body and an HTML-comment-only identity body. These are synthetic acceptance defects, not claims that the observed live file has this defect or that a deployed disclosure occurred.

Probe control results: plain observed header shape accepted; missing User ID rejected as `WIKI_PROFILE_IDENTITY_INVALID`; mismatched User ID rejected as `WIKI_PROFILE_IDENTITY_MISMATCH`. Both defective contexts return successfully despite having no real identity list.

Disposition: implementation owner should constrain the recognized header format or exclude code/comment contexts before binding identity. Keep failure closed. Required verification: retain acceptance of the observed plain header, reject fence/comment-only identities, and reject a valid-looking example with no real header identity. The existing malformed/missing/duplicate/mismatched-ID tests do not cover these contexts. No implementation edits made here.

### F2 [P2] Profile timestamp validation differs from its mandatory ledger

Locations: `profiles.ts:20,201-209`; `discovery.ts:91-97`; `community.ts:11-18`.

The profile envelope declares `z.string().datetime()`, while the discovery ledger requires exactly `YYYY-MM-DDTHH:mm:ss.SSSZ`, a finite parse, and a matching ISO round trip. The decoder passes its timestamp unchanged into the ledger. The discovery spec explicitly requires rejection of `2026-10-07T02:00:00Z`; profile tests use only the three-millisecond form. The declared validation contracts are therefore inconsistent, including between profile reads and discovery ingestion.

Actual post-freeze synthetic probe results:

| sourceReadAt | Tree decoder | Profile verifier | Ledger | Reader discovery |
| --- | --- | --- | --- | --- |
| 2026-10-07T15:40:20Z | accepted | accepted | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID |
| 2026-10-07T15:40:20.0Z | accepted | accepted | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID |
| 2026-10-07T15:40:20.000Z | accepted | accepted | accepted | accepted |
| 2026-10-07T15:40:20.0000Z | accepted | accepted | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID |
| 2026-02-30T15:40:20.000Z | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |
| 2026-10-07T23:40:20.000+08:00 | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |

Disposition: implementation owner should use one explicit timestamp contract for these envelopes and the ledger. The defect is decoder/verifier acceptance of timestamps rejected later by the reader's mandatory ledger. No claim is made that the supplied live observation contained a noncanonical timestamp; a caller consistently producing ISO strings with three fraction digits does not trigger this defect. The calendar/offset cases fail closed in the actual frozen parser.

## Checks with no confirmed defect in the inspected path

- PMS schema matches the supplied row format, including explicit null phone. Missing/blank optional contact strings are omitted rather than replaced. Numeric safe positive identities are validated, and duplicate user IDs and per-user role IDs fail. Same-name users remain distinct.
- PMS group binding comes from the already-authorized caller's envelope and the expected selected Group. The native array does not independently echo group ownership per row. This adapter does not manufacture that proof; source invocation authority remains a caller obligation.
- Coverage stays `bounded_source_response`, with the source read time and request limit retained. The 22 returned PMS users and 695 scoped Wiki files do not establish a full directory or 695 current Group members. No joining or resident-house inference occurs here.
- Profile identity uses explicit body fields, validates canonical numeric expected IDs and rejects duplicate/conflicting header IDs. It does not derive user identity from a filename. F1 concerns the context of those body fields.
- Profile data/raw equality, exact path, actual UTF-8 bytes, SHA-1, no fallback, nonempty receipt, parse status and Markdown kind are validated. SHA-1 proves agreement with the supplied receipt, not external authenticity or authorization.
- Tree validation checks the source success status, numeric group, scoped path, root relative path, parent/child relative relationship, duplicate nodes, counts, name controls/whitespace/dot segments, node bound and depth bound. The latest shallow node schema validates each child before a depth-bounded visit rather than recursively validating the entire tree first. Raw JSON is byte-bounded before decoding; the visit limit applies to semantic tree depth, not an assertion that every unrelated JSON field has a depth cap.
- The discovery ledger requires exact paths, Group and run match, segment-aware/case-sensitive prefix boundaries, canonical paths and atomic ingestion. It copies/fixes provenance and bounds bytes, metadata, number of paths and number of listings. Failed ingestion does not retain new paths.
- The ledger accumulates historical run-local navigation evidence and preserves first discovery timestamps. It is not a permission ledger, source content cache or membership lease. `read()` invokes the caller-supplied native/source authorization port on every source read; rejection is propagated. Existing specs cover denial before discovery and after discovery, but use synthetic ports rather than real native policy integration.
- No scoped source logs, persistent caches, credentials or runtime writes were found. Returning contact fields and the unchanged profile body is the intended output of an already-authorized source adapter. A deployed PII disclosure cannot be established from these unwired adapters; downstream response/auth policy is outside this review.
- Tree `modified_at`/size extras are not carried as profile provenance; read references retain read time, exact path, actual bytes and hash. Read time must not be described as a file modification time or a freshness lease.

## Verification plan and completed evidence

Success criteria: all three source adapter specs pass on unchanged frozen files; F1 and F2 receive explicit dispositions backed by the focused cases above; source and authority claims remain bounded to the evidence.

Required unit suite: exact `community.spec.ts`, `discovery.spec.ts`, `profiles.spec.ts` only, serial execution with a 2 GiB Node heap, no coverage, no Jest cache, and no JUnit results processor. Completed with **3 suites / 177 tests passed**, zero failed or pending, no snapshots, exit code 0, Jest time 1.139 seconds:

| Suite | Passed |
| --- | ---: |
| community.spec.ts | 68 |
| discovery.spec.ts | 62 |
| profiles.spec.ts | 47 |

The parent's independently supplied 177 PASS is corroborating evidence, not additional tests. Previous 718 tests are not counted here. Synthetic probes are reported separately and do not increase this Jest total. No PostgreSQL suite, global build or frontend build was run. Parent-reported scoped TSC, seven-file ESLint and formatting PASS were not re-executed by this reviewer.

The runner imported `packages/api/jest.config.mjs`, copied it in memory, set `rootDir` to the API workspace, `collectCoverage: false`, `cache: false` and default console reporters, deleted `testResultsProcessor` and `maxWorkers`, then called `require('jest').runCLI` with `runInBand: true`, `runTestsByPath: true`, `coverage: false`, `cache: false` and only the above three paths. Node was launched with `--max-old-space-size=2048`. No configuration/spec changes or JUnit processor output were requested.

Focused probes loaded the actual source via an in-memory `.ts` Babel hook with `babelrc: false`, `configFile: false`, preset-env for the current Node and preset-typescript. There was no generated source/spec file, build or disk Babel cache. Receipt helpers used real Buffer byte counts and `createHash('sha1')`; the source port was explicitly synthetic. Five identity-context cases and six timestamp cases produced F1/F2 and the failure controls above; probe process exited 0. Exit 0 signifies probe execution, not correctness of the observed defective acceptances.

Regression checks: observed 695-file tree and explicit body identities; null phone; Group/run changes; prefix/traversal/duplicates; exact content/hash/bytes; failure propagation after permission revocation; tree depth and byte bounds. Post-freeze synthetic probes may be supplied inline without adding or modifying specs. Any unexpected filesystem/network/DB/runtime dependency is a stop condition.

Integration/manual acceptance: existing native/source authorization, live receipt replay and HTTP deployment acceptance require a separate authorized integration step. They are not claimed by this unit suite and are outside this task's prohibited runtime/network scope.

Rollback/stop triggers: frozen hashes change or the runner would start an excluded service/write a shared report. F1/F2 require owner disposition before adapter acceptance. No rollback of implementation is authorized for this reviewer. Missing live integration/deployment is an explicit task boundary, not an additional defect.

## Final freeze hash evidence

All seven SHA-256 values below were recorded after the explicit freeze and matched again after the 177-test run and the synthetic probes. Frozen content matches the fully read source/spec versions. These identify this review's files, not a deployed release pin.

| File | SHA-256 |
| --- | --- |
| packages/api/src/leaf/contacts/community.ts | 3A0912A35A60B74AF4C66A034AE39EE138691E5E3FE19ABBEDDECAA4F182DC06 |
| packages/api/src/leaf/contacts/community.spec.ts | 2E5E3D1BD2A828686A2C59A21EECA3F53485601FB45A4D33300BEDBD67EE907E |
| packages/api/src/leaf/contacts/discovery.ts | 0F9EA77695A13B4170CCF1ADE1728A0033F6862DDBF98E6B0C2F758FA9640881 |
| packages/api/src/leaf/contacts/discovery.spec.ts | B79E8306856C49146CDAD6569A942AD2D260E7C650DFC320EB93AA00C8C806D6 |
| packages/api/src/leaf/contacts/profiles.ts | ECB2ED5AD270D6B1C69C87C7F6505867040E09F499B4E9A106BDF7AB6B9FAAAC |
| packages/api/src/leaf/contacts/profiles.spec.ts | 3D8A7AB405056B590957F2830EAE6A11B0CAF6F8F107A09A7891912A3FA8C866 |
| packages/data-provider/src/communitycontacts.ts | E4A0AA43327D2F8C4BBC014CBB6CE3049DAD9622B4C75543D9BFF85E4F3F65AF |

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; verification planning uses leaf-test-plan.
- Task Summary: independent scoped source/schema and authority-boundary review completed on seven frozen files; 177-test suite and focused probes executed.
- Files Changed: this report only. No implementation/spec/shared-file edits, staging or commits.
- Fabrication Risk Removed: none; review only. F1 identifies example text accepted as body identity.
- Hidden Fallback Removed: none; reviewed optional contact absence and explicit profile no-fallback validation.
- Silent Error Handling Removed: none; source JSON errors and port failures remain explicit failures in the inspected paths.
- Cosmetic Reframing / Euphemistic Wrapping Removed: none; passing existing tests is reported alongside the two defective acceptances, not as adapter sign-off or deployment acceptance.
- Required Field Handling: source identities, envelopes, tree relationships/counts, profile receipt fields and body identity inspected; F1 remains for the implementation owner.
- Source Evidence Handling: supplied live observations separated from actual parser execution on synthetic fixtures; no independent live replay.
- Fail-Closed Behavior: existing failure controls passed; F1 violates body-identity context checking and F2 fails later at discovery ledger ingestion.
- Physical Deletion Evidence: not applicable; no deletion requested or performed.
- Source-Code/Content Inspection Evidence: all seven scoped files read, including validators, body parsing, ledger state/limits, source invocation and adjacent specs; updated profiles re-read.
- Search Evidence: scoped `rg` searches for fallback/default/unknown/mock/cache/previous/reuse/silent/ignore/success wrappers/catch, timestamps, depth, lease, revocation, log and console paths. Matches were validators, declared synthetic fixtures, sourceReadAt metadata and explicit denied-port specs. No source logger/persistent cache found. F1/F2 remain; retired recursion snapshot is excluded from findings.
- Tests Added / Updated: none by this reviewer.
- Tests Executed: 3 suites / 177 passed; five synthetic identity-context and six timestamp probes separately reported; seven frozen file hashes unchanged. Parent results and previous 718 are not double-counted.
- Blocking Issues: confirmed F1 and F2 need implementation-owner disposition. Verification itself is complete; there is no outstanding freeze or test-execution blocker.
- Remaining Risks: actual native/source authorization, live integration, deployments and downstream PII policy are outside scope, not added defects; directory and resident-house completeness are not asserted.
- Release Decision: **blocked for adapter acceptance due to F1/F2** despite 177 passing existing tests. Independent QA/report task is complete. No claim about an existing deployment's status.

## Repair verification appendix — 2026-10-08 new seven-file freeze

Current disposition for the new hashes below: **F1 closed; F2 closed; focused source-adapter QA PASS**. This appendix supersedes the earlier open/blocked F1/F2 disposition for this repaired snapshot. All preceding findings, original probe outcomes, 177-test results and hashes remain historical evidence without alteration.

The parent explicitly froze the seven files again and authorized the same independent three-suite runner and original probes. This reviewer read the repaired `profiles.ts` and its complete spec, recorded all seven hashes, executed the tests/probes, and confirmed every hash still matched afterward. Five files retain the previous hashes; only profiles implementation/spec changed. No implementation, spec or shared tooling file was edited by this reviewer.

### Independent suite rerun

Exact suites only, same in-memory Jest configuration override: serial `runInBand`, Node `--max-old-space-size=2048`, `collectCoverage: false`, `coverage: false`, `cache: false`, default console reporters, `testResultsProcessor` removed and `maxWorkers` removed. No JUnit processor or shared build. Result: **3 suites / 187 tests PASS**, zero failed/pending, zero snapshots, exit 0, Jest time 2.116 seconds.

| Suite | Passed |
| --- | ---: |
| community.spec.ts | 68 |
| discovery.spec.ts | 62 |
| profiles.spec.ts | 57 |

The 10 added profile cases cover five example/comment contexts and five noncanonical timestamps. This is a rerun of the suite on the repaired snapshot, not 187 additional distinct tests to add to the previous 177 or 718. Parent TSC/lint and real-source replay were running separately; this reviewer does not claim their completion or results.

### F1 repair disposition and original probe outcomes

Repaired source: `profiles.ts:157-180` checks nonblank header lines against an unindented flat `- ` metadata list and explicitly rejects HTML comment markers before extracting exactly one canonical Group ID and User ID. Arbitrary Markdown, code fence markers and indented example lines cannot provide header identity.

The original five-case probe was rerun unchanged against the actual repaired parser, using synthetic envelopes with real UTF-8 byte counts and SHA-1 values:

| Original probe | Repaired result |
| --- | --- |
| plain_observed_header_shape | accepted |
| fenced_example_only | WIKI_PROFILE_IDENTITY_INVALID |
| html_comment_example_only | WIKI_PROFILE_IDENTITY_INVALID |
| missing_user | WIKI_PROFILE_IDENTITY_INVALID |
| mismatched_user | WIKI_PROFILE_IDENTITY_MISMATCH |

The two original false acceptances now fail closed while the plain observed header shape still succeeds. Additional Jest cases passed for tilde fences, indented identity text and an HTML comment opened inside a metadata-list item. **F1 closed for this snapshot.**

### F2 repair disposition and original probe outcomes

Repaired source: `profiles.ts:20-27` now uses the same canonical ISO UTC three-fraction-digit regex, finite Date parse and ISO round-trip equality as community/discovery. Decoder and profile verifier reject noncanonical timestamps before the discovery ledger can be reached.

The original six timestamp cases were rerun unchanged against the actual decoder, verifier, ledger and reader with a synthetic port:

| sourceReadAt | Tree decoder | Profile verifier | Ledger | Reader discovery |
| --- | --- | --- | --- | --- |
| 2026-10-07T15:40:20Z | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |
| 2026-10-07T15:40:20.0Z | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |
| 2026-10-07T15:40:20.000Z | accepted | accepted | accepted | accepted |
| 2026-10-07T15:40:20.0000Z | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |
| 2026-02-30T15:40:20.000Z | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |
| 2026-10-07T23:40:20.000+08:00 | WIKI_PROFILE_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID | WIKI_DISCOVERY_SOURCE_INVALID | WIKI_PROFILE_SOURCE_INVALID |

All four paths now agree on acceptance/rejection. Error codes retain their owning module's names. The three original contract-mismatch cases no longer pass the decoder/verifier. **F2 closed for this snapshot.** Probe execution exited 0; reported expectations were checked against these concrete outcomes, not inferred from the suite's pass status. The probes do not increase the 187-test Jest total.

### New freeze hashes — identical before and after verification

| File | SHA-256 |
| --- | --- |
| packages/api/src/leaf/contacts/community.ts | 3A0912A35A60B74AF4C66A034AE39EE138691E5E3FE19ABBEDDECAA4F182DC06 |
| packages/api/src/leaf/contacts/community.spec.ts | 2E5E3D1BD2A828686A2C59A21EECA3F53485601FB45A4D33300BEDBD67EE907E |
| packages/api/src/leaf/contacts/discovery.ts | 0F9EA77695A13B4170CCF1ADE1728A0033F6862DDBF98E6B0C2F758FA9640881 |
| packages/api/src/leaf/contacts/discovery.spec.ts | B79E8306856C49146CDAD6569A942AD2D260E7C650DFC320EB93AA00C8C806D6 |
| packages/api/src/leaf/contacts/profiles.ts | 7056E6E6C9FDF0804B73E4F0902555C9D24622DE1FD1AF82DD6CE21DDE8275F5 |
| packages/api/src/leaf/contacts/profiles.spec.ts | B9C4E21D19EC1850D76CC68C0866D84879B244EBC1C83B1B303548568810DF1F |
| packages/data-provider/src/communitycontacts.ts | E4A0AA43327D2F8C4BBC014CBB6CE3049DAD9622B4C75543D9BFF85E4F3F65AF |

### Code Integrity Compliance Report — repair verification

- Skill: code-integrity-no-fabrication; verification plan uses leaf-test-plan.
- Task Summary: independently verified F1/F2 repairs on the new seven-file freeze.
- Files Changed: appended this report only; historical sections preserved. No implementation/spec/tooling writes, staging or commits.
- Fabrication Risk Removed: implementation owner prevented example/comment text from being accepted as identity; independently verified.
- Hidden Fallback Removed: no new fallback introduced in the repaired sections; reviewer removed none.
- Silent Error Handling Removed: no error swallowing introduced; original negative controls still fail explicitly.
- Cosmetic Reframing / Euphemistic Wrapping Removed: prior findings retained as historical; closed only after actual repair probes and suite rerun.
- Required Field Handling: canonical, unique body IDs still required; valid plain header accepted and example-only identities rejected.
- Source Evidence Handling: actual frozen parser executed with explicitly synthetic envelopes; source read time requires canonical UTC ISO3ms; no live replay claimed.
- Fail-Closed Behavior: F1 malformed contexts rejected; F2 noncanonical timestamps rejected consistently at the profile source boundary.
- Physical Deletion Evidence: not applicable; reviewer made no implementation deletion.
- Source-Code/Content Inspection Evidence: complete repaired profiles implementation/spec read; five unchanged files identified by the exact previously reviewed hashes.
- Search Evidence: scoped `rg` checked timestamp validation, header/context rules, identity extraction, fallback and catch/empty-return patterns; no original `datetime()` acceptance contract remains in profiles and original context probes now reject.
- Tests Added / Updated: none by this reviewer; owner's five context and five timestamp cases verified.
- Tests Executed: 3 exact suites / 187 PASS (68/62/57); original five identity and six timestamp probes separately rerun; all seven freeze hashes unchanged.
- Blocking Issues: none remaining from F1/F2 in this repaired snapshot.
- Remaining Risks: native/source policy integration, real-source replay and deployment acceptance remain separate evidence boundaries, not new defects or reasons to reject these repairs.
- Release Decision: **PASS for this scoped source-adapter review and F1/F2 repair verification**; no live/deployment acceptance claim.
