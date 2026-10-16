# Native RiverChat deployment baseline

## Scope and evidence date

The checked-in startup and Compose statements in this document were compared
with `package.json`, `start-leaf-chat.ps1`, `scripts/start-native-runtime.ps1`,
`scripts/update-runtime-image.ps1` and `infrastructure/runtime/compose.yaml` on
2026-10-16. They describe repository configuration, not whether any service is
currently running or healthy. Historical audit findings and checklists below
remain tied to their recorded dates.

## Objective

Return to the repository's native application/build/deployment structure rather
than promoting chained acceptance candidates into a production architecture.
Retain the agreed local ports: web 33090, API 33080, administration 3050.

## Current operating entry (source-checked 2026-10-16; procedure updated 2026-10-09)

Use `npm run start:deployed` and `npm run stop:deployed` (or `npm run backend:stop`).
They invoke `start-leaf-chat.ps1`, which delegates to `scripts/start-native-runtime.ps1`
and validates configuration and ownership before operating the formal
`infrastructure/runtime/compose.yaml`. Do not run Compose directly to bypass preflight.
The formal ports are web 33090, API 33080 and administration 3050.

`npm run backend` remains the normal Docker image entrypoint. Host development
requires explicit isolated ports and database configuration; it is not a second
deployment entrance. Docker/single update modes, automatic deployed updates and
the legacy subdirectory proxy are retired and fail without deployment actions.
Build and verify an immutable image, then use `scripts/update-runtime-image.ps1`
with the exact existing release SHA256 before formal startup. Keep secrets private.

## Historical source baseline (2026-10-08; superseded)

At the time of the original audit, the Git HEAD compose definition included the application API, MongoDB,
Meilisearch, RAG/vector services and administration. The administration service
calls the application API. Native package scripts build the shared packages and
frontend, and start `api/server/index.js`; they do not require a candidate
resolver chain. The current working compose definition lacks that API service
and the root launcher depended on several temporary acceptance candidates.
These were historical gaps; they do not describe the current startup entry.

The current administration and frontend do reach the same 33080 API. The
existing administrator was recovered from the old application database and
visible login/reload passed. This was a one-time data migration, not an
ongoing cross-database lookup or credential fallback.

## Required operating structure

- One application API and one authoritative application MongoDB dataset for
  users, roles, sessions, conversations, Notebook and To-Do records.
- Administration uses that same API, not its own parallel account database.
- LEAF-specific persistence may retain its existing defined schema/storage
  where code requires it. Do not reinterpret RAG pgvector or LEAF operational
  PostgreSQL as duplicate account databases or merge them blindly into MongoDB.
- PMS is an external system accessed through its published MCP/API contracts.
  No direct PMS MySQL connection or another chatbot project's environment.
- Wiki/SOP/Skill use their published interfaces and configured service identity.
- Build and deploy the same source revision and compatible shared packages.
- Keep deployment configuration and service/data paths portable. AWS must not
  depend on `D:\LIN_RD`, acceptance folders or historical candidate resolvers.

## Authoritative operating files

`infrastructure/runtime/compose.yaml`, `scripts/start-native-runtime.ps1`,
`start-leaf-chat.ps1`, Docker build definitions, package build outputs and
administration image pairing. Read and preserve existing environment secrets,
database content, uploads and WhatsApp account stores before any cutover.

## Data/API/workflow impact

No new account or permission model is needed. Preserve existing account IDs,
passwords, explicit role settings and LEAF authorization. Inventory old
application data before choosing a migration; do not delete a database simply
because its old API is retired. New user-document updates must invalidate the
running auth cache. A migration is not a permanent dual-read design.

## Historical risks and remaining acceptance boundaries (2026-10-08 audit)

At the original 2026-10-08 audit, the portable LEAF operational database
configuration, WhatsApp executable/store packaging and preservation of
historical user/configuration data required exact runtime inventory before
cutover. Fresh paired package builds and targeted tests had not been deployed
at that time. The repository's current supported deployment path is the native
runtime. This historical audit does not independently verify current reboot,
authenticated permission changes, WhatsApp continuity or AWS acceptance.
User/database maintenance CLI targeting was unverified in that audit.

## Original recommended workstreams and acceptance checklist (2026-10-08)

This is the original audit checklist, not a current open-work list. Later
changes or acceptance must be checked against their own dated evidence.

1. Inventory current application/LEAF/WhatsApp data and service ownership.
2. Restore one native build/deployment path using ordinary service configuration.
3. Migrate required existing data without overwriting conflicts or adding grants.
4. Test login, refresh, navigation, permissions and WhatsApp on that exact build.
5. Test stop/start and verify only the approved services/ports run.
6. Remove obsolete executable paths only after caller and data checks, then
   commit the reviewed integrated source without credentials or runtime data.

This document records the agreed baseline and verified gaps. It is not a new
parallel deployment, a deployed fix, or an AWS readiness claim.
