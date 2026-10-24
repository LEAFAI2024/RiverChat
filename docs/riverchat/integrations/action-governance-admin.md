# Project CRS administration

Authority is the owner's RiverChat CRS and Action Log execution governance V1.0,
with the V0.5 formula and six supplied calculation cases. Project means LEAF Group
ID. A telephone, company or Mongo conversation folder is not the Project identity.

The management surface belongs in the existing system Admin application (3050).
The user's Notebook exposes a read-only Action Log; it does not grant permission
to modify scoring or company policy.

## API and authorization

`/api/admin/action-governance` uses native JWT authentication and the existing
system Admin capability adapter. Reading requires ACCESS_ADMIN and READ_USERS;
writing requires ACCESS_ADMIN and MANAGE_USERS. The adapter supplies the trusted
tenant and actor. Request bodies cannot select either identity.

- GET `/projects` returns persisted synchronized Project IDs and names.
- GET `/defaults` returns form defaults with `saved: false`. It creates no policy.
- GET `/policies` returns this tenant's saved policy versions.
- PUT `/policies/:projectId` explicitly saves a policy for a known Project.
  `scopeType` must be `project`, and `scopeId` must match the path. Version zero
  creates the first version; later writes require the exact current version.
- GET `/policies/:projectId/history` returns immutable previous/current values,
  including the saved actor, time and version.
- POST `/policies/:projectId/simulate` requires explicit factors and the displayed
  expected version. It evaluates only that stored policy. Version conflicts return
  409, preserving the editor's draft for explicit reconciliation.

The policy includes R/U/I/S/E/C/D/L weights, financial weight, A0/A1/A2 points,
review threshold, automation eligibility and mandatory approval. Reporting remains
required. Configured `actionGovernance.policyDefaults` supplies form values only;
it is never an implicit saved policy or permission to execute an action.

## Scoring boundaries

The V0.5 baseline is R+U+I+S+3F+E+C+A+D+L, threshold 16. The six official factor
vectors produce scores 6, 10, 17, 18, 20 and 26 under those baseline parameters.
They are calculation examples, not a classifier for arbitrary customer messages.
F4/F5 require approval even when a changed threshold or weight yields a low score.
Missing policy, missing factors, malformed values and numeric overflow remain
unscorable. Undefined contextual levels or RM boundaries must not be invented.

A simulation has no send, tool execution, scheduling or notification side effects.
An eligible score alone is not execution authorization. This API batch does not
connect actual instruction capture, WhatsApp dispatch or outcome reporting.

## Owner Action Log

GET `/api/auth/leaf/actions` requires a valid LEAF session and Notebook READ.
The server supplies the native owner and currently authorized LEAF Group IDs.
Only cursor pagination may come from the browser; owner, tenant and Project query
overrides are rejected. Stale membership synchronization fails explicitly.
Empty membership cannot broaden history access. A query failure is not an empty
successful history page.

Notebook distinguishes the original instruction, AI action, assessment, approval,
actual outcome and reporting status. Missing scores are displayed as unscored.
An empty Action Log does not prove that instruction recording is operational.

## Delivery status

These are source contracts, not a claim that the running service contains this
batch. System Admin UI, HTTP/database integration, candidate integration and
visible-browser acceptance require separate evidence. The owner must report the
exact deployed version before asking the user to test the management page.

No live database migration, WhatsApp send, pairing reset or shared service restart
is authorized by this document.
