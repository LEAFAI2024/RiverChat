# RiverChat module permissions in the admin panel

This patch targets ClickHouse/librechat-admin-panel commit
`64bc4b6151894b080694f5953f7b31aa99bc2cc4`, the revision reported by the installed
admin-panel image on 2026-10-08. The patches include their source tests.

## Scope

Tasks, Work Orders, To-Do List, Notebook, WhatsApp and Contacts expose
USE / READ / CREATE / UPDATE / DELETE in the existing role editor.
Calendar and Email are listed as **Not available yet** with disabled switches;
the API also rejects enabling them. A permission bit is not evidence that an
unimplemented operation exists.
The follow-up `voice-role-permission.patch` adds Voice to the role editor with
only USE / READ / CREATE. UPDATE and DELETE are not exposed as Voice actions.
The existing Voice page's global and exact Group switches remain separate;
both role and Group checks must allow a conversation.

This is an application feature gate, not a replacement for LEAF Login,
Group membership, Access Right, document ownership, or account ownership.
Both checks must pass before accessing LEAF data.

The Voice page exposes Engine URL and service-key entry, save and connection
test, alongside the existing global and exact Group ID settings. The service key
is submitted to the authenticated backend, cleared from the input, and never
returned by a read endpoint. Configuration is saved server-side and read by the
runtime without manual environment-file editing or a service restart.
A saved configuration or visible enabled switch is not proof that the separate Voice Engine
is reachable or that a live media session has passed acceptance. Failed writes
must remain visible and the page must read back the persisted state.

## Reproducible preparation

The rebuild authority is the pinned upstream commit plus the seven patches in
this directory, not a `.codex-temp` checkout. Apply `riverchat-features.patch`
first, then `url-configuration.patch`, `voice-settings.patch`, and finally
`whatsapp-company-lines.patch`, `whatsapp-company-line-inventory-review.patch`,
`graceful-shutdown.patch`, and `voice-role-permission.patch`.

The WhatsApp inventory-review patch is pinned to LF by .gitattributes. Keep it LF-terminated when applying to the pinned source checkout with core.autocrlf=false; patch-file line endings are separate from target file blob hashes.
The inventory-review patch adds a GET-only, read-only view of saved legacy inventory gaps; it
does not trigger a new inventory write. The URL patch removes the old local API default
and the server-to-browser URL fallback. The voice patch adds an administrator
page for Engine configuration and the global and exact LEAF Group ID switches;
it calls the API rather than creating another policy store. The WhatsApp patch
adds staff-directory and company-line assignment screens, backed by the
tenant-scoped API at `/api/admin/whatsapp-company-lines`; it must be built with
the matching API source. The shutdown patch makes Bun the image's direct PID 1
and requires bounded SIGTERM/SIGINT drain; it preserves stop failures as nonzero
exits. The configuration API contract is GET/PUT
`/api/admin/voice/engine` and POST `/api/admin/voice/engine/test`. The intended
pages are `/voice` and `/whatsapp` on the administration service; neither is
available until the paired API and admin release is deployed and verified.

In an existing dedicated build checkout of
`https://github.com/ClickHouse/librechat-admin-panel.git`, use the following
PowerShell commands. Start from a clean checkout; do not reset a shared dirty
checkout. Use Bun 1.3.11, as pinned by the upstream Dockerfile.

```powershell
$adminPatchRoot = 'D:\LIN_RD\LEAF\LibreChat\infrastructure\admin-panel'
$adminBuildStatus = git status --porcelain
if ($LASTEXITCODE -ne 0) { throw 'Build checkout status failed' }
if ($adminBuildStatus) { throw 'Build checkout must be clean' }
git checkout --detach 64bc4b6151894b080694f5953f7b31aa99bc2cc4
if ($LASTEXITCODE -ne 0) { throw 'Pinned checkout failed' }
git apply --check "$adminPatchRoot\riverchat-features.patch"
if ($LASTEXITCODE -ne 0) { throw 'Feature patch check failed' }
git apply "$adminPatchRoot\riverchat-features.patch"
if ($LASTEXITCODE -ne 0) { throw 'Feature patch failed' }
git apply --check "$adminPatchRoot\url-configuration.patch"
if ($LASTEXITCODE -ne 0) { throw 'URL patch check failed' }
git apply "$adminPatchRoot\url-configuration.patch"
if ($LASTEXITCODE -ne 0) { throw 'URL patch failed' }
git apply --check "$adminPatchRoot\voice-settings.patch"
if ($LASTEXITCODE -ne 0) { throw 'Voice patch check failed' }
git apply "$adminPatchRoot\voice-settings.patch"
if ($LASTEXITCODE -ne 0) { throw 'Voice patch failed' }
git apply --check "$adminPatchRoot\whatsapp-company-lines.patch"
if ($LASTEXITCODE -ne 0) { throw 'WhatsApp company-lines patch check failed' }
git apply "$adminPatchRoot\whatsapp-company-lines.patch"
if ($LASTEXITCODE -ne 0) { throw 'WhatsApp company-lines patch failed' }
git apply --check "$adminPatchRoot\whatsapp-company-line-inventory-review.patch"
if ($LASTEXITCODE -ne 0) { throw 'WhatsApp inventory-review patch check failed' }
git apply "$adminPatchRoot\whatsapp-company-line-inventory-review.patch"
if ($LASTEXITCODE -ne 0) { throw 'WhatsApp inventory-review patch failed' }
git apply --check "$adminPatchRoot\graceful-shutdown.patch"
if ($LASTEXITCODE -ne 0) { throw 'Graceful-shutdown patch check failed' }
git apply "$adminPatchRoot\graceful-shutdown.patch"
if ($LASTEXITCODE -ne 0) { throw 'Graceful-shutdown patch failed' }
git apply --check "$adminPatchRoot\voice-role-permission.patch"
if ($LASTEXITCODE -ne 0) { throw 'Voice role permission patch check failed' }
git apply "$adminPatchRoot\voice-role-permission.patch"
if ($LASTEXITCODE -ne 0) { throw 'Voice role permission patch failed' }
bun install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
node --test tools/shutdown.test.cjs
if ($LASTEXITCODE -ne 0) { throw 'Admin shutdown contract tests failed' }
bun run test --maxWorkers=1
if ($LASTEXITCODE -ne 0) { throw 'Admin tests failed' }
bun run build
if ($LASTEXITCODE -ne 0) { throw 'Production build failed' }
bun run node_modules/typescript/bin/tsc --noEmit
if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed' }
```

These commands prepare and test source only; they do not build an image, deploy,
or restart services. Use the existing Dockerfile in this dedicated checkout to
build the administration image with the ordinary local Docker workflow. Run
only one build at a time, after checking that Docker/WSL has enough free memory
without stopping the running RiverChat or Voice services. If capacity is
insufficient, defer the build; do not change the WSL limit or start repeated
builds to force it through. Record the exact source revision, applied patch
hashes and resulting image ID. A mutable tag such as `latest` is not release
evidence. The paired API image must be built and tested from its matching
source before switching either service.

The existing `scripts/update-runtime-image.ps1` accepts an inspected immutable
image ID and the current protected release-file SHA256; run its `-CheckOnly`
mode before updating. Then use the guarded `start-leaf-chat.ps1` entry point,
not direct Compose startup. A source-in-image bind-mount SIGTERM test passed in
an isolated container on 2026-10-16. The subsequently built local Admin image
`sha256:d986af27ce4a0f6e1bab8a8ff8918051efa4298b1f6f904e50ec54ed244f65ec`
also passed isolated `/health` (200), SIGTERM (exit 0) and OOM (false) checks;
the disposable test container was removed. Formal `update-runtime-image.ps1`
`-CheckOnly` passed without changing services. This does not authorize an Admin-only
cutover: the image includes WhatsApp company-line pages, and a matching API plus
data-migration acceptance is still required before the paired release.

Both URL settings are required independently when their helpers are called:
`API_SERVER_URL=http://api:33080` for server calls and
`VITE_API_BASE_URL=http://127.0.0.1:33090` for browser-facing routing in the current
formal stack. Supply the public Vite URL at build time if a browser bundle uses
the helper, and supply both values to the admin server at runtime. Missing or
empty values fail with `ADMIN_<setting>_REQUIRED`; malformed URLs, credentials,
query strings, fragments or surrounding whitespace fail with
`ADMIN_<setting>_INVALID`. Errors do not echo configuration values. Preserve the
existing session secret; this patch does not rotate credentials.

Source tests and patch checks are not image-build or live acceptance evidence.
The deployed image remains unchanged until the release owner rebuilds and deploys.

## Deployment gate

The administration service on port 3050 and frontend on 33090 now both target
the retained API on 33080. The retired 3080 API container has been removed.
Administration reads the same application database through that API; it must
not connect to a separate application database or another project's environment.
This routing is verified, but the complete reproducible release and restart
acceptance remain open. See `docs/unified-runtime-status-20261008.md`.

The backend must include the shared enums, Mongo role schema, admin validation,
HTTP and AI-tool authorization, and frontend access/action gates from this
change. Deploying the admin patch alone does not enforce permissions.

Role initialization adds missing blocks to ADMIN and USER while preserving
explicit settings. ADMIN receives implemented feature bits; USER receives
false bits on a fresh installation and custom roles receive no implicit grants.
On 2026-10-08 the user explicitly authorized preserving existing functionality
while making it revocable in administration. An existing USER role therefore
receives supported operations only for feature blocks entirely absent from its
raw database record. An empty, partial or explicitly denied block is preserved;
repeat startup must not restore a revoked grant. This is a role-level migration:
present and future members of that migrated USER role inherit its policy.

The retained operations are USE/READ plus: local capture/link CREATE and unlink
DELETE for Tasks (not upstream Task mutations); CREATE/UPDATE for Work Orders,
To-Dos and Contacts; CREATE/UPDATE/DELETE for Notebook and WhatsApp. Calendar,
Email and custom roles receive no migration grants. Role initialization refreshes
the scoped role cache after persistence; cache failure fails initialization.
This source policy is tested, but has not been applied to the live database.

## Acceptance

Verify a read-only role can read but cannot create, update or delete, including
direct URLs, direct API calls and AI tool calls. Verify revoked permissions
take effect without waiting for stale user-document caching, and that denied
operations return 403 rather than forcing a login loop. Verify LEAF Group and
owned-account checks still reject out-of-scope data.

No live role grants, service restarts or deployment are performed by preparing
this patch.
