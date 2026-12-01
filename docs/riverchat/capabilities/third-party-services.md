# RiverChat Third-Party Services Capability Inventory

Updated: 2026-12-01 (Asia/Singapore)

## Scope and current status

This module covers the Google Drive, Google Calendar, Google Contacts, and Microsoft OneDrive cards in the RiverChat settings page. Each card matches its own MCP server and starts an independent OAuth flow and connection state.

This page is an inventory and handoff record. It does not register tools in Capability Hub, configure a provider, or mean that any integration is deployed or usable.

| Service | Source found in this module | Current evidence | Capability Hub status |
| --- | --- | --- | --- |
| Google Drive | A card can match a configured MCP server by Google Drive name or its official `/mcp/v1` and `/mcp/v1self` endpoints. | The public `/mcp/v1self` `tools/list` returned 12 tools on 2026-12-01. Eight are annotated read-only; four can write (`copy_file`, `create_file`, `trash_file`, `update_file`). No Drive server was present in the inspected RiverChat runtime. | Endpoint and unauthenticated schema captured; not registered, OAuth-configured, or connected. Hub owner K must register operations and their permissions. |
| Google Calendar | A card can match a configured MCP server by Google Calendar name or its official `/mcp/v1` and `/mcp/v1self` endpoints. | The public `/mcp/v1self` `tools/list` returned 8 tools on 2026-12-01. Five are annotated read-only; three can write (`create_event`, `update_event`, `respond_to_event`). No Calendar server was present in the inspected RiverChat runtime. | Endpoint and unauthenticated schema captured; not registered, OAuth-configured, or connected. Hub owner K must register operations and their permissions. |
| Google Contacts | A card can match a configured MCP server by Google Contacts name or the `people.googleapis.com/mcp/v1` endpoint. | The public People MCP `tools/list` returned 3 tools on 2026-12-01. All are annotated read-only: `get_user_profile`, `search_contacts`, `search_directory_people`. Google documents `/mcp/v1` only; there is no `/mcp/v1self`. | Endpoint and unauthenticated schema captured; not registered, OAuth-configured, or connected. Hub owner K must register operations and their permissions. |
| Microsoft OneDrive | A card can match a configured MCP server whose name/title contains OneDrive and has a URL. | Microsoft documents Work IQ MCP access to OneDrive, but its OneDrive connector is marked Preview. Work IQ API remote MCP uses delegated user authentication. Separately, the documented Power Platform OneDrive preview connector lists Entra credentials using a PFX certificate and password. This module does not define or configure either service. No OneDrive server was present in the inspected live config. | Source identified; not registered or connected in RiverChat. Need to choose the supported Work IQ integration path, verify its tenant setup, live tools/schema, and user/resource authorization before formal registration. |

## Source code

- UI implementation: `client/src/components/Agents/ThirdPartyIntegrations.tsx`
- Focused UI test source: `client/src/components/Agents/tests/ThirdPartyIntegrations.spec.tsx`
- Marketplace implementation commit: `606466f2b7b55f4c7204a300388789401b2fbfbc`
- Connection-status follow-up commit: `4e4f3da7903fe32f9d160c579a38cf620574e145`
- Google provider-brand and Contacts UI commit: `1cc766baa673d2b1e48d6702d52e951b5c4cad11` on `codex/third-party-integrations-marketplace-20261130`.
- Live public Google MCP `tools/list` schema snapshot (2026-12-01): `docs/riverchat/capabilities/google-mcp-tools.schema-snapshot.json`. No OAuth, account data, or tool calls were used; provider descriptions and schemas are external metadata, not RiverChat authorization policy.
- These source commits are not evidence of provider registration or integration into the current RiverChat runtime.

During a read-only runtime inventory on 2026-11-30, the live API image was observed at revision `976e578ddd540ab4c7bba6ae736922f916fa81a2`, and its configured MCP server list showed only `Leaf Browser Session`. This observation was not independently archived in this repository. The runtime was not changed.

On 2026-12-01, the Google Cloud project had no OAuth clients and its enabled API list did not include Drive, Calendar, or People. The local runtime's `DOMAIN_SERVER` is `http://127.0.0.1:33090`; that is not the production callback host. No provider credentials or account consent were created in this task.

## Provider documentation and compatibility notes

- Google lists its Drive and Calendar remote MCP endpoints and tool reference in [Google Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers) and [Google Workspace MCP tools](https://developers.google.com/workspace/guides/mcp-server-tools).
- Google recommends `/mcp/v1` for hosts that support form elicitation. `/mcp/v1self` is the alternative when interactive approval elicitation is unavailable. The current RiverChat candidates use `/mcp/v1self` for Drive and Calendar and `/mcp/v1` for People. The checked public endpoints returned tool lists without OAuth, but that does not establish user data access or authorization behavior.
- Google documents OAuth and endpoint setup in the [Drive MCP setup guide](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server) and [Calendar MCP setup guide](https://developers.google.com/calendar/api/guides/configure-mcp-server). The attached schema snapshot records the public unauthenticated `tools/list`; authorized runtime behavior still needs verification.
- Google documents the People MCP endpoint and OAuth scopes in the [People API MCP setup guide](https://developers.google.com/people/v1/configure-mcp-server), and its `get_user_profile`, `search_contacts`, and `search_directory_people` tools in the [MCP reference](https://developers.google.com/people/api/mcp). Do not substitute a `/mcp/v1self` URL for People; Google documents only `/mcp/v1`.
- Microsoft describes [Work IQ's remote MCP and delegated user context](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/api-overview) and lists a [Work IQ OneDrive MCP connector marked Preview](https://learn.microsoft.com/en-us/connectors/workiqonedrive/). Its tenant setup and permissions are not equivalent to simply adding a URL to the UI.

## Registration decision

The providers publish real MCP services. Their public unauthenticated tool schemas were captured, but this RiverChat installation has not configured OAuth or connected a user account. Therefore this module does not assign Hub IDs from card labels or provider metadata alone, and does not claim any tool is registered, connected, deployed, or accepted.

K owns Capability Hub registration and shared authorization wiring. The attached snapshot provides the observed tool names, annotations, and input schemas for an initial mapping; K must verify these against Hub's registration contract and require per-operation authorization, especially for Drive and Calendar write tools. Authenticated behavior and any version drift remain unverified.

## Required next handoff

1. K confirms the Hub schema and registers the three Google services from the captured tool inventory with separate operation-level permissions.
2. The user/Google project owner enables the APIs, creates the OAuth client, and supplies credentials through the approved secret/config path. The project currently has no OAuth client and no enabled Drive, Calendar, or People APIs.
3. Verify each service's callback against the actual production `DOMAIN_SERVER` and configured server name before OAuth client setup. The local runtime uses `http://127.0.0.1:33090`, which is not the required production callback.
4. Keep Microsoft's Work IQ/OneDrive setup deferred. Its documented connector is Preview and needs separate tenant verification.
5. Record integration/deployment separately. Each applicable chat entry point is accepted only after same-version authorization, successful calls, and denial checks.

## Entry-point status

| Entry point | Status |
| --- | --- |
| Ordinary chat | Not connected to a registered capability from this module. |
| Master | Not connected to a registered capability from this module. |
| Special Agent | Not connected to a registered capability from this module. |
| Delegated/background agent | Not connected to a registered capability from this module. |

