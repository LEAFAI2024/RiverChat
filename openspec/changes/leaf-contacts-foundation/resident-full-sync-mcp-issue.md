# MCP issue: complete Group House and resident-member enumeration for RiverChat Contacts

Date: 8 October 2026
Status: open; source contract change required before full sync can be claimed

## Current verified behavior

The live `https://kpidashboard.leaf.com.my/pms/mcp/ai-tools` `tools/list`
advertises `get_houses(id_group, limit)` and
`get_house_members(id_house, limit)` / `find_house_members(...)`. The relevant
House and member tools cap `limit` at 50. They expose no cursor, offset, page,
`next` marker, total count, or explicit end-of-list indication.

For the authorized Hillcrest Group 764 test, `get_houses` with `limit: 50`
returned exactly 50 rows. That is a source-cap hit, **not** evidence that the
Group contains exactly 50 Houses. A verified single-House member read exposed
`ID`, `id_house`, `Name`, `Phone`, `Owner`, and `Tenant`. This proves an exact
House lookup is possible; it does not prove all Houses or all members can be
enumerated. No resident personal data or credential is included here.

RiverChat currently offers an on-demand, explicitly bounded exact-unit member
lookup. It must not label or persist that response as a complete Community
resident directory. Group-role users obtained from `get_users_by_group` are
not a substitute for the House/House Member resident roster.

## Requested source contract

Please extend the existing permission-governed MCP path, without direct SQL
access or a parallel authorization system:

1. Enumerate Houses **within an authorized `id_group`** in stable pages. Each
   page must return stable `id_house`, its `id_group`, an opaque `next_cursor`
   (or equivalent continuation), and an unambiguous end-of-list signal.
2. Enumerate **all members of one authorized House** in stable pages, with a
   stable member ID, `id_house`, and a continuation/end signal. If member reads
   require Group context for authorization, accept and validate `id_group` too.
3. Define how pages stay consistent while Houses/members are added, changed,
   removed, or access is revoked: a snapshot/version token, or a documented
   incremental change feed with deletion markers. A raw offset alone is not
   sufficient if concurrent edits can shift pages and silently skip records.
4. Define cursor expiry and retry behavior, and return a distinct error for
   invalid/expired cursor or lost Group access. Preserve existing LEAF user,
   Group membership, and access-right checks on **every** page request.
5. Document canonical identifiers and whether an empty member list means no
   members versus a failed or incomplete read. Do not infer person identity
   from name or phone number.

The requested result is a way to prove that the complete authorized Group
roster was transferred, not a larger fixed `limit` such as 100 or 500.

## Acceptance evidence requested from MCP owner

- Sanitized first, middle, and terminal House pages for a Group with more than
  50 Houses, demonstrating unique IDs, stable Group scope, and end-of-list.
- Sanitized first and terminal member pages for a House with more than 50
  members, plus a House with zero members.
- A repeated-page/retry example and an update/deletion between pages showing
  the documented snapshot or incremental semantics.
- A denied Group request and a lost-access-during-pagination request, each
  showing an authorization error without leaking data.
- A count or reconciliation method that lets RiverChat confirm no page was
  skipped or duplicated before marking a local capture complete.

After that contract is available, RiverChat can implement a resumable local
capture keyed by LEAF Group/House/member IDs, stage each run separately, and
publish it as complete only after reaching the source completion signal and
passing reconciliation. Existing bounded lookup should remain available while
the full capture is unavailable or incomplete.
