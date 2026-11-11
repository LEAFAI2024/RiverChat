# Wiki, SmartIO, and ONLYOFFICE capability inventory

Owner: RiverChat SOP / Wiki / SmartIO / ONLYOFFICE window. Shared Capability Hub wiring: K. Integration and deployment: BB2.

This inventory records the implementation visible at repository HEAD `99c718a67a8bb2354ab9e5efbde2f48f66efbaef` on `codex/onlyoffice-selection-release-20261111`. It is an inventory and handoff, not evidence of Hub registration, deployment, or live acceptance.

## Wiki MCP and SmartIO

The source catalog is `packages/api/src/leaf/mcp/wiki.json` (23 tool definitions). The authenticated RiverChat bridge in `packages/api/src/leaf/mcp/tools.ts` currently exposes 19 of those definitions and adds `sop_smartio_list_library_artifacts`, for 20 available tool names. They are registered in the request-scoped assistant tool collector only when `LEAF_WORK_ASSISTANT_TOOLS=true`, `LEAF_ALL_MCP_TOOLS=true`, and `LEAF_WORK_MCP_URL` is configured. Wiki calls use `LEAF_SOP_MCP_URL` or default `https://doc.leaf.com.my/api/ai/sop/mcp`; credentials are supplied by server secret accessors and are not model arguments.

The bridge applies a per-call Group check, `LEAF_WIKI` action authorization, and resource-level preflights where a form, submission, or task is addressed. Mutations require explicit `leafRemoteWriteApproval`. Global error-management tools and crop-to-form remain unavailable because their authority/resource scope is not verified. This source catalog has no recorded upstream schema revision in this checkout; do not treat the local Git SHA as the remote contract version.

The exact MCP input schemas and source descriptions are in `packages/api/src/leaf/mcp/wiki.json`. RiverChat's callable argument schema is derived in `packages/api/src/leaf/mcp/tools.ts`; it adds the authenticated-session `groupId` envelope, removes user/group identity fields from model arguments, and applies strict validation. The library-artifact operation is the exception: its contract is an empty arguments object on `GET /api/ai/sop/smart-io/artifacts`. These files are the local contract references; the remote schema revision and last verified fetch date are not recorded here.

| Proposed capability ID | Source operation / RiverChat tool | Behavior and authority | Hub status |
| --- | --- | --- | --- |
| `rc.wiki.sop.tree.list` | `sop_list_tree` / `leaf_sop_list_tree` | Read-only; current authorized Group; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.wiki.sop.file.read` | `sop_read_file` / `leaf_sop_read_file` | Read-only; Group and canonical path supplied by source tree; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.wiki.sop.file.write` | `sop_write_file` / `leaf_sop_write_file` | Mutates Wiki file; Group scope, YAML/data validation, `LEAF_WIKI:UPDATE`, explicit write approval | Tool available; not individually registered |
| `rc.wiki.sop.file.create` | `sop_create_file` / `leaf_sop_create_file` | Creates Wiki file; `LEAF_WIKI:CREATE`, explicit write approval | Tool available; not individually registered |
| `rc.wiki.sop.folder.create` | `sop_create_folder` / `leaf_sop_create_folder` | Creates Wiki folder; `LEAF_WIKI:CREATE`, explicit write approval | Tool available; not individually registered |
| `rc.wiki.sop.file.delete` | `sop_delete_file` / `leaf_sop_delete_file` | Deletes Wiki file; `LEAF_WIKI:DELETE`, explicit write approval | Tool available; not individually registered |
| `rc.wiki.sop.masters.list` | `sop_list_masters` / `leaf_sop_list_masters` | Read-only master listing; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.wiki.sop.master.create` | `sop_create_master` / `leaf_sop_create_master` | Creates a Wiki master; `LEAF_WIKI:CREATE`, explicit write approval | Tool available; not individually registered |
| `rc.wiki.sop.manifest.read` | `sop_get_manifest` / `leaf_sop_get_manifest` | Read-only Group manifest; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.wiki.sop.changes.read` | `sop_changes_since` / `leaf_sop_changes_since` | Read-only changes since source cursor; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.forms.list` | `sop_smartio_list_forms` / `leaf_sop_smartio_list_forms` | Read-only forms in authorized Group; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.form.read` | `sop_smartio_get_form` / `leaf_sop_smartio_get_form` | Read-only; verifies form belongs to Group; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.form.submit` | `sop_smartio_submit_form` / `leaf_sop_smartio_submit_form` | Creates submission; verifies form/resource and schema; `LEAF_WIKI:CREATE`, explicit write approval | Tool available; not individually registered |
| `rc.smartio.submissions.list` | `sop_smartio_list_submissions` / `leaf_sop_smartio_list_submissions` | Read-only; optional form scope must be complete and verified; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.submission.read` | `sop_smartio_get_submission` / `leaf_sop_smartio_get_submission` | Read-only; validates submission and owning Group/form; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.tasks.list` | `sop_smartio_list_tasks` / `leaf_sop_smartio_list_tasks` | Read-only; task list constrained to verified Group form pairs; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.task.read` | `sop_smartio_get_task` / `leaf_sop_smartio_get_task` | Read-only; verifies task, form, and Group relationship; `LEAF_WIKI:READ` | Tool available; not individually registered |
| `rc.smartio.form.layout.update` | `sop_smartio_update_form_layout` / `leaf_sop_smartio_update_form_layout` | Mutates form layout; verifies form/resource; `LEAF_WIKI:UPDATE`, explicit write approval | Tool available; not individually registered |
| `rc.smartio.task.complete` | `sop_smartio_complete_task` / `leaf_sop_smartio_complete_task` | Completes task; verifies task/form/Group; `LEAF_WIKI:UPDATE`, explicit write approval | Tool available; not individually registered |
| `rc.smartio.library-artifacts.list` | `GET /api/ai/sop/smart-io/artifacts` / `leaf_sop_smartio_list_library_artifacts` | Read-only artifact catalog; uses separate API token accessor; `LEAF_WIKI:READ` | Tool available; not individually registered |

Source operations present but intentionally unavailable in the assistant bridge:

| Source operation | RiverChat state | Reason |
| --- | --- | --- |
| `sop_get_error` | Not exposed | Global error scope is not verified (`WIKI_GLOBAL_ADMIN_SCOPE_REQUIRED`). |
| `sop_list_errors` | Not exposed | Global error scope is not verified (`WIKI_GLOBAL_ADMIN_SCOPE_REQUIRED`). |
| `sop_resolve_error` | Not exposed | Global error scope is not verified; it is a mutating operation. |
| `sop_smartio_crop_to_form` | Not exposed | Target resource scope is not verified (`WIKI_RESOURCE_SCOPE_NOT_VERIFIED`). |

## ONLYOFFICE document interaction

| Proposed capability ID | Actual component / source | Behavior and authority | Hub status |
| --- | --- | --- | --- |
| `rc.office.document.context.capture` | RiverChat ONLYOFFICE plugin bridge (`client/public/assets/onlyoffice/riverchat/plugin.js`) | Captures editor selection/range context and associates a send-time snapshot with a RiverChat conversation. This is context transport, not an Agent-invokable document operation. | Not a callable Hub capability; branch implementation exists, deployment and installed-editor acceptance unconfirmed. |
| `rc.office.document.content.read` | Planned document adapter | Read bounded document content after per-file authorization. No complete-document read tool is identified in this implementation. | Not implemented or registered. |
| `rc.office.document.edit.apply` | Planned ONLYOFFICE editor bridge | Apply a requested change to the open authorized editor session. No Agent-to-editor write operation is identified in this implementation. | Not implemented or registered. |
| `rc.office.document.edit.undo` | Planned native editor action | Invoke editor-native Undo for the AI change only when the editor can establish safe ownership of the latest change. No RiverChat-triggered Undo action is identified in this implementation. | Not implemented or registered. |

The current ONLYOFFICE editor API source/version and deployed Document Server version are not established by this checkout. Selection context cannot be presented as document read access. Full-document access, direct AI edits, Continue/Undo controls, and collaboration-safe undo grouping remain unimplemented. Do not activate or advertise the planned capabilities as available.

## Existing adjacent Hub capability

`rc.wiki.company-data.query` is currently registered by the shared runtime via `createCompanyDataCapabilityResolver`. It authorizes the Group through `LEAF_WIKI:READ` and the company-data reader. This is a separate local company-data query, not a resolver for Wiki SOP files, SmartIO submissions, or ONLYOFFICE documents.

## Registration and delivery checklist

- [ ] K maps the Wiki/SmartIO operations above to the Hub's shared resolver/descriptor contract, with discovery schema derived from the same validated tool definitions rather than a parallel schema copy.
- [ ] Each invocation preserves existing Group, resource, feature-action, explicit-write-approval, and server-secret checks; Hub discovery alone does not grant execution authority.
- [ ] K and this window agree whether individual CRUD/form actions are distinct capabilities or a grouped capability with operation-scoped schemas before enabling them.
- [ ] BB2 confirms the integration base, runtime flags/secrets presence without exposing values, deployment image, and user-visible test route.
- [ ] ONLYOFFICE installed version and plugin API behavior are verified before registering document read/edit/undo capabilities.
- [ ] Run authenticated Hillcrest live acceptance separately for Wiki read and each approved SmartIO operation; document outcome and source version. No such live MCP acceptance is claimed by this inventory.

## State

Inventory source baseline: `99c718a67a8bb2354ab9e5efbde2f48f66efbaef`. The Hub IDs in this document are proposals pending K's central ID/descriptor mapping. Hub registration, deployment, and live testing are still open; report those states independently.
