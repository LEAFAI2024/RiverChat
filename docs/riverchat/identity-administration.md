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


## Organization profile source candidate (2026-12-03)

This batch is source-only. It does not initialize Owner policy, migrate live data, or activate routes in the running image.

Company and community organizations reuse the existing SQL `leaf_whatsapp_company.companies` primary key. Typed profile and audit tables live under `leaf_directory`; there is no second Company master or file-backed configuration. The shared DDL bootstrap uses the existing advisory lock. Company storage starts independently of LEAF login, PMS synchronization, WhatsApp enrollment or provider credentials.

`GET/POST/PUT /api/admin/organizations` use the same JWT principal and fresh Mongo administration policy. Owner can create; an active exact company assignment can read or edit that company. Project assignment does not grant company administration. Actor and policy revision come from the server. Profile changes compare the company revision and atomically record before/after typed SQL audit rows. Mongo policy validation and the later SQL transaction are separate boundaries, not an atomic cross-database revocation fence.

`GET /api/admin/administration/directory?scopeType=company` reads only companies. `scopeType=project` requires the formal foundation Project source; if that source is absent it fails instead of inventing an empty directory. The unfiltered endpoint requires both sources. The held assignment UI must send the selected scope type before integration.

Verification: seven real PostgreSQL DAL tests (including concurrent first initialization, CAS, audit rollback and preserved synchronized fixtures), seven HTTP plus PostgreSQL tests (authentication/authority supplied through controlled external ports), scoped API TypeScript diagnostics zero and normal API build zero. These are not real JWT/Mongo/provider end-to-end tests. Two existing WhatsApp bootstrap no-DML assertions fail identically using baseline `6b1c081` postgres source and the candidate; the registry already contains the number-type UPDATE. They remain failing and were not weakened.

Not included: Organization management forms, full Project profile/manual enrollment, employment/participation relationships, typed frontend selector, general Admin user-directory scoping or live Owner activation. Existing synchronized Projects, SOPs, workflows and identities are not rewritten.
