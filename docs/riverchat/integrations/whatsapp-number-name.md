# Administrator Number display name

The Number alias is independent of its phone identity, current user, Company and
Project relationships. Renaming changes the line display name only; it does not
replace an account, re-pair a phone or move archived messages.

Under the existing authenticated administrator WhatsApp company-lines prefix:

- `GET /lines/:lineId/display-name` requires read permission and returns
  `{ lineId, displayName: string | null, revision: number }`. Null describes an
  existing number registered without a name; an absent line returns 404.
- `PUT /lines/:lineId/display-name` requires manage permission and accepts only
  `{ displayName, expectedRevision, reason }`. The trimmed name must contain
  1¡V200 characters without NUL; revision is the latest GET revision (1 or above).
  Success returns `{ displayName: { lineId, displayName, revision }, auditId }`.
- Failure uses the existing `{ success: false, error_code, write_allowed: false }`
  envelope. A stale revision returns 409 `DATABASE_WRITE_CONFLICT`; an absent or
  other-tenant number returns 404 `COMPANY_LINE_NOT_FOUND`. Internal errors return
  a safe 503 response without SQL, connection details or arbitrary exception text.

The UI must retain the entered draft on conflict, fetch the current revision and
require an explicit user decision before another edit. Do not silently retry a
stale write. A failed audit write rolls back the name and revision together.

The additive schema bootstrap preserves existing names, initializes revision 1,
and adds a tenant/line/audit event for successful changes. Backup table sets V6
and V7 include the name event table without dropping historical line grants.
Older manifest versions retain their original sets and cannot claim later audit
rows. Restoring requires the exact recorded set, including a historical grant
table when one was actually present. Source tests do not constitute live-account
or production backup acceptance.


The runtime persists a reasoned administrator intent before calling the Number
store. The name transaction locks and verifies that exact tenant/audit intent,
action, target line, actor and reason; it does not insert the same audit ID again
or ignore conflicting intent data. Missing or mismatched intent fails with safe
503 `NUMBER_NAME_AUDIT_INVALID` and no name/event mutation. Reasons up to the API
limit of 2000 characters are accepted. A retained intent after failed name-event
persistence records the attempted action; name and revision still roll back.
