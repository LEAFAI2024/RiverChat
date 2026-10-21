# Mirror Wiki company forms for Group-scoped SQL queries

## Problem

Vendor registrations and operating-hour submissions currently live in the
Digital Form Converter/Wiki source. The local assistant SQL snapshot cannot
query them, so it cannot reliably answer which companies are registered or
what hours were submitted. Creating a separate assistant tool for each form
would fragment discovery and consume tool/context budget.

## Approved scope

- Mirror the exact `Vendor Staff Registration Form` and
  `Business Operating Hours Form` for each locally known Group.
- Keep source form schema, submission answers, timestamps, source/platform
  tags, Group identity, and integrity evidence in the formal local database.
- Expose the data through the existing generic `leaf_query_local_work_sql`
  tool as one `company_data` source.
- Keep application-form contacts distinguishable from PMS/management contacts.
- Require the caller's normal Group scope, active membership, and explicit
  `LEAF_WIKI READ` permission.
- Keep preview submissions separate from operational company/contact views.
- Retain old data and report incomplete freshness when a source read fails or
  cannot prove full coverage.

## Out of scope

- Sending form submissions, editing Wiki forms, or automatically submitting
  user-entered data.
- Merging application-form people with PMS contacts by name, phone, or email.
- Guessing or adding normalized company fields before the source schema and
  answer keys are verified. Answers remain queryable in source JSON meanwhile.
- Claiming that source discovery, tests, or a local commit means a deployed
  service has completed a backfill.

## Acceptance

1. A system-owned Group sync reads only the two named forms and validates all
   returned Group/form/submission identities.
2. A failed or partial source read never deletes prior active records or
   establishes a complete zero.
3. A complete snapshot verifies its counts before stale-record cleanup.
4. Preview rows are preserved with provenance but excluded from
   `company_profiles` and `vendor_contacts`.
5. One existing SQL tool can query the definitions, raw submissions, company
   profiles, and vendor contacts in a bounded read-only snapshot.
6. Denied users, revoked memberships, mismatched Groups, invalid hashes, and
   unrequested SQL tables fail closed.
7. Runtime wiring, deployment and live Group acceptance are reported
   separately from this core data-layer batch.
