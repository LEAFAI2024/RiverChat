# Browser simplification audit — 2026-11-29

Scope: UI open/show/hide/close, API run/status/Viewer exchange, Hub authorization,
Engine session/stream timers and their interaction. This is a source audit, not
proof of this incident's original cause or a production query-count measurement.

Reference runtime: API `4799134f678358920eee93fa2a5201a58d1069be`, Engine
`b4b9ab2d4d17417d81ef70a0aced1e4e6098b075`. Browser API/Panel paths inspected
from the D4 base match that live API; unrelated FileX changes are excluded.
Engine candidate `07a2629a70c95170fd410beabf1f4c18eb011539` is not deployed.
Candidate changes and live behavior must not be conflated.

## Confirmed repetitions and timer-driven work

| ID  | Source and actual behavior                                                                                                                                                                                                                                         | Simplification / acceptance                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Engine resource idle timer closes a session after inactivity; Viewer traffic does not count. `poc/browser-session-service/session-idle.mjs`, `live-session-server.mjs` in Engine.                                                                                  | Do not arm this timer for signed user `browser_ui` persistent sessions.                                                                                                                                                                                                                                                                                             |
| R2  | API run timer and multiple API lookup/bind paths expire the run; Engine separately enforces its lease, manager/runtime deadlines. `browserUiRunRegistry.ts` and Engine server/manager/runtime.                                                                     | Persistent lifetime must propagate through every layer; removing one timer is insufficient.                                                                                                                                                                                                                                                                         |
| R3  | API schedules background renewal, reauthorization, grant issue, Engine acknowledgement, local deadline commit and renewal retries. Viewer exchange can also request renewal. `browserUiRunRegistry.ts`, `browserLeaseCoordinator.ts`, `browserUiViewerHandler.ts`. | Remove the lifetime-renewal cycle for persistent sessions, including Viewer-triggered activation and bind-time renewal.                                                                                                                                                                                                                                             |
| R4  | One Viewer exchange checks Project permission under `browser_viewer` and again under `browser_viewer_exchange`; its scope resolution already calls `browserProjectDecision`. `browserUiViewerHandler.ts`, Leaf `login/runtime.ts`.                                 | Resolve and validate the exact request scope once, reuse its decision within that operation. Do not turn request-scoped reuse into an indefinite permission cache.                                                                                                                                                                                                  |
| R5  | Renewal re-reads role, then owner authorization separately reads user/role/conversation, then checks Project again. `browserUiViewerHandler.ts`, `browserOwnerAuthorization.ts`.                                                                                   | Delete the renewal-only chain with R3. Reuse verified RiverChat context for remaining explicit operations.                                                                                                                                                                                                                                                          |
| R6  | Both Panel and the shared sidebar Browser icon poll status every 3 seconds. Each GET runs conversation, role and Project authorization paths. `Panel.tsx`, `useUnifiedSidebarLinks.ts`, `browserUiRunHandler.ts`.                                                  | Both frontend intervals are physically removed, including automatic focus/reconnect refetch. The rendered sidebar regression observed five calls over ten seconds plus focus/online before removal, then one initial call after removal. API GET simplification remains a separate owner deliverable. Actual DB/cache/remote-call counts still require measurement. |
| R7  | Status GET explicitly checks `getConversation`, then Leaf Project authorization invokes `captureConversation` and reconstructs context, including Master/Agent bindings. `browserUiRunHandler.ts`, Leaf `login/runtime.ts`.                                        | Carry the verified conversation/Project scope forward; a Browser status read should not rebuild unrelated agent context. Verify loaded-data reuse before deleting an ownership check.                                                                                                                                                                               |
| R8  | Project callback checks Directory membership and the Project Browser switch. The callback is invoked on creation, Viewer access, renewal and individual Browser operations. `capabilityHubRuntime.ts`, `browserUiRunRegistry.ts`, Leaf `login/runtime.ts`.         | Centralize RiverChat's decision at the operation boundary; eliminate repeated calls within that operation. Distinct later mutations and cross-service signature verification are not automatically redundant.                                                                                                                                                       |
| R9  | Closing during pending open can perform up to 20 lookup attempts, separated by 250 ms waits, while also observing the same opening promise. `ChatView.tsx`.                                                                                                        | Physically removed in `9bf4a54d7472b21d2769e54f39b6c7c361de7674`. Look up an allocated run once; otherwise await the existing opening promise and close that run. No repeated lookup or 250 ms race remains. If allocation has not been returned, closing waits for that response; this does not implement server-side cancellation of an unknown allocation.       |
| R10 | Viewer access expiry can terminate an established stream; Viewer requests credentials and reconnects. This is independent of idle pause and session expiry. Engine `live-session-server.mjs`, `viewer.js`; Panel credential-required handling.                     | Do not maintain an established authorized stream by periodically tearing it down. Reject expired credentials for new requests; verify the established subscription's explicit owner/revocation contract.                                                                                                                                                            |
| R11 | Engine owner confirms candidate `07a2629` still limits MCP transport authentication to 300 seconds and terminates that control transport on expiry. Browser survival alone does not remove control-channel reconnects. `live-session-mcp.mjs`.                     | API and Engine must agree a persistent established-transport contract, retain fresh per-operation grants and genuine revocation/close handling. This remains open, not part of the reported 94/94 result.                                                                                                                                                           |
| R12 | Engine `authorizeLifecycleScope` callbacks run on protected requests and an additional revocation subscription is installed for the stream. The callback is not itself proof of a DB or remote query.                                                              | Inspect the deployed adapter; reuse trusted scope and avoid repeated online policy work where the signed operation already carries authority. Preserve a working revocation signal. Deployment/adapter presence must be evidenced.                                                                                                                                  |

## Confirmed conflicting state and failure paths

| ID  | Conflict                                                                                                                                                                                           | Correction / evidence                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Engine intentional idle pause emits `stream-disconnected`; Panel starts a recovery timer and reports error after its grace period.                                                                 | Separate `stream-paused` producer/consumer. Paused view keeps an open session, no recovery timeout or new exchange. Engine candidate and D4 Panel tests cover it.                       |
| C2  | Server `ended` sets the black indicator, while local `error` still displays connection-error text and Retry.                                                                                       | Synchronize local terminal state and footer action. New regression fails on the reference Panel; D4 fix passes.                                                                         |
| C3  | An in-flight Viewer exchange can return after the server reports `ended` and overwrite the cache with `session-open`.                                                                              | Reject the late recovery result. Regression reproduced the `ended` to `session-open` overwrite before the fix.                                                                          |
| C4  | `resolveBrowserUiRun` returns absence for expired/missing identity; Viewer maps absence to `BROWSER_SESSION_ENDED`. Absence alone cannot distinguish real cleanup from lost API in-memory state.   | Persistent runs do not expire. Report unknown/unavailable separately from verified closed; do not fabricate a close receipt or silently create a replacement after restart.             |
| C5  | `initializeBrowserUiRun` retires the run as `revoked` for initialization exceptions other than one special unconfirmed-open code. An operational error is not necessarily a permission revocation. | Classify policy denial, uncertain startup, navigation failure and transport failure separately; retain/reconcile an existing session when its real termination is unverified.           |
| C6  | Frontend has separate branches for open failure, initial-navigation failure, Viewer error and terminal session, several ending in replacement/open paths.                                          | Give each state one action: retry an uncertain connection, retry navigation on the existing session, or explicitly create after verified closure. Keep pending-operation serialization. |

## Checks that cannot simply be deleted

- Request authentication is owned by RiverChat. Browser receives verified context;
  it must not ask the user to log in or grant permission again as a parallel flow.
- A run/session identifier is not proof of ownership. Tenant, actor, Project and
  session binding remain checked at the relevant server boundary.
- Engine must authenticate requests coming from RiverChat/Hub and reject forged,
  replayed or expired operation grants. This is not a second user login.
- Close serialization and owner-bound verified cleanup receipts prevent duplicate
  actions and false success. They are retained, while redundant lookups are reduced.
- A real network disconnect or process crash still needs diagnosis/recovery. It
  must not be confused with an intentional pause or a scheduled credential refresh.

## Delivery tracking

- Persistent lifetime/no renewal: API K and Engine owner; source candidates must
  be paired before deployment. Engine candidate reported 94/94 focused tests.
- D4 UI terminal/race fixes include `fc04acdbeb`, `31edd698df` and the follow-ups
  through `20b5c312db21d32df77c7ffb41e25290bb456128`. Final Panel tests 58/58
  and shared-sidebar tests 62/62 pass, including pause, all status-poll removal,
  unavailable versus ended, same-conversation reopen and late open after Close.
  The receipt-contract fixture batch is `d2764088da`.
- D4 UI intentional-pause consumer: `cc9ee0f5f1`; English localized copy included.
- Default/dialog, address submission, queued navigation and bookmarks share one
  open-completion boundary. It cancels the obsolete status read and records a
  successful open only while no Close intent supersedes it. Verified ended
  events update the shared sidebar state; a pending explicit Close still waits
  for its cleanup result. Both late-open consumers were reproduced failing
  before correction, rather than accepted solely from a static review.
- Standard D4 client typecheck is blocked by missing dependency type definitions.
  An additional source/dependency diagnostic has unrelated resolution errors;
  it does not constitute a clean workspace typecheck.
- R9 regression fails on the previous source with five lookups in one second;
  after removal, the focused ChatView Browser/close suite passes 13/13 (37
  unrelated cases skipped). Evidence: `close-poll-before.json` and
  `close-no-poll-final.json` under the external lifecycle evidence directory.
- Final UI report: `unified-start-final.json` (120/120). Hide/show and pending
  open/close report: `hide-show-final.json` (13/13, 37 unrelated cases skipped).
- Final standard client typecheck attempt: `client-tsc-rail-reopen.log`, exit 2
  before source checking because four required type libraries cannot resolve.
  The test runner reused existing XYZ dependencies; no dependency installation
  or rejected junction operation was used to hide the typecheck failure.
- R4/R6/R7/R8/C4/C5 require owner review against the final API/Engine candidates;
  their presence in this table is not a claim they have all been removed.
- Engine owner additionally reports real transport retry/backoff and in-memory
  ownership registries remain. Neither is evidence of a durable restart recovery
  mechanism. Real-fault retry limits still require joint Viewer/Panel review.
- No open/close/reopen/Hide or real elapsed-time acceptance has yet been run on
  the matched new API/Engine images. Record those separately after deployment.

Apply the [lifecycle contract](browser-lifecycle-contract-v1.md). Reminder timing,
unanswered-reminder handling and restart/profile retention remain explicit policy
decisions; do not reintroduce an automatic close threshold under another name.

## Matched implementation disposition of the user's 17 items

This section supersedes the earlier candidate progress counts above. It records
source disposition, not deployment or elapsed-time acceptance. The RiverChat
prerequisites are `4e41a8e3` (original `5c83e694`) and `dd6e7830` (original
`11784d3`), after the UI fixes through `f71cb436`. Engine lifecycle/revocation
source is `ab20d743b1447efd2e3ef336c4e092907dd23267` (including viewport capture recovery and Resume view copy).

| #   | Source disposition                                                                                         | Responsible boundary / verification                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | User-owned Browser no longer starts an idle-close timer.                                                   | Engine verifies signed user/browser_ui/until_closed; bounded job idle handling remains a distinct caller.                                                                                                                       |
| 2   | No persistent run deadline or API expiry cleanup.                                                          | Hub/runtime/registry propagate until_closed; missing state is unavailable.                                                                                                                                                      |
| 3   | Browser UI background lease coordinator, renewal methods and dedicated owner reauthorization code deleted. | API browserRun/registry and physical removed-file diff.                                                                                                                                                                         |
| 4   | Viewer/binding renewal activation, retry loop and Engine lease endpoint deleted.                           | Shared scheduler still serves real bounded MCP jobs; UI receives only withCurrent/cleanup.                                                                                                                                      |
| 5   | Reuse one same-request Project proof.                                                                      | Viewer handler/runtime; no cross-request permission cache.                                                                                                                                                                      |
| 6   | Renewal-only user/role/conversation authorization chain deleted.                                           | No BrowserOwnerAuthorization wiring or renewal caller.                                                                                                                                                                          |
| 7   | Both 3-second polling intervals deleted.                                                                   | Panel and shared sidebar; no focus/online automatic refetch replacement.                                                                                                                                                        |
| 8   | Status GET performs authenticated-owner memory lookup only.                                                | No conversation DB read or Project reconstruction.                                                                                                                                                                              |
| 9   | Status no longer enters Master/Agent context parsing.                                                      | Same GET boundary as #8.                                                                                                                                                                                                        |
| 10  | One RiverChat Project decision per actual request; Engine verifies the signed operation.                   | Exact tenant/actor/conversation/Project proof reused only in that request.                                                                                                                                                      |
| 11  | Close's 20 lookups/250ms race deleted.                                                                     | One allocated-run lookup or existing open promise; one explicit close intent.                                                                                                                                                   |
| 12  | Established persistent Viewer stream has no credential-expiry teardown timer.                              | Expired credentials cannot start a new request; an authorized stream is not periodically rebuilt.                                                                                                                               |
| 13  | Established persistent MCP transport is not replaced after 300 seconds.                                    | Existing server-owned transport identity stays exact; new initialize remains strict and calls still carry fresh signed grants.                                                                                                  |
| 14  | RiverChat auth mutations deliver one signed Viewer revoke operation, retaining Browser.                    | Successful logout, admin/self account deletion, role permission/membership mutations; no new auth polling. Active affected actors grouped by tenant, one post-commit destination-role read per group instead of per-user reads. |
| 15  | Intentional pause emits/consumes stream-paused, not stream-disconnected.                                   | Engine producer and Panel consumer keep the same session; no recovery timer on pause.                                                                                                                                           |
| 16  | Confirmed end wins over late status/open/navigation/exchange success.                                      | Shared cache and scoped lifecycle revision; ended does not offer reconnect of the old session.                                                                                                                                  |
| 17  | Missing run, transient initialization/network failure and real revocation remain distinct.                 | No fake ended/cleanup; preserve established session; real revision change maps to revoked, not generic retryable 503.                                                                                                           |

The #14 revoke RPC is bound to the server-retained owner/run/source/session and
signed `viewer_access_revision`. Old requests are fenced before network awaits;
old-generation revoke cannot remove newer access. Successful fresh Viewer
exchange alone clears the local revoked marker. Close stays independently
available to the authenticated owner. Engine response mismatches and failed
revocation delivery remain failures in privacy-safe lifecycle logs.

Validation receipts under
`D:/LIN_RD/_records/LibreChat/browser-lifecycle-20261129`:

- `revocation-ui-full.json`: Panel/sidebar 126/126 passed.
- `revocation-api-final.json`: 14 API/admin suites, 317/317 passed.
- `revocation-legacy-verified.json`: actual logout/self-delete controller wiring,
  81/81 passed; Mongo test process stopped. The old self-delete fixture lacked
  its existing erasure method `deleteAllAgentMessageFencesForUser`; the fixture
  now supplies that database dependency, with no production erasure change.
- `revocation-typecheck-comparison.json`: parent and candidate both have 63
  diagnostics using the same read-only XYZ dependency resolver, zero new or
  removed diagnostics, no touched-path diagnostic. Standard own-tree tsc still
  cannot resolve its linked type libraries; the resolver check is explicitly
  not a green standard tsc or an installation/link mutation.

Existing executable scope is the matched local deployment. There is no new
production-wide auth event bus: an external IdP/Directory disable which never
enters a RiverChat mutation is not claimed to revoke an existing Viewer stream
immediately. Multi-process delivery and durable same-run restore after restart
remain separate missing capabilities. Runtime generation is process-local;
missing registry state is not reconstructed from client IDs or called closed.

No matched deployment or real 30/60-minute acceptance has yet been performed.
Do not change those statuses based on this source matrix or test totals.

Final #17 follow-up removes the Viewer HTTP 404/410-to-ended classifier and its
unused exchange error variant: those Engine responses can mean missing memory
state or closing, without a verified receipt. They remain unavailable. Registry
cleanup is named retirement, records initialization as failed and explicit close
as completed, and only succeeds with verified cleanup. Unknown cleanup retains
its original owner and recovery state beyond the former one-hour retention;
status/lookup is observation-only. The explicit close path owns cleanup.

Latest local receipts: UI 126/126, API 15 suites 321/321, legacy auth/self-delete
controllers 3 suites 81/81. Evidence lives outside source under
`D:\LIN_RD\_records\LibreChat\browser-lifecycle-20261129`. API read-only
same-dependency compiler-host comparison previously had 63 diagnostics on both
this batch's parent and candidate, zero delta; the final #17 source receives a
fresh check. Standard compiler commands still cannot resolve this retained tree's
shared dependency types. The source/dependency diagnostics are recorded rather
than called a clean standard typecheck. No hidden browser, image build or live
activation was used to obtain these receipts.
