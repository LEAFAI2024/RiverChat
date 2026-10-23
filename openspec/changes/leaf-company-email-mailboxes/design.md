# Design: Company-managed Email mailboxes

## Confirmed current state

- RiverChat has an admin API for groups and group membership. Group IDs are persisted Mongo ObjectIds and are used by the task/site selector.
- The Email Connections setting currently configures a generic MCP server's per-user custom variables; it is not a company mailbox registry.
- `NEXTCLOUD_EMAIL` role permissions and `MCP_SERVERS.USE` do not authorize access to a specific mailbox.
- The Nextcloud MCP endpoint was previously observed returning 404 in a live environment, but that does not establish the current deployment state. This source tree has no mailbox-aware Nextcloud MCP tools.
- The company WhatsApp line model has one current staff assignee, so its assignment cardinality is not appropriate for email groups with multiple authorized viewers.

## Domain model

- `CompanyMailbox` is the durable resource. Mail identity, provider settings, and any future messages/history attach to its stable ID, never to an employee ID.
- A mailbox can be associated with multiple RiverChat groups; each group association has a current set of authorized RiverChat user IDs. The UI selects users from the group's verified membership list.
- Mailbox administration reads group and member options through tenant-scoped company-mailbox endpoints. The general admin group list is not reused because its route does not establish this mailbox tenant context. Both group and member options are paginated.
- An append-only assignment event records the group, users added/removed, admin actor, reason, and timestamp. Editing grants does not copy or move mail data.
- Connection credentials are encrypted server-side and excluded from default database projections. Read APIs return only `credentialPresent`; credentials are written only by a privileged admin mutation.
- User-facing mail and MCP APIs must authorize by authenticated tenant, group membership, current user grant, role capability, and requested operation at the server boundary.
- In audit fail-closed mode, reject a mutation before writing if the audit writer is unavailable. If a mailbox write commits but the subsequent audit write fails, return an explicit failure response with `committed: true`; the Admin Panel must report the committed state, tell the admin not to retry, and refresh the stored record. Never return success with an audit warning.

## Credential handling

Use an authenticated-encryption format with a random nonce and authentication tag. Do not use the legacy AES-CBC/CTR helper for new mailbox secrets. Reject writes if the deployment key is unavailable or invalid. Never log request bodies or secret-bearing provider errors; return stable safe error codes.

## Rollout

1. Add the mailbox registry, admin APIs, group-scoped grant history, and RiverChat administrator settings UI.
2. Connect the RiverChat full-page Email workspace to only the caller's current mailbox grants.
3. Add mailbox-aware MCP tools and repeat the same authorization check on every tool call. Validate against a real connected mailbox before claiming AI read/write support.

No live account is assigned or contacted as part of source implementation. The agreed `linsw@leaf.com.my` mapping is a development test assignment to be applied through the admin UI only after the account connection is configured.
