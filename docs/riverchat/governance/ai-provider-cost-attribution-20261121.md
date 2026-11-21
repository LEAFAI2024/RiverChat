# AI provider cost attribution delivery ledger

Date: 2026-11-21 (Asia/Singapore). Coordinator and integration owner: BB2.

## Current release blocker

The isolated integration branch `codex/cost-call-attribution-integration-20261121`
at `cf9e7283ec` includes the existing D4 reporting candidate `7a218bdc`
(integrated as `cf9e7283ec`), with prerequisite `3cb466f7` -> `cff1c9fa92`
and `042b6fa7` -> `44b61bdab5`. This is **reporting-candidate integration only**.
It has not been deployed and does not meet source-call attribution acceptance.

Confirmed blocker: the existing Transaction capability identifiers are optional;
the real controller/AgentClient invocation path does not supply mandatory trusted
`moduleCode` and `actionCode`. A model/context/job label and an empty breakdown UI
cannot establish the origin of an outbound provider call. D4 owns the next shared
writer/schema/readback commit; each module owner owns its actual caller tags.

## Minimum contract

- Each new outbound AI/provider request must carry nonempty, bounded,
  server-owned `moduleCode` and `actionCode`, e.g. `file` + `open`.
- These fields are local accounting metadata. Do not append them to prompts or
  add provider requests. Do not infer them from prompts, model names, job IDs,
  generic context, or model-generated tool names.
- A real general chat/Agent entry explicitly supplies `chat.general` or
  `agent.general`; these must not become fallbacks for unmapped feature callers.
- Preserve the request/call identity, provider/model target, native response
  usage, and the monetary basis in the existing usage write. Distinguish a
  server-generated logical call ID from a provider-issued request ID. If an SDK
  does not expose individual provider requests, report that coverage limitation.
- Provider-reported amounts, configured-rate estimates, and unpriced costs are
  distinct. Missing response usage/cost is unavailable, not zero. Failed calls,
  retries, abort and resume must not cause cost duplication or lost evidence.
- Actual paid request purpose and downstream tool activity are distinct. One
  model response can produce several tool actions; its cost is counted once.
  Pure storage, SMTP/IMAP, viewer controls and API transport without a model call
  are non-AI operations, not fabricated LLM usage.
- Historical missing fields remain visibly legacy/unclassified; do not invent a
  backfill. New covered callers validate source codes in memory before calling
  the provider. Never discard already-consumed usage to hide missing metadata.
- No extra model/token/provider calls, pre-call database/network queries,
  per-call additional transaction writes, or synchronous reporting waits.
  Attach short fields to existing writes and reuse the existing read path.

## Owner, blocker, remedy and next delivery

The rows below are assignments and verified gaps, not claims of delivered code.
No unsubmitted row has a cost-specific SHA or acceptance evidence yet.

| Module / owner | Verified state and cause / dependency | Next independent delivery | Minimum alternative / current user impact |
|---|---|---|---|
| Shared writer, chat/agent, title/compaction / D4 | Reporting candidate committed; caller source IDs absent. Existing optional capability fields do not satisfy the new contract. | Shared types/schema, trusted caller metadata propagation, existing bulk writer and authorized readback; explicit general/title/compaction source tags. Provide exact branch/SHA and coverage tests. | Existing model/job estimates remain available; module totals are not accepted until real tags arrive. |
| Hub canonical attribution / Q with K contract review | Q confirmed messaging dispatch has authorized canonical capability, request/execution and tool-call IDs, but usage writer only receives job attribution. Q's `c766376d90` is not a cost commit. | Pass authorized source/action linkage at the real dispatch boundary; depend on D4's shared field contract. K reviews trusted mapping and multi-tool semantics, not the shared writer. | Pure forwarding is non-AI. Agent model cost remains recorded once; operation linkage is currently incomplete. |
| WhatsApp / W | Daily summary calls OpenAI directly. Usage can join the existing summary row, but central Mongo billing also needs a tenant/user ownership decision. | Preserve actual per-response usage/call IDs with `whatsapp.summary` in existing summary persistence and readback; identify a no-extra-write path into central reporting. | Honest summary-row readback is an intermediate deliverable, not central-ledger completion. No fabricated user billing or extra per-call insert. |
| Email / contacts / J | Cost-specific caller audit is in progress; no cost commit delivered. General feature-removal commits are unrelated. | Trace summary/draft/CRS and other actual AI calls, tag verified email/contacts actions and optional subject IDs, connect existing usage sink. | IMAP/SMTP and plain contact retrieval are non-AI. Unverified AI paths remain uncovered, not zero-cost. |
| PMS / FileX / Task / Work Order / D3; BB2 temporarily holds unanswered scope | Prior cost audit had not produced source-hook or commit evidence. This is a source ownership/interface gap, not an MFA or deployment blocker. | Identify actual AI/embedding callers versus API/storage operations; supply trusted action and document/task/work-order subject identity, then a scoped caller patch using D4's sink. BB2 will inspect source if the owner does not supply a result. | Preserve known chat costs and mark missing domain attribution; do not invent per-document prices. |
| SOP / form / todo / Office document AI / I; BB2 resolves uncovered owner | I delivered Browser audit only and is now checking the actual document/workflow provider entries. No Office-specific cost delivery yet. | Enumerate active model-assisted document/workflow entry points and the owner of each; implement only owned source hooks after shared contract is available. | Plain Office editor/file operations are non-AI unless an actual model call is established. Office coverage cannot be inferred from Browser activity. |
| Browser canonical actions / K; Engine provider wrapper / Browser owner | Viewer/MCP operations need no LLM by themselves. Engine's reported Codex SDK wrapper exposes turn usage but not individual provider request IDs or arbitrary provider metadata. | K supplies authorized canonical mappings. Engine owner establishes what individual-request evidence can be surfaced from its existing caller without another API request or prompt tokens. | Turn-level usage with truthful unavailable per-request IDs is an intermediate limitation, not satisfaction of per-request coverage. Infrastructure remains unpriced without evidence. |
| RiverChat STT/TTS / F | STT currently returns text without persistent native usage; deployed provider selection needs verification. F's latest Engine/AWS work is restricted to read-only checks. | Tag actual original STT/TTS response paths and reuse existing logging/usage persistence; keep runtime/provider verification separate from code tests. | Native seconds/characters may be reported as units only. No verified bill amount is claimed. |
| Voice Engine / BB2 temporarily coordinating separate Engine owner | Reported Engine metrics have session/room/model/audio seconds but lack request-ID/source tags; F does not own this Engine path. | Obtain exact Engine repository/runtime owner from F/Engine evidence, then assign existing metrics callback correlation and retention verification separately. | Keep measured audio duration separate from money; deployment/resource telemetry is not cost-ledger completion. |
| Memory / RAG / C with external MemoryCore owner | Remote embedding usage is discarded; L1-L3 credits are not provider bills; proxy/server-side embedding usage lacks confirmed mapping. | Preserve actual response usage and source/call IDs using owned existing persistence; identify external MemoryCore/proxy changes as explicit dependencies. | Read-only memory lookup has no extra model cost; injected text is included in chat usage once. Unavailable external usage remains unknown. |
| Calendar / P | Audited source branch has no Calendar API/sync/CRUD; deployment custom-tool configuration still requires read-only confirmation. | Publish explicit implemented/unimplemented coverage and verify available runtime configuration. Do not build Calendar just to manufacture cost rows. | Mark Calendar unimplemented in that source; Google login and Amenities bookings are not Calendar usage. |
| Images / vision / OCR / BB2 pending narrower owner assignment | BB2 source inspection found `OpenAIImageTools.js` explicitly leaves `resp.usage` TODO; DALLE3 invokes a separate image provider; OCR has an external service boundary. | Trace image generate/edit, vision and OCR callers; preserve native usage/request identity and plug an owned collector into the existing writer after D4 publishes its sink. | Existing text-model costs do not cover image provider bills. Missing image/OCR prices and usage remain unpriced/unavailable. |

## Shared acceptance evidence required

1. A stub provider observes the same request count and prompt/request content
   before/after instrumentation; no live paid calls are used for unit tests.
2. Each covered real entry supplies trusted source codes; client-supplied source
   spoofing and missing-source paths are rejected before a paid request.
3. The same call identity, provider/model, native usage and source tags survive
   existing persistence and authorized tenant-scoped readback. Include resume,
   retry, failure, abort and multiple actions sharing a model response.
4. Classified + legacy/unclassified + omitted priced amounts reconcile to the
   known-cost total. Report unpriced counts separately; top-N is not full coverage.
5. Measure JSON/BSON metadata delta per existing row and per logical provider
   call (including repeated prompt/completion rows), plus existing write/read
   p50/p95 with disclosed fixture, sample size and environment. No measurement
   has been completed by BB2 at this checkpoint; no zero-overhead claim is made.
6. For each owner record exact branch/SHA, changed paths, test receipt, review,
   integration SHA, actual image and runtime acceptance. Sent requests and code
   builds are not delivery or production acceptance.

## Evidence and scope at this checkpoint

- BB2 verified the clean D4 candidate and inspected writer/schema/controller
  source. General caller source fields are still absent at this checkpoint.
- D4 reports UI 3/3, aggregation 12/12 and usage API 150/150 on its existing
  candidate. BB2 has not yet rerun these on the isolated integration branch.
- Requests were delivered to D4, K, Q, W, J, D3, I, F, C, P and Browser owners.
  Shared candidate `cf9e7283ec` was sent to D4. This records coordination only.
- Integration dependency installation is running independently. No cost feature
  has been deployed, and no runtime/business data was changed for this ledger.
