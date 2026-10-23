# Company phone policy source acceptance — 2026-10-23

> **Historical implementation snapshot.** Its Project/line and per-user grant assumptions are
> superseded by the corrected independent WhatsApp Number, Company, PMS/LEAF Project, and User model in
> `proposal.md`, `design.md`, and `specs/whatsapp-company-lines/spec.md` (2026-10-24). The test and
> commit evidence below remains historical evidence for that earlier candidate only; it does not
> prove the corrected Company registry, relationship model, or administration workflows are built.
> Its fixed Project-membership plus Project/line-grant access rule is also only historical candidate
> behavior. It is superseded by the tenant-configurable access-policy requirement; relationships are
> optional inputs and do not establish universal ownership or access defaults.

## Authority and ownership

Projects are authenticated LEAF Group IDs. The durable archive key remains
tenant/line/identity generation, independent of the employees currently granted
access. One phone can be associated with several Groups. Current membership,
non-offboarded user grants and the native WhatsApp role must permit pairing.

Administrators register the expected phone, save receiving/summary/time-zone
policy and grant Group members access. Provider account IDs and store paths are
generated server-side. Users see their assigned phone and read-only policy,
and scan an expiring QR when authorized pairing is necessary. The normal inbox
opens the sole assigned company phone; ambiguous access requires administrator
resolution. Explicit authorized historical chat links remain readable.

## Implementation

- `whatsappAccess.ts`: Group/line associations, multiple user grants, revision
  fences, offboarding checks and before/after grant audit. Older staff assignment
  records remain historical evidence and do not grant current access.
- `whatsappEnrollment.ts`: pending company connection registration and reset,
  immutable attempt history and an enrollment evidence fence under the same
  line/generation locks as verification. Reset QR/account references cannot become
  writable personal accounts or activate a superseded enrollment.
- `whatsappCompanyPolicy.ts`: audited tenant/line policy with revision checks;
  disabling receiving stops the receiver, and the existing worker tick reconciles
  authenticated company receivers when policy permits. Background reconciliation
  cannot initiate unattended QR pairing.
- `whatsappSummary.ts` and `companySummary.ts`: generation-owned summaries,
  policy/source checks around model calls, current Group access at reads, stale
  text suppression and late-source repair without rewinding the schedule cursor.
  Model failures retain safe codes, ten-minute retry spacing and a three-attempt
  cap. A new administrator policy revision permits a new attempt; re-enabling or
  changing time zone resets the retry epoch atomically.
- `whatsappPreferences.ts`: per-user pins and read positions. Summary policy is
  read-only; an invented read position or revoked grant is rejected.
- The additive administration patch replaces staff-profile/provider selectors
  with phone, policy and Group grants, preserving the existing read-only migration
  inventory. It applies after the seven existing pinned administration patches.
- User policy forms, personal account pickers, per-chat summary toggles and the
  old `Settings.tsx` are deleted. Related obsolete UI expectations are replaced
  with company-flow and read-only-policy regressions; message/media tests remain.
- Native backup contract V3 enumerates all 27 company tables. V1/V2 contracts
  remain readable; this is source contract coverage, not a production restore.

## Evidence recorded so far

- API focused run: six suites, 199 passed and two existing skipped tests.
- Isolated PostgreSQL 17: seven tests, including multiple Groups/users, revocation,
  handover, pairing reset/evidence fencing, private chat preferences, summary
  repair, retry cap and policy epoch changes. No real account or provider process.
- Frontend focused runs: five suites, 72 passed, including company settings,
  inbox/contact links, queries and summary regressions. React act warnings remain.
- Native backup source contracts: final rerun 21 passed. The preceding run had
  one timeout test failure because its process receipt was absent; both logs remain.
- Administration: four test files, 31 passed; full typecheck and client/SSR build
  passed. The additive patch passed apply-check against the materialized baseline.
- User frontend build passed with explicit output under
  `D:/LIN_RD/_tmp/LibreChat/whatsapp-policy-user-acceptance-20261023/frontend-dist`.
- Independent read-only review of checkpoint
  backend commit `e6786addca5b8bdc4e48954b2cd50833bfb45b4f` found no new proven blocker after
  correcting the pairing race and summary repair/retry findings. The reviewer did
  not independently rerun tests. User UI/admin review is tracked separately.

## Source delivery chain

- Backend: `e6786addca5b8bdc4e48954b2cd50833bfb45b4f`, parent
  `cb525b2bb2cc0a47ec2cd6f04763ede5ed5a6ba6`.
- User UI: `b5bc49e5b2841bee67e07174a33319258f20e6c2`, parent the backend commit.
- Both commits passed normal scoped formatting, import sorting, ESLint and
  affected static precommit gates. They are source delivery, not deployment.

Evidence files are under
`D:/LIN_RD/_tmp/LibreChat/whatsapp-policy-recovery-20261023`.
The external administration source is based on materialized baseline
`00c415bb85b63191b35bd5c0b291620314e79ee8`, pinned upstream plus seven patches.

## Open gates

Full API/client typechecks report existing candidate errors outside the new
WhatsApp contracts. Do not describe the workspaces as typecheck-clean until those
baseline errors are reconciled. Preserve the full logs, rather than filtering
them into a success result.

The repository Lighthouse runner hard-codes a headless browser. User-provided
AGENTS.md prohibits launching headless/isolated browsers without explicit prior
approval, so that check has not run. The user explicitly requested their existing
visible Chrome instead. That session was inspected without reloading, pairing,
sending or syncing. Its old UI does not validate the new source. No browser
process or tab has been launched by this task; the user's session stays open.

Paired API/admin integration, visible browser acceptance and the user's live QR,
receive/send test remain open. Production data mapping/migration, continuous
analysis and production backup/restore/rollback evidence remain separate open
OpenSpec gates. No deployment or production restart is authorized by source
acceptance. Retain recovery refs and the active worktree until integration is
confirmed and no data or process needs it.
