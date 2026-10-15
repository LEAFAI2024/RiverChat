# Contacts community source contract inventory

Date: 2026-10-07. This is implementation evidence, not a colleague issue or an
authorization grant. Existing WhatsApp source integration remains separately
verified; this inventory does not mark community contacts as implemented.

## What was actually checked

- Read the user-provided `API & MCP/MCP/AI MCP/api_mcp.md` completely. Its REST
  routes and Python chatbot allowlists describe that application's implementation,
  not LibreChat runtime configuration. No other project's environment or SQL
  connection was imported.
- Read the executable `LeafCommunityReadClient` and native runtime community
  port, including the existing LEAF session, selected Group and module read checks.
- Made one read-only `tools/list` JSON-RPC request to
  `https://kpidashboard.leaf.com.my/pms/mcp/ai-tools`. Result: HTTP success,
  matching request ID, 24 tools; received at **2026-10-07T12:13:54.270Z**.
  No credential, resident record, message body or source database was accessed.

## Current published contact inputs

| Source tool | Explicit scope/search input | Published limit |
| --- | --- | --- |
| `get_houses` | `id_group` string; application must send the authorized Group, not the default `all` | Default 5; max 50 |
| `find_houses` | `unitid`, `id_house` or `query`; no Group input in the current catalog | Default 10; max 50 |
| `get_house_members` | `id_house` string; application must send a previously verified house, not `all` | Default 5; max 50 |
| `find_house_members` | `id_house`, name/phone/email query, optional owner/tenant/residence flags | Default 10; max 50 |
| `get_users_by_group` | Required integer `id_group`; optional exact `role_name` | Default 50; max 200 |
| `find_users_by_group_role` | Required integer `id_group` and partial-role `query` | Default 50; max 200 |
| `get_vendors_by_group` | Required integer `id_group`; deletion flag defaults false | Default 200; max 500 |
| `get_vendor_users_by_vendor` | Required integer `id_vendor`; deletion flag defaults false | Default 200; max 500 |

The catalog does not publish an output schema or continuation cursor/offset for
these tools. This observation **does not mean contacts cannot be read**, that a
Group exceeds any limit, or that a colleague must change the API. It means a
response cannot be labelled a complete community directory without further
response evidence. No business-data tool was called during this inventory.

## Reuse, not a replacement permission system

The existing native runtime community port already resolves the native user and
LEAF cookie, verifies selected Group membership and calls the existing foundation
read authorization. `LeafCommunityReadClient` checks returned house Group IDs and
retains verified house IDs before member lookup. Exact-unit lookup must continue
to discard other Groups' results because the remote search has no Group input.

The Contacts implementation should reuse this port and native context instead
of accepting a client-supplied identity, querying SQL, or introducing another
entitlement table. The current port is request/run-scoped; a future Contacts HTTP
adapter must not assume a house verified in an earlier unrelated run remains
verified. Group-role users, house members and vendor users represent different
source relationships and must not be flattened into invented resident roles.

## Next implementation acceptance

1. Obtain one authorized real source response through the existing native bridge;
   inspect its actual IDs and relationship fields without printing personal data.
2. Implement a source response adapter against those observed fields. Preserve
   source IDs and provenance; do not infer `id_user` from a name or phone.
3. Persist Group/house/source relationships separately from personal WhatsApp
   links. Link identities only when exact source evidence supplies the connection.
4. Expose exact lookup and available local captured records without waiting for
   a complete remote synchronization on each page navigation. State captured
   coverage accurately; do not create a new 100-record total cap.
5. Resolve Wiki profiles only through its own verified source access and exact
   discovered paths. The current native remote port explicitly rejects Wiki
   calls while its access policy is unconfigured; a PMS read grant is not proof
   of Wiki authorization. This is an unimplemented integration gate, not evidence
   that a user's actual Wiki access is denied.

## Wiki profile sidecar audit

A separate read-only agent audited the existing Wiki transport and profile
references without changing files or accessing credentials. The parent checked
the cited catalog, manifest and client code:

- `packages/api/src/leaf/mcp/wiki.json`: `sop_list_tree` requires integer
  `group_id`, optionally `path`; `sop_read_file` requires `group_id` and a path
  returned by the tree. Markdown returns raw text; YAML may return structured data.
- `packages/api/src/leaf/mcp/tools.ts`: `LeafRemoteClient` already sends MCP
  requests, validates/injects Group scope, validates response envelopes and
  reports failures. It does not implement a discovered-path ledger or a typed
  User Profile adapter. Reuse its transport instead of creating another client.
- `docs/leaf-context-pack/manifest.json`: the User_Profile directory is marked
  `not_read_not_imported`. That manifest is not evidence of a particular user's
  profile contents or of an exact discovered read path.
- Login's verified `id_user` is the available source identity. A numbered
  `user-*.md` filename alone is not a verified profile binding.

Next evidence collection is **our implementation work**: read an authorized
tree/profile response, understand the real file format and source access checks,
then build/test the adapter. No extra colleague API change, fabricated profile
schema, duplicate permission database or new manual approval is requested by
this audit. The current unconditional Wiki runtime rejection remains an explicit
integration gate to resolve against the actual source policy, not a reason to
claim that the user lacks permission.

No community adapter, fixture, live identity check, Wiki profile-content read or
write, schema migration, runtime activation or browser acceptance was performed
by this inventory. All sidecar agents have finished and been closed.
