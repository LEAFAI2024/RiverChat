# RiverChat Third-Party Services Capability Inventory

Updated: 2026-12-01 (Asia/Singapore)

## Scope and current status

This module covers the Google Drive, Google Calendar, Google Contacts, and Microsoft OneDrive cards in the RiverChat settings page. Each card matches its own MCP server and starts an independent OAuth flow and connection state.

This page is an inventory and handoff record. It does not register tools in Capability Hub, configure a provider, or mean that any integration is deployed or usable.

| Service | Source found in this module | Current evidence | Capability Hub status |
| --- | --- | --- | --- |
| Google Drive | A card can match a configured MCP server by Google Drive name or the `drivemcp.googleapis.com/mcp/v1` endpoint. | Google publishes an official remote Drive MCP server. Its documented tools cover file search/read/download and file create/copy/update/trash. The UI can use LibreChat's existing MCP OAuth flow, but no Drive server was present in the inspected live config. | Source identified; not registered or connected in RiverChat. Need the live `tools/list` schema/version and account/resource authorization evidence before formal registration. |
| Google Calendar | A card can match a configured MCP server by Google Calendar name or the `calendarmcp.googleapis.com/mcp/v1` endpoint. | Google publishes an official remote Calendar MCP server. Its documented tools cover calendar/event listing and search, event create/update/delete/respond, and free-time suggestions. The UI can use LibreChat's existing MCP OAuth flow, but no Calendar server was present in the inspected live config. | Source identified; not registered or connected in RiverChat. Need the live `tools/list` schema/version and account/resource authorization evidence before formal registration. |
| Google Contacts | A card can match a configured MCP server by Google Contacts name or the `people.googleapis.com/mcp/v1` endpoint. | Google's People API MCP provides profile retrieval and contact/directory search. It uses `/mcp/v1` only and does not use form elicitation. The UI can use LibreChat's existing per-server OAuth flow, but no People server was present in the inspected live config. | Source identified; not registered or connected in RiverChat. Need the live `tools/list` schema/version and account/resource authorization evidence before formal registration. |
| Microsoft OneDrive | A card can match a configured MCP server whose name/title contains OneDrive and has a URL. | Microsoft documents Work IQ MCP access to OneDrive, but its OneDrive connector is marked Preview. Work IQ API remote MCP uses delegated user authentication. Separately, the documented Power Platform OneDrive preview connector lists Entra credentials using a PFX certificate and password. This module does not define or configure either service. No OneDrive server was present in the inspected live config. | Source identified; not registered or connected in RiverChat. Need to choose the supported Work IQ integration path, verify its tenant setup, live tools/schema, and user/resource authorization before formal registration. |

## Source code

- UI implementation: `client/src/components/Agents/ThirdPartyIntegrations.tsx`
- Focused UI test source: `client/src/components/Agents/tests/ThirdPartyIntegrations.spec.tsx`
- Marketplace implementation commit: `606466f2b7b55f4c7204a300388789401b2fbfbc`
- Connection-status follow-up commit: `4e4f3da7903fe32f9d160c579a38cf620574e145`
- Google provider-brand and Contacts UI commit: `1cc766baa673d2b1e48d6702d52e951b5c4cad11` on `codex/third-party-integrations-marketplace-20261130`.
- These source commits are not evidence of provider registration or integration into the current RiverChat runtime.

During a read-only runtime inventory on 2026-11-30, the live API image was observed at revision `976e578ddd540ab4c7bba6ae736922f916fa81a2`, and its configured MCP server list showed only `Leaf Browser Session`. This observation was not independently archived in this repository. The runtime was not changed.

On 2026-12-01, the Google Cloud project had no OAuth clients and its enabled API list did not include Drive, Calendar, or People. The local runtime's `DOMAIN_SERVER` is `http://127.0.0.1:33090`; that is not the production callback host. No provider credentials or account consent were created in this task.

## Provider documentation and compatibility notes

- Google lists its Drive and Calendar remote MCP endpoints and tool reference in [Google Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers) and [Google Workspace MCP tools](https://developers.google.com/workspace/guides/mcp-server-tools).
- Google recommends `/mcp/v1` for hosts that support form elicitation. `/mcp/v1self` is the fallback for hosts without it: it omits tools that always require interactive approval under the default policy, and limits list/search results to items accessible without approval. A source search found no MCP elicitation implementation in this codebase, so assess `/mcp/v1self` first and record its tool/result limitations.
- Google documents OAuth and the endpoint setup in the [Drive MCP setup guide](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server) and [Calendar MCP setup guide](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server). The live `tools/list` response, after user authorization, remains the source for exact schemas.
- Google documents the People MCP endpoint and OAuth scopes in the [People API MCP setup guide](https://developers.google.com/people/v1/configure-mcp-server), and its `get_user_profile`, `search_contacts`, and `search_directory_people` tools in the [MCP reference](https://developers.google.com/people/api/mcp). Do not substitute a `/mcp/v1self` URL for People; Google documents only `/mcp/v1`.
- Microsoft describes [Work IQ's remote MCP and delegated user context](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/api-overview) and lists a [Work IQ OneDrive MCP connector marked Preview](https://learn.microsoft.com/en-us/connectors/workiqonedrive/). Its tenant setup and permissions are not equivalent to simply adding a URL to the UI.

## Registration decision

The providers publish real MCP services, but this RiverChat installation has not configured them and this module has not received an authenticated live tool list. Therefore this module does not assign Hub IDs from card labels or documentation alone, and does not claim any tool is registered, connected, deployed, or accepted.

After an authorized test account is connected, capture the server's actual `tools/list` result and exact source version. Split each independent business operation into a record using the Capability Hub naming and registration rules. Read and write operations must be separate where their effects or permissions differ. Then submit the completed module inventory to BB2 for registration and K for shared Hub wiring.

## Required next handoff

1. K confirms how this module should obtain an authorized test account and live server tool inventory, and who owns the Microsoft tenant/Entra setup.
2. Verify Google `/mcp/v1self` in this LibreChat build first because the full endpoint uses interactive approval elicitation that this build does not implement. Decide whether the reduced endpoint is sufficient for the first, least-privilege release.
3. Choose and verify Microsoft's Work IQ integration path before promising OneDrive login in RiverChat. The OneDrive connector is Preview; its documented Power Platform connection uses PFX credentials, while Work IQ API remote MCP describes delegated user authentication. Confirm the actual endpoint and required tenant/admin setup for the chosen path.
4. This module updates this file with exact per-operation schemas and proposed IDs, then submits it to BB2. K handles shared Hub wiring; the module owner keeps the source contract and authorization evidence.
5. BB2 records integration/deployment separately. Each applicable chat entry point is marked accepted only after same-version authorization, successful call, and denial checks.

## Entry-point status

| Entry point | Status |
| --- | --- |
| Ordinary chat | Not connected to a registered capability from this module. |
| Master | Not connected to a registered capability from this module. |
| Special Agent | Not connected to a registered capability from this module. |
| Delegated/background agent | Not connected to a registered capability from this module. |

