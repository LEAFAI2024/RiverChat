# RiverChat Third-Party Services Capability Inventory

Updated: 2026-12-04 (Asia/Singapore)

## Scope and current status

This module covers the Google Drive, Google Calendar, Google Contacts, and Microsoft OneDrive cards in the RiverChat settings page. Each card matches its own MCP server and starts an independent OAuth flow and connection state.

This page is an inventory and handoff record. It does not register tools in Capability Hub, configure a provider, or mean that any integration is deployed or usable.

| Service | Source found in this module | Current evidence | Capability Hub status |
| --- | --- | --- | --- |
| Google Drive | A card can match a configured MCP server by Google Drive name or its official `/mcp/v1` and `/mcp/v1self` endpoints. | The public `/mcp/v1self` `tools/list` returned 12 tools on 2026-12-01. Eight are annotated read-only; four can write (`copy_file`, `create_file`, `trash_file`, `update_file`). User-provided OAuth client metadata identifies project `leaf-liver-chat` and includes the production callback URI for this server. No Google Drive server was present in the inspected RiverChat runtime. | OAuth client metadata is present; live user consent, API enablement, Hub registration, and an authenticated call/receipt are not verified. |
| Google Calendar | A card can match a configured MCP server by Google Calendar name or its official `/mcp/v1` and `/mcp/v1self` endpoints. | The public `/mcp/v1self` `tools/list` returned 8 tools on 2026-12-01. Five are annotated read-only; three can write (`create_event`, `update_event`, `respond_to_event`). User-provided OAuth client metadata identifies project `leaf-liver-chat` and includes the production callback URI for this server. No Calendar server was present in the inspected RiverChat runtime. | OAuth client metadata is present; live user consent, API enablement, Hub registration, and an authenticated call/receipt are not verified. |
| Google Contacts | A card can match a configured MCP server by Google Contacts name or the `people.googleapis.com/mcp/v1` endpoint. | The public People MCP `tools/list` returned 3 tools on 2026-12-01. All are annotated read-only: `get_user_profile`, `search_contacts`, `search_directory_people`. Google documents `/mcp/v1` only; there is no `/mcp/v1self`. User-provided OAuth client metadata identifies project `leaf-liver-chat` and includes the production callback URI for this server. No Contacts server was present in the inspected RiverChat runtime. | OAuth client metadata is present; live user consent, People API enablement, Hub registration, and an authenticated call/receipt are not verified. |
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

A Google OAuth client JSON was provided by the user. Its non-secret metadata was read without displaying or copying the client secret: project display name `LEAF liver Chat`, project ID `leaf-liver-chat`, Google authorization/token endpoints, and the three registered production callbacks for `google-drive`, `google-calendar`, and `google-contacts` on `https://ai.leaf.com.my`. The user reports that Google registration/setup is complete. This does not independently prove the three Google APIs are enabled, user consent has been completed in RiverChat, or an authenticated MCP call works. The local runtime's `DOMAIN_SERVER` was previously observed as `http://127.0.0.1:33090`; it is not the production callback host. The credential file remains outside the repository.

## Provider documentation and compatibility notes

- Google lists its Drive and Calendar remote MCP endpoints and tool reference in [Google Workspace MCP setup](https://developers.google.com/workspace/guides/configure-mcp-servers) and [Google Workspace MCP tools](https://developers.google.com/workspace/guides/mcp-server-tools).
- Google recommends `/mcp/v1` for hosts that support form elicitation. `/mcp/v1self` is the alternative when interactive approval elicitation is unavailable. The current RiverChat candidates use `/mcp/v1self` for Drive and Calendar and `/mcp/v1` for People. The checked public endpoints returned tool lists without OAuth, but that does not establish user data access or authorization behavior.
- Google documents OAuth and endpoint setup in the [Drive MCP setup guide](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server) and [Calendar MCP setup guide](https://developers.google.com/calendar/api/guides/configure-mcp-server). The attached schema snapshot records the public unauthenticated `tools/list`; authorized runtime behavior still needs verification.
- Google documents the People MCP endpoint and OAuth scopes in the [People API MCP setup guide](https://developers.google.com/people/v1/configure-mcp-server), and its `get_user_profile`, `search_contacts`, and `search_directory_people` tools in the [MCP reference](https://developers.google.com/people/api/mcp). Do not substitute a `/mcp/v1self` URL for People; Google documents only `/mcp/v1`.
- Microsoft describes [Work IQ's remote MCP and delegated user context](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/api-overview) and lists a [Work IQ OneDrive MCP connector marked Preview](https://learn.microsoft.com/en-us/connectors/workiqonedrive/). Its tenant setup and permissions are not equivalent to simply adding a URL to the UI.

## Registration decision

The providers publish real MCP services and the public unauthenticated tool schemas were captured. OAuth client metadata is now available, but no live RiverChat user connection or authenticated call has been verified. Therefore this module does not assign Hub IDs from card labels or provider metadata alone, and does not claim any tool is registered, connected, deployed, or accepted.

K owns Capability Hub registration and shared authorization wiring. The source candidate contains fixed operation mappings and a Hub-authorize/dispatch/outcome path, but the production Google source descriptors/runtime composition and persistent end-to-end receipts are not verified. The attached snapshot provides observed tool names, annotations, and input schemas for registration; K must verify these against the Hub contract and require per-operation authorization, especially for Drive and Calendar write tools. Authenticated behavior and any version drift remain unverified.

## Google Cloud setup for the three services

The Google Cloud project needs these APIs enabled for the selected services:

| RiverChat service | Google Cloud API/service |
| --- | --- |
| Drive | Google Drive API (`drive.googleapis.com`) and Drive MCP API (`drivemcp.googleapis.com`) |
| Calendar | Google Calendar API (`calendar-json.googleapis.com`) and Calendar MCP API (`calendarmcp.googleapis.com`) |
| Contacts | People API (`people.googleapis.com`); People MCP is served directly from this API |

Google's setup guides list these consent scopes:

| Service | Scope set for all documented tools |
| --- | --- |
| Drive | `https://www.googleapis.com/auth/drive.readonly`, `https://www.googleapis.com/auth/drive.file` |
| Calendar | `https://www.googleapis.com/auth/calendar.calendarlist.readonly`, `https://www.googleapis.com/auth/calendar.events.freebusy`, `https://www.googleapis.com/auth/calendar.events.readonly`, `https://www.googleapis.com/auth/calendar.events` |
| Contacts | `https://www.googleapis.com/auth/contacts.readonly`, `https://www.googleapis.com/auth/userinfo.profile`, and `https://www.googleapis.com/auth/directory.readonly` for organization directory search |

RiverChat can request a separate scope set for each independently configured MCP server. If the product will not offer organization directory search, do not request `directory.readonly` and do not expose `search_directory_people` as an authorized Hub operation. Google requires user-delegated OAuth clients for these MCP services to be marked **Use this client for an AI-powered agent**. A web client should request offline access so RiverChat can refresh access tokens. Google's guides also require the API services and the consent-screen scopes to be enabled in the Cloud project.

The proposed RiverChat server names are `google-drive`, `google-calendar`, and `google-contacts`. If K confirms these names and the deployed `DOMAIN_SERVER` is `https://ai.leaf.com.my`, the Google OAuth client's authorized redirect URI list must include:

```text
https://ai.leaf.com.my/api/mcp/google-drive/oauth/callback
https://ai.leaf.com.my/api/mcp/google-calendar/oauth/callback
https://ai.leaf.com.my/api/mcp/google-contacts/oauth/callback
```

These callback URIs were confirmed in the user-provided OAuth client metadata. The active AWS configuration has not been read to verify its `DOMAIN_SERVER` or server names; those must match before the OAuth flow is considered ready.

Official setup references: [Drive MCP setup](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server), [Calendar MCP setup](https://developers.google.com/calendar/api/guides/configure-mcp-server), and [People MCP setup](https://developers.google.com/people/v1/configure-mcp-server).

## Required next handoff

1. K confirms the Hub schema and registers the three Google services from the captured tool inventory with separate operation-level permissions.
2. The OAuth client and callback registrations are present in the user-provided project metadata. Verify that Drive, Calendar, and People APIs are enabled, then inject the client credentials into the deployed server through its protected configuration path; never commit the client secret.
3. Keep the exact server names `google-drive`, `google-calendar`, and `google-contacts`. The registered callbacks match `https://ai.leaf.com.my`; confirm the deployed `DOMAIN_SERVER` uses that host before connecting. The previously inspected local runtime used `http://127.0.0.1:33090` and cannot complete the production callback flow.
4. Keep Microsoft's Work IQ/OneDrive setup deferred. Its documented connector is Preview and needs separate tenant verification.
5. Record integration/deployment separately. Each applicable chat entry point is accepted only after same-version authorization, successful calls, and denial checks.

## Entry-point status

| Entry point | Status |
| --- | --- |
| Ordinary chat | Not connected to a registered capability from this module. |
| Master | Not connected to a registered capability from this module. |
| Special Agent | Not connected to a registered capability from this module. |
| Delegated/background agent | Not connected to a registered capability from this module. |
