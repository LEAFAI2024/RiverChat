# P3 handoff restart recovery (2026-10-22)

Status: isolated synthetic test batch, not live LEAF acceptance or external delivery. Base: integrated candidate `ebe4f76c4be7a5bdf731162d4938ce82c9f2127b`.

Changed paths: `packages/api/src/leaf/handoff/service.storage.spec.ts` and this record.

The first new case saves a recipient draft in real in-memory MongoDB through the service, creates a new service instance to simulate process restart, completes using the persisted draft and claim, then creates another instance to recover the sender-visible result after a presumed lost completion response. It asserts the result stays `deliveryState: unverified`, duplicate completion is rejected, and storage still has one handoff and one draft. The second new case expires the claim lease, reclaims after service restart, rejects the former worker's token/draft, and verifies that only the new worker's draft becomes the sender-visible result. These cases do not simulate a crashed MongoDB process, real accounts, notification delivery or a provider receipt.

Focused test: `node node_modules/jest/bin/jest.js --config packages/api/jest.config.mjs --rootDir packages/api --moduleNameMapper <local data-schemas dist map> --runInBand --coverage=false --silent --runTestsByPath packages/api/src/leaf/handoff/service.storage.spec.ts packages/api/src/leaf/handoff/service.spec.ts` — **35/35 passed** with the guarded JUnit processor. The mapping selects the isolated worktree's preserved, hash-checked `data-schemas` build instead of the primary checkout's older build. An initial test run expected `resultRef` from the redacted sender-detail response; that expectation was corrected to check the dedicated result read, then both suites reran successfully.

Scoped ESLint, Prettier and `git diff --check` passed after formatting. Full `packages/api` `tsc --noEmit` was run with an 8 GiB heap and failed on existing unrelated diagnostics, including a missing `~/tenant/policy` import and agent tool typing errors; this is **not** a passing workspace typecheck. No browser, live LEAF account or real external service was used.

Independent subagent QA was requested but the agent thread limit prevented spawning it. The owner reviewed the focused diff directly; an independent review remains outstanding for the integration coordinator if capacity becomes available.

Remaining P3: actual two-user/manager account acceptance, safe recipient selection and creation UI, authorized manager visibility, notification-target change, external-action receipt/unknown-outcome handling, and real process/database restart verification. This batch does not turn on the disabled-by-default handoff feature or start P4.
