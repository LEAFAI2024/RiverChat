# Completion evidence

Checked items refer to source verification, not deployment or live acceptance.

- [x] Define strict instruction, action, outcome, reporting and policy contracts.
- [x] Validate exact persisted human source ownership/parent chains and timestamps.
- [x] Persist immutable source bindings, idempotent events and policy CAS history;
  verify tenant/owner/current Project isolation, concurrent writes, legacy mixed
  sources, retries, cancellations, uncertain outcomes and definitive reporting.
  Foundation exact 26f2f1ca: 60 real Mongo tests; independent invariant review clear.
- [x] Implement pure stored-policy CRS calculation and validate the six supplied
  vectors (6, 10, 17, 18, 20, 26), financial approval and missing/invalid inputs.
- [x] Implement administrator policy endpoints and owner Action Log query wiring.
  Source review clear; read-router tests pass. Full integration is tracked below.
- [x] Implement read-only Notebook Action Log with source, approval and reporting
  details. Two focused UI suites pass 65 tests; source review clear.
- [x] Complete real Mongo HTTP/runtime integration tests for administration,
  Project scope, CAS, simulations, membership changes and safe operational errors.
  Exact API packet 4b44f6ce: 3 suites / 48 tests pass, including 28 real HTTP cases;
  scoped source typecheck and provider/schema/API builds pass.
- [x] Complete system Admin scoring table, standard definitions, Project editor,
  version history, six-case simulations and focused success/failure UI checks.
  Exact Admin 4c3ab69a (base 41f0b822): 12 tests, whole Admin typecheck, scoped lint
  with zero warnings and external build pass; independent review clear.
- [ ] Resolve or document reproducible baseline/dependency full-workspace typecheck
  failures without treating scoped checks or bundle emission as a full green run.
- [ ] Integrate and release matched API/Admin through the coordinator, record exact
  versions/rollback point, and verify the actual table in the user's visible Chrome.
- [ ] Capture actual runtime instructions using persisted message/request evidence.
- [ ] Bind execution, approvals and actual WhatsApp outcomes to the same action and
  attempt; preserve dispatch fences and prevent resend on uncertain outcomes.
- [ ] Persist/report every actual terminal outcome with retryable reporting
  delivery, without claiming approval or a provider acceptance is delivery proof.
- [ ] Run authorized live acceptance and record remaining limitations before any
  claim that the complete instruction-to-execution-to-reporting loop is finished.

## Execution batch checkpoints (2026-10-25)

- [x] Verify explicit native unscoped/named instruction namespaces without data
  migration: 93e3ffec, 61 real Mongo tests; independent review clear.
- [x] Verify native approval, rejection and policy-denial adapters, including
  actual SDK calls and absence-versus-named native tenant isolation.
- [x] Couple actual sender fences/outcomes to SQL audit producers: 51e04ef2,
  15 real PostgreSQL cases; independent review clear.
- [x] Verify assigned sender uses the real holder's permissions while retaining
  the engine's original storage owner: d4d77dc2, 14 real runtime/PostgreSQL cases;
  independent review clear.
- [x] Verify cancellation/start/terminal arbitration and immutable reporting:
  13 real PostgreSQL barrier cases, including the corrected foreign-source winner.
- [x] Verify durable native cancellation/expiry and late marker retention;
  separate Redis and in-memory receipts identify their exact source commits.
- [x] Verify unfinished-plan recovery query includes delivered plans and never
  gains provider authority: df94210e, 17 real PostgreSQL cases.
- [ ] Finish and independently review the matched request/runtime producer,
  recovery/delivery worker, initializer and governed legacy-entry guard.
- [ ] Complete matched frontend/API build evidence; retain baseline typecheck
  failures as failures and do not substitute scoped checks or bundle emission.
- [ ] Enable the reviewed test version through the coordinator, verify Teow's
  current Hillcrest assignment and test in visible Chrome. An absent CRS policy
  requires human draft confirmation, not a prohibition on sending.
- [ ] User performs an explicitly addressed live send and query; inspect original
  instruction, actual acceptance/uncertainty, native approval and in-app report.

## Current acceptance boundary (2026-10-25)

The current application wiring does not supply `assessWhatsAppAction`. The pure
CRS calculator and its six vectors do not constitute a runtime factor assessor.
Until a trustworthy assessor is connected, outgoing AI drafts require human
confirmation; this must not be advertised as low-risk automatic sending.

- [ ] Verify one isolated flow across persisted instruction, native edited
  approval, assigned sender, SQL fence/outcome and Mongo Action Log delivery.
  Keep the original instruction distinct from the final human-approved text;
  reporting retries must not dispatch the message again.
- [ ] Connect and verify a source-backed runtime factor assessor before claiming
  CRS-based automatic sending. Undefined V0.5 rating rules remain unscorable;
  do not substitute zero factors or trust model-supplied risk scores as authority.
