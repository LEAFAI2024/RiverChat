See CLAUDE.md.

## Jest JUnit output safety

- Use the configured `config/junit.cjs` results processor. For explicit JUnit reporters, use the absolute path to `config/junit.cjs`, not the unguarded `jest-junit` reporter. A CLI `--testResultsProcessor` override must also point to this guard.
- Never set `JEST_JUNIT_OUTPUT_FILE` or `JEST_JUNIT_OUTPUT_NAME` to `NUL` or another Windows reserved name. Node writes a real file at that path. Use a regular XML report path; use Jest `--silent` for console suppression.
- Candidate or archived worktrees may retain older Jest configurations. Before running their tests, explicitly select the guarded processor/reporter from the active checkout. Do not run tests merely to validate configuration, or change a live service to perform this check.

## Temporary frontend build outputs

- Put new disposable frontend acceptance bundles under `D:\LIN_RD\_tmp\LibreChat\<task>\frontend-dist`, outside the repository scanned by Codex Desktop. Set the Vite `build.outDir` explicitly; CLI overrides must follow the same placement.
- Keep source, build configuration and evidence separate from generated bundles. Do not restore retired `.codex-temp/**/frontend-dist` outputs merely for a comparison or snapshot.
- Preserve an existing preview's current bundle until its replacement has been verified. Before retiring generated output, confirm it is untracked and not in use, back it up with file hashes, and remove only the exact generated directory. Never delete an entire candidate workspace or `.codex-temp`.

## Frontend theming and styling

For frontend work, compose existing `@librechat/client` primitives and variants before adding
feature-local styles. Use semantic theme/Tailwind roles for color and shared appearance; do not
introduce raw palette utilities, hard-coded colors, or arbitrary theme CSS. If the system cannot
express a reusable design need, deepen the shared primitive or versioned theme-token registry
instead of copying classes into a feature. Keep genuine layout and behavior local, and document
why any new custom CSS cannot be expressed by the shared system. See the detailed policy in
`CLAUDE.md` under “Theming and styling.”

When adding or changing code that mutates user documents, invalidate the auth user document cache for affected users. This includes single-user updates and bulk role/user mutations; otherwise OpenID JWT request burst caching can serve a stale `req.user` until its TTL expires.
