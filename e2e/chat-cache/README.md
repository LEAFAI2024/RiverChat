# Visible-browser chat cache verification

Development-only fixture; it is not imported by the application entry. No real account,
database, saved draft, model call or outgoing message is used. The source under test is the
current worktree, not a copied positioning implementation.

Production imports: `MessagesView.tsx`, `Thread/List.tsx`, `useVirtualMessageScrolling.ts`,
`useThreadRows.ts`, thread sibling state/index, `Messages/queries.ts`, `retention.ts`,
the configured history defaults and query keys. The build aliases explicitly replace only
the app host/provider boundary, unrelated surfaces, row body, bottom button and external
HTTP transport. The real virtualizer must match the client lockfile version.

The synthetic row intentionally does not validate production Markdown, media decoding,
editor, authentication or backend authorization. Synthetic image loads test browser resize
delivery to the real positioning controller. This complements, not replaces, normal-app
browser acceptance.

The host assembles `useQuery` with `fetchRecentConversationMessages`; it does not exercise
production `useGetMessagesByConvoId`, its utils, app Root/startup retention registration,
or production tool-part hydration/observer lifecycles. Tool-part injection checks only
retention of explicitly seeded synthetic data. UI geometry uses a small fixture stylesheet.

## Build and run

Use an existing verified dependency installation. Do not install into the shared checkout.
Set absolute `CHAT_QA_DEPS` (existing `node_modules`), `CHAT_QA_VIRTUAL` (directory containing
the locked `react-virtual` and `virtual-core` packages) and `CHAT_QA_OUT` (external disposable
output, for example `D:/LIN_RD/_tmp/LibreChat/chat-cache-qa-20261026/frontend-dist`).

```text
node --max-old-space-size=768 e2e/chat-cache/build.mjs
node --max-old-space-size=256 e2e/chat-cache/server.mjs <CHAT_QA_OUT>
```

Verify port 33126 is free before starting. The server binds only `127.0.0.1`, accepts reads
only and returns deterministic generated pages: seed 20261026, 10,000 rows per synthetic
room, 4,096 payload characters per row. It never loads the complete dataset into the browser.
`GET /fixture/status` reports page and row totals without credentials or content logs.

Use an ordinary visible Chrome tab in the existing profile, not a hidden/headless process.
At `http://127.0.0.1:33126/`, first scroll upward once using actual browser input. This
establishes reader intent; directly exercising an older-page hook with no reader intent
correctly triggers the production initial-latest recovery and is not a traversal test.
Then click **Stress history window**. This uses the actual paging hook for eight older
pages against the 10,000-message corpus, enough to exceed the 120-body retention window.
The browser run verifies progress, contiguous IDs, room identity, bounded body cache and
virtualized DOM without spending minutes fetching every historical page. The independent
`coverage.test.mjs` oracle checks complete 10,000-ID traversal with varied synthetic
page-boundary advances; it does not exercise variable HTTP response sizes. The deterministic
test retains only a 10 KB bitmap, not message bodies.
The browser run starts at the latest page and is bounded to 30 seconds. It does not claim
that every intermediate page was manually scrolled or provide continuous heap measurements.
Cache and DOM counts are sampled observations, not a byte budget or proof that every old
reference has been collected.

Run the independent oracle checks with `node --test e2e/chat-cache/coverage.test.mjs`.

Record at least two traversals, returning with **Latest** between them. Read **Sample cache**
to inspect actual query data, observers, tool-part queries and mutation count. Test room
switching and wait the real default 60-second retention period before inspecting release;
do not shorten the policy to make the test pass. **Cache tool part** seeds only a synthetic
tool payload to test eviction. **Stream** updates one real cache tail for 45 synthetic deltas;
test both bottom-follow and interruption by native upward input. **Delayed image** attaches
an 800ms delayed synthetic SVG; test bottom-follow and reading-away behavior separately.

Collect allowed tab-scoped Chrome Performance metrics: `JSHeapUsedSize`, `JSHeapTotalSize`,
`Nodes`, `JSEventListeners`, `DetachedScriptStates`, script/layout duration. Record time and
measurement phase. If forced GC or retaining-path inspection is not exposed by the browser
tool, record it as unavailable. Natural heap samples are not a retained-heap proof, and DOM
row counts are not a byte budget or evidence that every old reference was collected.

For read failure/cancellation, block or delay only this fixture's message GET in the test
tab, then restore the setting. Preserve the current row ID and viewport offset; verify
explicit retry and a reader interruption before accepting the latest page. Do not change
normal-app auth, CSP, browser profile or persisted drafts to get around a live blocker.

Close the created tab, clear its network overrides, stop the fixture server and verify the
listener/process are gone. Keep source, immutable source/fixture hashes and external results
separate. A passing fixture is not live-service integration acceptance.
