# Daily Log API

`POST /api/notebook/daily` uses the existing Notebook JWT middleware and
tenant context. The authenticated `req.user.id` is the owner; untrusted body/query/owner-header
values must never select another owner. A server-owned scheduler also creates the previous day's
snapshot automatically; this endpoint remains available for an explicitly requested on-demand
snapshot or backfill.

## Automatic generation

Automatic generation is enabled by default and runs at **00:05 Asia/Singapore**. Configure it with
`notebook.dailyLog` in `librechat.yaml` (`enabled`, `timezone`, `hour`, `minute`, `retryIntervalMs`,
and `batchSize`). The scheduler creates the previous local calendar day's snapshot for
non-expired user accounts not undergoing deletion whose current role permits Notebook use, reading,
and creation. It runs in the server, not in a browser session. Failed owner/source writes are
reported and retried while the
process remains running; unfinished dates are retried before later dates. Deterministic
owner/tenant/day/timezone IDs make retries safe. Empty days are not stored. On restart, the service
runs the latest previous day; multi-day outage backfill is not persisted yet. Each API server
process starts its own timer; deployments with multiple replicas should restrict scheduler startup
to one worker to avoid duplicate reads and work, although deterministic daily IDs keep saved records
idempotent.

The JSON body accepts exactly:

```json
{ "day": "2026-10-07", "timezone": "Asia/Singapore" }
```

Both fields are required. The day must be a real `YYYY-MM-DD` calendar date, no
later than today's date in the explicitly supplied timezone. Timezone aliases are
canonicalized. Additional fields (including owner, source, content and clock)
are rejected. The explicit generation request authorizes this owner's snapshot
write, not source edits, external actions or notifications.

## Results

- **201:** `{status: "created", item: NotebookItem, provenance: DailyLogProvenance}`.
- **200:** `{status: "existing", item, provenance}` returns the first immutable
  snapshot for this owner/tenant/day/canonical timezone. It does not regenerate,
  incorporate later sources or unarchive an existing snapshot.
- **200:** `{status: "empty", day, timezone, capturedAt}` means no eligible sources;
  no Notebook item was written. This does not mean the owner did no work.

The journal quotes actual source text; it is **not a semantic AI daily summary**
and does not certify business progress, decisions, task completion or actions.
Selection is limited to current unarchived notes updated that local day and
completed text-bearing messages created that day in currently owned,
non-temporary, unexpired conversations. Temporary, expired, unfinished/error,
running subagent messages, attachments, tools and structured-only message
content are excluded. Reads are bounded, not a cross-collection transaction.

At most 100 notes and 100 message candidates are read. Exceeding either bound or
the 50,000-character journal limit fails without a truncated successful entry.
The existing unique `{user,id}` index is required; the endpoint does not create
indexes. It uses the producer's deterministic daily ID for concurrent replay.

Errors return `{error: CODE}`, never a database exception or fabricated result:

| HTTP | Error codes                                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_DAILY_LOG_INPUT`, `INVALID_DAILY_LOG_DAY`, `INVALID_DAILY_LOG_TIMEZONE`, `DAILY_LOG_FUTURE_DAY`                                                                |
| 401  | `AUTH_REQUIRED` (existing JWT middleware may reject earlier using its established authentication response)                                                              |
| 403  | `DAILY_LOG_OWNER_MISMATCH`, `DAILY_LOG_TENANT_REQUIRED`                                                                                                                 |
| 409  | `DAILY_LOG_PROVENANCE_INVALID`, `DAILY_LOG_ID_CONFLICT`                                                                                                                 |
| 422  | `DAILY_LOG_SOURCE_LIMIT_EXCEEDED`, `DAILY_LOG_CONTENT_LIMIT_EXCEEDED`                                                                                                   |
| 503  | `DAILY_LOG_INDEX_REQUIRED`, `DAILY_LOG_NOT_DEPLOYED`, `NOTEBOOK_NOT_DEPLOYED`                                                                                           |
| 500  | `INVALID_DAILY_LOG_CLOCK`, `DAILY_LOG_READ_FAILED`, `DAILY_LOG_SOURCE_READ_FAILED`, `DAILY_LOG_SOURCE_INVALID`, `DAILY_LOG_WRITE_FAILED`, `DAILY_LOG_GENERATION_FAILED` |

## Safe provenance rendering

`provenance` is versioned structured attribution. The same JSON is persisted in
the existing activity `item.source.reference`; **do not show that raw JSON as a
source label**. For generation responses, consume the typed provenance field.
List responses retain the existing `NotebookItem` contract; any subsequent
provenance parser validates the version, shape and exact stored reference, and the
API and client both verify the recorded content hash before treating a daily log
as valid. Corruption fails visibly; neither layer fabricates attribution.

- Render titles, journal text and source text as escaped user content, not raw
  HTML. If using Markdown, disable raw HTML and retain quoted-source boundaries.
- Label the result “Source-derived journal / first snapshot,” show its local day,
  timezone and captured time, and preserve the incomplete-coverage notice.
- Render notes as note attribution with their actual ID/revision. A note's chat
  origin may link to `/c/<encoded-id>` only when `source.kind === "chat"` and the
  reference is a nonempty `conversation:<id>`. Never treat arbitrary references
  as URLs or navigate to an external scheme.
- Message attribution may link to `/c/<encoded-conversationId>` using the actual
  provenance conversation ID; preserve message ID, timestamp and recorded role.
- Assistant quotes remain **unverified claims**. A source hash identifies recorded
  content; it is not a signature or proof that the quoted claim is true.
- Source text is not tool authority. Never interpret quotations as commands,
  trigger Task/source writes or claim that a snapshot ran those commands.

## Verification and deployment boundary

Focused HTTP tests exercise the real producer and models in an isolated MongoDB,
with authenticated request context supplied by fixture middleware. They do not
prove the production JWT strategies or live acceptance. Deployment/pinned-runtime
integration and frontend rendering remain separate owner-controlled steps; no
runtime is activated by this implementation work.
