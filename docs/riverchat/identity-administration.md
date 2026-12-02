# One account and administrative authority

The ordinary Mongo User document remains the account identity for application and administration requests. WhatsApp, LEAF directory membership and Email enrollment are not required to read the authenticated administration status. Local registration and first LDAP provisioning create USER accounts; neither selects the system Owner.

`systemadministration` contains one `_id: system` record referring to an existing user. `administrationassignments` contains company/project scope IDs and revisions. `administrationevents` records the authenticated actor, target, reason, operation ID and policy/assignment revisions. Authority, managed capability materialization and the event are committed in one Mongo transaction. Initialization also records the exact legacy ADMIN-role grant IDs it retires. No file is loaded as an authority seed or failure fallback.

`/api/admin/administration` uses the existing JWT middleware. `/me` returns the caller's fresh DB authority; directory, assignments, events and mutations require the current Owner. Mutations require policy CAS, assignment CAS where applicable, and a unique operation ID. Actor identity cannot be supplied in the request body. Directory scope IDs are resolved server-side; revocation of an existing assignment does not require a resource that may already have been removed.

Initialization is an explicit operator DAL operation, with no public initialization endpoint. The target must already be a verified local ADMIN account. Owner transfer uses the same singleton; existing role mutation writers serialize with the policy and cannot demote its current Owner. Generic capability mutation and principal cleanup cannot remove administration-managed grants.

## Activation boundary

This source batch does not activate live authority. Before initialization retires legacy role-wide grants, the scoped administration handlers and the intended company/project assignments must be usable and verified. Scoped entry currently materializes ACCESS_ADMIN only; it grants neither global user management nor native project data access. The existing global user-management handlers are not a replacement for that missing scoped implementation.

Organization and Project profiles, employment/participation relations, the application scope selector, account suspension and channel handover remain separate implementation work. This authority table must not be used to infer those relationships from a contact, mailbox address, phone number, UI selection or PMS snapshot. Existing project/SOP/workflow content and historical work/usage identities are unchanged by this batch.

## Verification

Use an isolated replica set for concurrent Owner changes, role-demotion races, CAS conflict rollback, managed-grant protection and atomic audit tests. Management HTTP tests also exercise the built data-schemas public package. Provisioning tests cover concurrent first login and provider conflicts. Neither test suite is evidence of live JWT/session acceptance or native SQL resource authorization.

After a controlled release and explicit initialization, verify that the retained local account is identified as Super Admin by its user ID, a second ADMIN cannot use Owner endpoints, scoped grants/revocations appear with their DB event, and stale writes return conflict. Test user-list visibility without WhatsApp/LEAF membership separately. Never use user erasure to implement offboarding or channel handover.
