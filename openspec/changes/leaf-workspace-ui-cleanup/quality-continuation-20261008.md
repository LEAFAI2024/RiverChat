# Quality continuation, 8 October 2026

## Current acceptance decision

Whole-product quality remains **blocked / incomplete**. The paired v3 deployment
is still active (API process 261896 on 33080 and frontend process 263288 on
33090 at this inspection). New Work Order, Task and WhatsApp changes below are
source candidates, not deployed fixes. Earlier cold-switch failures are retained
in live-quality-v7-20261007.md; successful new samples do not erase them.

## Independent main verification

Main inspected the actual Work Order retirement/cache subscription code and
WhatsApp audio and Message rendering code, not only the owner reports.
Current hashes match the supplied source freezes. Scoped diff whitespace check
passed; Git reported only existing LF-to-CRLF conversion warnings.

From client cwd, Main ran:

```text
node --max-old-space-size=2048 ../node_modules/jest/bin/jest.js
  src/data-provider/Leaf/workorders.spec.tsx
  src/data-provider/Leaf/hooks.spec.tsx
  src/components/Leaf/WhatsApp/Message.presentation.spec.tsx
  src/components/Leaf/WhatsApp/Media.audio.spec.tsx
  --runInBand --coverage=false --no-cache --silent
```

Result: four suites, 166 tests passed; zero failures; exit 0; 80.798 seconds.
These overlap the owners' 249/231 checkpoints and must not be added together.
The tests use controlled external-I/O fixtures; they are not live provider,
microphone, delivery or model acceptance.

## Visible-browser checks on active v3

The existing user Chrome tab was reused. No browser process or tab was created.
Temporary click diagnostics were removed and Runtime telemetry disabled.

- Refreshed A, clicked B: requested button was captured by a temporary click
  listener. Correct B route/title appeared; input was initially disabled at
  an automation-inclusive upper bound of 1,170 ms, and was enabled at the next
  observation. This was not a 500 ms input-event-to-paint measurement.
- Refreshed B, clicked A: correct A title/route; input initially disabled at
  1,175 ms and later enabled with six message groups.
- Two additional immediate refresh/opposite-button checks, including locator
  waiting for the sidebar: correct B and A titles/routes and enabled inputs at
  upper bounds of 1,210 and 1,234 ms respectively. No nine-second delay was
  reproduced in these samples. They do not establish p95 or long-session health.
- One bounded snapshot-poll attempt ended before its sidebar target appeared;
  no click occurred. It is not counted as a successful navigation test.

Resource timings in one refreshed B-to-A sample: context 50 ms; auth refresh
32 ms; initial messages 206 ms; background access sync 5,519 ms; later A detail
and messages 53 ms each, conversation binding 32 ms. The background sync duration
does not by itself prove that it blocked navigation.

One subsequent warm A-to-B sample recorded the actual DOM click timestamp with
a temporary MutationObserver rather than tool-call duration. Correct B title
appeared 299.9 ms after the click, the next animation-frame callback ran at
361.4 ms, and the matching composer became enabled at 519.6 ms. This is one
warm sample, not a cold-start/p95 pass. All listener/observer globals were
removed and Runtime telemetry disabled after reading the result.

## Source-confirmed findings and pending work

Work Order hooks previously discarded route caches on every unmount. The frozen
patch uses bounded same-session caches and clears mounted data on retirement,
authority failure and failed refetch. It does not create another permission
system. Main's refresh-failure eviction line is also pending deployment.

The WhatsApp owner reported a separate source-confirmed forward-confirmation
gap. Main inspected Forward.tsx and send.ts: the confirmation sends source IDs
and a boolean, while content evidence is created only after POST. A source
updated between preview and submission could therefore differ from the approved
preview. The owner has a narrow repair/test lease; no actual forward is being
sent, no global self-send permission is added, and candidate freeze waits for
that patch. This is a static finding, not a reproduced provider transmission.

Read-only sidebar review found positional virtual-row reuse without a
conversation-ID key on Convo. Its menu/rename state can outlive the conversation
occupying that position. A narrow regression/fix is in progress. This is not
claimed as the established cause of the earlier failed live clicks.

ChatRoute also has an identity-readiness gap in its source gates. An ID guard
alone could cause an indefinite spinner; no speculative guard-only patch has
been applied. Initial context requests remain unbounded. These require exact
tests and source-owned handling, not guessed role/identity defaults.

Main subsequently reproduced a route-state split on active v3: starting at B,
click A, then browser Back. URL returned to B and 44 B message groups were
rendered, but the title stayed `New chat` and the composer was enabled. A second
observation confirmed the split persisted. No message was submitted. Reload was
used to restore the normal page. The ChatRoute source owner now has a narrow
regression/repair lease for POP navigation and conversation-identity alignment.
This finding does not establish the earlier nine-second delay's cause.

## Conversation repair source checkpoint

The authorized source owner added a conversation-ID key to `Convo`, and made
ChatRoute re-enable its existing detail query/initializer when the active atom
does not match an existing route ID. ChatView is not mounted for that mismatch.
Matching query data and authenticated initialization are required; this is not
a spinner-only repair or an invented conversation fallback.

Owner before/after evidence: row identity 2 failed / 12 passed before, 14 passed
after; ChatRoute 3 failed / 14 passed before, 18 passed after. Main independently
reran both current suites from client cwd with single-worker Jest, no coverage,
no cache and a 2048 MiB V8 heap limit:

- `Conversations.test.tsx`: 14 passed, exit 0, 14.324 seconds.
- `ChatRoute.readiness.spec.tsx`: 18 passed, exit 0, 17.392 seconds.

Main verified these SHA-256 source hashes against the owner checkpoint:

```text
Conversations.tsx         6687AED72AF6C068CCC114B779698448459CF32AC727AAB261092FC39976465E
Conversations.test.tsx    1CFD88A9DF4DBE99923A79DBE550610C31BA16E80212A2F2CDC62493FD5BA016
ChatRoute.tsx             8069FF45AC1C1C7057042B106ED52034C5636A3153539E6523D81EBF2D5E1761
ChatRoute.readiness.spec  104A12814040AC68710FB331FC41E0935CEB36D8B4874AD3CEA13E45E8BF962A
```

The row tests use a stateful Convo substitute to test React identity; they do
not prove real menu pointer geometry. Route tests exercise router/Recoil/query
coordination but substitute ChatView and useNewConvo side effects. Main inspected
the actual useNewConvo setter/navigation path separately; live POP acceptance
on the newly built pair is still required. These changes are not deployed yet.

## Startup hang protection in progress

Read-only source tracing confirmed that Auth cold restore waits for an initial
context GET with neither timeout nor abort signal. A separate authenticated
provider read also has no deadline; it is not the same request. The authorized
repair lease is limited to startup.ts and startup.spec.ts, using a local 10-second
deadline and a transient transport error so existing recovery/Retry can run
without forced logout. This deadline is a hang-protection policy, not a 500 ms
performance pass or proof of the previous nine-second delay's cause. The provider
read is not silently changed by this lease.

The startup source repair is now complete and frozen. Main inspected the actual
timeout/signal/race/error/finally path and independently ran startup.spec.ts plus
the unchanged AuthContext.lifetime.spec.tsx using auth-lifetime.jest.config.cjs,
maxWorkers=1, no coverage/cache and a 2048 MiB V8 heap limit. Result: two suites,
56 tests passed, exit 0, 9.436 seconds. Owner's pre-fix startup regression had
four failed and seven passed. Final hashes:

```text
startup.ts       F3108E5A4CB75E8A3202D61121834A1710FD8E8A52820ECDB44145707CDD463B
startup.spec.ts  781457E67B7C2819751367FC37E1004AEAFBF8212DCA2DA9B9B27F43FB1DD6C9
```

Source review further explains the observed New chat heading: ChatView displays
that heading when route ID and conversation atom ID differ. POP returning to B
while the atom remains A is sufficient; no write of `new` into the atom has been
established. The route test's initializer substitute does preserve the existing
replace-navigation behavior, but actual browser-history metadata and model/
template construction still require live acceptance.

## Additional current-v3 read-only UI checks

Main reused the same visible Chrome tab to open Notebook/My Notes, Daily Log,
To-Do/Finished, To-Do/Recurring and return to Chat History. These observations
showed their expected headings and controls, and chat returned to B with an
enabled composer; no blank/login page was observed in this sample. No note,
snapshot, reminder, schedule or message was created/edited/deleted/sent. One
Daily Log locator incorrectly used role button; it timed out without action.
Fresh accessibility state identified role tab and the corrected click succeeded.
This tool-selection mistake is not recorded as an application defect or pass.

Daily Log exposes source-derived manual snapshot saving and explicitly says
automatic scheduling is not connected. One-time To-Do explicitly says automatic
notifications are not connected. Recurring exposes the existing Scheduled chats
UI with zero current schedules. These unfinished capabilities are not marked
complete by navigation checks. Tool-call times are not event-to-paint metrics.

Main also opened Skills (four existing skills), Prompts (empty state), Memories
(visible Loading followed by the empty state), and Agent Builder (configuration
form). These are sidebar panels, not separate main-chat routes. Main did not
select a prompt, toggle memory settings, create an agent or execute tools.
Returning to Chat History left B's route/title and enabled composer intact.
These checks cover panel opening, not every edit/search/tool action.

A bounded process-memory snapshot during this continuation showed the largest
listed Node working set at 1,115 MiB and active API at 595 MiB. No 20 GiB
PowerShell process was reproduced in that snapshot. No process was killed;
this does not prove the intermittent memory problem is resolved. All main Jest
checks above ran sequentially with explicit heap limits; heap limits are not
total RSS caps.

Main subsequently ran the whole-client (not scoped) TypeScript check:

```text
node --max-old-space-size=2048 node_modules/typescript/bin/tsc
  --project client/tsconfig.json --noEmit --pretty false
```

It exited 1 with two errors in the newly added/updated tests: a literal endpoint
in Conversations.test.tsx:143 did not use EModelEndpoint, and startup.spec.ts:50
declared the request.get spy as an AxiosResponse-like wrapper rather than its
actual generic return. These are not passing type checks. The original owners
have narrow test-only repair leases; a whole-client rerun is required before
source readiness. Production hashes remain frozen.

Both owners subsequently applied test-only type corrections and reported their
same regression suites passing again. New test hashes supersede the earlier
test hashes only; the earlier passing invocations and whole-client failure
remain recorded rather than overwritten:

```text
Conversations.test.tsx E423F3FE6C9C5C7C60073151673D271B397DCA73E1A8176380DC6DB1EEABBBAF
startup.spec.ts       D6005E505943BE81185F5D4F212736AB1E1636418C6F988A00D02CE74975E93D
```

The WhatsApp owner also completed 128 frontend integration tests and the ten
previously skipped isolated-PG cases (30 forward tests total), but independent
review found a separate legacy status-recovery branch that performed an extra
sync POST. Its guarded GET-only repair and final rerun are pending. The earlier
forward freeze is therefore not final; it must not be used to start this build.

### Final source readiness checkpoint

Main reran the whole-client TypeScript command above: exit 0, no diagnostics.
The earlier exit-1 result remains in this report. Main also reran the repaired
Conversations tests (14 passed, 10.987 s) and startup/auth tests (56 passed,
3.57 s); both exited 0. Production source hashes remained unchanged.

The WhatsApp legacy GET-only fix is now complete at source level. Final owner
frontend integration: 130 passed, zero failed/skipped. Isolated forward-PG:
30 passed, zero skipped. Main independently matched all 14 source hashes in
source-freeze-final.json, whose SHA256 is
624DE177A056745F377A2E88E6F0FE9B1BBB2B3D8753306CAEB5F3802A9C5D5D.
The older pre-fix manifest is not the build input. These counts overlap other
checkpoints and must not be summed. All source owners stopped writing.

Main authorizes the reviewed snapshot for isolated candidate build. This is
not a deployed fix, compiled QC pass, live delivery or 500 ms acceptance.

### Isolated v4 candidate build and compiled verification

The new source checkpoint contains 7,023 records (2,244 frontend entries), SHA256
93D07B567F8AA7ACE89789C1D4A7A2DADC74F528CC82E2B17257A5F401979A91.
Both candidate builds bind this exact checkpoint. Backend build exited 0;
foundation, producer and original notebook initializer each exited 0. Audit:
0EF737AED5F3E6123572CF2A0BA843F087D1D7A1F6A7B172D676BD9223C17B64.
Backend isolated compiled QC exited 0: 39 passed, zero failed/cancelled/skipped.
Its private router probe uses actual CJS bytes with a disclosed VM-only export
postlude, disposable owned SQLite and synthetic PG/provider. Original artifact,
map and public exports remain unchanged. It is not real provider delivery or
full public-runtime acceptance.

Frontend isolated build exited 0; all six protected snapshot categories match.
Output contains 283 files; index.html SHA256:
5636EF2B4DD7324F91E47D89F0675F51932B95E000B737C0BD45D642ABC0F790.
Entry assets are index-w-EVQh7B.js, hooks-Btm2-ri4.js and index-Cd3nxDpK.css.
Bundler warnings include chunks larger than 500 kB and dependency direct eval;
they were not suppressed. Independent artifact/pair QC and canonical activation
remain separate gates. Live v3 has not yet changed at this checkpoint.

### Coherent activation and visible acceptance — quality still incomplete

Independent frontend artifact QC passed: 283 files, 582 literal JS imports,
15 HTML entry resources and 68 unique local fonts; failures []. Scoped pair
gate passed against the same checkpoint. Main independently checked all 7,023
frozen records, 14 backend artifacts and 283 frontend artifacts before activation.
These are build-time checks, not a post-activation zero-drift assertion.

Main changed only the two canonical launcher candidate/resolver/frontend pins.
CheckOnly exited 0. The canonical startup wrapper stopped only the previous
manifest-owned API/web client and tracked WhatsApp children, then returned
LEAF_CHAT_READY with the same retained databases/session keys. New API PID
366604, frontend PID 368492. Manifest and actual browser script identify v4
index-w-EVQh7B.js. Pin-transition verifier exited 0: 7,021 unchanged records plus
the two explicitly reviewed launcher hashes, not generic drift suppression.

Visible Chrome acceptance using the existing user tab (no new browser/tab):

- B refresh -> A: A route, title, six message groups and enabled input.
- Back -> B: B route/title/input; Forward -> A: A route/title/input. The earlier
  persistent New chat heading defect did not recur in this invocation.
- A refresh -> B: B title/route immediately, initially disabled input, then 44
  groups and enabled input. This transient is not relabelled as a 500 ms pass.
- Tasks loaded the captured list; return preserved B's route/title/input.
- Notebook My Notes loaded; Daily Log exposed its loading/manual snapshot state;
  return preserved B's route/title/input. No note/task/send mutation performed.
- No login redirect was observed in these checks; this does not prove long-term
  session stability.

Trusted temporary click/MutationObserver instrumentation measured cold opposite
chat readiness (correct route/title/full group count/enabled input): B -> A
858 ms, next animation frame 1,218 ms; A -> B 458.5 ms, next frame 1,233.5 ms.
The browser was visible and focused. These two samples are not p95 or a universal
500 ms pass. A planned four-case loop stopped after one measured case because
the automation CDP locator wait timed out while diagnostics showed its target
visible; this is not an application timeout and the unrun cases are not counted.
The opposite case was subsequently measured separately. Diagnostic listener,
observer/global and Runtime instrumentation were removed/disabled.

Browser performance entries from the A refresh show document DCL 228.2 ms/load
290.2 ms, auth refresh 20.8 ms, but initial /api/auth/leaf/context 2,682.1 ms
(start 310.2 ms). Convos/messages started around 3,091 ms and took 77-85 ms.
Background /api/auth/leaf/sync took 4,567.6 ms; later context took 52.9 ms.
This proves a slow initial context request in this sample, not why it was slow
or that the background sync blocked navigation. Read-only server-path diagnosis
is continuing; quality/performance is explicitly not complete.

### Follow-up source repair lease for slow initial context

Source inspection found /context (login/http.ts) still calls listGroups and
getSavedRoom concurrently. Both methods take the same user-scoped advisory
transaction lock in foundation/service.ts. Refresh retains that lock while
calling remote Access Right. listGroupsForHistory already avoids the lock via
a read-only repeatable-read snapshot, but /context does not. This is a concrete
blocking path; the browser timings alone do not establish the precise lock-wait
share of the observed 2,682.1 ms.

Main authorized a new narrow service/http regression repair lease: read groups
and saved room consistently in one read-only transaction, retain context and
session validation/revocation/expiry/state checks, do not loosen write authority
or reuse a browser cache as authorization. Future source edits retire the v4
checkpoint for NEW builds, not its historical deployment evidence. Current v4
runtime is unchanged while the new backend candidate is prepared. This repair
is not yet claimed tested, compiled or activated at this report checkpoint.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication; karpathy-guidelines.
- Task Summary: reproduce quality defects, repair narrowly scoped conversation
  identity and initial-auth hang paths, independently verify source regressions,
  and retain separate deployment/live acceptance.
- Files Changed: main edited this report; authorized subagent source changes are
  Conversations.tsx, Conversations.test.tsx, ChatRoute.tsx,
  ChatRoute.readiness.spec.tsx, startup.ts and startup.spec.ts. Coordinated owner
  Work Order/Task/WhatsApp changes are described separately above, not claimed as
  exclusively main-authored. Main also updated only the two canonical launcher
  artifact pins after independent build/compiled/artifact verification.
- Fabrication Risk Removed: no invented roles, urgency meanings, conversation
  identity, provider delivery, timing pass or source-ready build assertion.
- Hidden Fallback Removed: mismatching existing-chat state is not rendered as a
  usable conversation; no cached authentication is substituted for a real read.
- Silent Error Handling Removed: initial-auth deadline throws a transport error
  into the existing explicit recovery path instead of waiting without a bound.
- Cosmetic Reframing / Euphemistic Wrapping Removed: source tests are not called
  deployed fixes; warm observations do not erase cold failures.
- Required Field Handling: actual route/data identity, account ID, expiry and
  lifetime guards are retained. Forward preview-version handling is still under
  its separate authorized repair lease.
- Source Evidence Handling: actual executable source paths, hashes, regression
  exits and visible UI observations are recorded with their limitations.
- Fail-Closed Behavior: wrong-route ChatView does not mount; initial deadline
  cannot save or activate a late response as successful authentication.
- Physical Deletion Evidence: no data, browser process or source artifact deleted.
- Source-Code/Content Inspection Evidence: Work Order cache/retirement, WhatsApp
  rendering/confirmation, conversation key/route initialization, actual
  useNewConvo navigation and startup request paths inspected.
- Search Evidence: focused rg/source reads and exact scoped hashes; no broad
  credential or unrelated-project environment scan.
- Tests Added / Updated: delegated row/POP/startup regressions; main independent
  checkpoints are 166, 14, 18 and 56 tests. Counts are not added to owner totals.
- Blocking Issues: initial context request/cold navigation misses the quality
  target; whole-product acceptance remains incomplete. Coherent v4 activation,
  source regressions and the whole-client type check now pass.
- Remaining Risks: intermittent cold delays, session longevity, mobile/full
  feature behavior, unbounded authenticated-provider context read, automatic
  notification/journal scheduling and intermittent PowerShell memory spikes.
- Release Decision: scoped source regressions pass; whole-product release and
  500 ms quality acceptance remain blocked/incomplete.

Prepare the next isolated candidate only after source freezes. Preserve old
artifacts, database/session settings, shared dirty changes and the canonical
startup authority. Recheck served identity after activation before new live
acceptance. Full feature/mobile, session longevity and intermittent PowerShell
memory acceptance remain open.

## Backend context continuation v5

- Main independently reviewed `readWorkspaceContext` and its `/context` caller.
  It validates the original identity/session, reads groups and saved room in one
  read-only repeatable-read snapshot, and does not acquire the write-side advisory
  lock held across remote access refresh. This removes a concrete blocking path;
  it does not prove all prior measured delay had this single cause.
- Main context regression: 16 passed, exit 0. Owner scoped suites: 68 passed,
  7 HTTP/PG tests skipped because LEAF_TEST_DATABASE_URL is unset. These are not
  real database-contention or live HTTP acceptance.
- Whole API noEmit at 2048 MiB exhausted V8 heap, exit 1. Sequential rerun at
  3072 MiB completed with 17 diagnostics, exit 1: agents initialize/load/run,
  auth diagnostics test cast, uploads test BigInt target, and notebook category
  source/declaration mismatches. Full API typecheck is NOT green. Baseline status
  of these diagnostics has not been established; do not label them pre-existing.
- New source checkpoint: 7345 records, frontend 2244;
  `4D54573F1CF992487B392DAB03426B0B92FA82D01C2FA9450F0919AC3F5B6586`.
- Fresh sequential foundation/producer/initializer backend build exited 0;
  audit `DB205CF3837ED92B6C7209D9A498CA3A3E04F70440348EA4E9DC3BF4FB17873E`.
  Fresh compiled QC: 39 passed, zero failed/skipped/cancelled, exit 0; raw TAP
  `089251A0B7F9DB4F9428163910DC10A6CE8A8EBC747F06F86FD112910DA2E04A`.
  This suite does not directly functionally test the new context method.
- Main independently verified all 7345 records before pin transitions and
  verified backend inputs/retained frontend relation. Exact v4 frontend remains
  unchanged (283 output files); no frontend rebuild or old backend QC substitution.
- Canonical startup CheckOnly passed. First normal transition failed safely at
  V5_MANIFEST_CANDIDATE_MISMATCH BEFORE process cleanup: the stop script did not
  recognize the already deployed v4 pair. Added only exact verified v4 and v5
  path/hash pairs, preserving PID/creation-time/parent/command ownership checks.
  Stop CheckOnly then passed; canonical restart is in progress, not yet accepted.
- Scoped additional changes: source-ready/build-input/backend-qc-input manifests,
  root and child canonical backend pins, and exact stop-script pair entries.
  No credentials, permission expansion, SQL schema, user data or browser processes
  were changed. Whole release and 500 ms target remain incomplete.
- Separate Work Orders live QA: list request 260 ms, detail 255 ms, categories
  570 ms; these are request timings, not end-to-end UI timings. Search, empty
  result, pagination and short return cache verified; invalid creation submitted
  zero writes. TaskDetail still exposes engineering JSON and obsolete copy;
  its cleanup has not been implemented in the retained frontend.
- WhatsApp readonly QA tab 1574496859 closed and tab list verified absent by
  owner. Main created no browser tab/process. Group member search is UNTESTED,
  not absent: a text-only snapshot could not establish absence of its input.
  Actual AI/STT/delivery acceptance is still pending.

### v5 actual activation and cold-switch failure

- Canonical restart finished exit 0, LEAF_CHAT_READY. Manifest binds backend v5,
  API PID 235344, frontend PID 234676; existing v4 frontend retained.
  Existing visible user tab remained signed in after refresh, no credential change.
- First refresh: initial context 91.9 ms (previous v4 observation 2682.1 ms).
  Additional cold refreshes: context 41.3 and 40.6 ms. These are separate request
  observations, not a distribution or all-page acceptance.
- New concrete bottleneck: immutable conversation scope GET still calls
  `LeafConversationStore.get` -> `foundation.listGroups`, which acquires the
  advisory lock. Cold refresh A then trusted click B captured the actual correct
  clicked aria-label, B route/title, full 44 message groups and enabled composer:
  3620.7 ms from click. Its conversation-scope GET took 3268.7 ms, overlapping
  a 5461.4 ms background sync. Warm later reads took 24.4/33.2 ms.
  This cold case FAILS the 500 ms target; v5 is NOT final quality completion.
- Earlier reverse B->A measurement clicked a different conversation; its probe
  never captured the expected click. That case is inconclusive, not a product
  success or timing result. A fresh subsequent direct click correctly showed A,
  six groups and enabled input. Do not count it as a cold timed test.
- All temporary click listeners/MutationObservers/timers and window probe were
  removed; Runtime observation disabled. Main created zero browser processes/tabs.
- Narrow next source lease: conversation GET may use the existing authenticating
  read-only history-group method; preserve capture/write eligibility guards and
  all original revoked/stale/snapshot semantics. New regression/build/live tests
  are pending, not accepted by the above v5 QC.

### Full API diagnostic classification (read-only independent review)

The 17 noEmit diagnostics are not all runtime defects. Independent source and
package-resolution review found 11 source/dist declaration differences (10
Notebook category/schema declarations and one Agent artifacts empty-string
declaration), four source/fixture type-contract issues (InitializedAgent.tools
intersection, unused RequestBody.text fixture, unconstrained artifact string,
provider enum Set receiving a supported custom string), and two test issues
(EventEmitter pretending to be a full Express Response, ES2015 BigInt literal).
Workspace package exports resolve dist types, not their updated source types.
No declaration rebuild, type cast workaround, source repair or full API retest
has been performed for these findings. These remain a separate scoped cleanup;
  do not change frontend dependency closure while retaining its frozen output.

### Next conversation-read source repair

Main reviewed the new narrow source change: only `LeafConversationStore.get`
uses `listGroupsForHistory`; capture's locking write eligibility path remains.
New `conversations-read.spec.ts` exercises READY/CACHED/STALE/revoked/missing/
invalid/pending snapshots, invalid session and UUID, missing binding, and the
unchanged locking capture guard. Main independent execution passed 12 tests,
exit 0, 0.984 s, using foundation Jest config with rootDir packages/api/src/leaf.
These are synthetic SQL fixtures, not real PG contention/expiry acceptance.
Observed source hashes: conversations.ts
`9F461E5D2D5806646A6DBA63F266D155D1A60D4CE6408AC019831F239F6CEF32`;
new read spec `29EDC2055A57C48F0D1AD6287E46862F8B1ED167DCD601DFFA5CC781A6B9CAAE`.
Owner freeze acknowledgement still pending; do not treat these as activated.
v6 isolated recipes are prepared (syntax only), not frozen/built/QC'd/deployed.
Current live backend remains v5 with its demonstrated cold-switch failure.
The WA owner has a bounded stable-v5 QA lease; no concurrent restart is allowed
until it reports completion/cleanup or the lease ends. Actual AI/STT result is
not yet received. Automatic schedules and other listed quality gaps remain open.

### WhatsApp Selection scoped repair authorization

Owner reported actual internal AI generation succeeded, Task link count zero,
WA send/forward zero, STT calls zero, mic zero. QA tab 1574496866 closed and
absence verified by owner; no pending browser/exec. Effective speech config
returned sttExternal=false/ttsExternal=false, not a configured attachment STT.
Draft selection reported failure although the source draft was saved; actual
failure code/phase is not yet established. Tasks readonly page had data, so
failed Group selection does not establish absence of Tasks.

Main authorized only Selection.tsx/Selection.spec.tsx and
whatsappSelection.ts/whatsappSelection.spec.tsx: diagnostics and Group display
separated from mutation eligibility. Refetch must not turn stale room data into
fresh authorization. Preserve original confirmation/content/retirement checks;
target-scoped acknowledgement contract expansion requires another review.
No provider configuration, shared contracts/composer, runtime pins or external
actions are in this lease. Frontend changes require a fresh frontend candidate;
retained v4 cannot be called the repaired frontend.

#### Code Integrity Compliance Report — authorization checkpoint

- Skill: code-integrity-no-fabrication.
- Task Summary: verify paths/callers and grant four-file narrow repair lease.
- Files Changed: this report only by Main; delegated source edits not yet verified.
- Fabrication Risk Removed: none claimed; actual error cause remains unknown.
- Hidden Fallback Removed: none claimed; stale authorization prohibited.
- Silent Error Handling Removed: diagnostic repair authorized, not completed.
- Cosmetic Reframing Removed: saved draft does not equal successful workflow.
- Required Field Handling: original identity, room and lease checks retained.
- Source Evidence Handling: inspected actual query state and draft write caller.
- Fail-Closed Behavior: confirmation/retirement and revoked/error guards must remain.
- Physical Deletion Evidence: none requested or performed in this checkpoint.
- Inspection Evidence: Selection.tsx 197–216/325–354; whatsappSelection.ts write,
  post-write confirmation, task link/verify and return flow.
- Search Evidence: rg --files verified four exact filenames, including .spec.tsx;
  broader residual-risk search and patch review pending implementation.
- Tests Added / Updated: none by Main in this checkpoint; red regression required.
- Blocking Issues: patch, fresh frontend build and live acceptance pending.
- Remaining Risks: post-write failure cause, Group refetch and missing STT config.
- Release Decision: blocked; authorization is not implementation or acceptance.

### ElevenLabs STT adapter lease — not deployment

WA owner relayed direct human authorization of the credential location under
`D:\LIN_RD\LEAF\AI API KEY\elevenlabs STT`. File existence/nonempty format
reported by owner is not provider access proof. No secret value is recorded here.
Main verified the official batch contract at
https://elevenlabs.io/docs/api-reference/speech-to-text/convert and inspected
STTService provider registry, getProviderSchema, sttRequest, config schema/enum
and existing schema test imports. Current source supports OpenAI/Azure only;
ElevenLabs requires a real adapter, not merely substituting the OpenAI URL.

Final authorized files: STTService.js/STTService.spec.js under
api/server/services/Files/Audio; packages/data-provider/src/config.ts and
packages/data-provider/specs/config-schemas.spec.ts. The initially proposed
src/config.spec.ts lease is withdrawn in favor of the existing specs schema suite.
Preserve route, rate limits, secret resolver, SSRF transport and other providers.
No new service/SDK, frontend/shared composer, credentials, active configuration,
dist build, restart or provider request is authorized by this implementation lease.
Main owns eventual configuration/deployment. Schema changes invalidate retained
frontend source closure; a fresh coherent build is required before live acceptance.

#### Code Integrity Compliance Report — STT authorization checkpoint

- Skill: code-integrity-no-fabrication.
- Task Summary: inspect current STT contract and grant four-file adapter/test lease.
- Files Changed: Main report only; delegated adapter not yet reviewed or accepted.
- Fabrication Risk Removed: none claimed; no transcript/access result invented.
- Hidden Fallback Removed: no OpenAI URL substitution or borrowed environment allowed.
- Silent Error Handling Removed: missing/blank transcript must fail, implementation pending.
- Cosmetic Reframing Removed: credential format and test fixture are not STT success.
- Required Field Handling: require nonempty key/model and actual audio input.
- Source Evidence Handling: official contract and active caller inspected.
- Fail-Closed Behavior: original authorization/SSRF/error handling retained.
- Physical Deletion Evidence: none requested or performed.
- Inspection Evidence: STT strategy registry/schema/request and shared schema/tests.
- Search Evidence: rg STTProviders/sttSchema and scoped file inventory; patch residual
  search still pending. Other provider and TTS paths are outside this lease.
- Tests Added / Updated: none by Main; owner must provide red/green adapter/schema tests.
- Blocking Issues: adapter/test proof, fresh builds, secure configuration and real STT test.
- Remaining Risks: provider key permissions, model access, multipart/response validation,
  secret redaction and integration regression remain unverified.
- Release Decision: blocked; adapter authorization is not live STT readiness.

STT lease extension: Main inspected CONFIG_SECRET_FIELDS in
packages/api/src/admin/secrets.ts; STT has only OpenAI/Azure entries whereas
ElevenLabs exists for TTS. Authorized secrets.ts/secrets.spec.ts/
secrets.integration.spec.ts only to register speech.stt.elevenlabs.apiKey with
the existing environment-placeholder/preview/redaction/encryption machinery and
synthetic regression tests. This makes seven STT-scoped files; no encryption-key
change, real secret/DB write, permission change or deployed configuration is
authorized. Actual patch, tests and integration skip status remain pending;
release remains blocked. Main changed this report only at this checkpoint.

### Continued visible-browser QA: immediate cold switch still fails on v5

Main used the existing visible Chrome tab 1574496490; no browser/tab/process was
created. The authenticated v5 backend remained PID 235344; no restart or database
write was performed. Tasks loaded via requests measured 149 ms / 154 ms, and the
Chat History entry returned the existing B conversation with its input available.
This warm return is not a cold-navigation acceptance result.

Two first-switch-after-refresh probes, performed after inspecting other evidence,
measured B-to-A 307.2 ms and A-to-B 134.4 ms. Those delayed clicks did not reproduce
the background-sync contention and MUST NOT be used to close the incident.

The corrected probe performs reload, installs a bounded click/DOM observer, and
clicks A as soon as the sidebar button becomes available in the same browser call.
Refresh B -> immediate trusted A click -> correct A heading/path and enabled
Message input measured **4271.5 ms** (click at performance.now 1462.5 ms).
Observed requests: context 26 ms; sync 4775 ms; conversation A 3299 ms; messages A
37 ms. Subsequent conversation A reads measured 15 / 17 ms. This is current live
evidence of timing-dependent contention, not a claim that every slow action has
the same cause. The 500 ms acceptance target FAILS for the immediate cold switch.
Observer, click listener and timeout were removed; the page probe global deleted;
Runtime and Network debugging disabled. Original user tab remains open.

Main independently reran conversation read tests: 12/12, exit 0, 0.918 s, using
node --max-old-space-size=2048, foundation Jest config, leaf rootDir,
conversations-read.spec.ts, --runInBand --coverage=false --no-cache --silent.
Current hashes after the owner's interrupted formatting command were verified:
conversations.ts 9F461E5D2D5806646A6DBA63F266D155D1A60D4CE6408AC019831F239F6CEF32;
conversations-read.spec.ts 7811C179A3583563A18B38DC129E6BFE063D9F5BF25832A15BF25AFFC7DA696D.
The earlier spec hash is historical; these tests refer to the current file.
Synthetic SQL tests are not real database contention tests. The fix remains
source-only until an explicitly bound new candidate is activated and retested.

Bounded live process sample: API Node working set 574.5 MiB / private 682.7 MiB;
the largest listed PowerShell working set was 88.6 MiB. This does not reproduce
or resolve the user's intermittent PowerShell 20+ GB incident. No process killed.

Selection independent QC retained a Task-detail invalidation/paused/pre-observer
freshness gap. The same four-file lease was reopened to repair/test that guard;
post-write failure diagnostics alone are NOT the saved-but-failed root fix.
STT owner source tests are reported green, but Main has not independently rerun
them or deployed the adapter. Config loader success logging only masked secret
maps; a two-file loadCustomConfig.js/spec.js lease now requires existing scalar
secret redaction on a logging COPY, preserving the actual config and map masking.
No real credential was read by Main, logged or sent to a provider.

The old v6 retained-v4-source gate cannot bind changed Selection/shared schema to
a new frontend. v7 is being prepared for fresh isolated provider JS/declarations,
backend exports and frontend outputs. Missing readiness/hash inputs fail closed;
neither partial recipe preparation nor old test receipts constitute deployment.

#### Code Integrity Compliance Report — current continuation

- Skills: code-integrity-no-fabrication and karpathy-guidelines.
- Task Summary: reproduce immediate cold navigation, inspect repaired callers,
  independently test conversation reads, and coordinate narrow remaining fixes.
- Files Changed by Main: this report only; delegated recipes/fixes have separate
  ownership and are not represented as Main-deployed changes.
- Fabrication Risk Removed / Hidden Fallback Removed: none newly claimed;
  delayed-click success is explicitly excluded from incident acceptance.
- Silent Error Handling / Cosmetic Reframing Removed: none newly claimed;
  4271.5 ms is a failed target, not a partial quality pass.
- Required Field Handling / Source Evidence: exact file hashes, authenticated
  scoped reads, trusted click timestamp and observed requests recorded separately.
- Fail-Closed Behavior: source gates retained; no stale permission substitution,
  unconfirmed draft success, real provider call, or deployment with missing inputs.
- Physical Deletion Evidence: no product deletion requested in this checkpoint;
  temporary browser observation state was actually removed.
- Content Inspection: conversation get/capture, Selection room/detail/write guards,
  STT registry/request/error branch, Config logging and scalar-secret redactor.
- Search Evidence: scoped query-status, provider, secret-registry and report paths;
  current Selection diagnostics preserve the post-write confirmation failure.
- Tests Added / Updated: Main added none; independently reran 12 read regressions;
  current live immediate cold probe failed the latency target.
- Blocking Issues: fresh coherent build/activation and repeated immediate cold QA;
  Selection freshness/root incident and secure STT configuration/live QA pending.
- Remaining Risks: session longevity, all-page/mobile quality, intermittent memory
  spikes and automatic To-Do/Daily Log behavior are not accepted as complete.
- Release Decision: blocked for whole-quality completion; current service unchanged.

### Coherent v7 continuation: source fixes and actual compiled checks

The conversation GET and draft-list GET now use `listGroupsForHistory`; capture/save
retain the original locking path. Main independently reran both suites: 26 passed,
exit 0. The fixtures exercise actual service classes with synthetic SQL boundaries,
not live PostgreSQL lock contention. Whole-client typecheck exited 0 twice (sessions
49020 and 35813); the second includes the separate voice owner's new read-only
Settings UI. Whole API diagnostics remain unresolved; these are not an API-wide pass.

Main inspected the new provider schema, actual secret registry and Config callers.
The isolated provider build exited 0 with 75 outputs, matching JS/declarations and
unchanged shared dist. Provider audit SHA256:
`9AFA83C2EB815FA315293330D57ACD4ECE0C868BD1CAE0AADB2C50E3D9DEC8BE`.
Main added the missing public scalar-redactor export in `packages/api/src/admin/index.ts`.
The candidate overlays the fresh Admin factory as well as fresh logging/YAML helpers;
standalone redactors alone would leave the parent factory using its internal old registry.

Actual compiled v7 QC at checkpoint
`17CD29585DBDDE0834D7C73BE9BDFFD3502E5A129CB60F6A8B4135B58FD184C3`
and backend audit `D153348E86A484F28329B3B22A5A2F01707726715B20CEFA42A3259448493AC6`
passed 39/39, exit 0, zero skips/cancellations/todos. This includes real canonical AES
with synthetic test-only keys and direct legacy Admin handlers using synthetic storage:
encryption, redacted reads, preserved omitted keys, rejected direct preview/ciphertext,
unauthorized no-IO and failed retention-read no-write. It does not exercise JWT middleware,
live Mongo, provider credentials or full public HTTP. Reviewer notes the failed-read test
does not assert the exact increment of its read counter; no full caller acceptance is claimed.

Earlier failed invocations remain preserved. Main corrected two QC mistakes rather
than changing product rules: the import observer originally excluded the legacy loader;
and a fixture incorrectly demanded rejection of an ancestor-object preview where the
formal existing contract drops/recomputes it. The final fixture proves spoofed preview
cannot persist, direct dotted PATCH is rejected before IO, and nested ciphertext is
rejected. No secrets source or permission change was made for those test corrections.

Frontend attempt 1 compiled successfully but its protected inventory changed because
Main added backend-qc-input during the build. Main owns that ordering error. A later
successful build and failed compiled QC were archived before correcting the checkpoint.
Another frontend invocation compiled successfully but correctly refused to overwrite
an earlier output-manifest that Main omitted from the archive list. That failure is also
retained. Generated attempt files/directories were moved to explicit local attempt-record
folders, recoverable; no source, active artifact or user data was deleted. The current
frontend rebuild is serial, with no writes to its protected input tree during execution.

WA owner reports 237 STT/schema/secrets tests/probes, 25 Config loader tests and 52
Selection tests passed; Main remeasured the 13 source hashes. Independent bounded
Selection/logging QC is source/synthetic evidence only. Saved-draft/UI-error root and
real provider/recipient acceptance remain unresolved. No STT key was activated.

Current runtime remains v5 backend/v4 frontend pending pair QC and canonical activation.
Do not reuse delayed-click timings as cold-switch acceptance or claim all page actions
meet 500ms. No new browser/tab/process was created by Main; the existing visible user
tab remains open. Recent bounded process sampling did not reproduce 20GB PowerShell,
which is not evidence that the intermittent memory issue is fixed.

#### Code Integrity Compliance Report — build continuation

- Skill: code-integrity-no-fabrication; karpathy-guidelines.
- Task summary: source read-lock repair, coherent isolated compilation and negative QC.
- Files changed: conversation/draft read services and regression specs by delegated owner;
  Main admin barrel; isolated v7 source-ready/build bindings, freeze/QC controls; this report.
- Fabrication risk removed: no fabricated business values introduced; synthetic fixture
  values are test-only and do not establish live business results.
- Hidden fallback removed: none claimed. Existing identity/permission checks retained.
- Silent error handling removed: none claimed; actual failed invocations retain exit 1.
- Cosmetic reframing removed: failed build integrity checks are failures, not passes.
- Required fields: explicit source/provider/checkpoint hashes and exact scope IDs required.
- Source evidence: actual compiled source maps, legacy caller and immutable hashes checked.
- Fail-closed: missing pins, drift, invalid direct secret writes and failed retention do not pass.
- Physical deletion: none; generated failed attempts moved recoverably, not removed.
- Content inspection: GET/list vs capture/save, actual Config logger/registry/factory/routes,
  provider schema, candidate exports/resolver and negative test bodies.
- Search evidence: scoped exports/imports, apiKeyPreview/v3/ancestor validator, query state,
  build output inventories and canonical path/hash references. Intentional synthetic fixtures,
  inherited parent imports and declared optional config behavior remain.
- Tests: Main read suites 26 pass; client tsc exit 0; isolated provider/backend compilation;
  compiled QC 39 pass. WA 314 tests/probes are owner-attributed, not Main repetitions.
- Blocking issues: final frontend/pair gates, canonical activation and visible cold retest.
- Remaining risks: incomplete public caller/full page/session/memory/mobile/live provider QA;
  automatic To-Do and Daily Log functionality not accepted.
- Release decision: blocked for whole-product quality completion; scoped compiled QC passed.

## Canonical v7 activation and visible QA handoff

The preceding pending-activation statement records the state before this section.
Canonical `start-leaf-chat.ps1 -CheckOnly` and startup subsequently exited 0;
startup reported `LEAF_CHAT_READY`. API 33080 is PID 293140 and web 33090 is
PID 281372. The served frontend entry is `index-BWsjbWnF.js`.
Backend SHA256 is `50B4477D8694E3259383ECA73EAA5AA993533ABEA26CFEBD6497CE119181AD2E`;
resolver SHA256 is `D3B3EA8B50EBAF3957C227DA69DEEB0E8D46DDE8A8BAD19130F93248A72995AA`.
Frontend index SHA256 is
`37CC55A892417390D90DD1903116AF943BD3DFAA40F18F2744BAC556115E0293`.
Existing database data, credentials and dedicated services were retained.

Visible Chrome results after activation (trusted click to target heading,
target messages and enabled composer; not just HTTP response):

| Scenario | Observed time | 500 ms target |
| --- | ---: | --- |
| Reload A, immediately click B | 1103.6 ms | Failed |
| Reload B, click A as soon as the history button is visible | 228.0 ms | Passed for this sample |
| Tasks to Chat History, returning to A | 158.0 ms | Passed for this sample |

The first A-to-B sample had conversation/message requests around 35–50 ms,
but `/api/models` took 1321 ms. `ChatRoute.tsx` explicitly gates initialization
and rendering on the model catalog; `ModelController.js` awaits default and
custom model loads. This is a remaining dependency bottleneck, not a completed
fix. The reverse sample's model request took 56 ms. No general percentile or
all-pages performance claim follows from these three samples.

Two invalid attempts were excluded: one reload restored the Attach Files panel,
so the other conversation button was absent; a reverse-reload measurement was
interrupted by Browser Use's paused document response before the click.
Neither attempt establishes login failure or a successful latency result.
Login survived the activation and the observed reloads; long-duration session
stability remains unverified.

The user requested committing the current owned work before further diagnosis.
The checkpoint is intentionally restricted to the two read stores, two regression
specs, admin redaction export, three canonical startup scripts and this report.
Other windows' dirty changes, WhatsApp source, generated bundles, database files,
credential files and runtime manifests are not included. Some foundation source
and local runtime artifacts are pre-existing untracked workspace dependencies;
this scoped commit is not a clean-checkout distributable release or a complete
snapshot of all windows' work.

Browser QA is released: temporary observer/listener/window measurement state
removed; Network and Runtime CDP domains disabled. No agent-created browser
process or tab was launched. The user's existing tab remains open.
WhatsApp received the active runtime identity and may stop waiting on Main.
Remaining performance and live-feature acceptance are explicitly unfinished.

## WhatsApp style candidate and single deployment ownership

Main verified the incoming `bg-surface-tertiary` revision with the actual client
Jest configuration: `components.spec.tsx` passed 51 tests, exit 0. An initial
root-directory invocation failed module resolution before running any tests;
the successful invocation ran from `client`, without changing source or mocks.

The isolated `.codex-temp/leaf-whatsapp-style-frontend-v8-20261008` candidate
built successfully with a 3072 MiB Vite child heap limit. Its report records
source stability, 283 output files and 579 resolved local JavaScript imports.
Index SHA256: `F319DDFDB63A24FE0065B72673E43995F09914C901E563BA5E2CB2E0C96C0D05`.
Entry: `index--DihQWSB.js`. This is build evidence, not deployment evidence.

The WhatsApp window subsequently reported direct user authorization to own
deployment and a newer visual requirement: a lightly tinted conversation
background with white incoming bubbles. Main handed over the completed test
and build evidence and did not change either canonical startup path or activate
this older style candidate. One window owns activation to prevent simultaneous
restarts. The newer requirement is not present in Main's v8 candidate.

Main also ran `ChatRoute.readiness.spec.tsx` from `client`: 18 tests passed,
exit 0. Source inspection confirms that existing-conversation initialization
and rendering still depend on the model catalog. `useNewConvo` defaults
`buildDefault` to true, so removing the route gate alone is not a verified fix:
restoration and send readiness must be separated without rebuilding a stored
conversation from guessed defaults. No route source was modified in this turn.
These regression tests do not establish the 500 ms browser target, successful
deployment, long-duration authentication stability, or complete product QA.
