# FileX integration

Status: the native Explorer list and assistant search/text/PDF reads have been deployed
and verified in visible Chrome for the first Hillcrest employee binding. Default Open,
host PDF preview, mobile return, repeated Refresh and split panes have also been verified.
Other employees/companies and the upload candidate below are not yet browser-accepted.

## Entry and authority

`/files` opens the native FileX Explorer. The retired `/nextcloud/files` page, WebDAV
read/admin routes and resource-management implementation are removed by this batch.
The client uses RiverChat login and never receives a FileX token. `GET /api/filex/entries`
and `GET /api/filex/content` validate the authenticated tenant, the existing Files USE/READ
policy, and current LEAF project membership. The existing persisted `NEXTCLOUD_FILES`
permission identifier remains in use for FileX so saved user permissions are preserved;
it does not activate a Nextcloud provider. Company Email configuration is not involved.

The entries/content/native endpoints remain read-only. Upload is a separate host action;
account administration, sharing and sync are not implied by a successful file read.

## Native Explorer candidate

The `/files` candidate mounts the published `@brftech/filex-react` FileManager at the same
0.59.0 version as the service, using the original UI rather than another custom file table.
It is loaded only on the Files route. The dedicated `filex` asset is not precached as part
of the offline chat shell; no global asset-size budget is increased. Live file access still
requires a reachable provider and current authentication.

`GET /api/filex/native-session?projectId=` supplies the non-secret binding/root.
`GET /api/filex/native/{projectId}/api/...` proxies an explicit allow-list of native read
endpoints. The browser supplies its RiverChat JWT; the server injects the employee's FileX
credential/root and rechecks authority before returning bytes. Native UI globals do not
override the server's read-only boundary. Administration, credential management, writes,
public shares, WebSocket tickets and arbitrary proxy targets are not exposed.
Global storage IDs in FileX 0.59 capabilities are removed before reaching this confined UI.
Default Open uses FileX's supported `openInHost` hook and the authenticated FileX preview
inside RiverChat. Native context Preview/Space are separate SDK paths, not yet verified.
Permission failure unmounts the Explorer to clear visible data.
Connections/global sidebar/trash are disabled for this folder embed.

This candidate requires deployment and visible Chrome verification of initial load,
folder navigation, file/PDF preview, denied access, retry and restored login. A successful
local build or mocked endpoint test does not establish this acceptance.

Assistant discovery/permission/schema wiring is documented separately in
[FileX documents capabilities](capabilities/filex-documents.md).

## Native preview adapter (0.59.0)

`openInHost` in the published SDK covers Open, but not right-click Preview or
Space quick-look. Those native media URLs cannot carry RiverChat's bearer header.
`client/config/filex.mjs` extends these two entry points to the existing host-open
flow, after the SDK's encryption guards. The authenticated host dialog retains the
RiverChat shell; Close/Escape returns to the explorer. Space opens this dialog;
the native quick-look arrow navigation and Space-to-close are not transferred.

This is a local compatibility adapter, not an upstream hook. It transforms the
published readable bundle at Vite serve/build time without editing node_modules
or creating a second explorer. The exact normalized SHA-256 and two unique anchors
are checked; a changed SDK fails the build and requires source review. Dependency
prebundling excludes the wrapper/custom element so development uses the same adapter.
Remove this adapter when upstream provides a supported host-preview hook.

Verification: `node --test client/config/filex.test.mjs` executes the actual SDK
entry functions, including host/native routing, encryption guards, empty selection,
and rejection of a changed dependency. This does not replace Chrome acceptance.

## Company identity

The user defines each LEAF Group/Project as one company. RiverChat tenantId is an
additional application isolation boundary; it must not collapse several companies into
one document scope. Bind the stable groupId to its confirmed FileX company realm and
storage/folder. Display names are not identity keys. All Group is an aggregate selector,
not a company, realm or root. Disabled/unavailable groups confer no document access.
BB2 confirmed this company model. Actual company and per-user mapping values still require
verification before provisioning.

## Server configuration

The top-level `filex` configuration has `requestTimeoutMs`, `maxDirectoryResponseBytes`,
`maxFileBytes`, `maxUploadRequestBytes`, `allowedAddresses`, and `resources`. Each resource requires:

| Field         | Source                                                              |
| ------------- | ------------------------------------------------------------------- |
| id / revision | Operator-maintained binding identity and positive revision          |
| tenantId      | Actual authenticated RiverChat tenant                               |
| groupId       | Actual authorized LEAF group                                        |
| serverUrl     | FileX backend origin and optional base path                         |
| realm         | Actual FileX tenant realm                                           |
| rootPath      | Actual storage URI and confined folder                              |
| displayName   | Approved document resource label                                    |
| identities    | Per-user riverUserId, filexUserId and server-only tokenEnv bindings |

IDs, tenant/group pairs and FileX company realms must be unique. BB2 confirmed that
each company Group uses an independent FileX tenant/realm. No binding is created by default. HTTP is allowed
only for a host:port explicitly listed in allowedAddresses; HTTPS remains required otherwise.
Requests use the existing SSRF-safe resolver/connector and refuse redirects.

Each RiverChat user must have their own non-admin FileX identity and read credential.
A company-shared credential cannot preserve individual folder permissions and is not supported.
Use a non-admin FileX Viewer credential confined to the mapped folder. The service verifies
`/api/auth/me`, rejects admin credentials, user-ID mismatches and realm mismatches, injects `X-Filex-Root`, and
constructs paths itself. Client auth and confinement headers are never forwarded.
Responses are size-limited, listing paths are verified, and role/membership/config are checked
again before returning data. Errors do not expose provider payloads or credentials.

## Acceptance and retirement

Verify a valid user can list and read a synthetic file through RiverChat; then verify another
company, unauthorized group, changed binding, revoked membership, expired/revoked credential,
path traversal and provider outage all refuse access. Inspect the real Chrome entry and preview.
Do not bind POC Alpha/Beta tenants to Hillcrest without an explicit verified mapping.
The user explicitly requested source retirement on 2026-11-09. This removes the old reader,
administration, resource model/method registration and dedicated tests, without deleting
MongoDB collections, encrypted records, original remote files or backup directories.
Generic preview/path code was moved into FileX rather than deleted while still in use.
The XML parser remains required by DOCX extraction and SAML; it is not an obsolete Files-only dependency.

Versioned provider source: [FileX v0.59 integration guide](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/INTEGRATION.md)
and [HTTP contract](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/BACKEND.md).

## Host upload candidate

The native file table stays in place. A host Upload file dialog is offered only after an
independent `GET /api/filex/upload-capability?projectId=&resourceId=` verifies the employee's
upload identity and `files.create` at the configured company documents root. This query does
not hold up read-session loading. Disabled configuration/permission returns `status:disabled`;
operational failure is a non-success response and a separate visible upload error.

Provision an optional per-employee `identities[].uploadTokenEnv` only after verifying a
FileX user role, editor grant at that root and a distinct root-confined read/write token.
Never use the read credential for writes, share a credential between employee bindings, or
grant admin/delete privileges for upload. Native browsing and assistant tools keep `tokenEnv`.
Missing/invalid upload credentials never silently acquire read credentials instead.

`POST /api/filex/upload?projectId=&resourceId=` accepts one multipart `file[]` and `name[]`.
The destination is the bound project documents root, not a caller-supplied path or the
Explorer's currently navigated subfolder. The dialog states that destination. Identity,
membership, binding revision and folder permission are checked before body buffering;
authority is checked again before forwarding the write. File bytes are bounded by
`maxFileBytes` (default10MiB); the full multipart request is separately bounded by
`maxUploadRequestBytes` (default16MiB). Keep request limits above the file limit plus form
overhead and align proxy limits/timeouts with these settings.

The supported provider operation is synchronous `manager?action=upload` with `expect=none`.
Only HTTP200, a validated listing containing the exact destination, and a byte-for-byte
SHA256/size readback produce the host receipt `{name,path,size,sha256}`. Raw provider response
fields/diagnostics are not forwarded. An accepted/pending202 is not completion.

No automatic write retry or overwrite is performed. Stop/leave aborts the HTTP transfer and
upstream request, but cancellation or failed verification can occur after storage accepted
the file. The UI explicitly marks the result unconfirmed, refreshes with a fresh request,
and asks the user to check before retrying. It never claims cancellation removed a stored file.

FileX0.59 native staged-upload polling can finish after repeated polling failures and its
small-upload cancellation does not abort. The host therefore narrows the Explorer through
official `permissions`/`permissionsByFolder`, and exposes no native write/staged/ops proxy.
There is no vendor fork. Native Space/context Preview and live-update tickets remain separate
unverified/unsupported paths; deploying FileX remotely does not itself add those proxy routes.
