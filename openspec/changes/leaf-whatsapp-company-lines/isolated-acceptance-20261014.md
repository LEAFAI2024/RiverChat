# WhatsApp company-line isolated acceptance — 2026-10-14

## Scope and results

All data below was synthetic. No production WhatsApp account, live runtime
database, linked-device session, or user browser was accessed.

- Tenant isolation: two synthetic tenants used the same line UUID, provider
  account reference, group chat ID, and source message ID. A second line in one
  tenant used a distinct verified phone/account but the same group chat and
  source message IDs. Assigned platform users read only their own line/chat;
  cross-tenant and cross-line reads returned an empty chat page or
  `CHAT_NOT_FOUND`. Assignment and provider-account resolution remained scoped.
- Administrator access: an authenticated caller must pass the host's trusted
  tenant administrator `read` authorization before it receives the internal
  line-scoped admin-read capability. This permits read-only access to retained
  unassigned line data while ordinary WhatsApp readers remain assignment-bound.
- Assignment/offboarding: offboarding deactivated the assigned profile and
  unassigned its company line. The former assignee could no longer read the
  chat. Contact, chat, message, source-cursor, and all three analysis-work
  records remained; the authorized company administrator could still read the
  retained chat/messages, and an analysis worker could still claim work.
- Incremental capture: replaying an unchanged source batch did not create
  duplicate work. A later edited message generated a distinct source revision;
  a removal generated a removal work item.
- PostgreSQL restore: a task-owned PostgreSQL 17 test container
  (`leaf-whatsapp-company-isolation-test-20261014`, image digest
  `sha256:5c855ad7b85e68e48a62f34662853f38b57c1c1d80f3a927ab58034fd6d31c5e`,
  loopback port `127.0.0.1:55439`) held a synthetic unassigned line, verified
  identity generation, one group/message, and one queued analysis item. The
  `leaf_whatsapp_company` schema was dumped in custom format with `pg_dump`,
  restored to a separate empty database with `pg_restore --exit-on-error`, and
  compared in UTC using the same primary-key ordering and row-fingerprint
  scheme as the native backup contract. All 17 table counts and fingerprints
  matched; the unassigned state, message content, and queued analysis work were
  present after restore.
- Cleanup: the restored test database and archive were removed; the exact
  synthetic fixtures were deleted from the isolated source database. After all
  tests completed, the exact task-owned container was removed and port `55439`
  was verified no longer listening.
- Focused API verification: 18 Jest suites, 212 tests passed, 0 skipped;
  TypeScript `tsc --noEmit` passed; Prettier check passed.

The native backup/restore candidate's documented offline test command passed
on 2026-10-14: 37 tests, zero failures or skips. It was rerun on 2026-10-15
with `node --no-warnings --test scripts/native-whatsapp-backup.test.cjs
scripts/verify-runtime-backup.test.cjs scripts/backup-whatsapp-runtime.test.cjs`;
all 37 tests passed again, with zero failures or skips. It exercises the PowerShell
entrypoints, temporary synthetic file snapshots, the 17-table company-line
parity contract, explicit fence validation, full scheduled-task inventory with
action-hash pins and reviewed encoded/aliased-command classification, Docker
executable pinning in both native and logical restore paths, fail-closed restore
checks, and process cleanup. This used no Docker,
live database, runtime, or WhatsApp account and does not satisfy the paired
writer-fenced backup/restore operation below.

## Limits still open

This isolated PostgreSQL schema dump/restore is not execution of the paired
native runtime backup workflow. The full native backup/restore requires an
operator-provided writer fence for the production runtime and has not been
run. Provider phone pairing, the pinned external administration-panel build,
live service activation, historical-data migration, and browser acceptance
remain unverified. No per-line production before/after counts or rollback were
produced. WhatsApp-to-Task/Work Order source links, case responsibility/reassignment, and AI handoff
are deferred to a separate product/source-contract proposal; no direct WhatsApp-to-Task action was
added.

## Paired administration source checks

On the same date, the five documented admin-panel patches were applied in order
to a clean detached worktree at pinned commit
`64bc4b6151894b080694f5953f7b31aa99bc2cc4`. The Vite client and SSR bundles
completed successfully, including the WhatsApp administration route. This local
build used a test-only resolution overlay for packages absent from the shared
`node_modules`; it did not modify the pinned source checkout or represent the
canonical Bun install/deployment. Vite reported oversized shared icon/hooks
chunks and browser `crypto` externalization warnings.

## Current official runtime preflight

On 2026-10-14, `pwsh -NoProfile -File .\start-leaf-chat.ps1 -CheckOnly` was run through the
repository's guarded launcher while the runtime was stopped. It stopped in the `runtime-ownership`
phase with `RUNTIME_COMMAND_FAILED`. A focused in-memory PowerShell diagnostic confirmed Docker
ownership and container-inspection checks passed; the child storage helper returned
`STORAGE_POSIX_CHECK_REQUIRES_RUNNING_API` because its check-only mode requires an already-running
API. The wrapper obscured this child result. The failure is recorded without changing launcher
behavior.

Afterward, the repository's normal guarded launcher (`pwsh -NoProfile -File .\start-leaf-chat.ps1`)
successfully restored the existing pinned runtime and returned `RUNTIME_READY`. Read-only GET
checks returned HTTP 200 for API health (`33080/health`), WhatsApp page (`33090/whatsapp`), and
admin health (`3050/health`); the five RiverChat containers (web, admin, API, MongoDB, and Leaf
PostgreSQL) reported `Up`, with the API, admin, MongoDB, and PostgreSQL health checks passing.
This confirms the existing runtime is reachable, not that the paired company-line candidate has
been integrated or deployed. No QR scan, WhatsApp send, database read, or production migration was
performed. Browser-level acceptance could not be completed: attempts to attach to the user's
existing visible Chrome tab timed out in the UI automation focus-emulation call; no new or hidden
browser process was launched.

Guarded runtime ownership for the new paired release, browser acceptance, and paired deployment
therefore remain open.

## Current read-only source-scope inventory

The guarded runtime's bundled `scripts/whatsapp-relocation-preflight.cjs` was run with
`--target-platform=linux` on 2026-10-14. Its PostgreSQL session is explicitly read-only and rolled
back; it inspects filesystem metadata and SQLite headers only, never SQLite rows or message/media
content. The report intentionally omits account IDs and paths.

- Registry scope: 2 accounts, 2 connections, 0 staged uploads, and 1 operator binding.
- Filesystem scope: 2 registered stores and 2 SQLite source headers, plus 2 session stores. The
  store root contains 2 entries, 1 not referenced by the registry. One store has WAL and SHM files;
  2 lock files were observed. No receiver socket, active receiver phase, desired-running flag, PG
  lease, or receiver advisory lock was reported.
- Result: `inventory_complete=true` describes successful enumeration by this metadata preflight;
  overall `success=false`, `write_allowed=false`, and `relocation_allowed=false`. Blockers were
  external receiver quiescence unverified, filesystem ownership/mode unsafe, SQLite schema and
  media paths unverified, store activity artifacts requiring review, and an unreferenced store
  entry requiring review.

This is current evidence for the registry and store boundaries, not a complete data mapping. The
actual SQLite schemas/media paths, identity-to-line mappings, and the unreferenced store remain
unverified. No source database rows, private paths, or message content were read by this check, and
no data was changed. Production inventory/migration and every relocation permission remain closed.

A static source-contract review on 2026-10-15 confirms what the application expects, but does not
verify the schemas of those live stores: message capture reads `messages` and requires its core
identity, timestamp, body/media, and deletion columns; removal reconciliation also reads
`message_payload_purges(chat_jid,msg_id)`. Media retrieval additionally expects
`messages.local_path`, `file_sha256`, and `file_length`, and constrains downloaded files to the
account store's `media` subdirectory. The connection registry separately records provider store
paths, and the preflight classifies a `session.db` file as a session-store artifact. These contracts
are defined in `packages/api/src/leaf/whatsapp/source.ts`, `media.ts`, and the preflight; these are
implementation requirements only, not observed live SQLite columns, media-file counts, or identity
evidence.
Accordingly the data-scope inventory task remains open and relocation remains fail-closed.

The executable invoked from the same API container reported `wacli 0.20.0`; the metadata preflight
did not report an executable-pin mismatch. A separate read-only `auth status --json` invocation
reported the exact top-level keys `success`, `data`, and `error`; `success` was true, `error` was
null, and `data` contained only `authenticated=false`. The diagnostic did not print or persist
account identifiers, phone numbers, JIDs, private paths, credentials, or message content. The
configured binding is therefore not authenticated and no linked identity was available. The source
parser and unit tests now enforce this provider envelope, but no isolated test pairing was
performed, so the identity-pairing release task remains open.

The focused server contract tests passed: three suites, 24 tests, zero failures
(`whatsappCompanyLines.test.ts`, `whatsappMigrationLedger.test.ts`, and
`voice.test.ts`). They used only synthetic process-local session/API settings.
The initial full admin typecheck and jsdom attempt in the mixed shared workspace
failed because root React 18 types conflicted with admin React 19 declarations
and the shared install lacked locked transitive packages. A later isolated
candidate verification is recorded below and supersedes this initial source-QC
result. No browser or live service was used in either check.

## Follow-up source checks

After the inventory scope-union fix and the admin create-line response-schema
correction, the API typecheck passed and the focused inventory/ledger suites
passed 47/47 tests. Prettier passed for the changed API and OpenSpec files, and
strict OpenSpec validation reported the change valid. The API package also built
to an isolated output directory (9 JavaScript bundles and 4 declaration files).
These checks do not change the live-data and operator-fenced release limits above.

## Capture integrity follow-up

An independent review found that a message batch below the locked source high-water cursor could
overwrite newer payloads or resurrect a removed message, and that late-arriving older messages did
not move a contact's `first_seen_at` earlier. Capture now rejects stale non-empty message batches
before data writes and updates first-seen time with the earlier observed timestamp. Synthetic
isolated PostgreSQL regressions cover both behaviors and confirm removal tombstones remain intact.

Follow-up independent QC found that the stale-cursor fence covered message batches but not ordered
removal-only batches. The source reader intentionally emits removal reconciliation with cursor `0`
because those keys have no rowid. The data store now rejects removal-only batches carrying a
positive stale cursor and verifies in PostgreSQL that the same session holds the matching line's
advisory lock before accepting a zero-cursor removal batch. Message upserts also cannot reactivate
a stored tombstone, including an equal-cursor payload that overlaps a purge-ledger removal.
Focused line-data and source-reader unit tests passed 46/46, and the isolated PostgreSQL line-data
integration test passed 1/1, including wrong-lock rejection, matching-lock acceptance, and
same-cursor tombstone retention. Prettier passed for the four changed API files. The matching-lock
fence serializes production source captures; it does not change the production migration or
deployment gates above.

The WhatsApp company-line plus HTTP contract suite passed 16/16 suites and 172/172 tests with zero
skips when run against an ephemeral loopback-only PostgreSQL test database. API TypeScript checking,
Prettier, and strict OpenSpec validation passed. The temporary database container was removed and
port 55439 was released. These checks ran in the shared development tree; the WhatsApp host runtime
files remain uncommitted, so this does not prove a clean-checkout build or paired deployment.

## Client regression and source review follow-up

The shared client worktree passed all WhatsApp UI tests (32 suites, 616 tests, zero failures),
`client` TypeScript checking (`tsc --noEmit`, exit 0), and the Vite CI build (exit 0). The build
reported existing ambiguous Tailwind utility, direct-eval, large-chunk, and missing PWA icon glob
warnings; none stopped the build. Strict OpenSpec validation passed. These are source-level checks,
not browser acceptance and not evidence that the separate pinned administration candidate was
integrated or deployed.

An independent read-only review covered company-line identity parsing, tenant/line/generation
scoping, assignment/offboarding, migration quarantine, analysis queue primitives, backup contracts,
and API integration points. It found no proven high/medium-severity tenant-isolation, identity, or
offboarding defect in those reviewed paths. It confirmed the production analysis consumer/result
contract and active-matter producer are still absent, and that full legacy-source inventory/mapping
is still incomplete. The review did not execute live provider pairing, production database work, or
service activation.

## Administration full-candidate verification

An isolated copy of the pinned admin candidate at `64bc4b6151894b080694f5953f7b31aa99bc2cc4`
passed TypeScript checking, all 26 Vitest files (816 tests, zero failures), and Vite client and SSR
builds when tests ran through Node/npm with synthetic, process-local test settings. The pinned
Dockerfile also built successfully with `--no-cache`, including Bun 1.3.11 frozen dependency
installation and production client/SSR build. The resulting local image is tagged
`riverchat-admin:whatsapp-company-lines-20261014`, image ID
`sha256:eec84220635fe3148b45c2e40c156466fbf7890762e0cf0f8df6cd0662033130`.

The same test suite is not clean when Vitest itself runs under Bun in the build-stage image. With
the image's inherited `NODE_ENV=production`, 15 of 26 suites failed; overriding `NODE_ENV=test`
reduced this to 12 failed suites and one timed-out UI test (201 passed, 1 failed). Most failed
suites abort during module loading because `z` imported from `zod` is undefined in that test runtime.
This discrepancy is unresolved: the Node/npm pass does not substitute for a clean pinned Bun test
run. The company-line creation response schema and migration-ledger server-function test mock are
already present in the tracked canonical patch files; they are not candidate-only fixes. No browser,
service, phone session, production API, or database was used. A paired API/admin release, clean
test-runner acceptance, deployment, and live browser acceptance remain open. Vite also reports
that `voice.test.tsx` is discovered as a route file, plus existing shared-chunk and browser-crypto
warnings.

### Bun/Vitest failure reproduction (2026-10-15)

Bun 1.3.11 was made available through `npm exec` without changing the candidate. With synthetic,
process-local `SESSION_SECRET`, `API_SERVER_URL`, and `VITE_API_BASE_URL`, Node/npm Vitest passed all
26 files (816 tests). This reproduces the earlier pass using the candidate's required test
environment and does not call the API.

Forcing Vitest 4.1.9 to execute under Bun (`bun --bun`) reproduces a different test-runtime failure:
four of six targeted files fail while importing `src/server/utils/refresh.ts` because `z` is
undefined at `z.object`; the two other files pass. A direct Bun ESM import of `zod` returns a valid
`z.object` function, so this narrows the failure to the Vitest/Bun module-loading path but does not
prove its precise root cause. Selecting Vitest's `threads` pool fails before tests start because
the worker's `stdout` is null under that runtime. A full forced-Bun run remained active past 60
seconds without a summary and was stopped; the exact candidate-scoped Vitest/Node worker processes
were verified gone afterward. No code or service was changed. Node/Vitest is the passing test gate;
the forced-Bun runtime discrepancy is documented and remains unresolved rather than masked.

## Provider identity envelope correction

The pinned provider's read-only status response is wrapped in a successful `{ success, data, error }`
envelope, with authentication and any linked-device identity inside `data`. The company-line
identity parser and fixtures now use this exact envelope, require `success=true` and `error=null`,
and fail closed on incomplete, failed, inherited, or malformed status. The configured binding remains
unauthenticated; this correction does not count as isolated phone pairing or establish a verified
company-line identity. The provider identity suite passed (17/17), the full non-PostgreSQL
company-line suite passed (10 suites, 158/158), API TypeScript checking passed, Prettier passed, and
strict OpenSpec validation passed. Independent read-only QC found no parser or test issues.

## Continuous-analysis source audit

The current capture transaction inserts idempotent analysis work items for changed messages and
removals. The analysis store can claim a tenant-scoped item without joining staff assignments or
receiver state, and its leases/checkpoints are durable. However, repository search found no
production caller of the company-line `claimNext` API, no company-line analysis-result table, and
no producer for `active_matter` work. The queue is therefore storage infrastructure, not a running
analysis service; no model result or coverage is being generated. Existing per-chat daily-summary
and voice-transcription preferences default off, so a future consumer must preserve those opt-ins
and cannot silently process every chat as a summary/transcription pipeline. Continuous analysis
remains an open release task until its provider/output contract, opt-in boundary, active-matter
source, durable result writes, and runtime scheduling are implemented and verified.

## 2026-10-15 API source verification

On 2026-10-15, the current shared working tree passed the focused non-PostgreSQL
`packages/api/src/leaf/whatsapp-company-lines` Jest selection: 11 suites and 163 tests, zero
failures or skips. `npx tsc --noEmit -p packages/api/tsconfig.json` also passed. The API package
bundled successfully to the new isolated output directory
`D:\LIN_RD\_tmp\LibreChat\whatsapp-company-lines-20261015\api-dist`, producing 9 JavaScript
bundles and 4 declaration files.

This validates the current source tree only. The shared checkout contains uncommitted modules and
unrelated work; this result does not establish a clean frozen revision, canonical admin/API pairing,
deployment, provider identity, legacy-data migration, or browser acceptance. No service, database,
provider session, or browser was changed or accessed by these checks.

## 2026-10-15 pinned admin CI verification

In the isolated admin candidate at `D:\LIN_RD\LEAF\_tmp\whatsapp-admin-patch-check`, pinned to
`64bc4b6151894b080694f5953f7b31aa99bc2cc4` with the WhatsApp administration source patches applied,
`bun install --frozen-lockfile` passed. The first run of the repository's actual CI command,
`bun run test`, exposed seven tests missing the synthetic `API_SERVER_URL`/`VITE_API_BASE_URL`
environment and one fixture whose create-line response did not match the backend's
`{ line: WhatsAppCompanyLineSummary, auditId }` contract. The candidate CI test job and fixture were
corrected; no runtime API behavior was changed for these two failures.

The exact `bun run test` workflow then passed 25 test files and 814 tests. `bunx tsc --noEmit` and
`bunx eslint src/ --max-warnings 0` passed. A Vite client/SSR build passed to the new external output
directory `D:\LIN_RD\_tmp\LibreChat\whatsapp-company-lines-admin-20261015-rerun\frontend-dist`;
the generated route tree includes the voice route, and the route-test discovery warning is gone.
Vite still reports the existing large shared chunks and a code-splitting warning for the voice route.
This candidate remains an uncommitted source tree; the verification does not prove upstream
integration, a paired release, deployment, or browser acceptance. No API service, live database,
provider session, or user browser was accessed.

### 2026-10-15 admin candidate review follow-up

The final candidate patch also includes two independent-review corrections: server-side API URL
resolution again honors the documented `VITE_API_BASE_URL` fallback when `API_SERVER_URL` is unset,
and administrators may create an audited staff profile without a platform login (`platformUserId`
is null). Focused candidate tests passed 3 files/33 tests after these changes; the full candidate
suite passed 26 files/817 tests. A final direct TypeScript check (`node
node_modules/typescript/bin/tsc --noEmit`) passed. The previously recorded zero-warning ESLint and
client/SSR build also cover these source changes. These are candidate-source checks only; the
candidate is still uncommitted, not paired with a clean API release, deployed, or browser-accepted.
No service or browser was started or accessed by this verification.

## 2026-10-15 deployed/source baseline comparison

The running API container was read-only inspected and reported healthy on image
`sha256:2a7c2fe3d822511705d98651ce432637a0e841d5aa017faff1f9b49b1fa4b046`. Within a disposable,
network-disabled, read-only container using that exact image, the deployed
`/app/packages/api/dist/index.cjs` SHA-256 was
`62b8430aba44da93e335fa1d6f85d65c5b9b6840ba47362ef7bf8397d9530410`, and
`/app/api/server/services/leaf.js` SHA-256 was
`3d5631a7c9146c5c074eb637281cda75ce25b6ad5985fdceb278e3afbe447900`. The image did not contain
`/app/api/server/routes/admin/whatsapp-company-lines.js`; the inspected API bundle, source map, and
route index contained none of `whatsapp-company-lines`, `whatsappCompanyLineAdminRouter`, or
`leaf_whatsapp_company`. The image has no source-revision label, so its originating commit cannot be
inferred from this inspection.

In the current checkout, the 28 tracked files under
`packages/api/src/leaf/whatsapp-company-lines/` have Git tree object
`76397ae58d17e91d4a14045f6fb7bd1aa051b5e0`. The current untracked integration adapters are
`api/server/services/leaf.js` (SHA-256
`D92375D12A225CC1AF75D11BF660473E47EE452AB4FE37BAF814567F5408B2BD`),
`packages/api/src/leaf/index.ts` (SHA-256
`C47FE8F3D0286EEB5E8B4435BC5B2C789E9BB71BE8581E3D113B0864C52B632C`), and
`packages/api/src/leaf/whatsapp/runtime.ts` (SHA-256
`01BB14183019B9B7ED2DFC8D6E99A9E409D0534A041A6AAB75B1B11A20C6EC00`). The API source build from
this checkout includes the company-line markers. `packages/api/src/leaf/login/runtime.ts` imports
both the WhatsApp runtime and company-line modules, so the present Work/WhatsApp integration does not
have a proven source-level exclusion boundary. Keep the deployed image as baseline; do not use this
mixed working tree as a release candidate without a frozen manifest and reviewed boundary. No
production container was stopped, modified, or recreated.
