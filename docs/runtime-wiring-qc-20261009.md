# Runtime wiring QC — 2026-10-09

> Historical point-in-time QC, not a statement of current service status. The
> startup, image, port, health and browser observations below were recorded for
> the 2026-10-09 update; do not use them as current runtime evidence. The
> checked-in operating procedure is in
> [the runtime guide](../infrastructure/runtime/README.md), which also does not
> assert live health.

## Decision: incomplete, not 100% accepted

The running API, browser gateway, admin and two application databases share
the `riverchat` Compose project/network and the formal runtime Compose file.
The public ports are 33080 (API), 33090 (browser), 3050 (admin), all loopback.
Admin server calls `api:33080`; nginx forwards all browser routes to that API.
Application Mongo/PostgreSQL use their Compose service names and original
preserved volumes. A historical volume name does not denote a second database.

## Verified and repaired

- Formal root startup CheckOnly passed. A scheduled invocation returned 0.
- Formal startup after the admin image update returned `RUNTIME_READY`.
- API/browser entry HTML hashes match; both HTTP 200.
- Ports 3080/3090 have no listeners.
- New admin image is healthy; its 84 source/compiled files contain no retired
  `localhost:3080` URL. API image remained unchanged during this admin release.
- Public deployed start/stop and backend stop use the guarded root wrapper.
- Old Docker/single updater branches refuse before git/build/prune actions.
- Transitional restore/unify scripts, unified Compose override, broken deploy
  Compose, global Node stop helper and root admin service were removed.
- The stopped `admin-panel` container had zero mounts; it was removed without
  deleting images, database volumes, accounts, media or session data.
- Backup/release tools were retargeted to formal containers with ownership
  checks. WhatsApp backup now delegates only to the native backup contract;
  historical Windows migration plans are rejected.

## Evidence boundaries and outstanding work

1. Native WhatsApp complete backup/restore requires Linux session, media,
   uploads and a writer fence. Database backup alone is not this acceptance.
2. User maintenance execution-target/cache changes passed source tests and the
   deployed readonly list-users CLI passed. No live user/grant mutation was
   performed; mutating behavior has isolated test evidence, not live acceptance.
3. Actual reboot and full authenticated admin operation acceptance were not
   tested in this update. Manual scheduled start is not reboot proof.
4. Historical artifacts and operational documents need residual checks before
   declaring every possible old executable entry physically absent.
5. CI smoke runs on an isolated test network; it is not a production startup.
   Do not count its database/port as production or delete unrelated projects.

## Code Integrity Compliance Report

### Continued verification

- Parent reran startup, storage initialization, retired-entry and image-update
  regressions: 63 passed, 0 failed, 1 opt-in live provisioning test skipped.
- Root `start-leaf-chat.ps1 -CheckOnly` returned
  `RUNTIME_CHECK_PASSED_NOT_STARTED`; no service restart was performed.
- Live Compose inventory contains the five formal riverchat services. API,
  administration and database health checks pass; web has no health check.
- New maintenance command `node config/maintenance.js --check-only list-users`
  refused the environment with exit 1. Inspection located the missing deployed
  maintenance sources in the current image; ownership gates were not weakened.
  Parent independently reran maintenance and native backup tests: 30/30 passed.
  A separate backup/copy/verification run passed 26/26; neither run is live restore
  acceptance. User/Role and additional CLI suites reported by the author remain
  separate evidence, not a parent all-system acceptance run.
- Parent completed the formal Dockerfile build `riverchat:foundation-qc-20261009`.
  Immutable image: `sha256:a640ab94167857fd69c90ede72ed28f604f50f78ba5cad467bf83188c7d2db7e`.
  Independent isolated source QC matched all 24 maintenance/approved CLI files;
  its network-none readonly container was removed. Guarded CAS image update and
  root startup completed with `RUNTIME_READY`; the live API uses this image and
  is healthy. Admin image and preserved data volumes were not changed.
- The deployed maintenance check-only passed. Parent also ran the actual readonly
  `list-users` CLI successfully (four users), without displaying account details
  or mutating user records. Mutating CLI live acceptance has not been performed.
- Backup late-failure/cleanup-failure output was corrected to outcome unverified,
  not a false assertion that nothing executed; parent reran entry tests 11/11.
- Build dependency audit reports 49 vulnerabilities (including one critical).
  No force-upgrade was applied; dependency remediation is not complete.
- User explicitly approved a maintenance window after candidate image completion.
  Live backup will require the verified stopped API and disabled revival routes,
  with original database volumes retained and service recovery checked afterward.
- Native WhatsApp backup and isolated restore implementation remains in
  progress. No live backup, restore, account mutation or reboot was performed.
- Existing visible Chrome control timed out twice. Authenticated UI operation
  remains unverified; no hidden browser or agent-created browser was launched.

- Skill: code-integrity-no-fabrication.
- Task Summary: remove duplicate startup paths and verify live routing.
- Files Changed: formal startup/readiness scripts and runtime README; root
  Compose/package deployment commands; config updater/stop/subdirectory code;
  runtime and config regression tests; admin URL patch/README; image updater
  and tests; backup/release/verification scripts and tests; status/recovery/QC docs.
- Fabrication Risk Removed: no substitute account, secret or business data.
- Hidden Fallback Removed: admin 3080 and server-to-browser URL fallback,
  alternate deployed Compose attempts; missing configuration fails explicitly.
- Silent Error Handling Removed: retired update paths return nonzero.
- Cosmetic Reframing Removed: remaining backup/CLI/reboot gaps remain incomplete.
- Required Field Handling: immutable image/source CAS and ownership checks retained.
- Source Evidence Handling: live Docker labels, mounts, network, image identities,
  scheduled action/result, listeners, HTML hashes and compiled-content scan.
- Fail-Closed Behavior: no claim of total acceptance from health checks alone.
- Physical Deletion Evidence: old paths absent; stopped zero-mount admin removed;
  disposable admin build checkout removed after image creation. Tracked source
  deletions are recoverable in Git; no business-data deletion performed.
- Source Inspection: actual startup functions, Compose/nginx, admin URL helpers,
  updater callers, DB connection source, maintenance scripts and patches read.
- Search Evidence: old ports, host bridge, temporary paths and deleted helper
  references searched in runtime/scripts/config/package/docs. Intentional negative
  tests and historical records remain; migration retains historical source pin.
- Tests Added/Updated: parent startup/Compose/preflight/pair run 58/58; admin
  author URL/refresh/OAuth 45/45; author config changes 20/20; image updater
  author 12/12. Maintenance author reports 57 passed, one live test skipped.
  These are distinct runs, not one all-system acceptance suite.
- Blocking Issues: native WhatsApp live backup/restore acceptance; writer-fence
  disposition for Codex browser-control processes remains under review.
- Remaining Risks: reboot/authenticated operations and historical artifact closure.
- Release Decision: blocked for full-system acceptance; verified routing repairs active.

No browser process was created for these checks.
