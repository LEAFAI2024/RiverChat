# PMS work category catalog

The category catalog stores a bounded, read-only snapshot from the PMS
`get_main_category` MCP tool in tenant- and Group-scoped PostgreSQL tables.
The RiverChat assistant queries the local mirror through
`leaf_search_work_categories`; it does not call PMS for every search.
Each query returns every non-obsolete match in deterministic name/ID order; it
does not default to a top-N subset. If a complete result exceeds the assistant
response budget, the tool returns an explicit size error instead of presenting
a truncated list as complete.

The runtime requests one Group with `id_group`, includes global categories, and
excludes obsolete categories. The category read is gated by the user's Work
Order read capability, the authorized conversation Group, and the specific PMS
category permission. The local search returns main categories and
subcategories with their PMS IDs, parent ID, source Group, obsolete flag,
source hash/read time, and available source metadata.
Each result also reports `sourceScope`: `shared` when the official source
`id_group` is `0`, or `group` when it matches the requested Group. The
requested Group identifies the mirror context; it does not redefine the
source category's scope.

The first search fetches a snapshot when none exists. Snapshots refresh after
24 hours. If a refresh fails because the MCP transport is unavailable, an
existing snapshot may be returned with `source.status: "stale"` and a failure
code; callers must not present it as current. Other source or validation
failures remain errors. The catalog is read-only and does not create or update
PMS records.

The tool does not infer an SOP or APP-A mapping. Such mappings require
authoritative source data and separate verification. The work-order module's
read-only receipts document an authenticated official Group 764 response from
2026-10-07: 11 main categories and 156 nested subcategories, including global
source Group 0 records. That is historical PMS evidence, not evidence that the
current RiverChat catalog has populated a live database or that the latest
runtime call succeeds.

On 2026-11-07, a read-only `tools/list` request to the official PMS MCP
returned the current `get_main_category` input schema. Its property names,
required fields, types, defaults, and numeric limits match the local definition
when descriptions are excluded. The `id_group` and `include_global` descriptions
differ: the local descriptions explain the authorized Group injected by the
RiverChat bridge. With recursively sorted-key JSON serialization including
descriptions, the source schema SHA-256 is
`91d82b9d7d8a001ab16aec13d44813fec841e5b17977c1e55531f31d2c1fac63` and the
local schema SHA-256 is
`12235c26efb93e7e46e635c997ef337e78ce88a52aa3890bdf68f9a4e7f488b1`.

A read-only Group 764 call with global categories included and obsolete
categories excluded returned 11 main categories and 156 subcategories. All
main categories identified themselves as source Group 0; required source fields
and parent references were present. This confirms the upstream call and
response shape, but does not prove PostgreSQL synchronization, user-level
authorization, deployed integration, or AWS runtime behavior. The older
2026-10-07 receipt is historical and should not be used as the current contract.
