# Native runtime consolidation

## Why

The active launcher relies on chained acceptance artifacts and module-resolution
preloads. The existing root Compose no longer owns the active API or retained
application databases. This prevents reproducible startup, restart verification
and deployment without historical Windows test paths.

## Change

Restore the normal npm/Docker build and `api/server/index.js` entry. Compose
owns the sole API, browser gateway, administration and retained Mongo/LEAF
PostgreSQL datasets. Preserve account IDs, explicit permissions, tenant, secrets,
WhatsApp sessions, media and uploads. Published PMS/Wiki MCP/API contracts remain
the only integration route; no foreign project environment or direct PMS SQL.

The target contract is `infrastructure/runtime/compose.yaml`. Until data and
WhatsApp migration plus live acceptance pass, it is not an active second stack.
No simultaneous Windows/Linux database or WhatsApp writers are permitted.

## Impact

- Docker build context and fail-fast build behavior.
- Compose service ownership, storage attachment and readiness dependencies.
- Private deployment configuration and existing-key preservation.
- WhatsApp platform/path identity migration; no validation bypass.
- Default/root launcher retirement only after sole-stack cutover acceptance.
- Paired admin/API/frontend permission and session regression tests.

See `infrastructure/runtime/README.md` for executable preparation commands,
cutover order, required acceptance and current unverified work.
