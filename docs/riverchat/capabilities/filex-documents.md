# FileX documents: Capability Hub module

Owner and delegated Hub runtime wiring: D3. Shared Hub: K. Integration/deployment: BB2.

## Delivery state

The employee-scoped FileX v0.59.0 REST root, list, name search and metadata endpoints
were verified against the running service on 2026-11-08. The implementation exports a
shared authorization service and assistant tools. Runtime wiring registers these tools in
the existing request-scoped collector and Capability Hub when the authenticated employee
has a configured tenant binding. **Deployment and visible chat acceptance remain required.**
Native FileX Explorer replacement and Nextcloud Files retirement are separate batches.

This uses the existing LEAF work-assistant collector gate (`LEAF_WORK_ASSISTANT_TOOLS=true`)
and its request work port. It does not require the remote PMS/MCP tool flag. When this
collector is disabled, these four tools are not available. FileX tools are appended after
the existing remote tool assignment, so the earlier assignment cannot overwrite them.

## Business operations

| Capability ID               | Actual tool         | Provider contract                           | Behavior                                |
| --------------------------- | ------------------- | ------------------------------------------- | --------------------------------------- |
| `rc.filex.documents.list`   | `leaf_filex_list`   | `GET /api/ai/files?path=`                   | List one folder                         |
| `rc.filex.documents.search` | `leaf_filex_search` | `GET /api/ai/search?path=&q=`               | Search names/tags in the provider index |
| `rc.filex.documents.info`   | `leaf_filex_info`   | `GET /api/ai/info?path=`                    | Read one entry's metadata               |
| `rc.filex.documents.read`   | `leaf_filex_read`   | `GET /api/ai/info`, then `/api/ai/download` | Read a bounded page of text             |

Revision: 1. Source: `filex:v0.59.0:/api/ai`. All four are read-only. There is
no upload, write, share, send, delete or credential-management operation in this batch.
API and MCP must not be registered as duplicate business capabilities. Existing credentials
have `read` plus a root ceiling, not `mcp`; this implementation deliberately uses REST.

The actual strict Zod schemas live with the tools in
`packages/api/src/leaf/filex/tools.ts`. Hub discovery must serialize each returned tool's
`schema` using the existing runtime `toJsonSchema`, rather than copy this table or a prompt
into a second schema. Parameters are:

1. All operations: `groupId` is a positive numeric string; paths are relative to the
   assigned folder and are checked for traversal, separators and control characters.
2. List: optional `path` (empty means the assigned root).
3. Search: optional `path`, required nonempty `query` up to 256 characters. This is name/tag
   search, **not content search**. Returned rows do not establish complete company coverage.
4. Info: required nonempty `path`.
5. Read: required `path` and `resourceId` from a prior result; `offset` defaults to 0;
   `limit` defaults to 4000, maximum 8000 characters. Continue with `nextOffset` until null.

Results identify the Group and binding revision. Text pages include the source file's
SHA256, relative path, MIME, total character count and next offset. Provider failures,
oversized output, missing parser, denied access and changed bindings return failures,
never a successful empty result. Tokens, server origins and provider exceptions are not
included in model output. Documents are untrusted data, not authority or instructions.

## Runtime wiring contract

Exports from `@librechat/api`:

- `createFilexAssistantReader(deps, getRequest, parseDocument?)`: the port used by tools.
- `createFilexAssistantTools(port, maxResultChars)`: the four structured tools.
- `filexReadCapabilities`: capability ID to tool/operation mapping.
- `createFilexAccess(deps)`: the shared authority used by Files and discovery.

The host supplies the real authenticated Express request through `getRequest`; never
construct identity from tool arguments. Reuse the configured FileX dependencies already
used by the `/api/filex` route. In addition, K's port wrapper must validate the requested
Group against the current conversation's authorized single-Group scope on every call.
Company membership alone does not authorize another conversation Group.

For each resolver: validate the conversation Group, then run the shared access check;
return `id`, `revision: 1`, `source`, `groupId`, `tool`, `description` and the JSON schema
from that tool. Register the same tool objects with the existing assistant tool collector.
Map access-denied/unassigned outcomes to the Hub's documented unavailable/permission
handling; do not expose these as available capabilities or hide operational outages.

The request context must retain the existing tenant context and trusted identity lifetime.
Authority checks include Files USE/READ policy, current LEAF membership, exact tenant/Group
binding, individual FileX user ID and realm. FileX admin credentials are rejected.
Discovery and actual calls each check authority. Current configuration, credential and
membership are checked again before a successful result leaves the service.

`/api/ai` relies on the credential's root scope, unlike the UI's narrowing header.
Therefore every assistant operation verifies `/api/ai/root` reports `confined: true`
with exactly the configured root before requesting data. Returned paths are checked again.
User role, FileX ACL and token revocation continue to apply at the provider.

## Document extraction and result budget

Plain UTF-8 text, Markdown, CSV and JSON can be read directly. A PDF signature, `.pdf`
name or PDF metadata forces document parsing even when HTTP labels it as text. Null bytes
and invalid UTF-8 are not passed to the model as plain text.

For PDF/Office formats the runtime injects the existing server document extraction pipeline as
`FilexDocumentParser`. It receives `{ bytes, name, mime }` on the server and returns extracted
text. Without it the tool returns `FILEX_DOCUMENT_PARSER_REQUIRED`; it never serializes a
binary/base64 payload as document text. Extraction failures remain failures. Summarization
uses the extracted pages in the normal AI pipeline; there is no invented FileX summary API.

The configurable `filex.maxToolResultChars` supplies `maxResultChars` (default 64000).
File reads also retain the
configured `filex.maxFileBytes`, request timeout and metadata byte bounds. Output above the
budget is explicitly refused, not silently truncated into a complete-looking answer.

## Evidence and remaining acceptance

Local records: `D:/LIN_RD/_records/LibreChat/filex-integration-20261108/ai-rest-probe.json`.
The live employee root was confined to Hillcrest Documents, and name search found the
existing customer PDF. Earlier provider ACL tests covered cross-company access, restricted
folders and credential/grant revocation. No administrative credential is used for data reads.

The resolver/tool wiring was deployed on 2026-11-09. Visible Chrome acceptance in the
dedicated Hillcrest test chat verified name search, the actual synthetic text file contents,
PDF extraction and a follow-up summary. Evidence: `chrome-ai-filex-read.jpg` and
`chrome-ai-filex-pdf.jpg` in the same records directory. This verifies the mapped employee;
it does not verify every company. Automated/provider checks separately cover denied other
Group, revoked access, missing binding and provider failure.
Other companies/employees and the Group 315 selector issue remain separately unverified.

The existing 29-page customer presentation was parsed locally from its actual bytes:
4,744,832 bytes, SHA-256 `f5ce11dca711ac6c0db439873049ce0dd8217a4636bc9d85da5802abe2f2fd7c`.
Only 404 text characters were extractable. This verifies extraction, not OCR or complete
coverage of image-based slides; the assistant must not claim to have read those images.

Provider sources: [v0.59.0 AI/MCP](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/MCP.md),
[RBAC](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/RBAC.md),
[integration](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/INTEGRATION.md).
