# Unified administration login recovery

> Historical report dated 2026-10-08. It records a one-time recovery and a
> visible login/reload observation from that work. It is not evidence of current
> service health, database contents, or current authentication behavior.

## Root cause and result

The 3050 administration interface was repointed from the retired 3080 API to
the retained 33080 API. The API databases were different. The existing local
administrator account was present in `chat-mongodb/LibreChat`, but absent from
`leaf-login-g1a-mongo-20260929/leaf_app_g1b2_v2_20260929`. Thus the new API returned
user-not-found. This user's failure was not the separate LEAF/local password
provider mismatch initially investigated.

A one-time recovery restored exactly the existing account,
preserving its ID, password hash, local provider, ADMIN role and authentication
settings. No password reset or grant mutation occurred. Old refresh tokens and
cross-database favorites/skill-state references were not imported. The source
account/database remains intact. No source credential was printed or saved to a
file; the document was passed in memory through standard input.

Existing destination ADMIN grants already included administration access.
They were not overwritten. Destination conflicts fail rather than overwriting
another user. This is an insert-only, single-account recovery: existing user
documents are not updated; repeat execution is a verified no-op. There was no
existing destination user document to invalidate in the auth document cache.

The report records that the one-time recovery script was removed on 2026-10-09;
`scripts/restore-unified-admin.ps1` is absent from the current working tree. This
does not establish that no historical copy exists. This document is historical
evidence, not an account-import or startup procedure. The formal runtime must
not reconnect to the retired database.

## Acceptance evidence

- Read-only source/destination comparison confirmed account present/absent.
- Preflight: `ADMIN_RESTORE_PREFLIGHT_PASSED`.
- Apply/readback: `ADMIN_ACCOUNT_RESTORED_PASSWORD_UNCHANGED`.
- Repeat apply: `ADMIN_ACCOUNT_ALREADY_RESTORED`.
- The user's existing visible Chrome tab, with credentials already entered,
  successfully signed in to `http://127.0.0.1:3050/access`.
- Access management displayed the administrator and ADMIN/USER role list.
- Reloading that same tab retained the authenticated Access management page.
- The temporary in-app verification tab was closed. No standalone browser
  process was launched; the user's Chrome tab remains open.

No claim is made that all historical accounts/configuration have been migrated,
that new feature permission controls are deployed, or that the broader unified
release/restart audit is complete.

## Code Integrity Compliance Report

Skill: code-integrity-no-fabrication.
Task Summary: restore the existing administrator after an incomplete database consolidation.
Files Changed: scripts/restore-unified-admin.ps1; this report; runtime status report.
Fabrication Risk Removed: no substitute account, password or invented identity.
Hidden Fallback Removed: no return to the retired API/database for live requests.
Silent Error Handling Removed: nonzero Docker commands and invalid source/destination fail explicitly.
Cosmetic Reframing / Euphemistic Wrapping Removed: successful login is separate from outstanding release work.
Required Field Handling: source account, local provider, ADMIN role and password hash required.
Source Evidence Handling: original MongoDB account and actual visible authenticated UI.
Fail-Closed Behavior: conflicting account or missing administration grant blocks insertion.
Physical Deletion Evidence: no data deletion; only old session and unrelated reference fields omitted from the inserted copy.
Source-Code/Content Inspection Evidence: localStrategy.js; admin auth route; admin-panel server auth handler; capability middleware; recovery script.
Search Evidence: local provider, requireAdminAccess, MONGO_URI, ADMIN grants, cache invalidation; source/destination narrowly queried. No new fallback or swallowed-error branch in recovery script.
Tests Added / Updated: preflight, insertion readback, idempotence, visible login and reload acceptance; git diff whitespace check.
Blocking Issues: none for this observed login; unified startup/release remains blocked as recorded separately.
Remaining Risks: other historical accounts/settings and full permission management have not been accepted.
Release Decision: observed login recovery passed; overall unified release blocked.
