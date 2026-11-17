# Hillcrest local FileX activation

This procedure connects RiverChat 33090 to the existing FileX 33120 installation.
BB2 owns the RiverChat candidate and cutover. E owns Docker, FileX startup configuration,
network attachment and service recreation. D3 supplies the application and validation.

## Verified local inputs

| Item | Value |
| --- | --- |
| Existing FileX image | `ghcr.io/brf-tech/filex@sha256:032cffebf5432c2031748507b7154d95a80f144ad0b2a216cbea4872324e0f7c` |
| FileX version | `v0.59.0` |
| Local administration | `http://127.0.0.1:33120/admin/tenants/4` |
| Project / FileX realm | `764` / `leaf-group-764` |
| Assigned root | `Hillcrest Documents://documents` |
| Existing private network | `riverchat-filex-proxy`, previously inspected as `10.250.26.0/24` |
| FileX private address | Previously fixed at `10.250.26.3`, alias `filex` |
| RiverChat private address | Previously dynamic at `10.250.26.2`; E must reserve it before trusting it |

Recheck the network allocation before activation. If either address is occupied by a
different endpoint, resolve the allocation and update both configurations together.
Verify the existing state and content mounts with E. Preserve the existing FileX
secret, tenant records, user IDs, roles, ACLs and storage configuration.

Read-only inspection on 2026-11-18 confirmed the API still has dynamic `.2` and FileX
has fixed `.3`. FileX is running with local authentication. Its image command is
`serve`, restart policy `no`, and port 5212 is published only to
`127.0.0.1:33120`. It has no Compose configuration-file label. Recover its complete
launch definition before recreating it; an API override cannot configure this
standalone container.

| Existing source | Container destination |
| --- | --- |
| `D:\LIN_RD\LEAF\LibreChat\data\filex\state` | `/data` |
| `D:\LIN_RD\LEAF\LibreChat\data\filex\company-files` | `/srv/company-files` |
| `D:\LIN_RD\LEAF\LibreChat\data\filex\legacy-poc-files` | `/srv/files` |

All three are writable bind mounts. Hillcrest storage 4 is enabled, writable and
RBAC-enabled; its stored local path is `/srv/company-files/764`. Its tenant has
realm `leaf-group-764`, no own host, and enabled sign-in. No auth instance is registered.
These observations support the configuration proposal; final peer reservation and
authentication activation remain outstanding.

## RiverChat application configuration

Replace the candidate's entire `filex` section with the following single resource.
Use a revision higher than every revision already issued for this resource if the
existing local revision has changed since this example was prepared.

```yaml
filex:
  allowedAddresses:
    - filex:5212
  resources:
    - id: leaf-group-764-documents-lin-local
      revision: 2
      tenantId: leaf-g1b2-v2-20260929
      groupId: '764'
      serverUrl: http://filex:5212
      realm: leaf-group-764
      rootPath: Hillcrest Documents://documents
      displayName: Hillcrest Documents
```

Validate this section with the candidate's `configSchema.shape.filex`.
The tenantId is RiverChat's existing tenant. Confirm it matches the candidate runtime.
The realm and storage name come from the existing FileX installation.
Remove the second Hillcrest resource and all per-user `identities` bindings from
the candidate section. Project 315 requires its own service setting, realm and root.

The current base Compose loads `private/filex/riverchat-read.env` and
`private/filex/riverchat-upload.env`. Remove those two credential-file entries from
the candidate's API configuration after checking other consumers. The D3 FileX routes
derive identity from authenticated RiverChat requests and use no FileX bearer secret.
Keep the ordinary API environment file and unrelated service configuration.

## Fixed API peer and FileX authentication

Add the fixed IP to the **existing** candidate network entry. Preserve the API's other
network attachments. Apply this fragment after the candidate image override.

```yaml
services:
  api:
    networks:
      bb2-existing-filex:
        ipv4_address: 10.250.26.2
networks:
  bb2-existing-filex:
    external: true
    name: riverchat-filex-proxy
```

Use E's existing FileX launch definition to add the following environment values.
Retain its current image, secrets, volumes, ports and network attachments.

```dotenv
FILEX_AUTH_DRIVERS=local,proxy_header
FILEX_MULTI_TENANT=true
FILEX_HEADER_TRUSTED_IPS=10.250.26.2/32
FILEX_HEADER_AUTO_CREATE=true
FILEX_HEADER_PROVIDER=leaf-group-764
```

The provider pin supplies the realm for this one-project local activation because
Hillcrest currently has no tenant host. Before enabling additional project realms,
replace this single pin with verified per-tenant host routing and test cross-tenant
refusal. Never reuse the Hillcrest pin for a different project.

The trusted address must be the actual fixed TCP peer observed by FileX. Neither the
host gateway nor an entire Docker subnet is appropriate. Check the final Compose model
for one network attachment, the intended immutable candidate image and the exact
configuration mount. Restrict who can attach containers to the private network.

RiverChat creates each upstream request from server-owned fields: user ID, verified
email, assigned root and content type. Browser Authorization, cookies, identity and
roles headers are not forwarded. The header proxy must receive no roles/group claim,
so FileX retains its existing account role and group ACL decisions. No account receives
a special upload credential.

## Role and membership changes

The approved integration synchronizes **basic login eligibility**. It does not
synchronize RiverChat roles into FileX document ACLs.

| Change | RiverChat behavior | FileX state |
| --- | --- | --- |
| User gains eligible role, project membership and enabled service | Successful Leaf login starts identity recognition/provisioning; opening FileX rechecks admission | Existing user is reused by verified email, or a new ordinary user is created in the designated realm |
| Role loses USE/READ | Subsequent proxy authorization rejects access | Existing role, groups and folder grants remain |
| Project membership is revoked | Current Leaf group access is checked by the proxy and rejects the next request | Existing FileX account and ACL rows remain |
| Project FileX service is disabled | Proxy admission rejects access | Stored documents and ACL rows remain |
| FileX destination ACL changes | FileX decides the next folder query/write | FileX remains the source of document permissions |

The identity synchronizer calls `/api/auth/me`; it has no FileX ACL mutation call.
The access wrapper rechecks admission before returning results and before upstream
mutating requests. Role authorization reads the role's permissions, while the native
request user supplies its role name. Role reassignment must invalidate the native
auth-user cache through the owning role/user mutation path; verify this with the
real account in acceptance. The isolated membership test injects the admission result
and cannot establish the live Leaf or native auth-cache update behavior.

A newly created identity has its FileX starting role and existing tenant policy.
It receives no explicit folder grant from RiverChat. JIT creation alone does not
prove that the identity can read or upload a document.

If the intended contract later includes copying or revoking FileX ACLs, it requires
a separately defined ownership rule and implementation covering grants, revoke,
failed synchronization and retry. This candidate implements the approved basic-login
contract. Direct FileX sessions also require their own admission policy as described below.

Retaining `local` supports the existing administration login. Existing direct FileX
password sessions have their own admission path. RiverChat revocation immediately
blocks RiverChat's proxy requests; separately test the intended policy for direct
FileX access before claiming global logout or revocation.

## Activation order and acceptance

1. BB2 selects the D3-inclusive candidate and validates its configuration. Record the
   exact image digest, application commit, resource revision and final configuration
   hash. Source merge and a successful health check are insufficient for user acceptance.
2. E reserves the API peer and applies the FileX authentication values to the existing
   local service, using its established launch configuration. Verify the mounts and
   peer after recreation. BB2 applies the paired RiverChat candidate and single resource.
3. Query capabilities and confirm `proxy-header` is active alongside `local`.
   From an untrusted peer, assert a synthetic user and spoof the trusted IP in
   `X-Forwarded-For`; `/api/auth/me` must return 401. Never test impersonation with
   an actual employee identity. Check that the browser cannot send group/admin claims.
4. E LIN signs into RiverChat through the normal login route. Confirm the existing
   FileX user ID and realm are reused. Verify project role, current membership and
   project service admission. FileX determines the destination folder's ACL.
5. Check the **rendered native picker** has a single upload action. Upload a uniquely
   named acceptance file through it, reload and download it, and compare SHA-256 and
   size. Also test a writable child under a read-only root, a denied destination,
   cancellation and retry after an unconfirmed transfer. Inspect actual results before
   retrying an ambiguous write.
6. Verify a new eligible account is created in this realm, a viewer cannot upload,
   and revoked membership/role or disabled project blocks the next proxy request.
   Open and save an Office document. Confirm a revoked session's callback cannot
   save another edited copy. Record any direct FileX session behavior separately.
7. Measure the rendered toolbar: search, native upload and primary actions must use
   the agreed compact layout. Compact list density alone does not prove row merging.

The isolated test used the same FileX image and D3's compiled API. It verified correct
JIT realm, stable identity reuse, preservation of an existing viewer role, rejection of
untrusted headers, real upload/readback equality, viewer write refusal and an injected
RiverChat membership refusal. It used synthetic accounts and admission dependencies.
Actual Leaf login, E LIN's ACL and the browser picker remain separate acceptance items.

## Failure and recovery

On a failed identity or realm check, stop FileX admission for project 764 using the
project service switch and show the failure. Revoke existing rendered access through
normal revalidation. Keep the failure code and the candidate/configuration identity.
Do not switch endpoints by username or choose the first duplicate resource.

E can disable the proxy driver by restoring `FILEX_AUTH_DRIVERS=local` in the same
FileX launch definition, remove the three HEADER settings, and recreate only FileX.
BB2 keeps FileX admission disabled until the repaired paired configuration is validated.
Already accepted files remain in storage; an HTTP cancellation is not a deletion.
Preserve the realm, accounts, ACLs, secret and content mounts throughout recovery.

For AWS, transfer the tenant/storage/ACL data and these configuration relationships.
Resolve private endpoint names, the direct trusted peer, persistence and tenant host
routing from the AWS deployment. Local Docker IPs are specific to this local network.

## Versioned provider references

- [FileX 0.59 header authentication and tenant provisioning](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/LDAP.md)
- [FileX 0.59 configuration](https://github.com/BRF-Tech/filex/blob/v0.59.0/docs/CONFIGURATION.md)

## 原生即時連線配對

原生 0.59 Explorer 從 manager URL 衍生 `POST /api/files/ws-ticket`，不保留其 query。RiverChat 的專用 route 因此只接受伺服器選定的唯一專案 resource，不從票證請求接收 identity、root 或個人連線選項。HTTP 請求先走 `requireJwtAuth`；回傳的是同源的絕對 ws/wss URL 與 RiverChat 的短效單次票，不是 FileX 的票或服務位址。

升級及每次定時重查重新跑現有 Passport `jwt` strategy，取得目前使用者角色並檢查憑證期限、帳號與 bearer retirement；再檢查 Leaf session、角色權限、專案成員、服務開通與 resource revision。重查失敗關閉兩端，預設最長重查週期 25 秒；既有正在進行的同步驗證仍可能延後關閉。每段連線最多 5 分鐘，SDK 透過正常 JWT HTTP 路徑重新申請票證。不要把 Leaf session 檢查當成已驗證原 JWT。

FileX 上游票據以原本受控 proxy 身分及 `X-Filex-Root` 建立，只由 API 持有。出站 `brf://storage/path` 轉為上游實際 `storage://path` 房間，回傳事件轉回原生路徑格式；雙向路徑都驗 root。真實 FileX 測試必須收到 upload change 事件，不能只看 socket open 或 presence。

配置欄位在 `filex`：`realtimeTicketTtlMs`（預設 30000）、`realtimeSessionTtlMs`（300000）、`realtimeRecheckMs`（25000）、`realtimeMaxConnections`（128）、`realtimeMaxMessageBytes`（65536）。本批使用 process-memory 單用票，只適用 mint 與 upgrade 路由到同一 API 進程的部署；AWS 多副本必須先配置可驗證的黏著路由或另交付共享原子取票。不得把本機測試當成多副本驗證。

整合者需將 `infrastructure/runtime/filex-realtime.nginx.conf` 掛載並 include 到現有 Nginx server block，保留其 Docker DNS resolver。它只轉送精確 FileX WS path 的 Upgrade/Connection，並停用該路徑 access log，避免 query 票證寫入日誌；不得公開整個 FileX 上游。修改與 reload 由 BB2 處理，先 `nginx -t`，再以 33090 的真實 SDK 驗證。此文件及 snippet 本身不會改動現役設定。

本批 WS 路由與 Nginx snippet 支援目前 33090 的根路徑部署；尚未支援以 `/chat/` 等 `BASE_URL` 子路徑提供服務。AWS 若不是根路徑部署，必須先補前綴接線及驗證，不能直接沿用本批設定。

驗證範圍：108 項 FileX/API 測試及 3 項路由／Passport adapter 測試通過。Passport 測試使用真正 Passport 與 passport-jwt、測試用 verifier，證明已結束 HTTP request 的 custom callback 可重新取得角色並處理拒絕／過期；沒有直接執行正式 jwtStrategy 的所有帳號狀態分支。另以相同 digest 的隔離真實 FileX 驗證 presence、upload change、內容回讀、viewer 寫入拒絕及成員撤權斷線，未操作現役資料。API 與 data-provider 建置通過；data-provider 完整 noEmit、relay 範圍 noEmit 通過。API 完整 noEmit 仍在 userAgent/OnlyOffice/social 未修改路徑報錯，不能宣稱全 workspace 型別通過。實際部署後仍需 E LIN 的原生 SDK 即時連線驗收。

## Assistant document search and direct links

The assistant uses the same proxy-header identity as the native Explorer. Its fixed
read contract is `GET /api/files/manager?action=index|preview` and
`GET /api/files/search?q=...&scope=name&under=...`. It does not call the token-only
AI REST endpoints or select a personal API token. The pinned v0.59.0 service returned
401 `missing api token` for the former reader and 200 for these native APIs.

Every invocation checks RiverChat admission, FileX email/realm, the server-selected
resource and relative subtree; admission is checked again before returning. Listings
must report the exact requested directory, direct children with matching basenames,
and unique in-root paths. Each selected search hit is verified against its current
parent listing under the same identity. Malformed, inaccessible or stale results fail
explicitly; they are not reported as an empty successful search. FileX owns its ACL.

`filex.assistantSearchConcurrency` (default 4, range 1–8) bounds parallel directory
verification; only selected entries are retained across batches. List/search return
at most the requested `limit` (default 20, maximum 100), plus `total`, `truncated`
and coverage. Search is by name, not document contents. Directory listings do not
recurse. `sort: modified_desc` orders by provider modification time. Modification
time and catalogue creation are not authoritative upload events; do not label them
as upload time or claim project-wide newest uploads.

Verified files include an encoded root-relative `/files/open` link with project,
resource revision, relative path and filename, without provider host or credentials.
The existing content/OnlyOffice API rechecks the current caller and revision on open.
These links assume the same root-mounted deployment as the realtime relay; a subpath
deployment must supply and verify frontend/backend prefixes together.

The pinned image's OCI revision is `43a8ce92a9a0484494c76d516630593acb226e03`.
Its [RBAC model](https://github.com/BRF-Tech/filex/blob/43a8ce92a9a0484494c76d516630593acb226e03/docs/RBAC.md)
uses the highest direct/inherited grant and has no child-deny override. Its
[search contract](https://github.com/BRF-Tech/filex/blob/43a8ce92a9a0484494c76d516630593acb226e03/docs/SEARCH.md)
states results and totals are tenant/RBAC-filtered. These are pinned-source checks,
not a live test of every ACL arrangement. RiverChat still validates references and
re-reads selected parents, rather than treating a search hit as authority.

[Action permissions](https://github.com/BRF-Tech/filex/blob/43a8ce92a9a0484494c76d516630593acb226e03/docs/PERMISSIONS.md)
are separate: `files.download` governs explicit download while preview remains
available. The assistant reads through preview under the provider's read ACL; do
not describe disabling download as disabling preview or assistant reading. The new
direct preview page must not add an unconditional download action from preview
bytes. Native Explorer remains the entry point for separately authorized downloads.
