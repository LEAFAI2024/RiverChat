# Design

The Wiki reader uses the read-only source tools `sop_smartio_list_forms`,
`sop_smartio_get_form`, and `sop_smartio_list_submissions`. It identifies forms
by their exact normalized titles and verifies the Group-scoped form inventory,
the exact thread/form IDs in the schema response, and the Group/thread/form IDs
on each answer. The schema response itself does not establish Group ownership;
that comes from the preceding Group-scoped form inventory. Submission
retrieval is bounded; reaching a cap or disagreeing with the source-reported
count makes the snapshot incomplete.

The system sync is independent of a browser request and is keyed by
tenant/Group. An advisory lock prevents duplicate concurrent reads. Each run
records its status. New rows are written in one transaction. Stale rows are
deactivated only if the full form/submission snapshot was verified and counts
match. A partial or failed read keeps prior active rows and cannot be reported
as fresh.

The database stores form definitions and raw submission data with hashes. The
current source evidence identifies all seven Group 764 records as previews, so
the operational SQL tables only project non-preview records. Company answers
remain JSON because the precise source field names and company-record
normalization rules have not yet been verified.

At query time the caller must pass the existing role capability check and the
conversation Group check. An active local membership is held under a share
lock while the selected tenant/Group rows are exported and hashes verified.
Only the requested `company_data` tables are created in the per-request
in-memory SQLite database. SQL execution remains isolated from PostgreSQL and
the Wiki source.

Runtime scheduler wiring and HTTP/assistant acceptance are separate integration
work. The current core change does not alter a running service or claim that
any Group has already synchronized.
