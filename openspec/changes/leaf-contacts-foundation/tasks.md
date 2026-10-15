# Contacts delivery checklist

- [x] Obtain user approval for implementation and independent sub-agent QA.
- [x] Inspect existing WhatsApp source, group-name and message-name code.
- [x] Define shared WhatsApp Contacts response and source name fields.
- [x] Implement read-only contacts paging/search and shared display-name policy.
- [x] Verify real SQLite schema, failures, paging and account isolation.
- [x] Add Contacts UI, session-scoped queries, sidebar and route.
- [x] Connect exact-contact navigation to the existing WhatsApp workspace.
- [x] Add and verify Contacts/source/relationship/interaction persistence.
  - [x] Add and verify exact WhatsApp source-ID links and captured-message references.
  - [x] Verify source-to-registry service with real isolated PostgreSQL and SQLite.
  - [x] Wire persistence into source runtime/API and Contacts detail UI; automated integration verified, not activated.
  - [x] Add verified community source links and Group-role relationships; persist exact PMS user/Group/role IDs without merging WhatsApp identities. Evidence: `archive.ts`, `archive.spec.ts`, `community.ts`, and `directory-verification.md` (79-test isolated PostgreSQL verification).
- [ ] Connect authorized PMS contact reads and verified Wiki profiles.
  - [x] Recheck live PMS contact tool inputs and existing Wiki transport/profile references; record our remaining adapter work in community-contract-inventory.md.
  - [x] Verify real contact/profile response fields and implement source adapters; service-token replay is not logged-in user permission acceptance.
  - [x] Wire bounded PMS Community contact reads through the existing authorized source runtime, archive and Contacts UI; source/module verification only.
    - [x] Add PMS local snapshot archive, scoped HTTP router and runtime factory; source automated verification only.
    - [x] Add English Community tab, local search/details and explicit Sync; source/component verification only.
    - [x] Reuse caller transaction for Foundation scope checks and verify with a real single-connection pool.
    - [x] Mount the Community factory in the shared source runtime and verify native identity/permission guards at module level; this is not active-candidate acceptance.
    - [ ] Verify actual native-user access in the coordinated running candidate, including authorized and denied Group reads.
    - [ ] Connect Wiki profiles under their existing source authorization policy.
    - [x] Add bounded exact-unit resident lookup from verified House/member responses under existing `MODULE__VISITOR` read rights. Full resident enumeration remains blocked by the upstream MCP pagination contract in `resident-full-sync-mcp-issue.md`.
    - [x] Verify source completion semantics before offering an all-contacts total; the inspected house/member catalog provides bounded limits but no continuation cursor. Evidence: `community-contract-inventory.md`; Community UI labels results as bounded and does not claim a complete total.
- [x] Independent review and remediate findings.
  - [x] Retain original continuation QA report and reproduce its four additional defects.
  - [x] Repair and independently verify all four continuation findings (456 tests and 79 probes).
  - [x] Repair and independently verify integration IC-01/IC-02 (548 backend/native and 170 canonical frontend tests; seven real-PG probes).
  - [x] Final independent retest of the test-only deterministic cache-cleanup assertion (two focused 68-test passes and canonical 170-test pass on the final frozen hash).
  - [x] Independently verify new PMS/Wiki adapters and repair F1/F2 (187 tests and original context/timestamp probes); preserve separate source-only acceptance.
  - [x] Independently verify Community archive/HTTP/factory/UI and repair sidebar/nested-pool issues (79 backend and 59 frontend tests); deployment acceptance remains separate.
- [ ] Freeze a coherent candidate with the deployment owner, run canonical preflight and coordinate activation without disturbing other work. Frontend/API/provider isolated outputs now build; they are not frozen or active.
- [ ] Visible desktop/mobile tests, refresh, account switches and timing evidence.
- [x] Record outstanding integration limits; do not label them complete.

Checked implementation items mean source and automated verification, not live
deployment. Phase-one evidence is in `phase-one-verification.md`. The PMS
Community archive preserves exact Group/user/role relationships separately;
automatic identity links between PMS, Wiki and WhatsApp are not implemented.
Wiki source adapters and live read-only parser replay are recorded separately in
`source-adapter-verification.md`, but Wiki profiles are not wired into Contacts.
WhatsApp and bounded PMS Community persistence are wired into source runtime/API
and UI, but are not an activated candidate or deployed user feature.
Continuation evidence is in `continuation-verification.md`; source integration,
independent findings/repairs and deployment gates are in
`integration-verification.md`, `integration-review.md` and
`deployment-handoff.md`. Failed full frontend type/build contract checks and
actual-browser acceptance remain open; no live 500 ms claim is made.

Current Community directory continuation is recorded in directory-verification.md
and the independent directory-review.md. Its PMS local archive/router/UI source
does not certify complete resident coverage, deployment or Wiki/Google integration.
