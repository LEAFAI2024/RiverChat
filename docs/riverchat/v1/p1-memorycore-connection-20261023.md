# P1 MemoryCore connection — implementation record

This record is separate from the original RC-V1-BUILD-001 proposal. The user
directly requested actual AI memory integration on 23 October 2026, and then
confirmed the original V1 workflows and real-path verification requirements.

Owner: this chat-memory implementation window. RiverChat baseline:
`cb525b2bb2cc0a47ec2cd6f04763ede5ed5a6ba6`. Task worktree:
`memorycore-chat-integration`; branch `codex/memorycore-chat-integration-20261023`.
The primary checkout and its pre-existing modifications are outside this batch.

## Selected V1 backend and workflow

The selected MemoryCore backend is **SQLite with local profile storage** and
remote model extraction. This batch does not enable TCVDB, Mongo MemoryCore,
local inference, or GPU dependencies. RiverChat continues to use its existing
Mongo models for authenticated users, chat sources and durable capture state.

Authenticated chat -> persisted complete source messages -> durable capture
record -> source/consent/generation revalidation -> scoped v3 capture -> existing
MemoryCore extraction -> scoped v3 retrieval -> source/generation revalidation
-> bounded, inspected dynamic model context.

Each owner receives a server-generated private agent namespace. The namespace
includes deployment, native tenant, user and memory generation; it is not the
shared agent template. Session identities also include that namespace. This
prevents the existing team+agent profile aggregation and session-only L0
pipeline query from joining two private owners. Shared authorized work remains
in its existing work/handoff scope; private chat capture does not publish it.

Native Memory remains the concise-preference authority. Notebook is used for
explicit Notebook requests. Historical context must respect newer user
corrections and current official work records.

## Current code and checks

- `packages/data-provider/src/config.ts`: optional `memory.tencent` connection,
  SQLite-only backend, explicit development HTTP, request/response/context bounds.
- `packages/api/src/memory/tencent/scope.ts`: opaque owner/generation/session
  identities, with no shared default addressing.
- `packages/api/src/memory/tencent/client.ts`: bounded v3 transport, credential
  redirection refusal, response scope validation and partial-capture rejection.
  Before content is sent it requires the patched gateway's readiness capability;
  an old gateway that ignores idempotency fields must not receive user content.
- `packages/api/src/memory/tencent/context.ts`: quoted historical context,
  record/version references, combined token budget and before/after revocation
  checks. Unavailable memory is distinct from a successful empty retrieval.

Executed in this worktree before the readiness follow-up:

- `npm ci --ignore-scripts --no-audit --no-fund`: passed, checkout-local lockfile
  dependencies; no borrowed dependency junction.
- `npm run build:data-provider` and `npm run build:data-schemas`: passed.
- `packages/data-provider`: `node ../../node_modules/jest/bin/jest.js
src/tencentMemory.spec.ts --runInBand --watch=false --coverage=false
--testResultsProcessor ../../config/junit.cjs`: 11/11 passed.
- `packages/api`: same guarded command for
  `src/memory/tencent/client.spec.ts src/memory/tencent/context.spec.ts`:
  18/18 passed. Transport tests use a local synthetic HTTP peer; these are
  protocol/failure tests, not evidence of real MemoryCore extraction.

Readiness follow-up, full typechecks, terminal capture/context wiring, durable
repository, real MemoryCore SQLite pipeline, deletion, repeated login and model
reply acceptance are **not yet verified** at this checkpoint. Tencent gateway
prerequisites and the durable repository are independent worker batches.

## Runtime and data boundary

No running formal RiverChat container, production configuration, private user
record, or customer communication was changed. Private data activation stays
closed until the selected actual service path passes the required tests.
The old Tencent L2/L3 team+agent behavior is not being represented as a generic
per-user core fix: privacy depends on the server-owned mapping across all calls.

Next: finish the runtime and persistence hooks, integrate the independently
tested SQLite gateway prerequisites, exercise two synthetic owners through the
actual service, compare typecheck diagnostics with the parent in the same
dependency environment, and submit exact commits/evidence to BB. P2 bounded
cache is being implemented in a separate worktree. P3/P4 acceptance remains
separately tracked; this record does not mark those phases complete.

## Integration checkpoint — 23 October 2026

Storage commit `37ef49796a1056b632168df43303dd9e72540d36` was integrated as
`b2356182a` in this task tree. Its seven data-schemas paths provide durable
owner/generation state, source-reference-only outbox, leases, retries and bounded
source validation on standalone Mongo. The owner reported 30 real Mongo tests;
this tree independently rebuilt data-schemas and passed its workspace typecheck.

Additional changed paths are `memory/tencent/{runtime,host,completion,tools}.ts`,
their tests, agent initialization and the request/resume completion wiring.
`api/server/services/memoryCore.js` only supplies application dependencies.
Native source deletion/version changes and consent revocation block retrieval;
this does not claim physical removal of external memory or deletion of already
persisted historical tool output.

Cost policy: no automatic memory search on tool registration, no separate LLM
classifier, no default full profile read. Search returns at most three records
per call, at most two calls per turn, with a shared 768-token memory-content
budget. Protocol/status strings and tool schema have additional fixed overhead;
counting uses `o200k_base`, not a measured provider invoice. This is not a
total-model-cost cap. Profile retrieval is explicit. Background
extraction has separate cost and has not been measured with a real provider.

Executed checks in this tree:

- `npm run build:data-provider`: passed after rebuilding the changed schema.
  The first runtime test exposed stale generated provider output; it was not
  accepted as a passing integration run.
- `npm run build:data-schemas`: passed.
- data-schemas `node --max-old-space-size=4096 ../../node_modules/typescript/bin/tsc --noEmit --pretty false`: passed.
- API `npx jest src/memory/tencent --runInBand --testResultsProcessor="C:/Users/LIN SHIH WEI/.codex/worktrees/memorycore-chat-integration/LibreChat/config/junit.cjs"`: 33/33 passed.
  Three tests use real Mongo with a synthetic remote MemoryCore client: durable
  queue across runtime recreation, consent revocation, and deleted-source block.
  Four tool tests cover shared concurrent budget, failed-call cap, per-factory
  budget reset and no lookup merely from registration. These do not establish
  real-provider quality or actual total cost.
- data-provider `npx jest src/tencentMemory.spec.ts --runInBand --testResultsProcessor="C:/Users/LIN SHIH WEI/.codex/worktrees/memorycore-chat-integration/LibreChat/config/junit.cjs"`: 11/11 passed.
- `git diff --check`: passed at this checkpoint.
- API full typecheck at 4 GB: failed with heap exhaustion, not a pass. The 6 GB
  run found stale provider declarations and a new request tenant typing issue;
  provider was rebuilt and request typing corrected. A fresh full check is in
  progress; baseline comparison is still required.

Independent Tencent prerequisite commit
`9f2db06c89fb0d6a97943ae8fbe6000d3171e1ea` reported 22 SQLite/gateway tests.
Synthetic extraction pipeline/restart checks are a separate ongoing test batch.
No real-provider cost result, authenticated chat acceptance, worker restart
redispatch, native Memory correction/deletion integration, or deployment is
claimed complete. Daily Log provenance is explicitly excluded and coordinated
with BB as a separate owner batch. No browser process was launched.

Subagent source review found three additional integration defects: missing
event-driven executor registration, budget reset on HITL resume, and capture
enqueue before FINAL publication. The executor now has explicit schema and
request/agent-bound loader registration, with a focused resolver test. Capture
was moved after FINAL publication in request and resume; enqueue can still delay
job cleanup, so this is not a complete latency acceptance result. Persistent
turn-budget reservation is being implemented as a separate data-schemas batch;
the existing closure-only budget must not be treated as resume-safe.

The subsequent 6 GB API typecheck completed with no diagnostics in the new
MemoryCore paths, but other workspace diagnostics remain. Baseline comparison
and rerun after registration changes are pending. ESLint of memory/tencent and
the changed provider files passed. Completion tests raised the API focused suite
to 39/39 before the new execution-binding test. These are implementation
checkpoints, not authorization to enable private data or deploy.

## Durable budget and dispatch follow-up

Integrated budget commit `22511e6bdea6088b6941ec5f95f6a2c8e8d3dc76` as
`88e128942`. Budget ownership includes deployment/tenant/user/trusted foreground
turn identity. Each call reserves a non-refundable share (default 384 tokens);
CAS caps both calls and total tokens, even across recreated resume runtimes.
Changed limits on an existing turn are rejected. An absent trusted turn identity
blocks search rather than inventing a new budget.

The resolver now denies trusted child execution contexts, including same-ID
self-spawn. `agents/run.ts` strips the private tool from self-spawn definitions
and a copied registry without mutating the parent. ToolService changes are only
dependency wiring. A secondary review confirmed both the event dispatch route
and child-scope denial statically.

- API focused MemoryCore command above: **45/45 passed**, including actual Mongo
  concurrent reservations through multiple runtime factories with one turn ID.
- API `npx jest src/agents/run.spec.ts src/memory/tencent --runInBand
--testResultsProcessor="C:/Users/LIN SHIH WEI/.codex/worktrees/memorycore-chat-integration/LibreChat/config/junit.cjs"`:
  80/80 passed at the preceding checkpoint; this includes 36 general run tests.
- API `npx jest src/agents/__tests__/run-codeTools.test.ts --runInBand
--testResultsProcessor="C:/Users/LIN SHIH WEI/.codex/worktrees/memorycore-chat-integration/LibreChat/config/junit.cjs"`:
  **21/21 passed**, including keeping private history off same-ID self-spawn.
- Independently reran Tencent `node node_modules/vitest/vitest.mjs run
src/gateway/pipeline.test.ts src/gateway/capture.test.ts src/gateway/health.test.ts`
  from its MemoryCore directory: **23/23 passed**. Real gateway/SQLite and
  synthetic model; token usage/monetary cost unavailable. Pipeline test commit
  `2687ed0d144d6dca10091b4af78a395e789399c6` follows prerequisite `9f2db06`.

Still not accepted: real-provider quality/cost, L2/L3 extraction, browser login
and actual authenticated end-to-end chat, automatic outbox restart scheduling,
native Memory correction/deletion propagation, physical erasure and historical
tool-output withdrawal. No production deployment or private-data activation.

Final follow-up checks: full API typecheck found one new tool-schema TypeScript
diagnostic (generated schema had not proven its required `type` field). The
registration boundary now validates that field, and its owning-workspace tool
suite passed 7/7. A mistaken root-level Jest invocation failed before running
tests because it selected the root Babel configuration; it is not counted as a
passing run. The corrected invocation from `packages/api` passed. Full typecheck
is being rerun after the actual schema fix; no check has been weakened.

BB separately confirmed Daily Log provenance was integrated as `b1d027d55` with
its own tests and recovery ref. This is coordination information, not a change
in this MemoryCore batch.

API build follow-up: `npm run build --workspace=@librechat/api` initially failed
isolated declaration generation for inferred response types and instruction
constant. Explicit interfaces/annotations fixed that failure; the same build
then passed, including declarations. A Node require smoke confirmed exports for
`createTencentMemoryHost`, `captureCompletedTencentTurn` and
`resolveTencentMemoryTools`. The subsequent full 6 GB API typecheck completed
without diagnostics in this batch's paths, but still failed on other paths;
this is not a passing workspace typecheck or completed baseline comparison.

## Code Integrity Compliance Report

- Skill: `code-integrity-no-fabrication`.
- Task summary: opt-in SQLite MemoryCore transport, owner-bound capture and
  retrieval, real executable search registration, persistent per-turn budget.
- Files changed: `memory/tencent/*`, memory export, agent initialize/run and its
  self-spawn test, API request/resume and tool-loader wiring, provider config/test;
  separate storage/budget commits contain their exact data-schemas scopes.
- Fabrication risk / hidden fallback / silent errors / cosmetic reframing:
  no substituted business records or success-on-provider-failure; failure is
  unavailable, not an empty successful lookup. Synthetic model tests are labelled.
- Required fields / source evidence / fail-closed: owner, service, credential,
  readiness capability and turn identity are required; source hash and fresh
  consent rechecked; old/mismatched scope never injected.
- Physical deletion: no filesystem or business-record deletion requested or
  performed in this batch. External physical memory deletion remains unaccepted.
- Inspection: read transport parsing/body limits, storage CAS/source selectors,
  authorization, SDK event dispatch, request/resume save/publication, child scopes.
- Search evidence: `rg` for catch/fallback/mock/default/return-null/return-true/
  success/TODO/legacy/unknown across Tencent adapter and provider tests. Matches
  include explicit test mocks, documented optional absence, typed error handling,
  and disabled/configurable defaults; they are not real service acceptance.
- Tests: commands and actual results above; no browser launched. Gateway test
  root and child Node PIDs were checked absent after the independent run.
- Blocking issues / remaining risks: real provider usage/cost and authenticated
  chat acceptance, restart redispatch, native correction/deletion, physical
  erasure and old tool-output invalidation are not completed. Full typecheck and
  baseline comparison remain unaccepted; Lighthouse was not run because its
  browser launch requires the separate explicit approval in repository policy.
- Release decision: **blocked for real private-data activation and release**;
  tested implementation modules do not imply V1 completion.

## Final same-environment baseline comparison

At source `b9578a09`, the clean task checkout was temporarily switched to
`cb525b2` with the same package-lock/dependencies; baseline provider and schemas
were rebuilt. API full no-emit check at 6 GB produced 20 diagnostics. After
restoring `codex/memorycore-chat-integration-20261023` and rebuilding provider,
schemas and API, the identical check produced the same 20 diagnostic lines:
`Compare-Object` difference count **0**. Full check remains failed, not green.
Baseline provider full check reproduced the same two Nextcloud test diagnostics.

The restored exact candidate passed **102/102** API/agent tests across seven
suites and **11/11** provider tests. Raw JUnit and baseline/candidate typecheck
receipts, commands and SHA256 hashes are retained outside the disposable tree at
`D:/LIN_RD/_records/LibreChat/memorycore-integration-20261023/receipt.md`.
No source was discarded during the baseline switch; the branch was restored
clean. Cross-repository adapter-to-gateway verification is the next check.

## Final adapter bridge and handoff

Source follow-up `89518662e1eb9671783753e4b833482c2b371b8b` catches budget
authorization-storage exceptions at the runtime boundary and distinguishes
access denial from a missing turn identity. Tests prove diagnostics are not
exposed and no budget row is written after authorization failure.

At this source: API build, scoped ESLint and **103/103** API/agent tests passed.
The final 6 GB full API typecheck again has exactly the baseline's 20 diagnostic
lines, with zero differences, and remains failed overall. Final raw diagnostics
and `api-final-tests.xml` are retained alongside the original receipts.

Tencent test commit `363dc160bd1ff9fd8e12b89c9375be0ba7f51e7c` adds an explicit
adapter opt-in. This owner independently ran the 3 gateway suites against the
actual API build for `89518662e`: **24/24 passed**. API artifact SHA256 is
`41790645390a414e62eee24ab54b86af8536b529093238c1d4fb24d3806c0281`.
Real `createMemoryNamespace` and `createTencentMemoryClient` performed readiness,
capture and search against actual gateway/SQLite/extraction, with two synthetic
users and one human conversation ID. User-specific agent/session isolation,
immediate idempotent retries and retries after gateway/client reconstruction
were verified. The adapter made two synthetic model calls, one per user;
3016 ms and 3007 ms retry observation windows both stayed at 2 -> 2.

The direct protocol comparison observed three calls (one user's marker twice).
That repeated extraction is a remaining background-cost investigation, not a
claimed optimum. Neither scenario supplies provider token usage or real fees;
neither proves real-model quality or authenticated browser chat acceptance.
L2/L3 extraction remains unverified.

Final bridge evidence is in
`D:/LIN_RD/_records/LibreChat/memorycore-integration-20261023/`:
`gateway-final-tests.json`, `adapter-final-895186.json` and its `.adapter.json`
companion. The test runner/root/child PIDs and adapter ports were checked absent
after exit; no browser was launched. Main source is clean and every intended
file committed. Disposable ignored paths are checkout-local node_modules,
workspace dist, JUnit files and generated logger/audit files; no private env file
or uncommitted source exists. Receipts are outside the disposable worktree.

Runtime prerequisites for eventual activation: selected patched SQLite gateway,
JSONL mirror disabled, owner-bound mapping on every call, matching configured
service identity/credential, fresh user memory consent/permissions, stable
foreground turn identity, rebuilt shared packages and API. These are not an
instruction to switch on real private data now. Automatic outbox restart
dispatch, native Memory correction/deletion propagation, verified physical
erasure and old tool-output withdrawal, higher-level profile extraction and
real-provider/browser acceptance are still not delivered. Existing full
typecheck diagnostics and unrun Lighthouse remain explicit release gates.
