# Matter intent signal

**Owner:** K (Capability Hub) with Matter backend owner
**State:** Hub and initial Agent registration are candidate-only. The 9b base contains terminal-capture source; deployment and live acceptance are pending.

| Capability ID                           | Agent tool                   | Hub authorization                                                                                     | Behavior                                                                           |
| --------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `rc.matter.intent.capture` (revision 1) | `leaf_report_matter_intents` | `LEAF_MATTER`: `READ` + `USE`, plus the authenticated source Project's live `MODULE__PMS/read` access | Records only a structured same-turn signal. It does not create or update a Matter. |

The request-scoped resolver is registered only for an authenticated, ready, single-Project conversation when Matter runtime configuration, both feature permissions, and live Project access are present. The resolver repeats the exact conversation, session, feature-permission, and Project-access checks when Hub discovery or invocation resolves the capability. It does not accept actor, tenant, source Project, or Matter target fields from the model.

The Hub descriptor and model tool accept only `issues`, containing up to 100 `{ title, intentSummary }` entries; an empty array means no new intent. The model tool requires the framework tool-call ID and awaits the trusted `leafMatterSignalProof` callback before returning a successful signal result. The initial Agent is instructed to call exactly once on each eligible primary-agent turn, including an empty array when no new intent exists. A missing or repeated call is not a successful registration. Initial Agent injection also requires the trusted callback. The current integration base already contains the durable proof writer and terminal capture path (`leaf/matter/turn.ts`, `host.ts`, `capture.ts`, and `source.ts`): it records the tool-call ID and normalized-issues digest, then matches one persisted successful call after messages are saved and authorization is rechecked. This Hub batch adds the descriptor, resolver, and initial-Agent registration on top of that host code. The combined candidate has focused source tests but has not been deployed or live-accepted. A successful tool result alone is never proof that a Matter was saved.

The Matter destination (`personal` or a specific Project) is separate from the chat's source Project and is selected and persisted by the trusted host. The signal tool cannot choose that target. This candidate adds no Personal conversation binding or unscoped Hub actor path.

## Source references

- Hub descriptor and resolver: `packages/api/src/leaf/matter/capabilities.ts`
- Runtime authorization and registration: `packages/api/src/leaf/login/runtime.ts`
- Initial Agent tool injection: `packages/api/src/agents/initialize.ts`
- Signal schema and result: `packages/api/src/leaf/matter/signal.ts`
