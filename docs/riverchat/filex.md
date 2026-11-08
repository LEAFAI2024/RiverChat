# FileX read integration

Status: implemented locally; deployment and real-user acceptance are pending.

## Entry and authority

`/files` opens the FileX reader. `/nextcloud/files` remains available during migration.
The client uses RiverChat login and never receives a FileX token. `GET /api/filex/entries`
and `GET /api/filex/content` validate the authenticated tenant, the existing Files USE/READ
policy, and current LEAF project membership. Both providers temporarily use the same Files
permission policy. Company Email configuration is not involved.

These endpoints are read-only. They do not implement FileX account administration, upload,
write, sharing, sync, or its complete embedded Explorer. Those operations are not implied
by a successful file read.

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
`maxFileBytes`, `allowedAddresses`, and `resources`. Each resource requires:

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
Do not delete the existing Nextcloud reader, project-resource records or credentials before
its replacement's authorized bindings and file migration/readback are accepted.

Versioned provider source: [FileX v0.59 integration guide](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/INTEGRATION.md)
and [HTTP contract](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/BACKEND.md).
