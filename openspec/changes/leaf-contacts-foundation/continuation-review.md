# Independent continuation QA — 2026-10-07

Verdict: **blocked by four reproducible defects**, despite **379 existing tests passing**.
This is a review of the parent-confirmed frozen source, not a runtime acceptance or
full Contacts foundation completion declaration. Only this new document is QA-owned.

## Executed tests and scope

Read root `AGENTS.md`, `CLAUDE.md`, and the complete
`code-integrity-no-fabrication`, `leaf-repo-governance`, and `leaf-test-plan` skills.
No additional `AGENTS.md`/`CLAUDE.md` appeared under `packages` or `openspec`.
Read the nine files below and supporting canonical-source reader, account store,
published MCP catalogs, and existing runtime permission callers. No implementation
or test file was changed.

The first authorized non-PG run passed 3 suites / 314 tests. After the parent
confirmed registry/service freeze and explicitly authorized the isolated PG run:

| Spec under `packages/api/src/leaf/` | Passed | Failed | Skipped | Evidence kind |
| --- | ---: | ---: | ---: | --- |
| `contacts/service.spec.ts` | 15 | 0 | 0 | Real temporary SQLite, scripted registry/store ports |
| `contacts/servicePostgres.spec.ts` | 6 | 0 | 0 | Real SQLite plus isolated PostgreSQL |
| `contacts/registry.spec.ts` | 59 | 0 | 0 | 52 scripted validation/transaction cases plus 7 real isolated PG cases |
| `mcp/tools.spec.ts` | 243 | 0 | 0 | Actual tool/client logic, synthetic HTTP responses |
| `work/community-tools.spec.ts` | 56 | 0 | 0 | Actual tool/client logic, synthetic HTTP responses |
| **Final independent total** | **379** | **0** | **0** | **5 suites; 13 real PG cases** |

Run time: 2.997 seconds, exit 0. Node: `v24.14.0`; SQLite experimental warning only.
The parent's earlier Windows open-SQLite rename failure was not reproduced:
the current fixture closes its SQLite connection before renaming.

Reproducible PowerShell command, cwd `D:\LIN_RD\LEAF\LibreChat\packages\api`:

```powershell
node --max-old-space-size=2048 -e 'process.env.LEAF_CONTACTS_PG_TEST="1"; import("./jest.config.mjs").then(async ({default:config})=>{delete config.testResultsProcessor; const {runCLI}=require("../../node_modules/jest"); const {results}=await runCLI({config:JSON.stringify(config),runInBand:true,coverage:false,cache:false,runTestsByPath:true,_:["src/leaf/contacts/service.spec.ts","src/leaf/contacts/servicePostgres.spec.ts","src/leaf/contacts/registry.spec.ts","src/leaf/mcp/tools.spec.ts","src/leaf/work/community-tools.spec.ts"]},[process.cwd()]); console.log(JSON.stringify(results.testResults.map(r=>({file:r.testFilePath,passed:r.numPassingTests,failed:r.numFailingTests,skipped:r.numPendingTests})),null,2)); process.exitCode=results.success?0:1;})'
```

This imports the existing Jest configuration and disables its results processor
in process so QA does not write `junit.xml`. Coverage and cache are disabled;
Jest is serial and the heap is 2048 MB. The PG flag exists only in that child
process. Both integration suites check the actual database/role before fixture
writes: `127.0.0.1:55439`, `leaf_foundation_test`, `leaf_test`.
No production connection or customer SQL was used.

## S1 — P1: final source fence permits a deleted contact

Owner: parent, `contacts/service.ts:37-44`; transaction boundary:
`contacts/registry.ts:118-123`.

`source()` reads the exact SQLite JID once at line 37. Its transaction callback
then checks the session and the canonical path at lines 39-43, but never checks
that the exact contact still exists. Registry correctly calls that callback again
before COMMIT; the callback's missing contact check is the defect.

**Executed with actual SQLite and PostgreSQL, not a mocked registry:**

1. Create a synthetic owned account, claim its real canonical temporary SQLite
   source, and insert JID `60111111111@s.whatsapp.net`.
2. During `context.authorize` invocation 2, delete that JID from the synthetic
   SQLite fixture, without changing its path or invalidating the session.
3. Call `service.register(context, jid)`.
4. Restore the source row and repeat for `service.read`, deleting on invocation 2.
5. Restore it again, capture one real synthetic message using `WhatsAppStore`,
   and call `recordInteraction`, deleting on invocation 4 (the final interaction
   transaction authorization, after the read transaction's two authorizations).

Actual observed results:

| Call | SQLite contacts at return | PG contacts | PG interactions | Outcome |
| --- | ---: | ---: | ---: | --- |
| `register` | 0 | 1 | 0 | Resolved with a new contact UUID |
| `read` | 0 | 1 | 0 | Resolved with the stale registered link |
| `recordInteraction` | 0 | 1 | 1 | Resolved with a committed interaction UUID |

The canonical path remained identical in all three probes. The authorization
counts were exactly 2, 2, and 4. This interleaving models a source writer removing
the row while an asynchronous authorization is pending; no permission bypass or
foreign-owner input is required. The guard against file disappearance cannot
catch removal of a row in an existing file.

Expected: reject the missing exact source contact with
`WHATSAPP_CONTACT_NOT_FOUND`; roll back any new registration/interaction. A
previously stored reference may remain, but must not be presented as live source
evidence. Existing `servicePostgres.spec.ts:152-157` only deletes **before** the
call starts, so it misses this timing.

Required owner regressions: source removal during the first/final transaction
authorization for register/read/interaction, with PG row counts proving rollback.
Retain the existing owner, exact JID, session, and canonical-source checks. Recheck
the exact contact within the existing source authorization fence; no additional
permission system is needed. This establishes the existing check-boundary
contract, not an atomic transaction across SQLite and PostgreSQL.

## C1 — P2: community JSON failure remains a successful tool response

Owner: community implementation owner (Banach),
`work/community-tools.ts:117-131,138`.

Inject a matching-ID MCP envelope, with omitted `isError`, containing:

```json
{"type":"text","text":"{\"ok\":false,\"error\":\"denied\"}"}
```

Calling the actual `leaf_get_group_users` wrapper returns:

```json
{"success":true,"data":{"sourceTool":"get_users_by_group","groupId":"764","completeness":"bounded_source_response","content":["{\"ok\":false,\"error\":\"denied\"}"]}}
```

The emitted `sourceReadAt` timestamp is omitted above for readability. The
failure checker recognizes only `success:false`; it ignores `ok:false`.
This failure shape is already recognized by `mcp/tools.ts:241-243` and exercised
in `mcp/tools.spec.ts:649`, so it is not an invented contact/business schema.

Expected: explicit source/tool failure. Extend the existing per-definition
source-failure matrix (`community-tools.spec.ts:39-53`) to cover this envelope;
preverify member houses as the existing tests do. Preserve raw successful content.
No new permission requirement is proposed.

## C2 — P2: house listing still treats missing/unrecognized source as success

Owner: Banach, `work/community-tools.ts:244-252,275-288`.

The `leaf_find_houses` parser now validates all rows and explicit `[]`, but the
parallel `leaf_get_houses` branch still ignores any line not starting with `ID:`.
Two direct calls through the actual tool wrapper reproduced:

| MCP result content | Actual `leaf_get_houses` result |
| --- | --- |
| `[{type:'text',text:'unrecognized source response'}]` | `success:true`, raw unrecognized text returned |
| `[]` (no source text at all) | `success:true`, `data.content:[]` |

Thus missing/unrecognized source content looks like a successful house read.
Neither tested case registered a house; this is a false success, not evidence of
a foreign-house leak. The explicit source text `[]` remains a valid empty-list
control and returned success as expected.

A stronger mixed-content probe also executed: return the recognized row
`ID: 123 | Unit: A-1 | id_group: 764 | Status: active` followed by
`Failed: denied` in the same text block. `get_houses` returned `success:true`,
registered house `123`, and a subsequent `leaf_get_house_members` call for it
reached the synthetic fetch port and succeeded (two fetch calls). Thus a source
failure can also leave successful house authorization behind. `Failed:` is an
existing MCP failure marker (`mcp/tools.spec.ts:651`), not a guessed resident
schema. No foreign Group was involved in this probe.

Expected: distinguish explicit empty source output from absence/parse failure.
Add `get_houses` regressions for absent/blank/unrecognized content and a valid row
followed by malformed content; validate before publishing any house authorization.
Retain the established line format and explicit `[]`. Do not guess new source
fields or classify unspecified resident output formats as complete populations.

## M1 — P2: MCP failure on a later line bypasses the error guard

Owner: parent, `mcp/tools.ts:237-244`, actual success wrapper at `:91-94`.

Matching-ID MCP content with omitted `isError`:

```text
Vendor lookup status
Error: denied
```

The actual `leaf_pms_get_vendors_by_group` tool returns `success:true` and retains
this failure text in `data.result.content`. The expression at line 238 checks
only the beginning of the entire trimmed text block. An explicit error line
after a source status line bypasses it. Community already scans lines for the
same `Error:` marker at `community-tools.ts:120`.

Expected: explicit `MCP_SOURCE_FAILED`, without turning a standalone error line
into success. Add read-tool and applicable write-tool regressions for a later
standalone error line, preserving ordinary field values that contain the word
`Error` (for example an address). This probe used a read tool only and performed
no external writes.

## Reproduction method and probe counts

The extra probes loaded the actual frozen TypeScript through an in-memory Babel
require hook; no source, test, or compiled file was written:

```javascript
const fs = require('node:fs');
const babel = require('@babel/core');
require.extensions['.ts'] = (module, filename) => module._compile(
  babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, configFile: false, babelrc: false,
    presets: [['@babel/preset-env', {targets: {node: 'current'}}], '@babel/preset-typescript'],
  }).code,
  filename,
);
```

For C1/C2/M1 the only injected dependency was `fetchImpl`: return a real
`Response(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(init.body).id,
result:{content:texts.map(text=>({type:'text',text}))}}))`.
Invoke the actual tool wrapper with Group `764`; PMS vendor input was
`{groupId:'764',arguments:{id_group:764}}`. No request left the process.

For S1 use real `ContactsReferenceService(new WhatsAppStore(pool),
new ContactsRegistry(pool))`, the same isolated PG connection/identity guard as
the checked-in integration specs, a fresh temporary SQLite contacts table, and
a UUID tenant/account. The controlled interleaving hook was:

```javascript
let checks = 0;
const context = {
  owner: {tenantId: binding.tenantId, riverUserId: binding.riverUserId},
  binding,
  assertActive: () => {},
  authorize: async () => {
    if (++checks === removeAt)
      source.prepare('DELETE FROM contacts WHERE jid=?').run(jid);
  },
};
```

Use `removeAt=2` for register/read and `removeAt=4` for interaction. Restore the
synthetic contact between calls; capture the exact synthetic message before the
interaction call. Inspect only the fresh UUID tenant's PG rows and the temporary
SQLite fixture. All these probes ran with a 2048 MB Node heap.

Eleven direct probe invocations: **nine violated the expected invariants** (three
S1 calls, C1, four C2 calls, M1); **two controls behaved correctly** (`Error: denied`
failed in community, explicit `[]` succeeded). These are direct reproduction
results, not nine failing Jest tests: the existing 379-test suite had zero failures.

## Fences verified and evidence limits

- Vendor preflight `mcp/tools.ts:395-405` requires requested vendor ID and exact
  authorized Group on the **same row**. Existing regressions deny absent vendor,
  foreign/missing/null Group before requesting contacts. No defect found in that
  specific fence; no duplicate entitlement check proposed.
- Current source tests deny foreign tenant/user before source access, invalid or
  fabricated JIDs, initial source deletion, initial ownership conflict, expired
  sessions while awaiting verification, final session errors, and disappearance
  of the source file. S1 concerns removal during the later transaction fence.
- Registry SQL scopes owner/account/JID, checks returned identities, locks account,
  link and message rows, validates captured payload ID/chat/timestamp, deduplicates
  exact references, and rolls back authorization failures. Real PG tests verify
  these boundaries. No separate reproducible registry-only mismatch was found.
- Runtime callers renew identity and existing Group/module authorization
  (`login/runtime.ts:412-459`). Wiki still fails when its independent access
  policy/token is unavailable. Contacts reference service/registry remain callable
  foundations without HTTP/runtime wiring; source search found no production
  `ContactsReferenceService` caller outside its specs and implementation.
- HTTP fixtures are synthetic; there was no live PMS/vendor/resident/Wiki read.
  Native-login integration, route admission, deployment, UI timing and human
  acceptance remain unverified. Passing source/isolated-PG tests do not close them.

## Verification plan and handoff

Success criteria: S1 must reject source removal at the authorization boundary;
known source failures must fail, and empty results must have explicit source proof;
vendor and existing owner/session/Group fences must continue passing.

Required followups: owners add the stated regressions in their files, fix the four
defects, then announce a new freeze for independent serial rerun of the five
suites. S1 needs actual SQLite+isolated-PG assertions, not only a mocked registry.
Manual/live checks are deferred to the authorized integration/deployment owner.
Any new false success, unauthorized source, identity mismatch, or failure to roll
back keeps this QA verdict blocked. QA made no implementation change to roll back.

An attempted parent update using the app messaging tool was explicitly rejected
because the target is this task's native ancestor. No message was delivered by
that tool. This report and the final QA response are the parent handoff; do not
treat the rejected call as confirmed notification.

## Frozen source SHA-256

Paths below are relative to `packages/api/src/leaf/`. Hashes remained unchanged
between initial inspection and the post-test/post-probe check (new
`servicePostgres.spec.ts` was first hashed after the parent freeze notice).

| File | SHA-256 |
| --- | --- |
| `contacts/service.ts` | `56BC9219AFFC91406B53E30E8472F627C997EBEBD67B9C53ABD862529E84FFCB` |
| `contacts/service.spec.ts` | `80E439E3862BDFA428099209AB975B2A94CEF4ACECEBEB6DB30DA82A8EE43582` |
| `contacts/servicePostgres.spec.ts` | `5E2BAA5E52C5D3D039E55554AD843545D6FC44E7395EFC1E7DAF13396F1AD9C1` |
| `contacts/registry.ts` | `C3DD4C60DF8204BDDD5AEEB8B56BF4490F3A941FF6A3431E27E9F5167053D0D1` |
| `contacts/registry.spec.ts` | `3FD3178FFB6454F9FE0541BB4F90551BACF3D3C831A500FDA370F9F837FEB04D` |
| `mcp/tools.ts` | `9B50B45BEC60BF39818A49B5F5FFAB2307638F1235CAD2B8429497D72D7D7C8C` |
| `mcp/tools.spec.ts` | `3CA13F43476A208CEE356873747D1F5943027390430CD7238FC69C617AF49BA6` |
| `work/community-tools.ts` | `4A4ED58BF390BD6D270560F3586096D89FB907AB983D7D35B1F65EE0AF8A3F07` |
| `work/community-tools.spec.ts` | `1762A3ECD27F1C94474007A1C4ED882C53E3EA439042671A2D60C54864FAB90F` |

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; leaf-repo-governance; leaf-test-plan.
- Task Summary: independent frozen-source QA and real isolated persistence/race verification.
- Files Changed: only `openspec/changes/leaf-contacts-foundation/continuation-review.md`.
- Fabrication Risk Removed: none; review-only. Four concrete gaps reported.
- Hidden Fallback Removed: none; missing/unrecognized house output remains a false-success gap.
- Silent Error Handling Removed: none; JSON and later-line source-failure gaps remain.
- Cosmetic Reframing / Euphemistic Wrapping Removed: none; baseline PASS is explicitly distinct from blocked defect/acceptance verdict.
- Required Field Handling: exact owner/account/JID/vendor-Group and captured-message checks inspected and tested; late source contact deletion is still missed.
- Source Evidence Handling: actual frozen source, real temporary SQLite, guarded isolated PG, explicit synthetic HTTP fixtures; no inferred business identities.
- Fail-Closed Behavior: existing guards tested; S1/C1/C2/M1 demonstrate remaining violations.
- Physical Deletion Evidence: no product data/code deletion. After the S1 probe, removed only its exact fresh synthetic tenant/account; cascading contacts/interactions were verified as zero, closed SQLite and removed its created temporary directory. Existing integration suites verified their fixture cleanup.
- Source-Code/Content Inspection Evidence: all nine scoped files; source readers, canonical bindings, store ownership verification, transaction SQL, response parsers, tool wrappers, catalogs and runtime callers.
- Search Evidence: bounded `rg` searches for source/canonical/owner/session/vendor/Group callers and the skill's mock/fallback/default/unknown/cache/error/partial-success/recovery/bypass/success patterns across the nine files. Remaining mocks are disclosed fixture ports/HTTP and scripted transaction tests; production `success:true` wrappers correspond to C1/C2/M1. No cleanup or removal completion is claimed.
- Tests Added / Updated: none, by ownership constraint. Executed 379 existing Jest tests and eleven in-memory direct probes; regressions specified above for owners.
- Blocking Issues: four reproducible defects and owner fix/retest pending.
- Remaining Risks: runtime integration unwired, live source contracts/login/deployment/UI acceptance unverified; no atomic cross-store source guarantee claimed.
- Release Decision: **blocked**. Existing tests pass; full foundation completion is not established.
- Browser Cleanup: no browser/tab/process launched. No builds, service restarts, environment-file edits, stage/commit, customer SQL or unrelated WhatsApp QA.
