# FileX integration

Status: this source change is not deployed. The proxy identity flow requires FileX to accept
trusted proxy-header authentication and automatically create or recognize an account from
that identity. The currently inspected Hillcrest service reports local authentication, so
RiverChat-side code alone cannot restore E LIN's upload or complete the login sync.

## Entry and authority

`/files` opens the native FileX Explorer. RiverChat decides whether the signed-in user may
enter FileX by checking the existing `FILEX_FILES` USE/READ Access Right, current LEAF
project membership, the project's FileX service setting, and exactly one configured FileX
location. Existing role grants are migrated from the retired permission identifier during
role initialization.

After native login succeeds, RiverChat starts a non-blocking identity sync for eligible
projects. It calls FileX `/api/auth/me` with the stable RiverChat user ID in `X-Auth-User`
and the verified email in the configured proxy-auth header. FileX 0.59's proxy-header
driver requires `X-Auth-User` to identify the account. A FileX failure does not fail
RiverChat login; the server records only the stable `FILEX_IDENTITY_SYNC_FAILED` code.
This sync provisions or recognizes the FileX login identity only. FileX remains responsible
for folder and file ACLs, including the destination's live `files.create` check for uploads.
RiverChat does not write those ACLs.

The FileX operator must configure proxy-header authentication so only the trusted
RiverChat backend can assert the identity header, and enable FileX's create-on-first-login
behavior. Users must not be able to reach that trusted-header path directly. RiverChat
does not expose FileX credentials to the browser or choose a FileX location per user.
Company Email configuration is not involved.

## Native Explorer source implementation

The `/files` route mounts the published `@brftech/filex-react` FileManager at the same
0.59.0 version as the service, using the original UI rather than another custom file table.
It is loaded only on the Files route. The dedicated `filex` asset is not precached as part
of the offline chat shell; no global asset-size budget is increased. Live file access still
requires a reachable provider and current authentication.

`GET /api/filex/native-session?projectId=` supplies the non-secret project root and a
server-issued resource revision. More than one configured location for the same tenant and
project fails closed with `FILEX_PROJECT_CONFIGURATION_INVALID`; the first entry is never
chosen implicitly.
`GET /api/filex/native/{projectId}/api/...` proxies an explicit allow-list of native file
endpoints, including project-confined public-share operations. The browser supplies its
RiverChat JWT; the server injects the verified email
and stable user ID (`X-Auth-User`) plus configured root, and rechecks RiverChat authority
before returning bytes. FileX applies
its own per-user ACL to every operation. Administration, credential management, WebSocket
tickets and arbitrary proxy targets are not exposed.
Global storage IDs in FileX 0.59 capabilities are removed before reaching this confined UI.
Default Open uses FileX's supported `openInHost` hook and the authenticated FileX preview
inside RiverChat. Native context Preview/Space are separate SDK paths, not yet verified.
Permission failure unmounts the Explorer to clear visible data.
Connections/global sidebar/trash are disabled for this folder embed. The embed uses FileX's
simple profile and compact density: search, New folder and the native Upload action share
the toolbar row, and the embed has no connection selector or second host upload control.
The native App Plugin action list adds a single-file `Share with AI` row to FileX's own
More actions/context menu. The host intercepts the SDK page action and opens the existing
Agent picker with a project-scoped reference; it sends no file bytes. RiverChat returns the
menu action only after authenticating the user and revalidating project membership and the
current FileX resource revision. The FileX selected-items toolbar remains the multi-file path.

This source change still requires deployment and visible Chrome verification of initial load,
folder navigation, file/PDF preview, denied access, retry, restored login and the native
Share with AI context action. A successful local build or mocked endpoint test does not
establish this acceptance.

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
Duplicate locations for one project must be reconciled by an operator; the employee and
assistant never choose the location.

## Server configuration

The top-level `filex` configuration has `proxyAuthEmailHeader` (default `X-Auth-Email`),
`requestTimeoutMs`, `maxDirectoryResponseBytes`, `maxFileBytes`, `maxUploadRequestBytes`,
`allowedAddresses`, and `resources`. Each resource requires:

| Field             | Source                                                     |
| ----------------- | ---------------------------------------------------------- |
| `id` / `revision` | Operator-maintained project location and positive revision |
| `tenantId`        | Authenticated RiverChat tenant                             |
| `groupId`         | LEAF project                                               |
| `serverUrl`       | FileX backend origin and optional base path                |
| `realm`           | FileX tenant realm                                         |
| `rootPath`        | Approved storage URI and project root                      |
| `displayName`     | Approved document resource label                           |

Legacy per-user `identities` entries are ignored and removed from parsed configuration;
they are not used for access, provisioning or uploads. Remove old token variables and
identity bindings from deployment configuration separately. Resource IDs and company
endpoints must be unique. A duplicate tenant/project mapping is refused at request time.
HTTP is allowed only for a host:port explicitly listed in `allowedAddresses`; HTTPS is
required otherwise. Requests use the SSRF-safe resolver/connector and refuse redirects.

The server verifies `/api/auth/me` returns the same email and realm, injects the stable
`X-Auth-User` identity, configured email header and root, and constructs paths itself. Client
auth and confinement headers are never forwarded.
Responses are size-limited, listing paths are verified, and role/membership/service config
are checked again before returning data. FileX applies ACL decisions. Errors do not expose
provider payloads or credentials.

## Acceptance and retirement

Verify a valid user can list and read a synthetic file through RiverChat; then verify another
company, unauthorized group, changed binding, revoked membership, expired RiverChat session,
path traversal and provider outage all refuse access. Inspect the real Chrome entry and preview.
Do not bind POC Alpha/Beta tenants to Hillcrest without an explicit verified mapping.
The user explicitly requested source retirement on 2026-11-09. This removes the old reader,
administration, resource model/method registration and dedicated tests, without deleting
MongoDB collections, encrypted records, original remote files or backup directories.
Generic preview/path code was moved into FileX rather than deleted while still in use.
The XML parser remains required by DOCX extraction and SAML; it is not an obsolete Files-only dependency.

Versioned provider source: [FileX v0.59 integration guide](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/INTEGRATION.md)
and [HTTP contract](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/BACKEND.md).

## Native upload flow

The file page uses the FileX picker. RiverChat's
`GET /api/filex/upload-capability?projectId=&resourceId=` verifies project access and
provider identity independently of folder permissions. The Explorer asks FileX for
permissions at the currently selected folder through the confined `manager?action=allowed`
proxy. Read-session loading does not wait for upload readiness.

`POST /api/filex/native/:project/api/files/manager?action=upload` accepts one file in the
selected folder inside the assigned project root. `POST /api/filex/upload` also serves
the OnlyOffice save-back path. Identity, membership, and binding revision are checked
before buffering. RiverChat checks the destination's live `files.create` before sending
file bytes upstream. File bytes are bounded by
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

The upload proxy accepts the synchronous command and does not expose staged upload routes.
The host passes its supported actions through `permissions` and delegates their folder-level
visibility to FileX through `permissionsByFolder`.

## Native external share links

The embedded Explorer uses FileX's native public-link dialog. RiverChat proxies
`GET/POST /api/files/share` and `DELETE /api/files/share/:id` with the assigned
resource revision and translates every share path against the project's configured root.
The host shows the action only when the authenticated provider identity has `share.links`;
RiverChat rejects link listing, creation and revocation unless that capability is present.
FileX remains responsible for its per-user and per-path permission checks, link PIN,
expiration and download-limit policy. RiverChat does not create public links automatically
or expose direct bucket credentials/URLs. A link can be created, copied or revoked by the
user from FileX's native file actions. The FileX deployment must set `FILEX_PUBLIC_URL` to
its externally reachable HTTPS address (the address recipients will open); otherwise FileX
generates links to its localhost default. FileX's capabilities response and admin panel
report whether this setting is configured.
