# Server feature permissions

Every protected request and server-owned tool invocation requires the stored role's
`USE === true` and the action boolean(s) `=== true`. Request bodies cannot grant
permissions. Missing blocks deny with 403; missing/failed role lookup returns 503.
There is no ADMIN bypass. The main shared schema/catalog change owns defaults.

The existing server model dependency supplies `getRoleByName` through `services/leaf.js`
and the To-Do/Notebook wrappers. One role promise is retained per authenticated
user/role per request, including failed lookups. `checkAccessWithRequestCache` is
used without its body-based permission shortcuts. New requests read the role again;
this does not replace upstream auth-user cache invalidation on user/role mutations.
Runtime outer/child routers share an auth wrapper that records a successful auth
for the same request and same principal object. It never trusts a pre-populated
principal before running the server auth dependency, and reauthenticates if replaced.

| HTTP operation                                         | Required action (in addition to USE) |
| ------------------------------------------------------ | ------------------------------------ |
| GET / HEAD                                             | READ                                 |
| POST, unless listed below                              | CREATE                               |
| PATCH / PUT                                            | UPDATE                               |
| DELETE                                                 | DELETE                               |
| POST read / search / preview / forward-preview         | READ                                 |
| WhatsApp POST message media                            | READ                                 |
| POST connect / disconnect / sync / session / start     | UPDATE                               |
| WhatsApp POST connections / send / uploads / summaries | CREATE                               |

Calendar and Email are explicitly denied before role lookup even if an ADMIN role
contains true flags. They cannot be activated through a malformed/stale role record.

Sync mutates local captured state; it requires UPDATE. Contacts resolve mutates
stored bindings and therefore retains POST CREATE. Calendar/email gates support
the planned closed role blocks. Existing `create_facility_booking` and
`update_facility_booking` remain under their original MODULE__AMENITIES authority
and human approval checks; neither is interpreted as the planned Calendar module.
WhatsApp contact reads additionally require CONTACTS READ.
Captured Work Order HTTP reads, references and tools additionally require TASKS READ
because their responses include Task/Subtask payloads. Captured-order sync also reads
Task references and requires TASKS READ in addition to WORK_ORDERS UPDATE.

The runtime gate precedes the mounted HTTP handlers. Task context counts,
captured Task/Work Order ports, official PMS remote tools, community contact ports,
WhatsApp transcription authorization, and Notebook tools also enforce role gates.
Existing LEAF identity, membership, ownership, approval and access checks still run.
Notebook tools without a server-bound authorizer deny before database access.
Path matching follows Express's case-insensitive default, including mixed-case aliases.

Coverage limitation: arbitrary configured MCP servers, custom actions and generic
tools loaded by the agent loader can expose equivalent upstream operations under
different names/credentials. Those surfaces do not have an authoritative feature
classification in this scope. This patch does not claim that all generic agent
surfaces are gated. Server-owned LEAF ports are covered; a broader generic MCP
policy must classify those tools at their loader/execution authority boundary.
