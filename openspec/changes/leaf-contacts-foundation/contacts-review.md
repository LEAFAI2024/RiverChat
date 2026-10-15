# Independent Contacts source and quality review

Review scope: repository code and bounded local documentation only. No browser,
remote SQL, alternate-project environment, external write, credential read, or
customer-profile content read. Implementation belongs to the backend/frontend
workers and parent; this file is the reviewer's only write.

## Current independent verdict

**Scoped Phase 1 QA PASS; both reproduced P2 findings cleared and review frozen.**
After parent published fixes and permanent regressions, independently ran
Contacts **69**, contact-chat **12**, and full Workspace **18**: **99 passed,
zero failed, zero skipped**, one serial Node process. Eight recorded source/test
hashes stayed identical before/after. URL selection now resolves account scope
synchronously; retired hooks reject refetch and late responses after unmount.
Frozen backend/source/isolated HTTP evidence remains **96 passed**, with final
backend hashes recorded below. No server cross-owner/account contact leak was
demonstrated. Corrected mobile-Back probe passed previously (URL/conversation
cleared and inbox shown). Historical failures and harness attempts are retained.
Original Phase 1 raw-schema,
debounce, NUL, resolver, stale-name search and opaque-LID findings are cleared.
PMS/Wiki fields, paging completeness and authorized user-profile bindings remain
documented next-integration gates, intentionally outside Phase 1.

## Source contract evidence

| Source | Exact existing caller / wire arguments | Confirmed identity and response evidence | Pagination / limits |
| --- | --- | --- | --- |
| PMS houses | `work/community-tools.ts:15-44,153-173`; JSON-RPC POST `/pms/mcp/ai-tools`, `get_houses {id_group:string,limit?}`, `find_houses {unitid,limit?}` | `get_houses` parser expects text `ID: <house> \| Unit: ... \| id_group: <group> \| Status:...`; `find_houses` expects `ID: <house> \| Unit: ... \| Address: ... \| Status: ... \| id_group: <group>`. Exact Group checked before recording a house. This is implemented parser/fixture evidence, not a freshly captured response. | Caller exposes `limit`, no cursor or offset. `find_houses` has no Group argument: filter returned Group before exposing rows. |
| PMS residents | `leaf_get_house_members` -> `get_house_members {id_house:string,limit?}`; `leaf_find_house_members` -> `find_house_members {id_house:string,query,limit?}` | Must have same-run, same-Group verified house ID (`community-tools.ts:160-165`). Member result is retained as raw text; no typed resident identity/phone/email output contract in this adapter. Do not invent row field names or equate house ID with user ID. | `limit` only. Existing code does not establish total/completeness or a next-page endpoint. |
| PMS Group role contacts | `leaf_get_group_users` -> `get_users_by_group {id_group:number,role_name?,limit?}`; `leaf_find_group_users_by_role` -> `find_users_by_group_role {id_group:number,query,limit?}` | Group role assignments are not the resident population. `mcp/pms.json:46-80` additionally publishes `for_work_order_assignee:0\|1`. Remote assignee code consumes `id_user` (`mcp/tools.ts`), but the community adapter retains raw text and does not validate a complete contact output schema. | Published get-users default 50/max 200; no cursor/offset in this catalog. |
| PMS vendors | `leaf_pms_get_vendors_by_group {groupId,arguments:{id_group:number,include_deleted?,limit?}}` -> `get_vendors_by_group`; then `leaf_pms_get_vendor_users_by_vendor {groupId,arguments:{id_vendor:number,include_deleted?,limit?}}` | Catalog describes vendor `id`/name and vendor-user `vendor_user,id_user,name,email` (`pms.json:162-215`). Ownership preflight actually consumes `id_vendor` (`tools.ts:395-401`), with JSON test fixtures. No verified phone field. Preserve vendor-user relation separately from LEAF user. | Both default 200/max 500 in published catalog. No cursor/offset. Vendor beyond first bounded lookup can be rejected even if legitimate. |
| Wiki file read | `LeafRemoteClient.call('leaf_sop_list_tree', {groupId,arguments:{group_id:number,path?}}, owner)` then `leaf_sop_read_file` with exact returned `path`; JSON-RPC POST `/api/ai/sop/mcp` | `wiki.json:1-39`: `group_id`, exact relative `path`; YAML structured, other files raw text. Returned MCP envelope has `content:[{type:'text',text}]`. Existing runtime denies Wiki with `WIKI_ACCESS_POLICY_NOT_CONFIGURED`/missing-token (`login/runtime.ts:424-430`), independent of PMS permission. | Tree is recursive; no page argument. Manifest/change tools exist but are not a personal-profile authorization policy. RPC body cap 1 MiB, timeout 15s. |

Community HTTP transport has a 512 KiB response cap and 10s timeout
(`community-tools.ts:186-234`). Existing authenticated caller renews bridge
identity and checks `foundation.createScope` before each invocation
(`login/runtime.ts:443-464`). Reuse that permission semantics; directly instantiating
the transport alone does not authorize a Contacts HTTP request.

## Identity and Wiki integration gates

- Verified login identity is source `id_user` -> `leafUserId`; Group is source
  `id_group` -> membership `groupId`, roles from `user_role_codes[groupId]`
  (`login/client.ts:7-25,128-161`). `tenantId`, `riverUserId`, and `leafUserId` are
  distinct (`foundation/types.ts:12-14`). WhatsApp JID/account and names/phone are
  not substitutes for this mapping.
- `docs/leaf-context-pack/manifest.json:154-158` records
  `sop/groups/764/User_Profile/` as **not read, not imported**, requiring
  authorized user-specific selection. `sync.md:14,30-32` requires user scope.
  Neither a per-person profile parser nor a verified LEAF-user-to-file mapping
  nor a Wiki-specific file-link endpoint exists in the searched adapter/UI paths.
- Local `D:\LIN_RD\LEAF\API & MCP\wiki JS` contains only `IP.txt`, `token.txt`,
  `wiki.pem` at its top level; filenames inspected only. `AI MCP` contains two
  Markdown inventories and `KEY.txt`; no server implementation. Keys were not read.
- `API & MCP\MCP\mcp-tools.md` is an older **KpiSync** catalog with required
  `group_key` and `/mcp/ai-tools`. Do not mix its arguments with the PMS endpoint.
- No local actual resident/role/vendor contact response capture was found in
  the bounded sources. Tests establish caller expectations, not a live upstream
  output schema. Parent can implement the already verified read guards and retain
  source content; persistent cross-source identity links require exact source
  identity/path evidence before activation.

## Actionable existing-reader hazards before reuse

1. **P1: community source failure can be labeled successful.**
   `work/community-tools.ts:221-235,269-277` only validates JSON-RPC envelope and
   text types. `result.content=[{type:'text',text:'Error: denied'}]` with omitted
   `isError`, or text JSON `{"success":false}`, passes; house search drops text
   without `ID:` and returns an apparently empty successful result. Wrapper
   `community-tools.ts:120-126` then emits `success:true`.
   Required before reuse: reject known source failure payloads before parsing,
   and distinguish malformed/no recognized rows from explicit empty results.
   Add source-error tests; never persist an empty contact snapshot from that case.

2. **P1: Wiki transport does not enforce discovered profile paths/user scope.**
   `mcp/tools.ts:257-278,332` injects Group and calls `rpc`, but keeps no discovered
   tree/path ledger and does not validate `User_Profile` target against a verified
   LEAF user. The catalog's 'list first' is descriptive. Runtime denial currently
   contains this; enabling a Contacts Wiki caller without another guard would
   permit any supplied path under the Group token.
   Required: user-specific authorization and exact discovered path binding at
   the server before exposing reads/links; do not simply enable current tools.

3. **P2: vendor ownership preflight only checks vendor ID.**
   `mcp/tools.ts:395-401` accepts matching `id_vendor` without checking returned
   `id_group`; the fixture even includes Group but the implementation ignores it.
   Required: when the source returns Group, reject mismatch before fetching vendor
   users; retain bounded-list incompleteness separately from 'not authorized'.
   Current Group query is an important guard, but is not returned-row validation.

## Phase 1 Contacts diff review (historical findings; current dispositions below)

Reader/hook were inspected while workers implemented them. These initial
findings apply to the working-tree version at that review time. Do not treat
cleared findings as current blockers; final publication/retest dispositions
are in Independent test evidence below.

1. **P1: frontend rejects legitimate raw-name rows, failing an entire page.**
   `packages/api/src/leaf/whatsapp/contacts.ts:73-79` retains every non-null source
   name, including `''` or whitespace. `client/src/data-provider/Leaf/contacts.ts:36-64`
   defines each raw name as nonblank `humanName` and rejects names containing
   source JIDs. Its additional refine also requires `names` to be completely
   empty when no display name is selected. Repro: `system_name:''`,
   `full_name:'Resident'` is valid source/reader output but fails page parsing.
   One such row hides all 100 items on that page. Required: distinguish raw
   provenance strings from selected display names; preserve source strings and
   apply display suitability only to the resolver. Add mixed null/blank/name
   and JID-as-source-name roundtrip tests using the reader's actual output.

2. **P1: frontend rejects formatted source phone strings.**
   Backend `contacts.ts:174` returns a nonblank `phone` unchanged; the frontend
   schema (`contacts.ts:48-51`) requires `/^\\+?\\d+$/`. `phone:'+60 12-345 6789'` passes the
   backend source contract but makes `pageSchema.parse` reject the entire page.
   Required: preserve raw phone separately if normalization is desired; otherwise
   accept the documented source representation. Do not guess a LEAF ID or derive
   a phone from an opaque LID to satisfy the schema.

3. **P1: debounced search cancels/loses its newly enabled read.**
   Existing `client/src/data-provider/Leaf/contacts.spec.tsx:71-95` fails:
   request #2 starts after 200ms, but `result.current.data?.pages` remains
   undefined. `contacts.ts:135,199-205` changes lifetime when `readable` changes;
   old effect cleanup unconditionally cancels the same `queryKey` when debounce
   transitions disabled -> enabled. This can cancel the new observer request.
   Required: retire the old handler while cancelling only its old read, not a new
   request under the same search key. Preserve account/logout guards and make
   this existing search test pass without weakening it.

4. **P2: SQLite NUL source validation is not effective.**
   Existing `packages/api/src/leaf/whatsapp/contacts.spec.ts:143-146` fails:
   a real SQLite `full_name='bad\0name'` does not cause the expected source error.
   Reader validates JavaScript strings only (`contacts.ts:24-27`); verify what
   Node SQLite delivers for embedded NUL and validate the stored field before
   trusting a truncated value. This is a confirmed failing case; exact driver
   truncation behavior has not been independently measured in this review.

5. **P2: current-name display and chat search use different names.**
   `whatsapp/store.ts`, `chats()` SQL search predicate still reads
   `m.payload->>'chatTitle'`; only after selecting the page does
   `currentContactNames(...)` replace displayed titles with current source
   alias/system name. Repro: rename a source contact from Old to New; list shows
   New, searching New misses it, searching Old returns a row titled New.
   Required: current-name search must use the same owner/account-scoped source
   without fetching every contact into application memory; add rename/search
   coverage. Do not rewrite historical message payloads to conceal the mismatch.

6. **P2: bare numeric search still treats an opaque LID as a phone candidate.**
   `whatsapp/contacts.ts:241-253` includes `c.jid` in unrestricted substring name
   search. For a nameless `90111111111@lid` with no phone, query `90111111111`
   matches it. The current test uses `'+90 111 111 111'` and misses this numeric
   case. Required: make explicit-JID search distinct from normalized phone
   search; no LID local-part matching as a phone. Preserve exact LID lookup.

Cross-account cursor scope includes tenant, RiverChat owner, account, canonical
source path and search term; list output is capped at 101 rows per fetch and LID
phone output is omitted. These are good inspected guards, not complete HTTP or
session-switch acceptance. Router uses `account(req)` to bind authenticated
owner and UUID account before source access. `contactChat()` checks exact source
JID, canonical source ownership and account-scoped stored history; it does not
create a chat or send a message. Parent's new link hook/workspace selection was
inspected but not included in this test run.

Performance coverage limits: page allocation is bounded to 101 rows, but search
uses synchronous SQLite JavaScript scalar functions and cannot interrupt a
long nonmatching scan with HTTP cancellation. No query-latency benchmark was run.
Group reader now calls `.all(chatId)` on all participants (`groups.ts:109-116`)
and constructs another IDs array before the result; this increases allocations
relative to the former iterator. No measured latency/memory regression claimed.

## Independent test evidence

### Final P2 remediation retest and freeze (latest verdict)

Parent first reported permanent regression tests reproduced the old bugs:
two failures (Profiler commit containing account A's old message; unmounted
refetch resolving) and one passing late-response check. That is parent red-test
evidence; this reviewer's earlier independent reproductions remain below.

Published fix inspected directly:

- `Workspace.tsx:277-281`: `effectiveAccountId` reads the parsed contact-link
  account synchronously when parameters exist; invalid or foreign links resolve
  no owned selection, rather than falling back to previous account state.
- `contactChat.ts:38-45,50,56,73`: per-query-key lifetime is retired by layout
  cleanup before removing cache; retired lifetime is rejected before GET, after
  GET and in exported refetch. Existing exact-target/session guards remain.
- Permanent Workspace regression mounts an already-open manual conversation,
  changes URL to another owned account, and uses React Profiler commits to
  assert no frame contains the previous message. Permanent hook regressions
  reject retained refetch after unmount with no extra HTTP call and assert
  delayed response cannot repopulate retired query cache.

Independent command: one `node --max-old-space-size=2048 -e` process invoked
`jest.runCLI` serially with `runInBand:true`, coverage disabled and no injected
tests. First used the existing focused LEAF config for
`contacts.spec.tsx`, `Contacts/Page.spec.tsx`, `contactChat.spec.tsx`: **3 suites,
81 passed, zero failed/skipped, 9.774s** (Contacts 69 plus hook 12).
Second used the existing client config (results-file processor disabled) for
only `WhatsApp/workspace-default.spec.tsx`: **1 suite, 18 passed, zero
failed/skipped, 12.126s**. Process summary: **99 passed, 0 failed, 0 skipped,
exit 0**. No other test suites or runtime actions were selected.

Console emitted React Router future-flag warnings and Conversation `act(...)`
test-harness warnings. These were not hidden: all assertions passed, but this
run does not claim warning-free test console or real browser acceptance.

Eight pre/post hashes matched:

| File | SHA256 |
| --- | --- |
| client/src/data-provider/Leaf/contacts.ts | 0BC9981C13A6D1F7CA30ECB1559827D7E63305039D0AB9650DE5CEF5A53942CD |
| client/src/data-provider/Leaf/contactChat.ts | 2E3677100F7F53FEE12B0C4FE6F46413F6E0FF7181C30C48D1D50CF26698C749 |
| client/src/data-provider/Leaf/contactChat.spec.tsx | 04213E5CD3C007DF49854DF4099332EC5768CE1A6475C75128BBE556A6157819 |
| client/src/components/Leaf/Contacts/Page.tsx | 42C941360AF4025400BBA5E00A0C74618B0E4F583324320E28BC27F03E7137F1 |
| client/src/components/Leaf/Contacts/Page.spec.tsx | 7335A56D17B551213AC56BE473374347CFBC9B0203410DA8A061C9AA0F522218 |
| client/src/components/Leaf/Contacts/Detail.tsx | A8B351DFA389F5DC547EA473626BDD18EA09B0F3867EC73E13C36761B246CE09 |
| client/src/components/Leaf/WhatsApp/Workspace.tsx | 4D6144FB5444496780292A00D05B85F04D9C2A0B8FE351175E1031975C5D6FAB |
| client/src/components/Leaf/WhatsApp/workspace-default.spec.tsx | 645BDC46CCE6F6050DE028BD18D95C4705AA12E76062EB3F29173E9AEDB2B4BB |

Disposition: URL old-account commit and post-unmount retained-refetch issues
**cleared**. No scoped Phase 1 release blocker remains in this review. Freeze
applies to the inspected hashes; no deployment, shared-preferences activation,
PMS/Wiki binding, visible UI acceptance or production latency claim is made.

### Published frontend and guarded hook before P2 fixes (historical)

After the frontend's final 69-test publication and the parent test process
completed, independently reran Contacts hook, Contacts Page and contact-chat
hook in one serial Jest process using the focused LEAF config: **3 suites,
79 passed, zero failed, 10.708s**. These supersede the earlier 76-test snapshot.
The same Node process then attempted only the three Contacts Workspace cases;
that suite failed before executing any tests because the focused config lacks
the `window.matchMedia` setup required by shared Dialog/store imports. This is
a test-harness failure, not three failed navigation assertions. The subsequent
serial rerun with the existing full client config passed **3/3, 14 unrelated
tests skipped, 13.745s, exit 0**. Command (cwd `client`):
`node --max-old-space-size=2048 ../node_modules/jest/bin/jest.js --config jest.config.cjs --runInBand --coverage=false --runTestsByPath src/components/Leaf/WhatsApp/workspace-default.spec.tsx --testNamePattern Contacts --silent`.
No broad regression selected.

Pre/post SHA256 were identical for all five files inspected around the run:

| File | SHA256 |
| --- | --- |
| client/src/data-provider/Leaf/contacts.ts | 0BC9981C13A6D1F7CA30ECB1559827D7E63305039D0AB9650DE5CEF5A53942CD |
| client/src/data-provider/Leaf/contactChat.ts | 92EB33BA9D9EC90BEAC519BAD4C14B2F47AA11B2F02FAC1E7E7F1ACD3DD3CD97 |
| client/src/data-provider/Leaf/contactChat.spec.tsx | 7512FBEE6D2744113469679BD1F47719A448E98A1E21A0B96C7EA2FFBE396059 |
| client/src/components/Leaf/Contacts/Page.tsx | 42C941360AF4025400BBA5E00A0C74618B0E4F583324320E28BC27F03E7137F1 |
| client/src/components/Leaf/Contacts/Detail.tsx | A8B351DFA389F5DC547EA473626BDD18EA09B0F3867EC73E13C36761B246CE09 |

Backend `resolveWhatsAppContactName` and frontend `contactHumanName` now agree:
alias/system/full/push/business/first priority, blank or technical JID names
skipped for display, raw strings retained. Strict frontend parsing verifies the
resolved name/source against that rule. Final roundtrip tests cover JID alias
with real full name, technical-only provenance with no display name, and reject
technical displayName inconsistent with provenance. Original findings 1–3 and
the parent target/account guard issue are cleared for this snapshot.

A separate immediately preceding contact-chat-only run passed **10/10, 2.893s**
with identical before/after hook/spec hashes. Exported refetch is now wrapped,
not merely protected by `enabled`; stale-target and session checks also occur
before the request and after its response.

Navigation source review: same-account contact URL changes derive the displayed
chat directly from the exact-key query, rather than retaining an old selected
chat. Mobile Back clears both the contact URL and selected chat. These changes
are inspected; existing three Workspace cases cover initial exact-owned,
foreign-account and no-history links only, not transitions or Back.

**P2 URL-account transition (historical, cleared by final remediation above):**
`client/src/components/Leaf/WhatsApp/Workspace.tsx:250-258,273-277,383` updates
`accountId` from the URL in a passive effect, while `selected` still reads the
previous state. With an already-open manual conversation in account A, changing
the URL to a link for account B (or an invalid/foreign link) leaves A selected
for the intervening render; the new link fails `contactLink.accountId ===
selected.id`, so Inbox receives no requested chat and uses A's retained
`selectedChat` (`:145`). Required: resolve/deny the URL account synchronously for
rendering when contact parameters are present, without falling back to A.
Add URL-change tests from an already-selected chat (same account, another owned
account, foreign/invalid account), delayed A response, and mobile Back clearing
the link. A layout-effect observer recorded the new B URL with A's old manual
message still in the committed DOM; the assertion expecting no such frame
failed (`Expected:false, Received:true`). No cross-account server leak is claimed.

**P2 retained refetch after keyed-Inbox unmount (historical, now cleared):**
`client/src/data-provider/Leaf/contactChat.ts:37-42,66-71` removes the cached
query but does not retire its `currentTarget`/validity ref. Workspace keys Inbox
by selected account (`Workspace.tsx:381`), so a real account switch unmounts the
old hook rather than rerendering it with account B. Repro: mount A, wait for its
descriptor, save `refetch`, unmount, invoke saved `refetch` in the same active
session. Axios call count is **2, expected 1**: raw React Query refetch executes
again after cache removal, and the wrapper still considers the old target valid.
Required: retire the hook instance on cleanup and guard both exported refetch
and request/response processing against that lifetime. Add an unmount/keyed
account-switch test; the existing rerender account-switch test is insufficient.
This is an obsolete read, not demonstrated server authorization bypass.

Supplemental tests were injected into test source only in this serial process
via a scoped in-memory file-read interception; no repository test files or
implementation changed. Only names starting `QA ` ran. Two real regressions
failed as above; the third mobile-Back probe cleared URL/message successfully,
then failed because this reviewer selected `.parentElement.parentElement`
(the `contents` wrapper) instead of the inbox column for its `flex` assertion.
Corrected only the in-memory DOM ancestor selection and reran Back alone:
**1 passed, 17 original cases skipped, 50.773s, exit 0**. The URL was empty,
the captured conversation disappeared, and the left inbox column had `flex`
without `hidden`. This is a JSDOM navigation/visibility-class check, not actual
small-screen browser acceptance; no browser was launched.
An earlier transformer-factory injection attempt ran zero supplemental tests
(all 27 original tests skipped); no pass evidence is claimed for that attempt.

Latest independent final frontend/hook rerun after parent memo/effect formatting:
**79/79 passed, 3 suites, 10.443s**; pre/post hashes identical. Contacts/Page/Detail
hashes remain as above; current contactChat.ts SHA256 is now
`11AAC5E5F96D6F89944B495BE016D9CE84044212BF0E126BAD72BF19A94CE084`.
The supplied 79 tests pass, but do not clear these supplemental edge failures.

Backend has now published; independent final source/HTTP evidence is below.
At this historical snapshot the overall verdict still had navigation failures;
the latest final P2 remediation section supersedes that verdict.
PMS/Wiki integration is intentionally outside Phase 1;
the contract gaps above remain documented without invented identity labels.

Parent-reported subsequent full Workspace run: **17 passed**, after updating
only synthetic fixtures to the preferences owner's actual `/chats/preferred`
contract and explicit preferences (`unreadCount:null`, captured-history scope).
Parent also reports scoped ESLint for five files with zero findings. This is
parent evidence, not this reviewer's independent broad rerun. The earlier eight
fixture failures in that parent run were not production validation failures;
the production validator was not weakened. Shared preferences activation is
still owner-coordinated, outside this QA's authority.

### Final independent backend source and real isolated HTTP retest

After backend code-freeze/final publication, ran `contacts.spec.ts`,
`contactsHttp.spec.ts`, `groups.spec.ts` in one serial Jest process using existing
API config, coverage/cache/results-file output disabled. Set
`LEAF_WHATSAPP_PG_TEST=1` only in that test process; the HTTP test verifies the
fixed loopback isolated database/role before bootstrap and uses synthetic auth,
random tenant/account fixtures and temporary SQLite. No remote SQL, production
credentials, service start or deployment action.

**3 suites passed, 96 tests passed, zero failed, zero skipped, 15.012s, exit 0.**
This is narrower independent evidence than the backend worker's reported
11-suite/228-test pass; no unrelated WA regression rerun by this reviewer.
Coverage includes actual scoped Contacts HTTP, 201-row paging/cursor rejection,
foreign owner/tenant/account before source access, missing/schema/locked source,
canonical conflict, exact existing-chat/no-history response, current-name search
and 1000+ full traversal, preferences-compatible paging, one PG connection and
temporary-state cleanup, technical names, sourced PN phone fallback and opaque
LID exclusions, historical payload preservation, message/group enrichment.

Pre/post SHA256 were identical:

| File | SHA256 |
| --- | --- |
| packages/api/src/leaf/whatsapp/contacts.ts | CFDC2569D8AD3A818E7D520F18C87216228B4BB6F19EEA3D3B76B188F0948209 |
| packages/api/src/leaf/whatsapp/store.ts | E6D8A3FAF15E0BE30D056C3982716F01640B6A05CC65B40B110E546E2AC079A1 |
| packages/api/src/leaf/whatsapp/groups.ts | EC2B8F223CDFBE25C37E8492B55F3E13DBBBAA0AF10DC304BE6DCC24220FAAFB |
| packages/api/src/leaf/whatsapp/http.ts | FEDEDD019C5DB196078BDD1D4F42B7B6F0EA748DB40A084A26039B32095F8B94 |
| packages/api/src/leaf/whatsapp/contacts.spec.ts | E4FA712BB7557F9FD408E907727AC3A50BD0ED465D5EC86BA19DA0D16292D60D |
| packages/api/src/leaf/whatsapp/contactsHttp.spec.ts | 91D32B1CA9EC0804FA31E081FC2AD5B2833CD9E965FCE50F29B0BF4930914EE9 |

Original backend NUL, stale-name search and numeric-LID findings are cleared.
Current-name lookup allocates at most 100 candidate JIDs/matches per batch,
holds one read-only SQLite snapshot, and stores all candidate existence/match
flags in a transaction-scoped PG temporary table with commit/rollback cleanup.
Group participant lookup now iterates and enriches 100 participants per batch;
its complete response still scales with group size by the existing contract.
No large-source query-latency or event-loop responsiveness benchmark was run;
every nonempty direct-name search still traverses captured direct chats, and
SQLite matching is synchronous. Do not conflate bounded batch allocation with
constant query cost or proven production latency.

### Earlier independent frontend retest (76-test snapshot, superseded)

Frontend worker publication was verified through its completed final report;
backend worker was still implementing name-search/participant batching. Ran
only these published frontend/new-hook suites in one serial Jest process:
`contacts.spec.tsx`, `Contacts/Page.spec.tsx`, `contactChat.spec.tsx`.

Command (cwd `client`):
`node --max-old-space-size=2048 ../node_modules/jest/bin/jest.js --config src/components/Leaf/jest.config.cjs --runInBand --coverage=false --runTestsByPath src/data-provider/Leaf/contacts.spec.tsx src/components/Leaf/Contacts/Page.spec.tsx src/data-provider/Leaf/contactChat.spec.tsx`.

**3 suites passed; 76 tests passed; zero failed; 8.997s; exit 0.**
Of these, 66 are worker Contacts frontend tests and 10 are parent contact-chat
hook tests. Includes invalid/blank target/account explicit-refetch rejection,
retained-refetch account change, exact target response, logout late-response,
debounce/pagination and raw formatted-phone/JID provenance UI cases.

Current dispositions: raw blank-name/formatted-phone page failures cleared;
Contacts debounce failure cleared; parent target/account guard finding cleared.
Frontend no longer rejects JID-valued provenance; Contacts title and source label
both use `contactHumanName`, which chooses the next human name. Backend shared
resolver still uses the raw priority; cross-view resolver agreement remains to
assess after backend publication. No server contact leak was demonstrated.

Hash capture before the run used duplicated `client/client` paths and failed;
the test command itself ran successfully. Do not claim pre/post hash equality for
this run. Correct post-run SHA256:

| File | SHA256 |
| --- | --- |
| client/src/data-provider/Leaf/contacts.ts | 5B0C6436BC86CEB00E1657236936C0C18FDCB4A44D5091A7DCF9C5E8CE918A30 |
| client/src/data-provider/Leaf/contactChat.ts | 92EB33BA9D9EC90BEAC519BAD4C14B2F47AA11B2F02FAC1E7E7F1ACD3DD3CD97 |
| client/src/components/Leaf/Contacts/Page.tsx | 42C941360AF4025400BBA5E00A0C74618B0E4F583324320E28BC27F03E7137F1 |
| client/src/components/Leaf/Contacts/Detail.tsx | A8B351DFA389F5DC547EA473626BDD18EA09B0F3867EC73E13C36761B246CE09 |

Backend source/Contacts HTTP retest remains pending its publication. No broad
WhatsApp regression, build, runtime pin or restart performed. All older results
and source-review observations below are historical, not the latest verdict.

### Read-only follow-up while publication/compatibility is pending

Per parent instruction, no further tests, broad WhatsApp regression, build,
runtime pin change or restart were started. Shared WhatsApp preferences edits
belong to another live worker; compatibility readiness is still a test gate.
Parent-reported deep-link tests (6 passed, including exact nonpreferred account)
are parent evidence, not an independent rerun.

Observed source remediation: raw-name/formatted-phone handling is separate;
Contacts hook no longer cancels from effect cleanup when readability changes;
backend validates embedded NUL through SQLite `instr(field,char(0))` flags before
JavaScript decoding (`whatsapp/contacts.ts:40,50,108,252,290`). These are source
inspection results, not a new pass count.

**P2 follow-up for parent-owned contact-chat hook:** published snapshot
`client/src/data-provider/Leaf/contactChat.ts:45` still enables on
`active && !!contactId`, without testing `accountId.trim()`. Repro on this version:
active session, `accountId:''`, real contact ID -> GET `/accounts//contacts/.../chat`.
The query function (`:32-37`) checks session but not missing target/account, and
exported raw `refetch` can bypass `enabled`. Required before final publication:
guard target/account both in enablement and immediately before requesting;
cover active-session missing/blank account, undefined contact, and retained
refetch after target change. This is a missing readiness guard, not a demonstrated
cross-account server leak. Current tests only exercise locked-session no-request,
exact ID and delayed logout; the named no-target test uses a real target while
locked. Parent may already have an unpublished fix.

Residual source-name mismatch remains: backend resolver accepts a nonblank JID
as a display name (`whatsapp/contacts.ts:69`), frontend rejects it via
`humanName` (`client/contacts.ts:16-18,47`). Keep raw JID provenance, but align
display suitability and lower-priority selection before roundtrip tests.

Historical failed run below remains unchanged. Final focused tests will wait
for own worker publication and cover contacts source, Contacts hook, and new
contact-chat hook; broad Workspace/preferences regressions wait for compatibility.

Latest source recheck after the run: frontend worker now accepts raw name
strings separately (`client/contacts.ts:15,37-46`) and nonblank formatted phones
(`client/contacts.ts:50`). Missing display names may retain blank raw provenance.
Thus the blank-name and formatted-phone subcases of findings 1/2 have source
remediation observed, **not retest approval**. Resolver still selects any nonblank
string (`whatsapp/contacts.ts`, `resolveWhatsAppContactName`), while frontend
displayName rejects JIDs; the JID-as-name subcase remains to align. Lifetime code
also changed after the failing search test; no new result is claimed for it.

One Jest process, `runInBand:true`, cache/coverage/results-file output disabled,
using existing API and focused LEAF client configs. Suites:
`whatsapp/contacts.spec.ts`, `whatsapp/groups.spec.ts`,
`client/src/data-provider/Leaf/contacts.spec.tsx`.

Result: **101 passed, 2 failed, 103 total**; one suite passed, two failed.
Failures are the debounced search and real SQLite NUL cases above. No tests or
implementation files edited. Tests validate synthetic temporary SQLite and
HTTP fixtures, not production records or visible-browser acceptance. An initial
config-path typo failed before Jest execution; corrected to actual
`packages/api/jest.config.mjs` before the single test run. Worker code continued
changing during review; later fixes need a fresh scoped run by the owners.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication.
- Task summary: independent source/contract and scoped quality review.
- Files changed: this review file only; no code/config/customer data changed.
- Fabrication/hidden fallback/silent error/cosmetic wrapping removed: none;
  review only. Existing source-error and identity/path gaps recorded above.
- Required fields/source evidence/fail closed: source IDs, Group ownership,
  discovered paths and user authorization required; no fabricated phone/profile.
- Physical deletion evidence: not applicable; no deletion requested/performed.
- Source/content inspected: project instructions, shared Contacts types, login
  identity/runtime, community/MCP readers and tests/catalogs, WhatsApp source and
  ownership guards, bounded inventories and profile manifest/sync docs.
- Search evidence: `User_Profile`, `filelinks`, `file_links`, `sop_read_file`,
  `sop_list_tree`, contact/name/JID/LID terms; scoped LEAF source/UI/provider/docs.
  Remaining matches are source catalogs, tests and documentation, not a proven
  per-person Wiki adapter. No Codex JSONL scanned.
- Tests added/updated: no repository test files edited by this reviewer. Latest
  independent Contacts 69 + hook 12 + Workspace 18 = 99 passed, zero failed or
  skipped; backend/isolated HTTP/group 96 passed. Permanent parent regressions
  clear both reproduced P2 failures. Historical failures/attempts retained above.
- Blocking issues: none in scoped Phase 1 QA at final recorded hashes. Original
  schema, debounce, NUL, current-name search, technical resolver, LID-number,
  URL old-account commit and unmounted refetch findings all cleared.
- Remaining risks: large-source latency, same-account delayed navigation
  responses, visible UI, deployed build and real-source checks. No browser,
  restart, build or immutable candidate mutation performed by this reviewer.
- Release decision: scoped Phase 1 QA pass; review frozen. Deployment/activation
  and live acceptance remain parent's responsibility. PMS/Wiki gates do not
  prevent independent WA implementation, but prohibit claiming those integrations
  or persistent cross-source identity bindings are ready.
