# Wiki company forms in the local SQL snapshot

The service-owned `LeafCompanyFormSync` mirrors every Group-scoped Wiki form
template into `leaf_foundation.application_form_catalog`. Its PostgreSQL rows
are tenant- and Group-scoped. `group_id` is the Group used to query and expose
the local snapshot; `form_group_id` records the source form owner's Group.
These can differ when a form is shared. When Wiki explicitly returns a null
source Group for a form explicitly shared to the queried Group, the mirror
retains null without substituting the queried Group. Until the source's per-form
role visibility contract is verified and enforced, SQL export rejects a Group
snapshot containing unknown source ownership. The separate `application_forms` and
`application_form_submissions` tables retain submitted-answer data only for the
exact `Business Operating Hours Form` and `Vendor Staff Registration Form`.
Every submission retains both Group IDs, its form IDs, source
timestamp, source/platform tags, schema or answer JSON, and integrity hash. The
sync removes rows no longer in the source only after a complete source read; a
partial or failed read keeps prior rows and cannot become a complete zero.

The assistant uses the existing `leaf_query_local_work_sql` entry point with
`sources: ["company_data"]`; this does not add one MCP tool per form. The
isolated SQLite snapshot exposes `application_form_catalog` for all
source-verified templates (including templates with a source-reported zero
submission count), `application_form_definitions`,
`application_form_submissions`, `company_profiles`, and `vendor_contacts`.
`profile_json` and `contact_json` preserve source answer keys so SQL can use
`json_extract`/`json_each` together with the verified form schema. The actual
form schemas and submitted answer keys must be inspected before adding
normalized business columns; this code does not guess company names, addresses,
opening/closing times, contact roles, or SST numbers.

Only source submissions not marked `form-preview` appear in `company_profiles`
or `vendor_contacts`. Preview rows remain visible in the provenance table with
`record_status='preview'` and must not be described as real company details or
business hours. This also keeps Wiki application-form contacts distinct from
contacts captured from PMS/management sources.

Reads require the caller's `LEAF_WIKI READ` role capability, the selected Group
in the authenticated conversation scope, and an active local membership. The
server exports only that tenant/Group's rows, checks stored hashes, and passes
them to the same bounded, read-only SQLite worker used for work records. The
assistant never receives a PostgreSQL connection or the Wiki credential.

The prior verified source snapshot for Group 764 found one
`Company Profile & Operating Details` submission and six
`Vendor Staff Registration Form` submissions, all tagged `form-preview`.
The broader company-profile form is deliberately not classified as
`Business Operating Hours Form` until its schema and source scope are confirmed.
These preview records are not accepted as formal operating data. Unit tests and
source discovery do not establish that the recurring runtime sync has run, that
the source has since received formal submissions, or that a deployed service
exposes the new query source.
