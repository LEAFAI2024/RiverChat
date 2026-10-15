# Independent post-fix Contacts continuation QA — 2026-10-07

Verdict: **PASS for the four scoped repairs S1, M1, C1 and C2.** No new
reproducible defect was found in those repaired boundaries. Independent final
verification passed **5 suites / 456 tests / 0 failures / 0 skips**, including
**21 real isolated PostgreSQL cases**. Another **79 direct probe invocations
passed**; these are separate from the Jest test count.

This does **not** approve full Contacts production delivery. The reference
service/registry still lack production API/runtime wiring; deployment, live
source behavior, native-login admission and UI acceptance remain unverified.
The invariant is source validation at the existing authorization boundaries,
not an atomic transaction across SQLite and PostgreSQL.

## Ownership, rules and coordination

QA owns only this new file. Root `AGENTS.md`, `CLAUDE.md` and the complete
`code-integrity-no-fabrication`, `leaf-repo-governance` and `leaf-test-plan`
skills were read. A bounded search found no additional `AGENTS.md`/`CLAUDE.md`
under `packages` or `openspec`. The shared checkout was already dirty;
implementation files and tests were not edited, formatted, staged or committed.

The original `continuation-review.md` remains historical evidence, unchanged.
Its SHA-256 before and after QA was
`574994D80CEFD80C4E48691A9CF7A50EB5C5F622E35FA1CC58410192C4C4D967`.
This new report closes its four findings only for the hashes below.

The first four changed service/MCP files were explicitly frozen before QA's
three-suite run and S1/M1 probes. Community was inspected/probed only after the
parent announced its C1/C2 freeze. QA waited for the parent's explicit notice
that its combined PostgreSQL run had finished before executing the independent
final five-suite run. No external thread messages were sent. Parent test/lint/
format reports are supporting context, not substituted for the results below.

## Verification plan

- Success criteria: reject removal or invalidation of the exact source JID
  during authorization; roll back new PG records; reject known source failures
  in text or JSON; publish house scope only after all source rows validate.
- Required unit/regression checks: existing owner/account/JID/session/vendor
  Group fences; later-line MCP failures in read and write wrappers; all nine
  community definitions; explicit empty-list and ordinary-field controls.
- Required integration checks: real temporary SQLite plus the checked-in,
  identity-guarded local PG fixture, serial execution, all authorization timing
  cases and post-run scoped row cleanup.
- Manual checks: inspect executable callers and source hashes. Browser,
  production, deployment and human UI checks are outside this authorization.
- Regression risks: false success, partial house scope publication, accidental
  rejection of ordinary fields, stale source references presented as live proof,
  and any cross-owner/account/Group behavior.
- Reopen/block triggers: any reproduced original defect, new scoped false
  success, failed rollback/cleanup, failed required suite or changed frozen hash.
  QA made no implementation change to roll back.

## Independent Jest results

All paths below are relative to `packages/api/src/leaf/`.

| Suite | Passed | Failed | Skipped | Evidence |
| --- | ---: | ---: | ---: | --- |
| `contacts/registry.spec.ts` | 59 | 0 | 0 | 52 scripted transaction/validation cases, 7 real PG cases |
| `contacts/service.spec.ts` | 15 | 0 | 0 | Real temporary SQLite, scripted store/registry ports |
| `contacts/servicePostgres.spec.ts` | 14 | 0 | 0 | Actual service, registry, SQLite and isolated PG |
| `mcp/tools.spec.ts` | 250 | 0 | 0 | Actual client/tool logic, synthetic HTTP responses |
| `work/community-tools.spec.ts` | 118 | 0 | 0 | Actual client/tool logic, synthetic HTTP responses |
| **Final independent total** | **456** | **0** | **0** | **5 suites, 21 real PG cases** |

Independent final Jest time: **4.237 seconds**, process exit **0**, Node
**v24.14.0**. Only the SQLite experimental warning was emitted. The earlier
independent service/servicePG/MCP run passed **279 tests** (15 + 14 + 250),
zero failures/skips, in 2.953 seconds. It is not added to the final total.
Relative to the original 379-test QA snapshot, there are 77 added regressions:
8 servicePG, 7 MCP and 62 community. Registry/service counts are unchanged.

Reproducible PowerShell command, cwd `D:\LIN_RD\LEAF\LibreChat\packages\api`:

```powershell
node --max-old-space-size=2048 -e 'process.env.LEAF_CONTACTS_PG_TEST="1"; import("./jest.config.mjs").then(async ({default:config})=>{delete config.testResultsProcessor; const {runCLI}=require("../../node_modules/jest"); const {results}=await runCLI({config:JSON.stringify(config),runInBand:true,coverage:false,cache:false,runTestsByPath:true,_:["src/leaf/contacts/service.spec.ts","src/leaf/contacts/servicePostgres.spec.ts","src/leaf/contacts/registry.spec.ts","src/leaf/mcp/tools.spec.ts","src/leaf/work/community-tools.spec.ts"]},[process.cwd()]); console.log(JSON.stringify({success:results.success,total:results.numPassedTests,failed:results.numFailedTests,skipped:results.numPendingTests,suites:results.testResults.map(r=>({file:r.testFilePath,passed:r.numPassingTests,failed:r.numFailingTests,skipped:r.numPendingTests}))},null,2)); process.exitCode=results.success?0:1;})'
```

This uses the existing workspace Jest config with its results processor removed
in memory to avoid writing `junit.xml`. Heap is 2048 MB; coverage/cache are
disabled; Jest runs serially. The PG opt-in is confined to the child process.
Every real PG connection used exactly the checked-in fixture
`127.0.0.1:55439`, database `leaf_foundation_test`, role `leaf_test`, with its
checked-in isolated test credential. Actual database/role were verified before
fixture writes. No application/production database was used.

## Original findings rechecked

### S1 — closed: exact source contact is reread after awaited authorization

`contacts/service.ts:38-46` now rechecks active session, canonical path and
`readWhatsAppContactSource(path, binding.accountId, jid)` **after**
`await context.authorize(client)`. The registry invokes this callback at both
transaction boundaries, including immediately before its awaited COMMIT
(`contacts/registry.ts:119-122`). Thus a stable path cannot substitute for the
exact source row that was removed while authorization was pending.

The eight new checked-in servicePG cases cover registration at authorizations
1/2, read at 1/2 and interaction at 1/2/3/4, with real persistence assertions.
Independent direct probes also suspended authorization with an unresolved
Promise, changed the source from the test driver while it was suspended, then
resumed it. They did not replace the service or registry.

| Driver mutation while authorization is pending | Calls/timing | Direct probes | Actual result |
| --- | --- | ---: | --- |
| Delete exact JID in existing SQLite file | register 1/2, read 1/2, interaction 1/2/3/4 | 8 | `WHATSAPP_CONTACT_NOT_FOUND` |
| Make source `updated_at=-1` | register 2, read 2, interaction 4 | 3 | `WHATSAPP_CONTACT_SOURCE_INVALID` |
| Close fixture SQLite, rename its own source file | register 2, read 2, interaction 4 | 3 | `WHATSAPP_SOURCE_UNAVAILABLE` |
| Resume with unchanged valid source | register 2, read 2, interaction 4 | 3 | Exact successful link/interaction |
| Change only valid source name | register 2 | 1 | Exact successful link, no copied name |
| **Total** | | **18** | **18 expected outcomes** |

For every rejected registration, scoped PG contacts/interactions were 0/0.
For every rejected read/interaction, the preexisting contact remained 1 and
interactions remained 0. Healthy interaction produced exactly one contact and
one interaction. Authorization counts equaled the injected rejection boundary,
or 2/2/4 for healthy register/read/interaction. Returned controls contained no
synthetic source names or message text.

These reject the original late-deletion reproductions. They do not guarantee
that a separate SQLite writer cannot change source after the final check while
PG COMMIT is pending. No cross-store atomicity is claimed or required here.

### M1 — closed: a later standalone failure line fails read and write wrappers

`mcp/tools.ts:237-244` checks each content block line using LF/CRLF splitting,
leading-whitespace handling and the existing `Error`/`Failed`/`Unable` markers.
The original `Vendor lookup status\nError: denied` now returns exactly
`{success:false,write_allowed:false,code:'MCP_SOURCE_FAILED'}` through the
actual `leaf_pms_get_vendors_by_group` wrapper.

**28 direct probes** exercised both that read wrapper and
`leaf_pms_create_work_order`, each with:

- Six later-line combinations: three known markers with LF and CRLF, including
  tabs/spaces before the failure marker.
- Three second-content-block failure markers.
- Two explicit JSON failures, `success:false` and `ok:false`.
- One malformed JSON failure (`MCP_TOOL_FAILED`, still explicit failure).
- Two successful controls: ordinary text/JSON fields containing error words.

Every invocation made exactly one call to the injected synthetic fetch port;
none made an external request or changed an external record. The 24 failure
probes returned explicit failure and the four controls preserved content.
Known failure text is not returned as success. The seven added checked-in MCP
regressions also passed.

### C1 — closed: community `ok:false` is an explicit source failure

`work/community-tools.ts:117-133` recognizes both `success:false` and
`ok:false`, as well as the same standalone text failure markers. All content
blocks are checked before house parsing or scope publication at line 262.

Independent matching-ID, omitted-`isError` responses with
`{"ok":false,"error":"denied"}` were passed through the actual wrappers for
**all nine community definitions**. Each returned exactly
`{success:false,code:'COMMUNITY_SOURCE_FAILED'}`. Member tools first received a
valid synthetic house response, so the test reached the source checker rather
than stopping at the house admission guard. No source error details leaked
through the wrapper and no external request was made.

### C2 — closed: missing/malformed house results fail before publishing scope

`work/community-tools.ts:136-141` accepts an explicit empty-list text block
and rejects absent or blank house content. Both house branches validate every
remaining source row. Each builds a local copy of previously verified scope
and publishes it only after the entire parse succeeds (lines 276/287).

Independent probes repeated the original absent/unrecognized output and
recognized-row-plus-`Failed: denied` reproductions. They also covered blank
content, separate later failure blocks, `ok:false`, a later malformed house row,
and a valid row followed by contradictory `[]`. These **nine invalid cases per
house tool**, for listing and search, all returned the expected explicit failure.
Both member wrappers were then denied with `HOUSE_SCOPE_NOT_VERIFIED`, with
**zero member fetches** after each failed result.

Six positive/state controls, three per house tool, also passed:

- Explicit `[]` succeeds and authorizes no house. Listing preserves its raw
  `['[]']` source content; search preserves its established empty scoped result.
- A valid synthetic row succeeds and allows its exact member lookup.
- After a prior valid house 123, a later response containing new house 999 plus
  malformed content fails. House 999 is denied before fetch; prior verified
  house 123 remains usable. No partial new authorization is published.

C1/C2 together: **33 direct probe invocations**, 27 failure outcomes and six
controls, all expected. The independent final community suite passed all 118
tests, including the 62 new regressions. No resident population completeness or
live contact-source behavior is inferred from these synthetic responses.

## Probe method and fixture cleanup

Direct probes loaded the actual TypeScript via an in-memory Babel require hook,
with `@babel/preset-env` targeting the current Node and
`@babel/preset-typescript`. No probe script, compiled file, source edit or test
edit was written. All probe processes used `--max-old-space-size=2048`.

The S1 gate differed from the checked-in timing hook by genuinely suspending
the authorization Promise before the driver mutated the source:

```javascript
const pending = new Promise(resolve => reached = resolve);
const gate = new Promise(resolve => release = resolve);
const context = {
  owner, binding, assertActive: () => {},
  authorize: async () => {
    if (armed && ++checks === at) { reached(); await gate; }
  },
};
// Setup registration/capture before arming; reset checks to zero.
// Start the actual operation and attach success/error handlers immediately.
await pending;
source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
release();
// Await the operation; assert exact error/counts using the fresh tenant only.
```

Each of the 18 S1 probes created its own UUID tenant/account and real temporary
SQLite source. It used `new ContactsReferenceService(new WhatsAppStore(pool),
new ContactsRegistry(pool))`, the same claimed canonical source and captured
message shape as the checked-in fixture. Cleanup deleted only that exact
synthetic account by tenant/user/account; cascading accounts/messages/contacts/
interactions were verified as 0/0/0/0 for every probe. SQLite was closed and each
created temporary directory was removed after validating its resolved path was
under the OS temp directory with the `leaf-contacts-fix-qa-` prefix. Its absence
was checked. These removed synthetic fixtures are not needed for recovery;
no customer data was deleted. The existing fixture service/schema was preserved.

The MCP/community probes injected only `fetchImpl`, returning a real
`Response` with the exact request ID and explicitly synthetic text blocks.
Both success/failure wrappers were invoked; unknown fetches were rejected.
External requests: **0**.

After the final independent five-suite run, an additional **read-only** query
reverified database/role and all relevant test prefixes. Counts were:

| Synthetic tenant prefix | Accounts | Messages | Contacts | Interactions |
| --- | ---: | ---: | ---: | ---: |
| `contacts-fix-qa-` | 0 | 0 | 0 | 0 |
| `contacts-service-test-` | 0 | 0 | 0 | 0 |
| `contacts-registry-test-` | 0 | 0 | 0 | 0 |

The checked-in integration teardown assertions passed. All PG pools ended and
test/probe commands exited 0. No browser process/tab was launched. No runtime,
build, service restart, environment-file edit, stage or commit occurred.

## Production integration and remaining acceptance gates

A fresh `rg` search across `api`, `packages/api/src`,
`packages/data-provider/src` and `client/src` for `ContactsReferenceService`,
`ContactsRegistry`, `leaf_contacts`, `contacts/service`, `contacts/registry` and
associated service/registry identifiers found only the callable implementations
and their tests for the persistence foundation. No production route/runtime
caller was found. Existing WhatsApp Contacts read paths are not evidence that
this new registry/interaction service is connected.

Native-login identity/session/Group admission, production API/UI wiring,
production schema/startup integration, deployment, real resident/vendor/Wiki
response contracts and visible/human UI acceptance remain integration-owner
gates. HTTP response fixtures are synthetic; there was no live PMS/resident/
vendor/Wiki read and no browser acceptance. Parent lint/format reports and its
reported 456-test run are not recorded as independent lint/typecheck evidence.
This scoped post-fix QA does not certify those gates or introduce a new
permission system. No additional implementation defect was reproduced within
the original four repair boundaries.

## Frozen source SHA-256

All paths are relative to `packages/api/src/leaf/`. The service/MCP hashes were
unchanged from initial inspection through the post-test/probe check. Community
hashes matched the parent's freeze notice and remained unchanged after the
final independent run. Unchanged registry/service-spec hashes also match the
original QA snapshot.

| File | SHA-256 |
| --- | --- |
| `contacts/service.ts` | `85E0812A2B3ADD9E4222A0F1EB6FFD2D82572D71450752241BBE1EAFD847384B` |
| `contacts/service.spec.ts` | `80E439E3862BDFA428099209AB975B2A94CEF4ACECEBEB6DB30DA82A8EE43582` |
| `contacts/servicePostgres.spec.ts` | `90C435538A163CE52EDAAE24C47DD3A2F385ACF82CA24B50BF2A6F9B8C3B5161` |
| `contacts/registry.ts` | `C3DD4C60DF8204BDDD5AEEB8B56BF4490F3A941FF6A3431E27E9F5167053D0D1` |
| `contacts/registry.spec.ts` | `3FD3178FFB6454F9FE0541BB4F90551BACF3D3C831A500FDA370F9F837FEB04D` |
| `mcp/tools.ts` | `C06910C56AE026CD43C4E9FBB92CFABC3EA22DF994E0D1E5D99435A695108C18` |
| `mcp/tools.spec.ts` | `F023D227ECA5DB5DDE8BA33792DE6443F4E7127DE8E494F5A8B5BD0DF93D4B8C` |
| `work/community-tools.ts` | `1DE890FC7E3BBB058FE94458AA02EC26C2F48FD4D84F10643FA48E163E794D73` |
| `work/community-tools.spec.ts` | `076B5004CC93661AE5B11FA3955837470EAA9862FA4DA0434D509F54807A0981` |

## Code Integrity Compliance Report

- Skill: `code-integrity-no-fabrication`, `leaf-repo-governance`, `leaf-test-plan`.
- Task Summary: independent frozen-source post-fix review, required suite rerun
  and direct failure/race probes of original S1/M1/C1/C2.
- Files Changed: only this new `continuation-fix-review.md`; original QA retained.
- Fabrication Risk Removed: none by QA; owner repairs independently verified.
  Source values and test identities are explicitly synthetic where applicable.
- Hidden Fallback Removed: none by QA; missing/unrecognized house content now
  rejects, and explicit source `[]` remains a deliberate empty-result control.
- Silent Error Handling Removed: none by QA; owner changes expose source JSON
  and standalone later-line failures, including read/write wrappers.
- Cosmetic Reframing / Euphemistic Wrapping Removed: none by QA; scoped PASS
  is separated from incomplete production integration/deployment acceptance.
- Required Field Handling: exact owner/account/JID/session and vendor Group
  guards remain; source invalidation and malformed house rows fail explicitly.
- Source Evidence Handling: actual frozen code, real fixture SQLite/PG, explicit
  synthetic HTTP and current caller search; no invented production evidence.
- Fail-Closed Behavior: 65 direct failure probes rejected as expected, including
  rollback and no member fetch after failed house output; 14 controls passed.
- Physical Deletion Evidence: only fresh synthetic account/temp fixtures removed
  and verified absent; no product code or customer data deletion by QA.
- Source-Code/Content Inspection Evidence: actual service authorization and
  registry SQL boundaries, source reader/canonical binding/store ownership,
  MCP RPC checks/wrappers, community source parsing/scope publication and their
  relevant regressions. Names/comments alone were not treated as evidence.
- Search Evidence: bounded `rg` searches across the nine frozen files for mock,
  fallback/default/unknown, cached/reuse, silent/ignore, partial-success/recovery,
  bypass/workaround, catch/empty returns and success wrappers; caller search
  across server/API/shared/client paths. Remaining mocks are disclosed scripted
  fixture ports/HTTP; unknown types are existing generic transport typing.
  Inspected success wrappers await the checked client call; no original
  failure-to-success reproduction remains. No broad cleanup claim is made.
- Tests Added / Updated: none by QA. Independently executed 456 final Jest tests
  and 79 direct probes; earlier 279-test rerun is not double-counted.
- Blocking Issues: none for the four scoped repairs at the recorded hashes.
- Remaining Risks: production API/runtime wiring, deployment and live/human
  acceptance remain unverified; no atomic cross-database guarantee.
- Release Decision: **pass for scoped repairs; full Contacts production release
  remains blocked on integration/deployment/acceptance evidence**.
