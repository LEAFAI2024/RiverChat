# LEAF Access Foundation plugin

This is a Phase 0 plugin/adapter boundary for LEAF identity and access. It does not modify River Chat core authentication, Agent execution, tenant behavior, or existing MCP tools.

## Runtime boundary

The plugin receives `PLUGIN_ROOT` and `PLUGIN_DATA` from the Agent Plugin runtime. `PLUGIN_DATA/foundation-state.json` contains an encrypted envelope for the complete foundation state, including session ciphertext, identity, membership, access snapshot, scope, and audit records. The token locker and state store require the runtime-only environment variable `LEAF_TOKEN_LOCKER_KEY_HEX` containing exactly 32 bytes of hex. The key must not be written to Git, `plugin.json`, `mcp.json`, prompts, URLs, or tool arguments.

`server/leaf-api.mjs` is a strict server-side client for the documented LEAF login, view, group, and reset-token form POST endpoints. `server/foundation.mjs` exposes the adapter boundary for login bootstrap, identity binding, snapshot refresh, scope selection, capability authorization, reset, logout, and audit.

Foundation state is namespaced by the pair `tenantId + riverChatUserId`. Every scope lookup and authorization check also verifies the active identity binding and session TTL. A session expiry expires all of that namespace's active scopes before returning a denial. Access snapshots must provide an explicit policy for every capability class and capability type; a flattened allowlist cannot authorize a class mismatch.

Login validation stages the encrypted session, verified identity, and memberships outside the store transaction. It commits an active identity with `access.status = "pending"`; `refreshAccess` then validates every group before atomically replacing all snapshots and marking access `ready`. Missing, malformed, stale, or partially failed Access Right data clears snapshots, revokes scopes, records an audit, and remains fail-closed.

All foundation mutations use the store transaction API, which serializes load/mutate/atomic-save and rejects stale revisions. The file store uses a unique temporary path for each atomic rename. This implementation is process-local: one plugin process must exclusively own one `PLUGIN_DATA` directory. Sharing the same directory across worker processes or replicas is unsupported; set `LEAF_FOUNDATION_MULTI_PROCESS=true` to fail startup closed until a cross-process store is provided.

## Deliberate limitations

- The current plugin runtime has no verified River Chat login UI or session callback into this plugin. Login bootstrap must be invoked by a trusted server-side session bridge; it is not an MCP tool and is not model-callable.
- `LeafFoundation` requires an injected `accessSource`. No live Access Right MCP response schema is assumed. `createFileAccessSource()` fails closed until a verified adapter is supplied.
- The registered MCP surface exposes only non-sensitive plugin health. It does not return user, tenant, group, role, scope, or capability metadata because plugin data is app-shared and no trusted River Chat caller binding is injected.
- The file store is a replaceable adapter for the plugin data directory. It is not a claim that River Chat's Mongo persistence or production control-plane deployment is complete.

## Contract test command

From the repository root:

```powershell
node --test plugin/leaf-access-foundation/server/*.test.mjs
```
