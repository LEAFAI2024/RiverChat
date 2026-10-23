## 1. Registry and authorization

- [x] 1.1 Add a tenant-scoped company mailbox data model with stable identity, group-scoped user grants, credential metadata, and append-only assignment history.
- [x] 1.2 Add admin APIs for listing, creating, editing, and changing grants with role checks and server-derived actor/tenant identity.
- [x] 1.3 Add authenticated encryption for mailbox credentials and tests proving secrets never serialize in API responses.
- [x] 1.4 Add RiverChat administrator settings UI with tenant-scoped, paginated group and member options.
- [x] 1.5 Add API tests for invalid/missing values, cross-tenant access, group/user validation, reassignment revocation, audit history, and secret redaction.

## 2. User workspace and AI

- [ ] 2.1 Replace personal Email MCP configuration with a read-only list of administrator-assigned mailboxes.
- [ ] 2.2 Add the in-app Email workspace route and mailbox operations.
- [ ] 2.3 Add mailbox-aware MCP read/write tools with server-side group/grant authorization.
- [ ] 2.4 Verify real connection, read, write, revocation, and reassignment against a test mailbox.
