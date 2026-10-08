# Native runtime QC progress - 8 October 2026

Status: **not deployed, not accepted**. The Windows acceptance runtime is still
the sole active API/WhatsApp writer. No service was restarted in this pass.

## Verified checks

- The independent deployment review found four P1 and three P2 risks. The
  retained-data contract, loopback publishing and fail-fast frontend build were
  confirmed, but the complete working integration source is not yet committed.
- The QC matrix covers 43 checks. Those checks remain UNVERIFIED; the matrix is
  a plan, not evidence that the application works.
- The deployment/configuration/WhatsApp inventory unit suite passed 29 tests,
  including the fixed official-source musl build contract.
- Both new native credential tests passed. The full credential suite returned
  seven passes and one failure: Windows reports mode 0666 rather than the POSIX
  0600 expected by the existing temporary-key persistence test. That test was
  not weakened or marked passed.
- Compose parsed without resolving private environment values. This does not
  prove deployable configuration, database restoration or live readiness.
- Live read-only WhatsApp inventory completed: two accounts, two connections,
  no staged uploads, one running receiver, one active lease and one advisory
  receiver lock. Two stores have SQLite/WAL/SHM/session artifacts. Ten path
  references require cross-platform translation. No raw identifiers, paths,
  messages or credentials were printed by the inventory tool.

## Corrections made in the working source

- Added an explicit persistent local-image mount. Missing directories may not
  silently become empty bind mounts.
- Required the administration public origin and mapped it to ADMIN_PANEL_URL.
- Added write-free private-configuration validation, including immutable image
  references, database identity, formal storage roots, credential formats,
  session-key format and Linux executable digest.
- Native startup now rejects missing/invalid configured credential keys before
  touching temporary-key storage. Existing configured keys remain unchanged.
- Increased nginx's file ceiling to the native 512 MiB default. API policy
  remains authoritative and may impose smaller limits.

## Remaining release gates

The existing image predates this pass and is not the release artifact. Commit
the reviewed complete integration, rebuild at its exact revision, prepare and
verify preserved private configuration, backup/restore retained databases and
stores, migrate checked WhatsApp path identities with no concurrent writers,
and verify official Linux executable/store compatibility before cutover.
Required initialization readiness and transcription-permission fixes are being
reviewed separately. The readiness fix now passes 12 focused tests (one DB
integration test remains skipped); WhatsApp transcription feature denial now
returns 403 rather than 503, with 15 focused tests passed. Neither fix has been
deployed. The official Linux v0.20.0 amd64 archive was independently verified
as glibc-linked, so an official-source pinned musl build was started using
`wacli.Dockerfile`. Its build/CLI outcome must be recorded before release.
The pinned musl build subsequently completed. Its exported executable SHA256 is
`2dcc7ae280ff0a5e574bdd000c93f6df09a5b07b18ec13d6ddce9c9eab274f2f`.
CLI `--help` passed inside `riverchat:native-20261008`, with network disabled,
read-only filesystem and only the executable mounted. No WhatsApp account or
session store was mounted. The temporary container used `--rm`. This proves
loading in the actual Alpine API image, not account migration or messaging.
Run the full visible, all-module subagent QC after cutover,
then repeat after stop/start. Do not physically delete the current startup until
the replacement is proven; deletion remains unfinished.

## Preserved configuration and backup pass (2026-10-08)

- Actual backup execution produced eight private logical dump artifacts: both
  retained application Mongo databases, all five non-template PostgreSQL
  databases and PostgreSQL globals. Hashes and exact mappings are stored in the
  private manifest. No source database writes or live service restarts occurred.
- Dump creation is verified; isolated restore verification is being performed
  separately. Follow-up actual restore passed for both Mongo databases, all
  five PostgreSQL databases and globals using isolated exact-source images.
  Main independently checked the final private evidence and exact created
  container IDs' absence. One earlier attempt failed during PostgreSQL restore;
  it was retained as failed evidence, and subsequent complete runs passed.
  The set is not a cross-system point-in-time snapshot. Active
  WhatsApp SQLite/WAL/media are not backed up by this script.
- Configuration source inspection passed without file publication or key
  generation. The published Access MCP HTTP endpoint was incorrectly rejected
  by the new HTTPS-only preflight; that rule now matches the Access client's
  published HTTP/HTTPS contract and `/api/mcp` path validation. Login/work
  service HTTPS checks remain. HTTP credential transport remains a security risk.
- The preparer's multi-binding parser now iterates the actual JSON array and
  rejects invalid fields, duplicates and unknown timezones. Its host-path
  detector no longer incorrectly recognizes `https://` as a Windows path.
- Independent review found missing source ACL assurance, non-atomic output and
  unverified WhatsApp path relocation. Unsafe publication code was removed;
  publication currently fails explicitly. This tool is not a finished exporter
  or a runtime dependency. Persistent SOP configuration is not verified.
- Follow-up review removed even the in-memory guessed Linux binding paths;
  source paths now remain unchanged. Output explicitly marks source ACLs and
  complete configuration verification false. An actual non-CheckOnly execution
  returned the publication-denial code; neither private API env nor YAML was
  created. The eight dump hashes/lengths and protected backup-directory ACL
  were independently rechecked successfully (2.91 MiB total dump data).
- The current retained ADMIN and USER role records contain no LEAF permission
  blocks. New strict feature gates would deny them at cutover. No grants or
  access bypasses were applied. The user subsequently authorized preserving
  existing functionality while allowing administration to revoke individual
  features. A source migration and role-cache fix is being implemented with
  explicit-deny preservation, no Calendar/Email/custom-role grants and no
  removal of LEAF Group or ownership authorization. No live role write yet.
- That role migration and scoped cache refresh are now implemented and main
  reran the isolated Mongo suite: **83/83 passed**. Migration affects the
  existing USER role and thus its present/future members; a fresh installation
  retains closed USER defaults. Empty/partial blocks and explicit revocations
  are preserved. Cache refresh failures reject initialization rather than
  reporting success after a failed cache update. Live grants remain unchanged.
- Focused configuration/preflight/backup tests: **23 passed, zero skipped**.
  Actual read-only backup plan and in-memory preserved-source inspection passed.
  These are not full application, Compose round-trip or visible acceptance tests.
- Follow-up official `npm run build:data-provider` succeeded. The previous
  local compiled provider omitted LEAF enums/schema exports; feature/readiness
  tests initially had 16 failures and 60 passes. After the normal rebuild,
  those same four suites passed **76/76**, without changing their assertions.
- Compose literal handling was checked against a created, never-started
  network-disabled container using the immutable local API image. Its actual
  environment preserved the single literal dollar/comment characters. The
  container had no mounts and was removed with exact identity verification.
  This is literal-value evidence, not acceptance of real deployment secrets.
- The combined deployment/configuration/backup/restore/relocation/literal
  command subsequently passed **52 tests, zero skipped**. It includes source
  contract checks as well as focused actual parsers; do not interpret all 52
  as live integration tests. The separate actual restore result is above.
- Full data-schemas source typecheck passed in independent review. A Notebook
  schema annotation corrected TS9010 without changing generated JavaScript or
  validators. Main rebuilt the data-schemas package through its normal npm
  script, then full API `tsc --noEmit` passed with a 4096 MiB heap limit. The
  previously reported nine API diagnostics were stale declaration mismatches,
  not nine application fixes. Main reran role and Notebook schema tests:
  **87 passed**; provider role-policy tests separately passed **8/8**.
- Static source closure now lists 167 referenced untracked production modules
  and four detached modules. Source inventory does not certify their semantics
  or prove the existing image came from a reproducible committed checkout.

Release remains blocked by source/image integration, private configuration
publication, consistent WhatsApp relocation and final visible all-module QC.
The role migration policy is authorized and tested, but has not been applied
to the live database. Isolated database restore verification passed as recorded
above; it does not cover WhatsApp stores. The existing live runtime remains
unchanged; no browser process was launched by this pass.

## Updated candidate build and package QC

- Ordinary root Docker build completed with exit 0 for
  `riverchat:native-20261008-qc2`, image ID
  `sha256:057ea86b7d59720dd1740749cf72a6fd801ae5d99e43f99ad4b12c34a4a40b4e`.
  This is a shared dirty-source candidate, not an exact committed release.
- Package-export checks passed for all eight LEAF feature types, feature
  permission schema, normal data-schema model factory and API exports. Frontend
  index and service worker exist. Temporary launch directory, private runtime
  directory and Git directory are absent from the image.
- The first smoke check incorrectly required `.env` to be absent. Source
  inspection confirmed the Dockerfile explicitly creates an empty mount file;
  the corrected check verified its size is exactly zero, not merely its name.
  The second attempt failed with EROFS when package imports opened application
  logs under a read-only root. The final attempt supplied a disposable 16 MiB
  writable log tmpfs, matching the formal writable log requirement, and passed
  with exit 0. No assertions about package exports or secret content were removed.
- All smoke containers used `--network none`, no account/data mounts and exact
  identity cleanup; their absence was checked after removal. No browser launched.
- A six-file source-hash comparison found the candidate's
  `packages/api/src/leaf/contacts/residents.ts` does **not** match the current
  source. The other five compared Contacts caller/UI/provider files match.
  Therefore this candidate cannot certify the latest resident parser correction
  or be released as the current full source. A frozen paired rebuild is required.
  Main separately reran the current resident parser and HTTP suites: 2 suites,
  16 tests passed. This is focused source evidence, not visible resident acceptance.
- Build output also reported unmatched PWA icon precache globs and 49 production
  dependency audit findings (6 low, 20 moderate, 22 high, 1 critical). Neither is
  waived by a successful build; independent source review is pending. The audit
  count alone does not establish exploitability or remediation scope.

## Code Integrity Compliance Report

- Skill: code-integrity-no-fabrication.
- Task Summary: correct deployment risks and perform real read-only migration inventory.
- Files Changed: runtime compose, nginx, README, compose/preflight tests and
  preflight tool; credentials source/tests; WhatsApp inventory source/tests;
  pinned musl build recipe and its private-context exclusion; QC matrix and
  this progress record; preserved-source preparation/tests and bounded logical
  backup/tests/plan, isolated restore verifier/tests and Compose literal-value
  fixture/test; static source-closure inventory. Independently owned fixes are not included
  in this report's test claim.
- Fabrication Risk Removed: no live data or keys generated to satisfy migration.
- Hidden Fallback Removed: native credential mode forbids temporary replacement keys.
- Silent Error Handling Removed: invalid private configuration returns fixed failure codes.
- Cosmetic Reframing / Euphemistic Wrapping Removed: inventory completion does not authorize relocation.
- Required Field Handling: absent keys, invalid identities and missing directories fail closed.
- Source Evidence Handling: checked Compose, credential bootstrap, file paths,
  native file policy and actual PG/store inventory.
- Fail-Closed Behavior: migration permission remains false; native credential
  failure occurs before temporary-file reads/writes.
- Physical Deletion Evidence: none; active acceptance launchers are not retired yet.
- Source-Code/Content Inspection Evidence: credential bootstrap and tests,
  API image path configuration, native file policy, Compose mounts, nginx,
  WhatsApp registry/ownership/SQL contracts and inventory implementation.
- Search Evidence: scoped searches for temporary preload paths, missing
  credential handling, file size policy, source account references, leases and
  mutation/process APIs. Existing active temporary startup remains a blocker.
- Tests Added / Updated: image/credential/callback/upload/configuration gates;
  actual multi-binding/literal parsing and published Access endpoint validation;
  backup inventory/ownership/failure checks;
  inventory invariants. Counts above distinguish pure tests from live evidence.
- Blocking Issues: complete source/release pairing, preserved private config,
  restore evidence, path migration, Linux compatibility and final all-module QC.
- Remaining Risks: permission migration is tested but not live; newly submitted
  Contacts resident source is not certified by the earlier closure fingerprint.
  Windows ACL and SQLite/media integrity are not proven by
  filesystem metadata; active leases must be quiesced before migration.
- Release Decision: **blocked**.
