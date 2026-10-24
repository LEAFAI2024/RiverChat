# Native instruction source scope

`createOwnedNativeUserInstructionMethods(mongoose)` receives the application's
already-registered Message/Conversation models and exposes
`resolveOwnedNativeUserInstruction`. It does not import a Mongoose singleton,
register models, modify AsyncLocalStorage or write data.

The server supplies the authenticated native user, conversation and exact human
message ID, plus its actual native Mongo tenant when present. The LEAF business
tenant is a separate namespace and must not be substituted for that field.
Model arguments and HTTP JSON must not select the native namespace. The active
native tenant context must equal the supplied `nativeTenantId`; an active user
context, when present, must equal the supplied owner. System scope is rejected.

When both native context and `nativeTenantId` are absent, the predicate is
explicitly `tenantId: { $exists: false }`. This is the existing pre-tenancy native
namespace, not a wildcard. `null`, an empty field, a named tenant, or a foreign
owner does not match it. A named native tenant uses an exact tenant predicate.
Neither path retries the other namespace, uses `$or`, stamps historical data or
overrides the tenant-isolation plugin. Existing strict-mode configuration still
applies; operational isolation/database failures throw rather than becoming
`SOURCE_NOT_FOUND`.

Both conversation and exact human message must match the owner and native
scope. Ambiguous duplicate identities fail. Temporary, unfinished, error,
subagent/control/private, empty-text or undated messages are rejected. Successful
results retain the original text and persisted timestamp and include actual
scope evidence: `{ kind: 'unscoped', tenantId: null }` means the field was absent;
`{ kind: 'tenant', tenantId }` identifies its stored native tenant. It is not
evidence that a manual request or AI draft was human-authored.

The existing `createOwnedActionSourceMethods` and strict business-tenant readers
remain unchanged. This batch performs no data migration, account update, live
read or backfill. The colocated synthetic Mongo tests use the actual isolation
plugin and verify exact queries, absence versus named tenants, owner checks,
durable source guards, duplicate rejection and operational failures.
