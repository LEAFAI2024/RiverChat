# Wiki company forms in the local SQL snapshot

The service-owned `LeafCompanyFormSync` mirrors Group-scoped Wiki form
templates that have no source-role restriction into `leaf_foundation.application_form_catalog`. Its PostgreSQL rows
are tenant- and Group-scoped. The separate `application_forms` and
`application_form_submissions` tables retain submitted-answer data only for
`Business Operating Hours Form` (including the current Wiki title
`Company Profile & Operating Details`) and `Vendor Staff Registration Form`.
Every submission retains its form IDs, source
timestamp, source/platform tags, schema or answer JSON, and integrity hash. The
sync removes rows no longer in the source only after a complete source read; a
partial or failed read keeps prior rows and cannot become a complete zero.

`group_id` is the Group selected for the query and local snapshot. The Wiki
form's owning Group is stored separately as `form_group_id`; a shared form can
therefore be queried from another Group without rewriting its source ownership.
A known owner must match the query Group or the source must explicitly list the
query Group in `shared_with_groups`. A form with no reported owner is accepted
only when `shared_with_groups` explicitly lists the query Group. Its original
owner remains null; the query Group is not substituted as the form owner.
Submission envelopes must filter by that exact query Group, and every returned
submission must carry that exact `group_id`. Ownerless shared forms and their
submissions remain Group-scoped in the raw catalog/SQL snapshot. They are not
used to infer an original owner, and normalized Contacts/company projections
continue to require a known form owner. Existing rows are not assigned an
inferred owner during bootstrap.

The official [SOP API OpenAPI contract](https://doc.leaf.com.my/api/ai/sop/openapi.json)
defines `visible_to_roles: []` as visible to any member of a Group allowed by
the form's owner/sharing rules. RiverChat may read those forms within the
authenticated Group scope. A non-empty `visible_to_roles` list restricts the
form to those source role IDs. RiverChat has no verified mapping from those
IDs to the authenticated session's roles, so it must not fetch or expose the
restricted form schema or submissions. The sync records only the form's
`thread_id` and `form_id` as an exclusion, marks the snapshot incomplete, and
deactivates matching previously mirrored catalog, form, submission, and
normalized rows in the same transaction. This prevents stale restricted
answers from remaining queryable while allowing unrelated Group-visible
forms to sync. If `visible_to_roles` is absent or malformed, the sync fails
closed instead of treating it as unrestricted. The Wiki role ID for a
restricted form is not treated as a RiverChat role ID; role mapping and
per-user SQL authorization remain unverified.

The assistant uses the existing `leaf_query_local_work_sql` entry point with
`sources: ["company_data"]`; this does not add one MCP tool per form. PostgreSQL
retains the raw submissions and also materializes them into persistent
`company_profiles`, `vendor_company_registrations`, `vendor_staff_contacts`, and
`company_operating_hour_records` tables. The projections retain source IDs,
record status, timestamps, source hash, and sync-run provenance. Bootstrap
backfills existing raw submissions into the normalized tables without
promoting preview or unverified records. Contacts reads these normalized
tables, keeping profile primary/alternate contacts separate from vendor-staff
registrations. Vendor `role` (`staff_role`) and `position` remain distinct.
Records are not merged by person or company name. Operation times remain source
text, and no timezone is invented because the source schema has no timezone
field.

The isolated SQLite snapshot exposes `application_form_catalog` for all
source-verified templates (including templates with a source-reported zero
submission count), `application_form_definitions`,
`application_form_submissions`, and the normalized company, vendor, contact,
and operating-hours projections. `special_pass` remains only in the restricted
raw source record and is not exported in the Contacts or assistant projection.

`company_profile_details` also projects the verified project/site fields,
site contacts, lunch-break times, public-holiday arrangement, operating notes,
and special instructions as separate SQL columns. Missing optional source
answers remain null; these columns do not fill values or reclassify preview
submissions.

Active source submissions marked `form-preview` are included in the normalized
tables for the current development phase. Each projection carries
`record_status`; consumers
must preserve and display `preview` as preview data. This does not promote the
source record to a verified production submission. Source rows with a source
`status` of `active` or `archived` are classified accordingly.
`archived_at` is optional; when present, it must be a valid timestamp and is
retained. The MCP contract does not guarantee a row status, so missing or
unknown status is stored as `record_status='unverified'`; it is never promoted
to a current company, vendor contact, or operating-hours projection. A
`form-preview` source tag remains explicitly classified as `preview`. Preview
and archived rows stay queryable in the authorized SQL snapshot, with any
source archive timestamp retained. Unverified rows remain only in the
restricted PostgreSQL mirror and are withheld from the assistant SQL snapshot;
their presence changes `sourceCompleteness` to `not_established`. This also
keeps Wiki application-form contacts distinct from contacts captured from
PMS/management sources. The public OpenAPI documents a `status` query filter,
but that is not an MCP row-status guarantee.

Reads require the caller's `LEAF_WIKI READ` role capability, the selected Group
in the authenticated conversation scope, and an active local membership. The
server exports only that tenant/Group's rows, checks stored hashes, and passes
them to the same bounded, read-only SQLite worker used for work records. The
assistant never receives a PostgreSQL connection or the Wiki credential.

The prior verified source snapshot for Group 764 found one company-profile and
operating-details submission and six vendor-registration submissions, all
tagged `form-preview`.
Those records are therefore not accepted as formal operating data. Unit tests
and source discovery do not establish that the recurring runtime sync has run,
that the source has since received formal submissions, or that a deployed
service exposes the new query source.

Scheduled mirror sync can be scoped with `leafCompanyForms.syncGroupIds` in
`librechat.yaml`. Omitting the setting preserves the existing behavior for all
eligible Groups; setting it to `['764']` limits scheduled sync to Group 764; an
empty list disables scheduled sync. This is an operational scope control only:
it grants no Wiki permission and does not bypass the per-request Group and role
authorization checks.
