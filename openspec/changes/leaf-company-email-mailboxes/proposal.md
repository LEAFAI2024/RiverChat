# Company-managed Email mailboxes

## Why

The current Email Connections control configures a generic MCP server per user. Company email accounts are shared business resources: their identity and history must remain stable when staff assignments change, while the system administrator controls the connection and access.

## Scope

- Add a system-admin managed mailbox directory with a stable mailbox ID, display name, email address, IMAP/SMTP connection settings, and encrypted server-side credentials.
- Associate mailboxes with existing RiverChat groups (the project/site selector used by the application) and grant access to selected group members.
- Record assignment changes with actor, time, and reason. Reassignment revokes removed users without moving mailbox history.
- Return secret-presence metadata only; never return stored credentials to clients.
- Keep mailbox data authorization on the server and re-evaluate current grants for every mailbox operation.

## Out of scope for this change

- Enabling a third-party MCP mail connector or claiming that AI can read/send email. The current source has no mailbox-aware MCP tools or connector implementation.
- Importing, migrating, or deleting data from an existing external mail service.
- Per-user API configuration, mailbox self-selection, or user-controlled connection settings.

## Acceptance

- Administrators can register a labeled company mailbox and associate it with a group and one or more current users.
- Administrators can change its current user grants without changing the mailbox ID or historical assignment records.
- Removed users cannot access the mailbox through server APIs after revocation.
- Non-admin clients cannot view credentials, and API responses never include plaintext or ciphertext credentials.
- Missing/invalid group, user, actor, tenant, or credentials fail closed.
