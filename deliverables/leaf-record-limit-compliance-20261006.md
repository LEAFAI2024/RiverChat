# Code Integrity Compliance Report

## Skill
- code-integrity-no-fabrication; karpathy-guidelines; leaf-repo-governance.

## Task Summary
Remove adapter-imposed record ceilings in LEAF community and work read/capture paths; inventory MCP connections separately from registered and live-tested tools. Changes are loaded only in the isolated local 33090 demo.

## Files Changed
- packages/api/src/leaf/work: community-tools.ts, client.ts, read-client.ts, assistant-tools.ts, service.ts, store.ts, payload.ts and their scoped tests.
- packages/api/src/leaf/login/http.ts; packages/api/src/agents/__tests__/initialize.test.ts.
- client/src/data-provider/Leaf/work.ts and tests; packages/data-provider/src/api-endpoints.ts, data-service.ts and endpoint tests.
- Isolated candidate/resolver, manifest-owned start/stop pin files, OpenSpec and these deliverables. Existing unrelated changes remain unstaged and untouched.

## Fabrication Risk Removed
- An adapter default of 20 is no longer presented as the accessible user population. Source-returned data remains explicitly bounded by the source; no community census is fabricated.

## Hidden Fallback Removed
- No replacement numeric default is injected into remote requests. Omitted limit stays omitted; explicit caller page size is passed to the source for validation.

## Silent Error Handling Removed
- No source error is converted to an empty successful Task or full inventory. Existing RPC, identity, Group, source pagination and payload validation remain mandatory.

## Cosmetic Reframing / Euphemistic Wrapping Removed
- The inventory distinguishes discovered catalogs, registered chat tools and actual successful reads. Wiki 401 and the previously observed local source MySQL 1130 are not relabeled as working integrations.

## Required Field Handling
- Group and identity remain required. Member search requires a house verified in the same run and Group. No invented house or recipient identity.

## Source Evidence Handling
- PMS and Access live tools/list; local Work Read tools/list with JSON/SSE Accept; supplied Wiki catalog marked unrefreshed; local Python registry inspected separately (41 entries, not an MCP server).

## Fail-Closed Behavior
- Authorization, Group isolation, exact IDs, canonical payload/hash and JSON byte/depth/property guards retained. Oversized or invalid replies fail explicitly rather than being shortened to first N rows.

## Physical Deletion Evidence
- Removed local max/default 20/50 rules, five-ID capture ceiling, local work page/offset ceilings, Task/Subtask association ceilings (including 1,000 Tasks and 10,000 references), conversation-related Task ceiling and default recent-attempt cap.
- Removed injected subtask_limit and facility slot/item limits; availability no longer forces include_bookings=false.
- SQL association LIMIT guards and their bound parameters were deleted, not merely increased.

## Source-Code/Content Inspection Evidence
- Inspected executable adapter schemas, remote arguments, response parsing, storage validators/SQL, sync loops, HTTP parsing, frontend query validation and shared endpoint generation.
- Inspected official API/MCP documentation, live tools/list schemas, startup resolvers/pins and process manifest.

## Search Evidence
- Searched maxTaskDetailSubtasks, maxSubtasksPerTask, maxSyncedSubtasksPerTask, maxWorkOrderReferenceTasks, maxWorkOrderReferenceCandidates, maxWorkOrderSubtaskReferences, maxConversationRelatedTasks, maxWorkPageSize, maxWorkPageOffset, maxGroupSyncHistoryPageSize, maxGroupSyncHistoryOffset, subtask_limit, slot_limit_per_item, default(20), max(50), LIMIT and slice patterns in scoped work adapters, storage, frontend/shared endpoints and tests.
- Deleted ceiling identifiers are absent from the active implementation; negative assertions may retain names to prove arguments are omitted.
- Remaining UI page sizes navigate successive pages and are not total caps. Group-scope batch guards, query-length and JSON byte/depth/property protections remain; mutation/composer batch guards are outside this read-result cleanup. This is not a claim that every numerical guard in the repository was removed.

## Tests Added / Updated
- 8 API suites: 268 tests passed.
- Real PostgreSQL suite: 19 tests passed; 1,001 referenced Tasks and 10,010 Subtask references were queried successfully beyond former ceilings.
- Frontend Leaf work suite: 42 tests passed.
- Scoped API lint and shared data-provider build passed; candidate API bundle built successfully.
- These 329 tests include synthetic test fixtures, not invented live business records. HTTP integration cases skipped by their environment gate are not counted as passed.

## Blocking Issues
- Full Group data synchronization still needs successful source database reads; catalog discovery alone does not solve the previously observed MySQL rejection.
- Wiki/forms integration remains postponed; its authenticated tools were not tested in this change.

## Remaining Risks
- Official PMS server limits still apply (houses/members up to 50, Group-role users/facilities up to 200, bookings up to 500). Removing our ceilings does not bypass them or prove completeness.
- Exact house lookup parses the current official text-row format and rejects malformed ID rows; upstream format changes require adapter review.
- No sending, booking mutation or business write was tested or enabled. No complete resident census claimed. Visible browser UI acceptance is separate from authenticated HTTP verification.

## Release Decision
- PASS for scoped regression and isolated local loading; not production release or full upstream-data acceptance.
- Candidate SHA256: E8B59CF302988E2142EADB9CA2B08C5571C51F12F51640E8DFCFD48F6D820106.
- Resolver SHA256: DBE88BBE5B55A42F99061C2EE31B739BEDE39CEEEC626E454F0329ADED7ABBC6.
- start-leaf-chat.ps1 verified PostgreSQL, MongoDB, API and web readiness. No production service restart and no agent-created browser process.
- Authenticated HTTP chat [internal session ID redacted]: login/context/chat/stream HTTP 200, Group 764 FRESH; leaf_find_houses, leaf_find_house_members and leaf_get_facility_items returned success=true with official source tool names and a final event. Member lookup used a deliberately nonmatching diagnostic query, not a real contact/message. Login took 19,584 ms in this cold probe; this change does not claim to fix login latency.
