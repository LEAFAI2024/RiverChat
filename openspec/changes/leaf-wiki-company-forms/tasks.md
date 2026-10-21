# Tasks

- [x] Add a bounded, read-only Wiki MCP client for the two exact Group forms.
- [x] Preserve form schemas and submission answers in tenant/Group-scoped
      PostgreSQL tables with integrity hashes.
- [x] Keep partial/failing syncs from deactivating previously captured records.
- [x] Distinguish preview submissions from submitted company/contact views.
- [x] Add the `company_data` source to the existing read-only SQL sandbox.
- [x] Add failure, Group isolation, source-count, preview, and hash tests.
- [x] Document source evidence and unknown normalized fields.
- [ ] Wire the system sync scheduler into the active LEAF runtime in a separate
      task-scoped batch.
- [ ] Verify runtime role/Group/session reauthorization around the SQL call.
- [ ] Run focused tests, TypeScript, formatting, and scoped static checks.
- [ ] Coordinate integration and verify a real Group sync before deployment.
