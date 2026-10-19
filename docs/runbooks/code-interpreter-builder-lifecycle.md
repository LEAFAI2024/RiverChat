# Local Code Interpreter package builder lifecycle

This manual package builder is separate from the formal native LibreChat runtime and the Kubernetes package-init job. It does not start the formal application stack or enable automatic container restoration.

Run `infrastructure/code-interpreter/build-packages.sh` only in its intended checkout and after the runtime owner has approved the package build. Host Python 3.9+ is now required; `BUILDER_PYTHON` may explicitly name that interpreter. Missing Python, unsupported host identity, or missing Docker fails before creating a container. No interpreter/WSL/Docker Desktop is installed or started automatically. Lifecycle code paths exist for Windows/Linux/WSL/macOS host process identity and locking, but the full Docker lifecycle has not been validated on every host; treat non-Windows hosts as unverified until their own isolated runtime acceptance passes. Linux arm64/amd64 package installation functions remain unchanged.

The local builder uses its existing `data/pkgs` bind directory and preserves its contents. `FORCE_REBUILD=1` is rejected by this script: package retirement requires a separate scoped inventory, verified backup and authorization. This restriction does not change the separate [`infrastructure/code-interpreter/docker/package-init.sh`](../../infrastructure/code-interpreter/docker/package-init.sh) path, where `FORCE_REBUILD=true` removes `/pkgs/*`.

## Creation and execution

- A unique run ID obtains the persistent single-builder lock under the derived canonical `_records/LibreChat/code-interpreter-builder` directory. The current relative record-root calculation is for the primary `D:/LIN_RD/LEAF/LibreChat` checkout (or its WSL mount); alternate checkout layouts require owner review before use.
- The current named context must describe a local Unix socket or Windows named pipe. Its actual endpoint and daemon ID are captured. Mutating commands explicitly use the captured `--host` endpoint, with Docker endpoint/TLS environment overrides removed. Remote/TLS contexts are rejected; `DOCKER_HOST` without explicit context or TLS environment overrides are rejected rather than silently selecting another daemon.
- Docker `create` returns the full container ID. Fresh inspection verifies ID/name, run/owner labels, Created timestamp, image digest/tag, exact writable `/pkgs` bind and `restart=no`. Only then does Docker `start` run that ID. Invalid, missing or ambiguous replies retain pending records; names never substitute for missing IDs.
- The idle PID 1 is an explicit Bash TERM handler; it waits for its idle child and exits. All existing `docker exec` call sites pass through the script-local owned helper, with fresh ownership checks and a 30-minute CLI observation bound. Package-install commands themselves are unchanged.

## Cleanup and failures

The EXIT trap preserves the original build failure code. A successful build with failed/pending cleanup returns nonzero. It does not claim a cleaned container when cleanup is incomplete.

Cleanup rechecks endpoint/daemon and immutable container identity. Any existing exec session blocks TERM/removal. A running owned builder receives **TERM only**; exit is inspected for up to 30 seconds. There is no `docker stop` timeout escalation, SIGKILL, `rm -f`, `rm -v`, package deletion or name-based fallback. After fresh verified `exited`/`created` state, only that full ID is normally removed; a filtered full-ID listing must then confirm absence.

TERM intent is durably recorded before issuing the request. Interrupted intent/observation retains locks and cannot replay cleanup or send a second TERM; unknown lifecycle phases fail closed. Read-only reconciliation of such pending outcomes is an owner maintenance action, not an automatic retry.

Every lifecycle/Docker CLI has a bounded observation window. If its CLI is still running, completion is unknown, identity is unavailable, or a response is invalid, the helper leaves pending state and its active/operation locks. It neither kills the CLI nor repeats the operation; even an old/reused PID cannot authorize a retry. A second invocation is rejected. Logs retain the actual PID/creation identity, output files and result without printing full command arguments or credentials.

Do not delete locks or pending records to bypass this protection. A process interruption while writing an owner lock can leave an unreadable lock; reconciliation deliberately preserves it and requires manual review because its owner cannot be proven. The owner must inspect the exact recorded CLI/container identity, establish its actual outcome and perform a separately approved resolution. Pending create output does not authorize guessing a container ID; pending TERM/rm does not authorize repeating it blindly. Unique state-temp filenames prevent an interrupted save from blocking later writes; old temporary files are retained as evidence and are not treated as current state.

## Acceptance status

Source wiring and offline failure contracts are verified; synthetic Docker fixtures are not live Docker acceptance. The current formal builder host's Python availability, Git Bash/MSYS argument conversion, Docker daemon bind-path translation, image PID-1 TERM handling and real container removal still require a maintenance window with an isolated package bind. No running services or shared PostgreSQL/MongoDB data are part of that acceptance. Keep the complete normal-cleanup task open until those runtime checks pass.
