# Loader QC follow-up: MUI-FOCUS-01

Independent QC of 0e05c4265b164873ebcfa4e188ec15ce4c64846b found that a focused loading heading was removed on detail failure without transferring keyboard focus. The fix focuses the error region (programmatic tabIndex -1), preserving its native Retry button and removing the denied heading. No authorization/query/cache behavior changed.

Focused component verification: two suites 43/43 PASS, including new 403 and 503 heading-to-error focus assertions. A 403 clears private list/cache content; a 503 preserves the authorized hidden list for Back but removes the detail heading. Focused actual-source noEmit exit 0; scoped ESLint/import/Prettier/diff pass. Logs: task XYZ loader-focus-jest.log / loader-focus.xml / loader-focus-source-noemit.log.

Dependency correction: same-lock tsdown lives in workspace-specific dependencies. Candidate-only data-provider/client/chat builds succeeded after explicit cwd+canonical npm prefix+source/config/absent-dist preflight. Full owning noEmit initially had 12 Virtualizer errors because root dependencies shadowed client-specific versions; the exact lock has client @tanstack/react-virtual 3.14.22 / virtual-core 3.19.7, versus root 3.13.23. A task-only client dependency overlay restores the intended resolution; full noEmit is being finalized, not claimed green here. No shared directories or old source declarations used.

Visual WIP remains separately preserved and is not part of this focus fix. No browser process launched, service/container/DB/provider calls or deployment. Formal integration/build gate remains with K/BB2.

Final owning client gate for exact235a product source: exit0/zero diagnostics (loader-235a-client-noemit.log); no workspace source changes occurred during that run.
